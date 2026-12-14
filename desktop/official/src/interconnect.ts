/**
 * 互联桥：raw（本地观测）→ hub（diff、广播、远端应用）→ user（UI 统一读取）。
 *
 * 本地 publisher 只写 raw，远端条目只写 user：
 * - raw 里永远没有 `remote:` 条目；
 * - user 的同步列表是「本地列表 + 远端条目」的合并结果；
 * - 每个 collection 的 id 约定集中在 adapter 里，桥不再判断具体列表。
 */

import { type AppClient, createAppClient, ok, type StreamRequest } from "../../../src/connect/app";
import { AnyTarget, type Connect } from "../../../src/connect/connect";
import type { Hub } from "./hub";
import { isPortableImageSource } from "./portable_image";
import type { Registry } from "./registry";
import type { RegistrySchema } from "./registry_schema";

export type SharedListKey =
    | "notification.list"
    | "media.list"
    | "clipboard.list"
    | "brightness.displays"
    | "power.devices"
    | "app.list"
    | "tray.list";

export const SHARED_LISTS: SharedListKey[] = [
    "notification.list",
    "media.list",
    "clipboard.list",
    "brightness.displays",
    "power.devices",
    "app.list",
    "tray.list",
];

const REMOTE_PREFIX = "remote:";
const CLIPBOARD_CHUNK = 256 * 1024;

const SHARED_KEY =
    /^raw\.(notification\.list|media\.list|clipboard\.list|brightness\.displays|power\.devices|app\.list|tray\.list)(\..*)?$/;
const USER_WRITE = /^user\./;

export function isRemoteId(id: string): boolean {
    return id.startsWith(REMOTE_PREFIX);
}

export function makeRemoteId(deviceId: string, uid: string): string {
    return `${REMOTE_PREFIX}${deviceId}/${encodeURIComponent(uid)}`;
}

export function parseRemoteId(id: string): { deviceId: string; uid: string } | undefined {
    if (!id.startsWith(REMOTE_PREFIX)) return undefined;
    const rest = id.slice(REMOTE_PREFIX.length);
    const index = rest.indexOf("/");
    if (index <= 0) return undefined;
    try {
        return {
            deviceId: rest.slice(0, index),
            uid: decodeURIComponent(rest.slice(index + 1)),
        };
    } catch {
        return undefined;
    }
}

/** 远端 id 在 user 列表里可能是完整 item key（power.devices），由 adapter 决定。 */
export function remoteListEntry(list: SharedListKey, id: string): string {
    return list === "power.devices" ? `${list}.${id}` : id;
}

export interface CollectionCompanion {
    field: string;
    /** item key 后缀，如 `.play` */
    suffix: string;
    delay: number;
}

export interface CollectionAdapter {
    key: SharedListKey;
    /** 本地 list 项 → uid */
    uidOf(entry: string): string;
    /** 本地 uid → list 项 */
    entryOf(uid: string): string;
    /** uid → item key */
    itemKey(uid: string): string;
    /** item key → uid；不是本 collection item 时返回 undefined */
    matchItem(key: string): string | undefined;
    /** companion key → uid 和延迟；不是 companion 时返回 undefined */
    matchCompanion(key: string): { uid: string; field: string; delay: number } | undefined;
    /** 随 item 一起同步的伴随键 */
    companions: CollectionCompanion[];
    /** 排名/时间字段 */
    order(value: unknown): number | undefined;
    /** 发送前剥掉只在本机可用的值（函数等），保证对端拿到纯数据 */
    toWire?(value: unknown): unknown;
}

function createAdapter(config: {
    key: SharedListKey;
    /** power.devices 的 list 项是完整 item key */
    fullEntry?: boolean;
    companions?: CollectionCompanion[];
    /** 只用于动作、不随 item 同步的后缀 */
    actions?: string[];
    toWire?(value: unknown): unknown;
}): CollectionAdapter {
    const prefix = `${config.key}.`;
    const companions = config.companions ?? [];
    const actionSuffixes = [...(config.actions ?? []), ...companions.map((item) => item.suffix)];
    const uidOf = (entry: string) => {
        if (!config.fullEntry) return entry;
        return entry.startsWith(prefix) ? entry.slice(prefix.length) : entry;
    };
    return {
        key: config.key,
        uidOf,
        entryOf: (uid) => (config.fullEntry ? `${prefix}${uid}` : uid),
        itemKey: (uid) => `${prefix}${uid}`,
        matchItem(key) {
            if (!key.startsWith(prefix)) return undefined;
            const uid = key.slice(prefix.length);
            if (!uid) return undefined;
            for (const suffix of actionSuffixes) {
                if (uid.endsWith(suffix)) return undefined;
            }
            return uid;
        },
        matchCompanion(key) {
            for (const companion of companions) {
                if (!key.startsWith(prefix) || !key.endsWith(companion.suffix)) continue;
                const uid = key.slice(prefix.length, -companion.suffix.length);
                if (uid) return { uid, field: companion.field, delay: companion.delay };
            }
            return undefined;
        },
        companions,
        order(value) {
            const time = valueObject(value).time;
            return typeof time === "number" ? time : undefined;
        },
        toWire: config.toWire,
    };
}

/** 托盘菜单只同步数据和已解析图标，点击函数留在属主设备 */
function wireTrayMenu(value: unknown): unknown {
    if (!Array.isArray(value)) return undefined;
    return value.map((entry) => {
        const item = valueObject(entry);
        const out: Record<string, unknown> = {
            id: item.id,
            type: item.type,
            label: item.label,
            enabled: item.enabled,
            visible: item.visible,
        };
        if (typeof item.icon === "string" && isPortableImageSource(item.icon)) out.icon = item.icon;
        if (item.shortcut !== undefined) out.shortcut = item.shortcut;
        if (item.toggleType !== undefined) out.toggleType = item.toggleType;
        if (item.toggleState !== undefined) out.toggleState = item.toggleState;
        if (Array.isArray(item.children)) out.children = wireTrayMenu(item.children);
        return out;
    });
}

export const ADAPTERS: Record<SharedListKey, CollectionAdapter> = {
    "notification.list": createAdapter({
        key: "notification.list",
        actions: [".delete"],
    }),
    "media.list": createAdapter({
        key: "media.list",
        companions: [
            { field: "play", suffix: ".play", delay: 100 },
            { field: "currentTime", suffix: ".currentTime", delay: 1000 },
        ],
        actions: [".next", ".previous"],
    }),
    "clipboard.list": createAdapter({
        key: "clipboard.list",
        actions: [".copy", ".delete"],
    }),
    "brightness.displays": createAdapter({
        key: "brightness.displays",
        companions: [{ field: "brightness", suffix: ".brightness", delay: 100 }],
    }),
    "power.devices": createAdapter({
        key: "power.devices",
        fullEntry: true,
    }),
    // 远程图标启动：本地应用列表同步给对端，`.launch` 动作路由回属主设备启动
    "app.list": createAdapter({
        key: "app.list",
        actions: [".launch"],
    }),
    // 托盘：图标、标题和菜单同步给对端，激活/菜单点击路由回属主设备
    "tray.list": createAdapter({
        key: "tray.list",
        companions: [{ field: "menu", suffix: ".menu", delay: 100 }],
        actions: [".active", ".menuClick"],
        toWire(value) {
            const data = valueObject(value);
            const wire: Record<string, unknown> = { ...data };
            if ("menu" in data) wire.menu = wireTrayMenu(data.menu);
            // 本机 blob/路径之类对端无法加载，清掉让对端显示兜底图标
            if (typeof wire.icon === "string" && wire.icon && !isPortableImageSource(wire.icon)) {
                wire.icon = "";
            }
            return wire;
        },
    }),
};

export interface InterconnectActions {
    notificationDelete(uid: string): void | Promise<void>;
    media(uid: string, action: "play" | "next" | "previous" | "currentTime", value?: unknown): void;
    brightness(uid: string, value: number): void;

    clipboardRead(uid: string, mime: string): Uint8Array | undefined;
    clipboardApply(
        mimes: string[],
        bytes: Map<string, Uint8Array>,
        origin: string,
        /** 源端在拉取响应里给出的虚拟路径；消费端据此换成自己的挂载路径 */
        paths?: string[],
    ): Promise<string | undefined> | string | undefined;
    /** 把本机剪贴板文本里的路径换成所有对端都能解析的虚拟路径 */
    shareClipboardText?(text: string): string;
    /** 把本机剪贴板某个 mime 的字节换成虚拟路径表示 */
    shareClipboardMime?(mime: string, data: Uint8Array): { data: Uint8Array; paths: string[] } | undefined;
    clipboardCopy(uid: string): void;
    clipboardRemove(uid: string): void;
    clipboardOrigin(uid: string): string | undefined;

    /** 远端点图标启动本机应用（uid = desktopFile）；`actionId` 是 `.desktop` 的快捷动作 */
    appLaunch(uid: string, actionId?: string): void | Promise<void>;
    /** 本机应用图标的可传输形式（data URL）；解析不到返回 undefined */
    appIcon(uid: string, size: number): Promise<string | undefined>;

    /** 远端点托盘项：激活本机托盘项 */
    trayActivate(uid: string): void | Promise<void>;
    /** 远端点托盘菜单项：在本机托盘菜单里点击对应 id */
    trayMenuClick(uid: string, menuId: number): void | Promise<void>;
}

type WireOp =
    | { op: "add"; list: SharedListKey; id: string; value: unknown; order?: number; ts: number }
    | { op: "remove"; list: SharedListKey; id: string; ts: number }
    | { op: "update"; list: SharedListKey; id: string; value: unknown; ts: number }
    | { op: "action"; list: SharedListKey; id: string; action: string; value?: unknown; ts: number };

type RemoteMeta = { order?: number; seq: number };

function isSharedList(value: unknown): value is SharedListKey {
    return typeof value === "string" && SHARED_LIST_SET.has(value as SharedListKey);
}

const SHARED_LIST_SET = new Set<string>(SHARED_LISTS);

function valueObject(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

function sameList(a: readonly string[] | undefined, b: readonly string[]): boolean {
    if (!a || a.length !== b.length) return false;
    return a.every((value, index) => value === b[index]);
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

/**
 * 桥的读写都经过 hub：
 * - 读 raw（本地观测）；
 * - 写 user（UI 统一展示）；
 * - 动作回调仍按 key 注册在 user 上。
 */
export class InterconnectBridge {
    readonly app: AppClient;
    private readonly myId: string;
    private readonly scope: ReturnType<Hub["scope"]>;
    private readonly localEntries = new Map<SharedListKey, string[]>();
    private readonly local = new Map<SharedListKey, Set<string>>();
    private readonly remote = new Map<SharedListKey, Map<string, RemoteMeta>>();
    private readonly announced = new Map<SharedListKey, Set<string>>();
    private readonly updateTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly remoteClipboardLocal = new Map<string, string>();
    /** 远端应用图标缓存：`设备|uid|尺寸` → data URL；空串表示对端也没有 */
    private readonly appIconCache = new Map<string, string>();
    private readonly appIconPending = new Map<string, Promise<string | undefined>>();
    private readonly materializing = new Map<string, Promise<void>>();
    private readonly synced = new Set<string>();
    private readonly syncing = new Set<string>();
    private readonly cleanups: Array<() => void> = [];
    private remoteSeq = 0;
    private disposed = false;

    constructor(
        private readonly op: {
            connect: Connect;
            hub: Hub;
            user: Registry<RegistrySchema>;
            actions: InterconnectActions;
        },
    ) {
        this.myId = op.connect.getId();
        this.app = createAppClient(op.connect);
        this.scope = op.hub.scope("interconnect", {
            reads: [SHARED_KEY],
            writes: [USER_WRITE],
        });

        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            this.localEntries.set(adapter.key, []);
            this.local.set(adapter.key, new Set());
            this.remote.set(adapter.key, new Map());
            this.announced.set(adapter.key, new Set());
            this.seedLocal(adapter);
        }

        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            this.cleanups.push(
                this.scope.on(`raw.${adapter.key}`, (value) => {
                    this.onLocalList(adapter, value);
                }),
            );
            this.cleanups.push(
                this.scope.on(`raw.${adapter.key}.*`, (value, event) => {
                    this.onLocalKey(adapter, event.key, value);
                }),
            );
        }

        this.cleanups.push(
            this.app.on<WireOp>("reg", "collection", (event) => {
                if (!event.data) return;
                void this.onWire(event.data).catch((error: unknown) => {
                    console.warn("[interconnect] apply failed", error);
                });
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
     * 向属主设备要应用图标（data URL）；本地缓存命中不发请求。
     * 对端没有该图标（或太老不响应）时返回 undefined，调用方退回本地解析/兜底。
     */
    fetchAppIcon(deviceId: string, uid: string, size = 48): Promise<string | undefined> {
        const cacheKey = `${deviceId}|${uid}|${size}`;
        const cached = this.appIconCache.get(cacheKey);
        if (cached !== undefined) return Promise.resolve(cached || undefined);
        const pending = this.appIconPending.get(cacheKey);
        if (pending) return pending;
        const task = (async () => {
            try {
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

    dispose(): void {
        if (this.disposed) return;
        this.clearRemote();
        this.disposed = true;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const timer of this.updateTimers.values()) clearTimeout(timer);
        this.updateTimers.clear();
        this.scope.dispose();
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

    // ========== 本地 raw → user ==========

    private seedLocal(adapter: CollectionAdapter): void {
        const entries = this.peekRawList(adapter.key);
        this.localEntries.set(adapter.key, [...entries]);
        const uids = new Set(entries.map((entry) => adapter.uidOf(entry)));
        this.local.set(adapter.key, uids);
        this.announced.set(adapter.key, new Set(uids));
        for (const uid of uids) {
            this.mirrorLocalItem(adapter, uid);
            this.mirrorLocalCompanions(adapter, uid);
        }
        this.refreshUserList(adapter);
    }

    private onLocalKey(adapter: CollectionAdapter, key: string, value: unknown): void {
        if (this.disposed) return;
        const companion = adapter.matchCompanion(key);
        if (companion) {
            this.onLocalCompanion(adapter, companion, value);
            return;
        }
        const uid = adapter.matchItem(key);
        if (uid !== undefined) this.onLocalItem(adapter, uid, value);
    }

    private onLocalList(adapter: CollectionAdapter, value: unknown): void {
        if (this.disposed) return;
        const entries = Array.isArray(value) ? (value as string[]) : [];
        const next = new Set(entries.map((entry) => adapter.uidOf(entry)));
        const prev = this.local.get(adapter.key) ?? new Set<string>();
        const announced = this.announced.get(adapter.key) ?? new Set<string>();

        this.localEntries.set(adapter.key, [...entries]);
        this.local.set(adapter.key, next);

        for (const uid of next) {
            if (prev.has(uid)) continue;
            this.mirrorLocalItem(adapter, uid);
            this.mirrorLocalCompanions(adapter, uid);
            const item = this.peekRaw(adapter.itemKey(uid));
            if (item === undefined) continue;
            announced.add(uid);
            this.broadcastAdd(adapter, uid, this.collectItem(adapter, uid, item));
        }

        for (const uid of prev) {
            if (next.has(uid)) continue;
            announced.delete(uid);
            this.deleteUser(adapter.itemKey(uid));
            this.deleteUserCompanions(adapter, uid);
            this.broadcastRemove(adapter, uid);
        }

        this.refreshUserList(adapter);
    }

    private onLocalItem(adapter: CollectionAdapter, uid: string, value: unknown): void {
        if (this.disposed) return;
        const local = this.local.get(adapter.key) ?? new Set<string>();
        const announced = this.announced.get(adapter.key) ?? new Set<string>();

        if (value === undefined) {
            this.deleteUser(adapter.itemKey(uid));
            this.deleteUserCompanions(adapter, uid);
            if (!local.has(uid)) return;
            this.removeLocalUid(adapter, uid);
            announced.delete(uid);
            this.broadcastRemove(adapter, uid);
            return;
        }

        this.setUserItem(adapter, uid, value);
        this.mirrorLocalCompanions(adapter, uid);
        if (!local.has(uid)) return;
        if (!announced.has(uid)) {
            announced.add(uid);
            this.broadcastAdd(adapter, uid, this.collectItem(adapter, uid, value));
            return;
        }
        this.scheduleUpdate(adapter, uid, 50, "meta");
    }

    private onLocalCompanion(
        adapter: CollectionAdapter,
        companion: { uid: string; field: string; delay: number },
        value: unknown,
    ): void {
        if (this.disposed) return;
        const key = `${adapter.key}.${companion.uid}${this.companionSuffix(adapter, companion.field)}`;
        if (value === undefined) this.deleteUser(key);
        else this.setUser(key, value);

        const local = this.local.get(adapter.key) ?? new Set<string>();
        const announced = this.announced.get(adapter.key) ?? new Set<string>();
        if (!local.has(companion.uid) || !announced.has(companion.uid)) return;
        this.scheduleUpdate(adapter, companion.uid, companion.delay, companion.field);
    }

    private mirrorLocalItem(adapter: CollectionAdapter, uid: string): void {
        const value = this.peekRaw(adapter.itemKey(uid));
        if (value !== undefined) this.setUserItem(adapter, uid, value);
    }

    private mirrorLocalCompanions(adapter: CollectionAdapter, uid: string): void {
        for (const companion of adapter.companions) {
            const key = `${adapter.key}.${uid}${companion.suffix}`;
            const value = this.peekRaw(key);
            if (value === undefined) {
                this.deleteUser(key);
                continue;
            }
            this.setUser(key, value);
        }
    }

    private removeLocalUid(adapter: CollectionAdapter, uid: string): void {
        const local = this.local.get(adapter.key);
        local?.delete(uid);
        const entries = this.localEntries.get(adapter.key);
        if (entries) {
            this.localEntries.set(
                adapter.key,
                entries.filter((entry) => adapter.uidOf(entry) !== uid),
            );
        }
        this.refreshUserList(adapter);
    }

    // ========== user 合并与写入 ==========

    private refreshUserList(adapter: CollectionAdapter): void {
        const entries = [...(this.localEntries.get(adapter.key) ?? [])];
        const remote = this.remote.get(adapter.key);
        if (remote) {
            const sorted = [...remote.entries()].sort((a, b) => {
                const orderA = a[1].order ?? Number.NEGATIVE_INFINITY;
                const orderB = b[1].order ?? Number.NEGATIVE_INFINITY;
                if (orderA !== orderB) return orderA - orderB;
                return a[1].seq - b[1].seq;
            });
            for (const [id] of sorted) entries.push(remoteListEntry(adapter.key, id));
        }
        if (sameList(this.op.user.peek(adapter.key), entries)) return;
        this.setUser(adapter.key, entries);
    }

    private setUser(key: string, value: unknown): void {
        this.scope.set(`user.${key}`, value);
    }

    private deleteUser(key: string): void {
        if (!this.op.user.has(key)) return;
        this.scope.delete(`user.${key}`);
    }

    private setUserItem(adapter: CollectionAdapter, uid: string, value: unknown): void {
        const key = adapter.itemKey(uid);
        if (sameValue(this.op.user.peek(key as keyof RegistrySchema & string), value)) return;
        this.setUser(key, value);
    }

    private deleteUserCompanions(adapter: CollectionAdapter, uid: string): void {
        for (const companion of adapter.companions) {
            this.deleteUser(`${adapter.key}.${uid}${companion.suffix}`);
        }
    }

    private companionSuffix(adapter: CollectionAdapter, field: string): string {
        return adapter.companions.find((item) => item.field === field)?.suffix ?? `.${field}`;
    }

    // ========== 远端 → user ==========

    private async syncTo(targetId: string): Promise<void> {
        if (this.disposed || this.synced.has(targetId) || this.syncing.has(targetId)) return;
        this.syncing.add(targetId);
        try {
            await this.app.ensurePeer(targetId);
            if (!this.app.supports(targetId, "reg")) return;
            for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
                const uids = this.peekRawList(adapter.key).map((entry) => adapter.uidOf(entry));
                const snapshot =
                    adapter.key === "clipboard.list"
                        ? uids
                              .filter((uid) => !isRemoteId(uid) && !this.isSuppressedLocal(adapter.key, uid))
                              .slice(0, 1)
                        : uids;
                for (const uid of snapshot) {
                    if (isRemoteId(uid) || this.isSuppressedLocal(adapter.key, uid)) continue;
                    const value = this.collectItem(adapter, uid);
                    if (value === undefined) continue;
                    await this.app.send(targetId, "reg", "collection", {
                        op: "add",
                        list: adapter.key,
                        id: makeRemoteId(this.myId, uid),
                        value,
                        order: adapter.order(value),
                        ts: Date.now(),
                    } satisfies WireOp);
                }
            }
            if (this.op.connect.isConnected(targetId)) this.synced.add(targetId);
        } catch (error) {
            console.warn("[interconnect] sync failed", targetId, error);
        } finally {
            this.syncing.delete(targetId);
        }
    }

    private async onWire(wire: WireOp): Promise<void> {
        if (this.disposed || !isSharedList(wire.list)) return;
        const adapter = ADAPTERS[wire.list];
        const parsed = parseRemoteId(wire.id);
        if (!parsed) return;

        if (wire.op === "add") {
            if (parsed.deviceId === this.myId) return;
            this.applyRemoteAdd(adapter, wire.id, wire.value);
            if (adapter.key === "clipboard.list") void this.materializeRemoteClipboard(wire.id);
            return;
        }
        if (wire.op === "update") {
            if (parsed.deviceId === this.myId) return;
            this.applyRemoteUpdate(adapter, wire.id, wire.value);
            return;
        }
        if (wire.op === "remove") {
            if (parsed.deviceId === this.myId) {
                await this.applyLocalRemove(adapter.key, parsed.uid);
            } else {
                this.applyRemoteRemove(adapter, wire.id);
            }
            return;
        }
        if (wire.op === "action") {
            if (parsed.deviceId !== this.myId) return;
            await this.applyLocalAction(adapter.key, parsed.uid, wire.action, wire.value);
        }
    }

    private applyRemoteAdd(adapter: CollectionAdapter, id: string, value: unknown): void {
        // 先注册动作，再写 item/list：UI 在 list 更新时就会取绑定
        this.registerActions(adapter, id);
        this.setUserItem(adapter, id, value);
        this.setRemoteCompanions(adapter, id, value);
        const remote = this.remote.get(adapter.key);
        if (remote) {
            const previous = remote.get(id);
            remote.set(id, {
                order: adapter.order(value) ?? previous?.order,
                seq: previous?.seq ?? ++this.remoteSeq,
            });
        }
        this.refreshUserList(adapter);
    }

    private applyRemoteUpdate(adapter: CollectionAdapter, id: string, value: unknown): void {
        if (!this.op.user.has(adapter.itemKey(id))) {
            this.applyRemoteAdd(adapter, id, value);
            return;
        }
        this.registerActions(adapter, id);
        this.setUserItem(adapter, id, value);
        this.setRemoteCompanions(adapter, id, value);
        const meta = this.remote.get(adapter.key)?.get(id);
        if (meta) {
            meta.order = adapter.order(value) ?? meta.order;
        }
        this.refreshUserList(adapter);
    }

    private applyRemoteRemove(adapter: CollectionAdapter, id: string): void {
        this.removeRemoteEntry(adapter, id);
        this.refreshUserList(adapter);
    }

    /** 删除一个远端条目的 user 镜像和伴随键，不刷新列表 */
    private removeRemoteEntry(adapter: CollectionAdapter, id: string): void {
        if (adapter.key === "clipboard.list") {
            const localId = this.remoteClipboardLocal.get(id);
            if (localId) {
                this.remoteClipboardLocal.delete(id);
                this.op.actions.clipboardRemove(localId);
            }
        }
        this.remote.get(adapter.key)?.delete(id);
        this.deleteUser(adapter.itemKey(id));
        this.deleteUserCompanions(adapter, id);
    }

    /** 断开一台设备后清掉它留在 user 里的所有远端条目（电源、媒体、通知等） */
    private clearRemoteDevice(deviceId: string): void {
        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            const remote = this.remote.get(adapter.key);
            if (!remote) continue;
            let changed = false;
            for (const id of [...remote.keys()]) {
                if (parseRemoteId(id)?.deviceId !== deviceId) continue;
                this.removeRemoteEntry(adapter, id);
                changed = true;
            }
            if (changed) this.refreshUserList(adapter);
        }
    }

    /** 关闭互联或销毁桥时清掉所有远端条目 */
    private clearRemote(): void {
        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            const remote = this.remote.get(adapter.key);
            if (!remote || remote.size === 0) continue;
            for (const id of [...remote.keys()]) this.removeRemoteEntry(adapter, id);
            this.refreshUserList(adapter);
        }
    }

    private async applyLocalRemove(list: SharedListKey, uid: string): Promise<void> {
        if (list === "notification.list") {
            await this.op.actions.notificationDelete(uid);
            return;
        }
        if (list === "clipboard.list") {
            this.op.actions.clipboardRemove(uid);
        }
        // media / brightness / power 不接受远端删除本机条目
    }

    private async applyLocalAction(list: SharedListKey, uid: string, action: string, value: unknown): Promise<void> {
        if (list === "notification.list") {
            if (action === "delete") await this.op.actions.notificationDelete(uid);
            return;
        }
        if (list === "clipboard.list") {
            if (action === "delete") this.op.actions.clipboardRemove(uid);
            return;
        }
        if (list === "app.list") {
            // 远端点图标：本机照常启动（本机也播自己的启动动画）；字符串值是快捷动作 id
            if (action === "launch") {
                await this.op.actions.appLaunch(uid, typeof value === "string" ? value : undefined);
            }
            return;
        }
        if (list === "media.list") {
            if (action === "play" || action === "next" || action === "previous" || action === "currentTime") {
                this.op.actions.media(uid, action, value);
            }
            return;
        }
        if (list === "brightness.displays" && action === "brightness") {
            const brightness = Number(value);
            if (Number.isFinite(brightness)) this.op.actions.brightness(uid, brightness);
        }
        if (list === "tray.list") {
            if (action === "active") {
                await this.op.actions.trayActivate(uid);
            } else if (action === "menuClick") {
                const menuId = Number(value);
                if (Number.isFinite(menuId)) await this.op.actions.trayMenuClick(uid, menuId);
            }
        }
    }

    private setRemoteCompanions(adapter: CollectionAdapter, id: string, value: unknown): void {
        const data = valueObject(value);
        for (const companion of adapter.companions) {
            if (!(companion.field in data)) continue;
            this.setUser(`${adapter.key}.${id}${companion.suffix}`, data[companion.field]);
        }
    }

    private registerActions(adapter: CollectionAdapter, id: string): void {
        const send = (action: string, value?: unknown) => {
            const parsed = parseRemoteId(id);
            if (!parsed) return Promise.resolve();
            return this.app
                .send(parsed.deviceId, "reg", "collection", {
                    op: "action",
                    list: adapter.key,
                    id,
                    action,
                    value,
                    ts: Date.now(),
                } satisfies WireOp)
                .catch((error: unknown) => console.warn("[interconnect] action failed", error));
        };

        if (adapter.key === "notification.list") {
            this.op.user.setSetCallback(`notification.list.${id}.delete` as "notification.list[].delete", () =>
                send("delete"),
            );
            return;
        }
        if (adapter.key === "clipboard.list") {
            this.op.user.setSetCallback(`clipboard.list.${id}.copy` as "clipboard.list[].copy", async () => {
                await this.copyRemoteClipboard(id);
            });
            this.op.user.setSetCallback(`clipboard.list.${id}.delete` as "clipboard.list[].delete", () =>
                send("delete"),
            );
            return;
        }
        if (adapter.key === "app.list") {
            // true 启动应用；字符串是快捷动作 id，一起路由回属主设备
            this.op.user.setSetCallback(`app.list.${id}.launch` as "app.list[].launch", (value) =>
                send("launch", value),
            );
            return;
        }
        if (adapter.key === "media.list") {
            this.op.user.setSetCallback(`media.list.${id}.play` as "media.list[].play", (_value) =>
                send("play", _value),
            );
            this.op.user.setSetCallback(`media.list.${id}.next` as "media.list[].next", () => send("next"));
            this.op.user.setSetCallback(`media.list.${id}.previous` as "media.list[].previous", () => send("previous"));
            this.op.user.setSetCallback(`media.list.${id}.currentTime` as "media.list[].currentTime", (value) =>
                send("currentTime", value),
            );
            return;
        }
        if (adapter.key === "brightness.displays") {
            this.op.user.setSetCallback(
                `brightness.displays.${id}.brightness` as "brightness.displays[].brightness",
                (value) => send("brightness", value),
            );
            return;
        }
        if (adapter.key === "tray.list") {
            this.op.user.setSetCallback(`tray.list.${id}.active` as "tray.list[].active", () => send("active"));
            this.op.user.setSetCallback(`tray.list.${id}.menuClick` as "tray.list[].menuClick", (value) =>
                send("menuClick", value),
            );
        }
    }

    private async copyRemoteClipboard(id: string): Promise<void> {
        const localId = this.remoteClipboardLocal.get(id);
        if (localId) {
            this.op.actions.clipboardCopy(localId);
            return;
        }
        await this.materializeRemoteClipboard(id);
        const created = this.remoteClipboardLocal.get(id);
        if (created) this.op.actions.clipboardCopy(created);
    }

    private materializeRemoteClipboard(id: string): Promise<void> {
        if (this.remoteClipboardLocal.has(id)) return Promise.resolve();
        const existing = this.materializing.get(id);
        if (existing) return existing;
        const task = (async () => {
            const parsed = parseRemoteId(id);
            if (!parsed) return;
            const value = valueObject(this.op.user.peek(`clipboard.list.${id}` as "clipboard.list[]"));
            const mimes = Array.isArray(value.mimes) ? value.mimes.filter((mime) => typeof mime === "string") : [];
            if (mimes.length === 0) return;
            try {
                const pulled = await this.pullClipboard(parsed.deviceId, parsed.uid, mimes as string[]);
                const localId = await this.op.actions.clipboardApply(
                    [...pulled.bytes.keys()],
                    pulled.bytes,
                    parsed.deviceId,
                    pulled.paths,
                );
                if (localId) this.remoteClipboardLocal.set(id, localId);
            } catch (error) {
                console.warn("[interconnect] materialize clipboard failed", error);
            }
        })().finally(() => {
            this.materializing.delete(id);
        });
        this.materializing.set(id, task);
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

    private isSuppressedLocal(list: SharedListKey, uid: string): boolean {
        return list === "clipboard.list" && !!this.op.actions.clipboardOrigin(uid);
    }

    // ========== 广播 ==========

    private collectItem(adapter: CollectionAdapter, uid: string, base?: unknown): unknown {
        const value = base ?? this.peekRaw(adapter.itemKey(uid));
        if (value === undefined) return undefined;
        const data = { ...valueObject(value) };
        for (const companion of adapter.companions) {
            const field = this.peekRaw(`${adapter.key}.${uid}${companion.suffix}`);
            if (field !== undefined) data[companion.field] = field;
        }
        if (adapter.key === "clipboard.list" && typeof data.text === "string") {
            data.text = this.op.actions.shareClipboardText?.(data.text) ?? data.text;
        }
        return adapter.toWire ? adapter.toWire(data) : data;
    }

    private broadcastAdd(adapter: CollectionAdapter, uid: string, value: unknown): void {
        if (value === undefined || this.isSuppressedLocal(adapter.key, uid)) return;
        this.broadcast({
            op: "add",
            list: adapter.key,
            id: makeRemoteId(this.myId, uid),
            value,
            order: adapter.order(value),
            ts: Date.now(),
        });
    }

    private broadcastUpdate(adapter: CollectionAdapter, uid: string): void {
        if (this.isSuppressedLocal(adapter.key, uid)) return;
        const value = this.collectItem(adapter, uid);
        if (value === undefined) return;
        this.broadcast({
            op: "update",
            list: adapter.key,
            id: makeRemoteId(this.myId, uid),
            value,
            ts: Date.now(),
        });
    }

    private broadcastRemove(adapter: CollectionAdapter, uidOrId: string): void {
        const id = isRemoteId(uidOrId) ? uidOrId : makeRemoteId(this.myId, uidOrId);
        this.broadcast({ op: "remove", list: adapter.key, id, ts: Date.now() });
    }

    private broadcast(wire: WireOp): void {
        if (this.disposed) return;
        void this.app
            .send(AnyTarget, "reg", "collection", wire)
            .catch((error: unknown) => console.warn("[interconnect] broadcast failed", error));
    }

    private scheduleUpdate(adapter: CollectionAdapter, uid: string, delay: number, field: string): void {
        const key = `${adapter.key}:${uid}:${field}`;
        if (this.updateTimers.has(key)) return;
        const timer = setTimeout(() => {
            this.updateTimers.delete(key);
            if (this.disposed) return;
            this.broadcastUpdate(adapter, uid);
        }, delay);
        this.updateTimers.set(key, timer);
    }

    // ========== 读写辅助 ==========

    private peekRawList(list: SharedListKey): string[] {
        const value = this.peekRaw(list);
        return Array.isArray(value) ? (value as string[]) : [];
    }

    private peekRaw(key: string): unknown {
        return this.op.hub.raw.get(key);
    }
}

export function createInterconnectBridge(op: {
    connect: Connect;
    hub: Hub;
    user: Registry<RegistrySchema>;
    actions: InterconnectActions;
}): InterconnectBridge {
    return new InterconnectBridge(op);
}
