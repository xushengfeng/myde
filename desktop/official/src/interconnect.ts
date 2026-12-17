/**
 * 互联层：位于顶层（UI/AI/策略）与 raw 之间，负责远端观测镜像和操作路由。
 *
 * - raw/统一视图/动作使用同一套带 deviceId 的 key 形状，桥只按完整 key 转发，不解析业务结构；
 * - 本地共享 raw 观测向上由 hub 镜像到视图，同时由桥广播给其他设备；
 * - 远端观测由 hub.applyRemote 写入对端视图只读副本，不进 raw、不再广播；
 * - 本机操作按 key 属主路由，远端动作回到属主后在操作边界发布 remote 意图并执行；
 * - 图标引用、剪贴板字节流和桌面导航状态等特殊资源单独处理。
 */

import {
    type AppClient,
    createAppClient,
    fail,
    type IconValue,
    isIconRef,
    ok,
    type StreamRequest,
} from "../../../src/connect/app";
import { AnyTarget, type Connect } from "../../../src/connect/connect";
import type { Hub } from "./hub";
import type { Registry, RegistryActionContext } from "./registry";
import type { UserRegistrySchema } from "./registry_schema";
import {
    isSharedDeviceActionKeyForDevice,
    isSharedDeviceKeyForDevice,
    parseUserId,
    SHARED_DEVICE_KEYS,
    SHARED_SETS,
    sharedCollectionKey,
    sharedDeviceKey,
} from "./user_registry_keys";

const CLIPBOARD_CHUNK = 256 * 1024;
const INLINE_ICON_MAX_LENGTH = 32 * 1024;
const ICON_REF_PREFIX = "reg-icon:";
const ICON_FIELDS = new Set(["icon", "appIcon", "image", "cover"]);

const SHARED_KEY = new RegExp(
    `^(${[
        ...SHARED_SETS.map((key) => {
            const [entity, name] = key.split(".");
            return `${entity}\\.[^.]+\\.${name}(\\..*)?`;
        }),
        ...SHARED_DEVICE_KEYS.map((spec) => `${spec.entity}\\.[^.]+\\.${spec.name}`),
    ].join("|")})$`,
);

export interface InterconnectActions {
    clipboardRead(uid: string, mime: string): Uint8Array | undefined;
    clipboardApply(
        mimes: string[],
        bytes: Map<string, Uint8Array>,
        origin: string,
        paths?: string[],
    ): Promise<string | undefined> | string | undefined;
    /** 把本机剪贴板文本里的路径换成所有对端都能解析的虚拟路径 */
    shareClipboardText?(text: string): string;
    /** 把本机剪贴板某个 mime 的字节换成虚拟路径表示 */
    shareClipboardMime?(mime: string, data: Uint8Array): { data: Uint8Array; paths: string[] } | undefined;
    clipboardCopy(uid: string): void;
    clipboardRemove(uid: string): void;
    /** 本机应用图标的可传输形式（data URL）；解析不到返回 undefined */
    appIcon(uid: string, size: number): Promise<string | undefined>;
    /** 其他设备的 provider 要启动远端应用：在本机准备启动占位并 markAutoPull */
    remoteLaunchPrepare?(info: { deviceId: string; appId: string; title: string }): void | Promise<void>;
    /** 收到其他设备广播的搜索选择事件 */
    searchSelection?(selection: unknown): void;
    /** 收到其他设备的桌面导航状态（当前屏与聚焦窗口） */
    desktopViewState?(deviceId: string, state: unknown): void;
    /** 当前桌面导航状态；新设备连上时补发一次 */
    desktopViewStateSnapshot?(): unknown;
}

type WireOp =
    | { op: "set"; key: string; value: unknown; ts: number }
    | { op: "del"; key: string; ts: number }
    | { op: "action"; key: string; value?: unknown; ts: number };

function iconRevision(value: string): string {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `${value.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

export function appIconId(uid: string, size: number): string {
    return `app-icon:${encodeURIComponent(uid)}:${Math.max(1, Math.round(size))}`;
}

export function parseAppIconId(id: string): { uid: string; size: number } | undefined {
    const parts = id.split(":");
    if (parts.length !== 3 || parts[0] !== "app-icon" || !parts[1]) return undefined;
    let uid: string;
    try {
        uid = decodeURIComponent(parts[1]);
    } catch {
        return undefined;
    }
    const size = Number(parts[2]);
    if (!Number.isFinite(size)) return undefined;
    return { uid, size };
}

interface IconRefTarget {
    key: string;
    path: (string | number)[];
}

function makeIconRefId(key: string, path: (string | number)[], value: string): string {
    return `${ICON_REF_PREFIX}${encodeURIComponent(key)}:${encodeURIComponent(JSON.stringify(path))}:${iconRevision(value)}`;
}

export function parseIconRefId(id: string): IconRefTarget | undefined {
    if (!id.startsWith(ICON_REF_PREFIX)) return undefined;
    const parts = id.slice(ICON_REF_PREFIX.length).split(":");
    if (parts.length !== 3) return undefined;
    try {
        const key = decodeURIComponent(parts[0]);
        const rawPath = JSON.parse(decodeURIComponent(parts[1])) as unknown;
        if (!Array.isArray(rawPath)) return undefined;
        const path = rawPath.filter(
            (segment): segment is string | number =>
                typeof segment === "string" || (typeof segment === "number" && Number.isInteger(segment)),
        );
        if (path.length !== rawPath.length) return undefined;
        return { key, path };
    } catch {
        return undefined;
    }
}

function shareIcon(icon: string, key: string, path: (string | number)[]): IconValue | string {
    if (!icon) return "";
    if (/^https?:\/\//i.test(icon)) return icon;
    if (icon.startsWith("data:") && icon.length <= INLINE_ICON_MAX_LENGTH) return icon;
    if (icon.startsWith("data:") || icon.startsWith("blob:") || icon.startsWith("file:")) {
        return { type: "icon", id: makeIconRefId(key, path, icon) };
    }
    return icon;
}

function encodeWireValue(value: unknown, key: string, path: (string | number)[]): unknown {
    if (Array.isArray(value)) {
        return value.map((item, index) => encodeWireValue(item, key, [...path, index]));
    }
    if (typeof value === "object" && value !== null) {
        const out: Record<string, unknown> = {};
        for (const [field, item] of Object.entries(value)) {
            if (typeof item === "function") continue;
            if (ICON_FIELDS.has(field) && typeof item === "string") {
                out[field] = shareIcon(item, key, [...path, field]);
            } else {
                out[field] = encodeWireValue(item, key, [...path, field]);
            }
        }
        return out;
    }
    return value;
}

function valueObject(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function concat(parts: Uint8Array[]): Uint8Array {
    let size = 0;
    for (const part of parts) size += part.byteLength;
    const out = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.byteLength;
    }
    return out;
}

interface ResolvedAction {
    key: string;
    callback: (value: unknown, context: RegistryActionContext) => Promise<void> | void;
}

/** 互联层：位于顶层与 raw 之间，负责远端观测镜像与操作路由 */
export class InterconnectBridge {
    readonly app: AppClient;
    private readonly myId: string;
    private readonly roots: string[];
    /** 每台远端设备目前同步到本机 user 的 key 集合 */
    private readonly keysByDevice = new Map<string, Set<string>>();
    private readonly remoteClipboardLocal = new Map<string, string>();
    private readonly remoteViewStateDevices = new Set<string>();
    /** 远端应用图标缓存：`设备|uid|尺寸` → data URL；空串表示对端也没有 */
    private readonly appIconCache = new Map<string, string>();
    private readonly appIconPending = new Map<string, Promise<string | undefined>>();
    /** 远端流式图标：`设备|iconId` → 本机 blob URL */
    private readonly remoteIconUrls = new Map<string, string>();
    private readonly remoteIconPending = new Map<string, Promise<string | undefined>>();
    private readonly remoteIconRefCounts = new Map<string, number>();
    /** 每个远端 key 的最新 wire 值及其引用的流式图标 id */
    private readonly remotePayloads = new Map<string, unknown>();
    private readonly payloadIconRefs = new Map<string, Set<string>>();
    private readonly materializing = new Map<string, Promise<void>>();
    private readonly synced = new Set<string>();
    private readonly syncing = new Set<string>();
    private readonly pendingBroadcasts = new Map<string, WireOp>();
    private broadcastTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly cleanups: Array<() => void> = [];
    private disposed = false;

    constructor(
        private readonly op: {
            connect: Connect;
            hub: Hub;
            user: Registry<UserRegistrySchema>;
            actions: InterconnectActions;
        },
    ) {
        this.myId = op.connect.getId();
        this.app = createAppClient(op.connect);
        this.roots = [
            ...SHARED_SETS.map((key) => sharedCollectionKey(key, this.myId)),
            ...SHARED_DEVICE_KEYS.map((spec) => sharedDeviceKey(spec.key, this.myId)),
        ];

        op.user.setActionRouter((pattern) => this.resolveRemoteAction(pattern));
        this.cleanups.push(() => op.user.setActionRouter(undefined));

        this.cleanups.push(
            op.hub.onRaw(SHARED_KEY, (event) => {
                this.onLocalState(event.key, event.value);
            }),
        );

        this.cleanups.push(
            this.app.on<WireOp>("reg", "registry", (event) => {
                if (!event.data) return;
                void this.onWire(event.data, event.from).catch((error: unknown) => {
                    console.warn("[interconnect] apply failed", error);
                });
            }),
        );
        this.cleanups.push(
            this.app.on<unknown>("reg", "searchSelection", (event) => {
                if (event.data === undefined || event.data === null) return;
                try {
                    this.op.actions.searchSelection?.(event.data);
                } catch (error) {
                    console.warn("[interconnect] apply searchSelection failed", error);
                }
            }),
        );
        this.cleanups.push(
            this.app.on<{ deviceId?: string; state?: unknown }>("reg", "desktopViewState", (event) => {
                const deviceId = event.data?.deviceId;
                if (typeof deviceId !== "string" || deviceId === this.myId) return;
                try {
                    this.remoteViewStateDevices.add(deviceId);
                    this.op.actions.desktopViewState?.(deviceId, event.data?.state);
                } catch (error) {
                    console.warn("[interconnect] apply desktopViewState failed", error);
                }
            }),
        );
        this.cleanups.push(
            this.app.onPeer((targetId) => {
                void this.syncTo(targetId);
            }),
        );
        this.cleanups.push(this.app.streams.onRequest("clipboard", (rq) => this.handleClipboardRequest(rq)));
        // 远程图标按需拉取：把本机应用图标换成可传输的 data URL 给对端
        this.cleanups.push(
            this.app.onRequest<{ id?: string; size?: number }>("reg", "appIcon", async (rq) => {
                const uid = typeof rq.data?.id === "string" ? rq.data.id : "";
                const size = Number(rq.data?.size) || 48;
                const icon = uid ? await this.op.actions.appIcon(uid, size).catch(() => undefined) : undefined;
                return ok({ icon: icon ?? "" });
            }),
        );
        this.cleanups.push(
            this.app.onRequest<{ appId?: string; title?: string }>("reg", "remoteLaunchPrepare", async (rq) => {
                const appId = typeof rq.data?.appId === "string" ? rq.data.appId.trim() : "";
                if (!appId) return fail("INVALID", "missing appId");
                const title = typeof rq.data?.title === "string" && rq.data.title ? rq.data.title : appId;
                try {
                    await this.op.actions.remoteLaunchPrepare?.({ deviceId: rq.from, appId, title });
                    return ok({});
                } catch (error) {
                    return fail("FAILED", error instanceof Error ? error.message : String(error));
                }
            }),
        );
        this.cleanups.push(
            op.connect.on("connected", (targetId) => {
                void this.syncTo(targetId);
            }),
        );
        this.cleanups.push(
            op.connect.on("disconnected", (targetId) => {
                this.synced.delete(targetId);
                this.syncing.delete(targetId);
                this.clearRemoteDevice(targetId);
            }),
        );

        for (const targetId of this.targets()) void this.syncTo(targetId);
    }

    /** 发送一条临时文本消息；不写 registry，也不持久化。 */
    async sendMessage(targetId: string, text: string): Promise<void> {
        await this.app.msg.send(targetId, text);
    }

    /** 收到来自任意互联设备的临时文本消息。 */
    onMessage(handler: (message: { from: string; text: string; time: number }) => void): () => void {
        return this.app.msg.onText(handler);
    }

    /**
     * 向属主设备要应用图标；本地缓存命中不发请求。
     * 新对端用 icon 协议流式拉取，老对端退回 reg 的 appIcon 请求。
     */
    fetchAppIcon(deviceId: string, uid: string, size = 48): Promise<string | undefined> {
        const cacheKey = `${deviceId}|${uid}|${size}`;
        const cached = this.appIconCache.get(cacheKey);
        if (cached !== undefined) return Promise.resolve(cached || undefined);
        const pending = this.appIconPending.get(cacheKey);
        if (pending) return pending;
        const task = (async () => {
            try {
                await this.app.ensurePeer(deviceId);
                if (this.app.supports(deviceId, "icon")) {
                    const result = await this.app.icon.pull(deviceId, appIconId(uid, size), {
                        maxBytes: 16 * 1024 * 1024,
                    });
                    const url = URL.createObjectURL(result.blob);
                    this.appIconCache.set(cacheKey, url);
                    return url;
                }
                const result = await this.app.request<{ icon?: string }>(
                    deviceId,
                    "reg",
                    "appIcon",
                    { id: uid, size },
                    { timeout: 5000 },
                );
                const icon = result.data?.icon;
                // 只缓存成功结果：失败（离线/超时）下次再试
                if (icon) this.appIconCache.set(cacheKey, icon);
                return icon || undefined;
            } catch {
                return undefined;
            } finally {
                this.appIconPending.delete(cacheKey);
            }
        })();
        this.appIconPending.set(cacheKey, task);
        return task;
    }

    /** 请目标设备为来源设备（本机）上的应用准备启动占位并打自动拉取标记 */
    async requestRemoteLaunchPrepare(deviceId: string, appId: string, title: string): Promise<void> {
        const result = await this.app.request(
            deviceId,
            "reg",
            "remoteLaunchPrepare",
            { appId, title },
            { timeout: 5000 },
        );
        if (!result.ok) throw new Error(result.error?.message || "远端启动准备失败");
    }

    /** 广播本机搜索选择事件给所有互联设备；接收端写入自己的 selection 状态 */
    broadcastSearchSelection(selection: unknown): void {
        if (this.disposed || selection === undefined) return;
        void this.app
            .send(AnyTarget, "reg", "searchSelection", selection)
            .catch((error: unknown) => console.warn("[interconnect] broadcast searchSelection failed", error));
    }

    /** 广播本机桌面的当前虚拟屏和聚焦窗口 */
    broadcastDesktopViewState(deviceId: string, state: unknown): void {
        if (this.disposed) return;
        void this.app
            .send(AnyTarget, "reg", "desktopViewState", { deviceId, state })
            .catch((error: unknown) => console.warn("[interconnect] broadcast desktopViewState failed", error));
    }

    dispose(): void {
        if (this.disposed) return;
        this.clearRemote();
        this.disposed = true;
        if (this.broadcastTimer !== undefined) {
            clearTimeout(this.broadcastTimer);
            this.broadcastTimer = undefined;
        }
        this.pendingBroadcasts.clear();
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        this.app.dispose();
    }

    private targets(): string[] {
        const set = new Set<string>();
        for (const connection of this.op.connect.getActiveConnections()) set.add(connection.targetId);
        for (const [a, b] of this.op.connect.getGlobalMap()) {
            if (a !== this.myId) set.add(a);
            if (b !== this.myId) set.add(b);
        }
        return [...set];
    }

    private isLocalSharedKey(key: string): boolean {
        return this.roots.some((root) => key === root || key.startsWith(`${root}.`));
    }

    private isSharedKeyForDevice(key: string, deviceId: string): boolean {
        if (isSharedDeviceKeyForDevice(key, deviceId)) return true;
        return SHARED_SETS.some((collection) => {
            const root = sharedCollectionKey(collection, deviceId);
            return key === root || key.startsWith(`${root}.`);
        });
    }

    // ========== 本地 raw 状态转发 ==========

    private onLocalState(key: string, value: unknown): void {
        if (this.disposed) return;
        if (value === undefined) {
            this.queueBroadcast({ op: "del", key, ts: Date.now() });
            return;
        }
        const encoded = this.encodeLocalState(key, value);
        if (encoded.skip) return;
        this.queueBroadcast({ op: "set", key, value: encoded.value, ts: Date.now() });
    }

    /** 同 key 广播在一帧内合并，只发送最终状态，避免连续拖动/高频更新形成风暴 */
    private queueBroadcast(op: WireOp): void {
        if (this.disposed) return;
        this.pendingBroadcasts.set(op.key, op);
        if (this.broadcastTimer !== undefined) return;
        this.broadcastTimer = setTimeout(() => {
            this.broadcastTimer = undefined;
            if (this.disposed) {
                this.pendingBroadcasts.clear();
                return;
            }
            const pending = [...this.pendingBroadcasts.values()];
            this.pendingBroadcasts.clear();
            for (const item of pending) this.broadcast(item);
        }, 16);
        this.broadcastTimer.unref?.();
    }

    private encodeLocalState(key: string, value: unknown): { skip: boolean; value?: unknown } {
        const clipboardRoot = sharedCollectionKey("clipboard.set", this.myId);
        if (key === clipboardRoot) {
            return { skip: false, value: this.filterLocalClipboardList(value) };
        }
        if (key.startsWith(`${clipboardRoot}.`)) {
            const data = valueObject(value);
            if (data.origin) return { skip: true };
            let encoded = encodeWireValue(value, key, []);
            if (encoded && typeof encoded === "object" && !Array.isArray(encoded)) {
                const item = encoded as Record<string, unknown>;
                if (typeof item.text === "string") {
                    item.text = this.op.actions.shareClipboardText?.(item.text) ?? item.text;
                }
                encoded = item;
            }
            return { skip: false, value: encoded };
        }
        return { skip: false, value: encodeWireValue(value, key, []) };
    }

    /** 远端剪贴板在本机生成的副本带 origin，不再广播回其他设备 */
    private filterLocalClipboardList(value: unknown): unknown {
        if (!Array.isArray(value)) return value;
        const root = sharedCollectionKey("clipboard.set", this.myId);
        return value.filter((id) => {
            if (typeof id !== "string") return true;
            const item = valueObject(this.peekRaw(`${root}.${id}`));
            return !item.origin;
        });
    }

    private broadcast(wire: WireOp): void {
        if (this.disposed) return;
        void this.app
            .send(AnyTarget, "reg", "registry", wire)
            .catch((error: unknown) => console.warn("[interconnect] broadcast failed", error));
    }

    // ========== 远端状态应用 ==========

    private async syncTo(targetId: string): Promise<void> {
        if (this.disposed || this.synced.has(targetId) || this.syncing.has(targetId)) return;
        this.syncing.add(targetId);
        try {
            await this.app.ensurePeer(targetId);
            if (!this.app.supports(targetId, "reg")) return;
            for (const key of this.op.hub.raw.keys()) {
                if (!this.isLocalSharedKey(key)) continue;
                const value = this.op.hub.raw.get(key);
                if (value === undefined) continue;
                const encoded = this.encodeLocalState(key, value);
                if (encoded.skip) continue;
                await this.app.send(targetId, "reg", "registry", {
                    op: "set",
                    key,
                    value: encoded.value,
                    ts: Date.now(),
                } satisfies WireOp);
            }
            const viewState = this.op.actions.desktopViewStateSnapshot?.();
            if (viewState !== undefined) {
                await this.app.send(targetId, "reg", "desktopViewState", { deviceId: this.myId, state: viewState });
            }
            if (this.op.connect.isConnected(targetId)) this.synced.add(targetId);
        } catch (error) {
            console.warn("[interconnect] sync failed", targetId, error);
        } finally {
            this.syncing.delete(targetId);
        }
    }

    private async onWire(wire: WireOp, from?: string): Promise<void> {
        if (this.disposed || !wire || typeof wire.key !== "string") return;
        if (wire.op === "action") {
            if (!from) return;
            await this.invokeLocalAction(wire.key, wire.value, from);
            return;
        }
        if (!from || from === this.myId) return;
        if (!this.isSharedKeyForDevice(wire.key, from)) return;
        if (wire.op === "set") {
            this.trackRemoteKey(from, wire.key);
            const prepared = this.prepareRemoteValue(wire.key, from, wire.value);
            this.setUser(wire.key, prepared);
            const clipboard = this.clipboardItemInfo(wire.key, from);
            if (clipboard) void this.materializeRemoteClipboard(wire.key, from);
            return;
        }
        if (wire.op === "del") {
            this.removeRemoteKey(wire.key, from);
        }
    }

    private trackRemoteKey(owner: string, key: string): void {
        let keys = this.keysByDevice.get(owner);
        if (!keys) {
            keys = new Set();
            this.keysByDevice.set(owner, keys);
        }
        keys.add(key);
    }

    private removeRemoteKey(key: string, owner: string): void {
        if (this.clipboardItemInfo(key, owner)) {
            const localId = this.remoteClipboardLocal.get(key);
            if (localId) {
                this.remoteClipboardLocal.delete(key);
                this.op.actions.clipboardRemove(localId);
            }
        }
        this.clearPayloadIcons(key, owner);
        this.remotePayloads.delete(key);
        this.deleteUser(key);
        const keys = this.keysByDevice.get(owner);
        if (keys) {
            keys.delete(key);
            if (keys.size === 0) this.keysByDevice.delete(owner);
        }
    }

    private setUser(key: string, value: unknown): void {
        this.op.hub.applyRemote(key, value, true);
    }

    private deleteUser(key: string): void {
        if (!this.op.user.has(key)) return;
        this.op.hub.applyRemote(key, undefined, false);
    }

    private peekRaw(key: string): unknown {
        return this.op.hub.raw.get(key);
    }

    // ========== 动作路由 ==========

    private resolveRemoteAction(pattern: string): ResolvedAction | undefined {
        const target = this.resolveRemoteActionTarget(pattern);
        if (!target) return undefined;
        const { owner, key } = target;
        const clipboardItem = this.clipboardCopyItemKey(owner, key);
        if (clipboardItem) {
            return {
                key,
                callback: async (value: unknown) => {
                    if (value) await this.copyRemoteClipboard(clipboardItem, owner);
                },
            };
        }
        return {
            key,
            callback: (value: unknown) => this.sendAction(owner, key, value),
        };
    }

    private resolveRemoteActionTarget(pattern: string): { owner: string; key: string } | undefined {
        if (!pattern.includes("*")) {
            for (const owner of this.keysByDevice.keys()) {
                if (this.isSharedKeyForDevice(pattern, owner)) return { owner, key: pattern };
            }
            for (const connection of this.op.connect.getActiveConnections()) {
                if (isSharedDeviceActionKeyForDevice(pattern, connection.targetId)) {
                    return { owner: connection.targetId, key: pattern };
                }
            }
            return undefined;
        }
        let best: { owner: string; key: string; length: number } | undefined;
        for (const [owner, keys] of this.keysByDevice) {
            const key = pattern.replaceAll("*", owner);
            if (!this.isSharedKeyForDevice(key, owner)) continue;
            let length = 0;
            for (const existing of keys) {
                if (key === existing || key.startsWith(`${existing}.`)) {
                    length = Math.max(length, existing.length);
                }
            }
            if (length > 0 && (!best || length > best.length)) best = { owner, key, length };
        }
        return best ? { owner: best.owner, key: best.key } : undefined;
    }

    private sendAction(owner: string, key: string, value: unknown): Promise<void> {
        return this.app
            .send(owner, "reg", "registry", { op: "action", key, value, ts: Date.now() } satisfies WireOp)
            .catch((error: unknown) => console.warn("[interconnect] action failed", key, error));
    }

    private async invokeLocalAction(key: string, value: unknown, from: string): Promise<void> {
        try {
            const accepted = await this.op.user.invokeAction(key as never, value, "remote", { from });
            if (!accepted) console.warn("[interconnect] local action not handled", key);
        } catch (error) {
            console.warn("[interconnect] local action failed", key, error);
        }
    }

    // ========== 图标流 ==========

    private prepareRemoteValue(key: string, owner: string, value: unknown): unknown {
        const refs = this.collectIconRefs(value);
        if (refs.size === 0) {
            this.clearPayloadIcons(key, owner);
            this.remotePayloads.delete(key);
            return value;
        }
        this.remotePayloads.set(key, value);
        this.setPayloadIcons(key, owner, value);
        const pending = new Set<string>();
        const prepared = this.materializeRemoteIcons(owner, value, pending);
        for (const iconId of pending) {
            void this.loadRemoteIcon(owner, iconId).then((url) => {
                if (!url || this.disposed) return;
                // 拉取期间条目被更新或删除则丢弃旧结果
                if (this.remotePayloads.get(key) !== value) return;
                const next = this.materializeRemoteIcons(owner, value, new Set());
                this.setUser(key, next);
            });
        }
        return prepared;
    }

    private materializeRemoteIcons(owner: string, value: unknown, pending?: Set<string>): unknown {
        if (isIconRef(value)) {
            const key = `${owner}|${value.id}`;
            const url = this.remoteIconUrls.get(key);
            if (url) return url;
            pending?.add(value.id);
            return "";
        }
        if (Array.isArray(value)) {
            return value.map((item) => this.materializeRemoteIcons(owner, item, pending));
        }
        if (typeof value === "object" && value !== null) {
            const out: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(value)) {
                out[key] = this.materializeRemoteIcons(owner, item, pending);
            }
            return out;
        }
        return value;
    }

    private collectIconRefs(value: unknown, out: Set<string> = new Set()): Set<string> {
        if (isIconRef(value)) {
            out.add(value.id);
            return out;
        }
        if (Array.isArray(value)) {
            for (const item of value) this.collectIconRefs(item, out);
            return out;
        }
        if (typeof value === "object" && value !== null) {
            for (const item of Object.values(value)) this.collectIconRefs(item, out);
        }
        return out;
    }

    private setPayloadIcons(key: string, owner: string, value: unknown): void {
        const next = this.collectIconRefs(value);
        const prev = this.payloadIconRefs.get(key) ?? new Set<string>();
        for (const iconId of prev) {
            if (!next.has(iconId)) this.releaseIconRef(owner, iconId);
        }
        for (const iconId of next) {
            if (!prev.has(iconId)) this.acquireIconRef(owner, iconId);
        }
        if (next.size > 0) this.payloadIconRefs.set(key, next);
        else this.payloadIconRefs.delete(key);
    }

    private clearPayloadIcons(key: string, owner?: string): void {
        const prev = this.payloadIconRefs.get(key);
        if (!prev) return;
        if (owner) {
            for (const iconId of prev) this.releaseIconRef(owner, iconId);
        }
        this.payloadIconRefs.delete(key);
    }

    private acquireIconRef(deviceId: string, iconId: string): void {
        const key = `${deviceId}|${iconId}`;
        this.remoteIconRefCounts.set(key, (this.remoteIconRefCounts.get(key) ?? 0) + 1);
    }

    private releaseIconRef(deviceId: string, iconId: string): void {
        const key = `${deviceId}|${iconId}`;
        const count = (this.remoteIconRefCounts.get(key) ?? 0) - 1;
        if (count > 0) {
            this.remoteIconRefCounts.set(key, count);
            return;
        }
        this.remoteIconRefCounts.delete(key);
        const url = this.remoteIconUrls.get(key);
        if (url) {
            URL.revokeObjectURL(url);
            this.remoteIconUrls.delete(key);
        }
    }

    private loadRemoteIcon(deviceId: string, iconId: string): Promise<string | undefined> {
        const key = `${deviceId}|${iconId}`;
        const cached = this.remoteIconUrls.get(key);
        if (cached) return Promise.resolve(cached);
        const pending = this.remoteIconPending.get(key);
        if (pending) return pending;
        const task = (async () => {
            try {
                await this.app.ensurePeer(deviceId);
                if (this.disposed || !this.app.supports(deviceId, "icon")) return undefined;
                const result = await this.app.icon.pull(deviceId, iconId);
                if (this.disposed) return undefined;
                if ((this.remoteIconRefCounts.get(key) ?? 0) <= 0) return undefined;
                const existing = this.remoteIconUrls.get(key);
                if (existing) return existing;
                const url = URL.createObjectURL(result.blob);
                this.remoteIconUrls.set(key, url);
                return url;
            } catch {
                return undefined;
            } finally {
                this.remoteIconPending.delete(key);
            }
        })();
        this.remoteIconPending.set(key, task);
        return task;
    }

    private revokeDeviceIcons(deviceId: string): void {
        const prefix = `${deviceId}|`;
        for (const [key, url] of [...this.remoteIconUrls]) {
            if (!key.startsWith(prefix)) continue;
            URL.revokeObjectURL(url);
            this.remoteIconUrls.delete(key);
        }
        for (const key of [...this.remoteIconRefCounts.keys()]) {
            if (!key.startsWith(prefix)) continue;
            this.remoteIconRefCounts.delete(key);
        }
        for (const key of [...this.remoteIconPending.keys()]) {
            if (!key.startsWith(prefix)) continue;
            this.remoteIconPending.delete(key);
        }
    }

    // ========== 清理 ==========

    /** 断开一台设备后清掉它留在 user 里的所有远端状态 */
    private clearRemoteDevice(deviceId: string): void {
        const keys = this.keysByDevice.get(deviceId);
        if (keys) {
            for (const key of [...keys]) this.removeRemoteKey(key, deviceId);
        }
        this.keysByDevice.delete(deviceId);
        this.deleteUser(`desktop.${deviceId}.state`);
        this.remoteViewStateDevices.delete(deviceId);
        for (const [key, localId] of [...this.remoteClipboardLocal]) {
            if (!this.clipboardItemInfo(key, deviceId)) continue;
            this.remoteClipboardLocal.delete(key);
            this.op.actions.clipboardRemove(localId);
        }
        this.revokeDeviceIcons(deviceId);
        const iconPrefix = `${deviceId}|`;
        for (const [key, value] of [...this.appIconCache]) {
            if (!key.startsWith(iconPrefix)) continue;
            if (value.startsWith("blob:")) URL.revokeObjectURL(value);
            this.appIconCache.delete(key);
        }
        for (const key of [...this.appIconPending.keys()]) {
            if (key.startsWith(iconPrefix)) this.appIconPending.delete(key);
        }
    }

    /** 关闭互联或销毁桥时清掉所有远端状态 */
    private clearRemote(): void {
        for (const deviceId of [...this.keysByDevice.keys()]) {
            const keys = this.keysByDevice.get(deviceId);
            if (keys) {
                for (const key of [...keys]) this.removeRemoteKey(key, deviceId);
            }
            this.keysByDevice.delete(deviceId);
        }
        for (const [key, localId] of [...this.remoteClipboardLocal]) {
            this.remoteClipboardLocal.delete(key);
            this.op.actions.clipboardRemove(localId);
        }
        for (const deviceId of this.remoteViewStateDevices) this.deleteUser(`desktop.${deviceId}.state`);
        this.remoteViewStateDevices.clear();
        this.remotePayloads.clear();
        this.payloadIconRefs.clear();
        this.materializing.clear();
        for (const url of this.remoteIconUrls.values()) URL.revokeObjectURL(url);
        this.remoteIconUrls.clear();
        this.remoteIconRefCounts.clear();
        this.remoteIconPending.clear();
        for (const value of this.appIconCache.values()) {
            if (value.startsWith("blob:")) URL.revokeObjectURL(value);
        }
        this.appIconCache.clear();
        this.appIconPending.clear();
    }

    // ========== 剪贴板流 ==========

    private clipboardRootFor(deviceId: string): string {
        return sharedCollectionKey("clipboard.set", deviceId);
    }

    private clipboardItemInfo(
        key: string,
        owner: string,
    ): { owner: string; localId: string; globalId: string } | undefined {
        const root = this.clipboardRootFor(owner);
        if (!key.startsWith(`${root}.`)) return undefined;
        const globalId = key.slice(root.length + 1);
        const parsed = parseUserId(globalId);
        if (!parsed || parsed.deviceId !== owner) return undefined;
        return { owner, localId: parsed.localId, globalId };
    }

    private clipboardCopyItemKey(owner: string, actionKey: string): string | undefined {
        const root = this.clipboardRootFor(owner);
        if (!actionKey.startsWith(`${root}.`) || !actionKey.endsWith(".copy")) return undefined;
        const itemKey = actionKey.slice(0, -".copy".length);
        return this.clipboardItemInfo(itemKey, owner) ? itemKey : undefined;
    }

    private async copyRemoteClipboard(itemKey: string, owner: string): Promise<void> {
        const localId = this.remoteClipboardLocal.get(itemKey);
        if (localId) {
            this.op.actions.clipboardCopy(localId);
            return;
        }
        await this.materializeRemoteClipboard(itemKey, owner);
        const created = this.remoteClipboardLocal.get(itemKey);
        if (created) this.op.actions.clipboardCopy(created);
    }

    private materializeRemoteClipboard(key: string, owner: string): Promise<void> {
        if (this.remoteClipboardLocal.has(key)) return Promise.resolve();
        const existing = this.materializing.get(key);
        if (existing) return existing;
        const task = (async () => {
            const info = this.clipboardItemInfo(key, owner);
            if (!info) return;
            const value = valueObject(this.op.hub.read(key).value);
            const mimes = Array.isArray(value.mimes) ? value.mimes.filter((mime) => typeof mime === "string") : [];
            if (mimes.length === 0) return;
            try {
                const pulled = await this.pullClipboard(info.owner, info.localId, mimes as string[]);
                const localId = await this.op.actions.clipboardApply(
                    [...pulled.bytes.keys()],
                    pulled.bytes,
                    info.owner,
                    pulled.paths,
                );
                if (localId) this.remoteClipboardLocal.set(key, localId);
            } catch (error) {
                console.warn("[interconnect] materialize clipboard failed", error);
            }
        })().finally(() => {
            this.materializing.delete(key);
        });
        this.materializing.set(key, task);
        return task;
    }

    private async pullClipboard(
        deviceId: string,
        uid: string,
        mimes: string[],
    ): Promise<{ bytes: Map<string, Uint8Array>; paths: string[] }> {
        await this.app.ensureProtocol(deviceId, "clipboard");
        const incoming = await this.app.streams.request(deviceId, {
            protocol: "clipboard",
            kind: "clipboard",
            meta: { itemId: uid, mimes },
            window: 2 * 1024 * 1024,
        });
        const rawPaths = (incoming.meta as { paths?: unknown } | undefined)?.paths;
        const paths = Array.isArray(rawPaths)
            ? rawPaths.filter((path): path is string => typeof path === "string")
            : [];
        const parts = new Map<string, Uint8Array[]>();
        incoming.onData((chunk, info) => {
            const mime = (info.meta as { mime?: unknown } | undefined)?.mime;
            if (typeof mime !== "string") return;
            const list = parts.get(mime);
            if (list) list.push(chunk);
            else parts.set(mime, [chunk]);
        });
        await new Promise<void>((resolve, reject) => {
            incoming.onEnd(() => resolve());
            incoming.onCancel((reason) => reject(new Error(reason ?? "clipboard pull cancelled")));
        });
        const bytes = new Map<string, Uint8Array>();
        for (const [mime, chunks] of parts) bytes.set(mime, concat(chunks));
        return { bytes, paths };
    }

    private async handleClipboardRequest(rq: StreamRequest): Promise<void> {
        const meta = rq.meta as { itemId?: unknown; mimes?: unknown } | undefined;
        if (!meta || typeof meta.itemId !== "string" || !Array.isArray(meta.mimes)) {
            return rq.reject("bad clipboard meta");
        }
        const mimes = meta.mimes.filter((mime): mime is string => typeof mime === "string");
        const payloads = new Map<string, Uint8Array>();
        const paths = new Set<string>();
        for (const mime of mimes) {
            const bytes = this.op.actions.clipboardRead(meta.itemId as string, mime);
            if (!bytes) continue;
            const shared = this.op.actions.shareClipboardMime?.(mime, bytes);
            payloads.set(mime, shared?.data ?? bytes);
            for (const path of shared?.paths ?? []) paths.add(path);
        }
        if (payloads.size === 0) return rq.reject("clipboard item not found");

        const responseMeta: { mimes: string[]; paths?: string[] } = { mimes: [...payloads.keys()] };
        if (paths.size > 0) responseMeta.paths = [...paths];
        const out = await rq.accept({
            meta: responseMeta,
            window: 2 * 1024 * 1024,
        });
        for (const [mime, bytes] of payloads) {
            for (let offset = 0; offset < bytes.byteLength; offset += CLIPBOARD_CHUNK) {
                await out.write(bytes.subarray(offset, offset + CLIPBOARD_CHUNK), { mime });
            }
        }
        await out.end();
    }
}

export function createInterconnectBridge(op: {
    connect: Connect;
    hub: Hub;
    user: Registry<UserRegistrySchema>;
    actions: InterconnectActions;
}): InterconnectBridge {
    return new InterconnectBridge(op);
}
