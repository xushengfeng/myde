/**
 * 互联桥：把 registry 的变化 diff 成 add/remove/update，再通过 connect 应用层发送。
 *
 * 这一版先做 diff，不引入 registry collection API：
 * - 本地 list 仍是派生视图，local publisher 用 mergeRemoteIds 保留远端 id；
 * - 远端条目 id 形如 `remote:<deviceId>/<uid>`；
 * - 字节类数据（剪贴板）仍走 stream，不进 registry。
 */

import { type AppClient, createAppClient, type StreamRequest } from "../../../src/connect/app";
import { AnyTarget, type Connect } from "../../../src/connect/connect";
import type { Registry } from "./registry";
import type { RegistrySchema } from "./registry_schema";

export type SharedListKey =
    | "notification.list"
    | "media.list"
    | "clipboard.list"
    | "brightness.displays"
    | "power.devices";

export const SHARED_LISTS: SharedListKey[] = [
    "notification.list",
    "media.list",
    "clipboard.list",
    "brightness.displays",
    "power.devices",
];

const REMOTE_PREFIX = "remote:";
const CLIPBOARD_CHUNK = 256 * 1024;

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

/** 本地 publisher 用：保留当前 list 里的远端 id，避免把远端条目冲掉。 */
export function mergeRemoteIds<T extends string>(
    current: readonly T[] | undefined,
    localIds: readonly T[],
    list?: SharedListKey,
): T[] {
    const remote = (current ?? []).filter((id) => (list ? isRemoteListEntry(list, id) : isRemoteId(id)));
    const localSet = new Set(localIds);
    return [...localIds, ...remote.filter((id) => !localSet.has(id))];
}

/** power.devices 的 list 项是完整 item key，其它 list 是裸 uid。 */
export function isRemoteListEntry(list: SharedListKey, entry: string): boolean {
    if (isRemoteId(entry)) return true;
    if (list === "power.devices") {
        const prefix = `${list}.`;
        return entry.startsWith(prefix) && isRemoteId(entry.slice(prefix.length));
    }
    return false;
}

export function remoteListEntry(list: SharedListKey, id: string): string {
    return list === "power.devices" ? `${list}.${id}` : id;
}

export interface InterconnectActions {
    notificationDelete(uid: string): void | Promise<void>;
    media(uid: string, action: "play" | "next" | "previous" | "currentTime", value?: unknown): void;
    brightness(uid: string, value: number): void;

    clipboardRead(uid: string, mime: string): Uint8Array | undefined;
    clipboardApply(
        mimes: string[],
        bytes: Map<string, Uint8Array>,
        origin: string,
    ): Promise<string | undefined> | string | undefined;
    clipboardCopy(uid: string): void;
    clipboardRemove(uid: string): void;
    clipboardOrigin(uid: string): string | undefined;
}

type WireOp =
    | { op: "add"; list: SharedListKey; id: string; value: unknown; order?: number; ts: number }
    | { op: "remove"; list: SharedListKey; id: string; ts: number }
    | { op: "update"; list: SharedListKey; id: string; value: unknown; ts: number }
    | { op: "action"; list: SharedListKey; id: string; action: string; value?: unknown; ts: number };

type CompanionKey = { list: SharedListKey; uid: string; delay: number; field: string };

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

export class InterconnectBridge {
    private readonly app: AppClient;
    private readonly myId: string;
    private readonly shadow = new Map<SharedListKey, Set<string>>();
    private readonly pendingItems = new Map<string, unknown>();
    private readonly pendingAdds = new Map<string, SharedListKey>();
    private readonly updateTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private readonly remoteClipboardLocal = new Map<string, string>();
    private readonly materializing = new Map<string, Promise<void>>();
    private readonly synced = new Set<string>();
    private readonly syncing = new Set<string>();
    private readonly cleanups: Array<() => void> = [];
    private applying = 0;
    private disposed = false;

    constructor(
        private readonly op: {
            connect: Connect;
            raw: Registry<RegistrySchema>;
            user: Registry<RegistrySchema>;
            actions: InterconnectActions;
        },
    ) {
        this.myId = op.connect.getId();
        this.app = createAppClient(op.connect);
        for (const list of SHARED_LISTS) {
            const current = this.peekList(list);
            this.shadow.set(list, new Set(current.map((entry) => this.listUid(list, entry))));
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
        this.cleanups.push(
            op.raw.onAny((key, value) => {
                this.onRaw(key, value);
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
            }),
        );

        for (const targetId of this.targets()) void this.syncTo(targetId);
    }

    /** 本地 publisher 用：保留远端 id。 */
    merge(key: SharedListKey, localIds: string[]): string[] {
        return mergeRemoteIds(this.peekList(key), localIds, key);
    }

    /** list 项统一成 uid；power.devices 的项本身是完整 item key。 */
    private listUid(list: SharedListKey, entry: string): string {
        const prefix = `${list}.`;
        return list === "power.devices" && entry.startsWith(prefix) ? entry.slice(prefix.length) : entry;
    }

    private listEntry(list: SharedListKey, uid: string): string {
        return remoteListEntry(list, uid);
    }

    /** 发送一条临时文本消息；不写 registry，也不持久化。 */
    async sendMessage(targetId: string, text: string): Promise<void> {
        await this.app.msg.send(targetId, text);
    }

    /** 收到来自任意互联设备的临时文本消息。 */
    onMessage(handler: (message: { from: string; text: string; time: number }) => void): () => void {
        return this.app.msg.onText(handler);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const timer of this.updateTimers.values()) clearTimeout(timer);
        this.updateTimers.clear();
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

    private async syncTo(targetId: string): Promise<void> {
        if (this.disposed || this.synced.has(targetId) || this.syncing.has(targetId)) return;
        this.syncing.add(targetId);
        try {
            await this.app.ensurePeer(targetId);
            if (!this.app.supports(targetId, "reg")) return;
            for (const list of SHARED_LISTS) {
                const ids = this.peekList(list).map((entry) => this.listUid(list, entry));
                const snapshotIds =
                    list === "clipboard.list"
                        ? ids.filter((uid) => !isRemoteId(uid) && !this.isSuppressedLocal(list, uid)).slice(0, 1)
                        : ids;
                for (const uid of snapshotIds) {
                    if (isRemoteId(uid) || this.isSuppressedLocal(list, uid)) continue;
                    const value = this.collectItem(list, uid);
                    if (value === undefined) continue;
                    await this.app.send(targetId, "reg", "collection", {
                        op: "add",
                        list,
                        id: makeRemoteId(this.myId, uid),
                        value,
                        order: this.orderOf(value),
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

    private onRaw(key: string, value: unknown): void {
        if (this.disposed || this.applying > 0) return;
        if (isSharedList(key)) {
            this.onListChange(key, value);
            return;
        }
        const item = this.matchItemKey(key);
        if (item) {
            this.onItemChange(item.list, item.uid, value);
            return;
        }
        const companion = this.matchCompanionKey(key);
        if (companion) this.scheduleUpdate(companion.list, companion.uid, companion.delay, companion.field);
    }

    private onListChange(list: SharedListKey, value: unknown): void {
        const next = new Set(
            (Array.isArray(value) ? (value as string[]) : []).map((entry) => this.listUid(list, entry)),
        );
        const prev = this.shadow.get(list) ?? new Set<string>();
        this.shadow.set(list, next);

        for (const uid of next) {
            if (prev.has(uid) || isRemoteId(uid)) continue;
            const itemKey = `${list}.${uid}`;
            if (this.isSuppressedLocal(list, uid)) {
                this.pendingItems.delete(itemKey);
                continue;
            }
            if (this.pendingItems.has(itemKey) || this.op.raw.has(itemKey)) {
                const item = this.pendingItems.get(itemKey) ?? this.peekRaw(itemKey);
                this.pendingItems.delete(itemKey);
                this.broadcastAdd(list, uid, this.collectItem(list, uid, item));
            } else {
                this.pendingAdds.set(itemKey, list);
            }
        }

        for (const uid of prev) {
            if (next.has(uid)) continue;
            this.pendingAdds.delete(`${list}.${uid}`);
            this.pendingItems.delete(`${list}.${uid}`);
            if (list === "clipboard.list") {
                for (const [remoteId, localId] of this.remoteClipboardLocal) {
                    if (localId === uid) this.remoteClipboardLocal.delete(remoteId);
                }
            }
            this.apply(() => {
                this.deleteRaw(`${list}.${uid}`);
                this.deleteCompanions(list, uid);
            });
            this.broadcastRemove(list, uid);
        }
    }

    private onItemChange(list: SharedListKey, uid: string, value: unknown): void {
        if (isRemoteId(uid)) return;
        const itemKey = `${list}.${uid}`;
        if (value === undefined) {
            this.pendingAdds.delete(itemKey);
            this.pendingItems.delete(itemKey);
            const shadow = this.shadow.get(list);
            if (shadow?.has(uid)) {
                shadow.delete(uid);
                this.broadcastRemove(list, uid);
            }
            return;
        }
        if (this.pendingAdds.has(itemKey)) {
            this.pendingAdds.delete(itemKey);
            this.broadcastAdd(list, uid, this.collectItem(list, uid, value));
            return;
        }
        if (this.shadow.get(list)?.has(uid)) {
            this.scheduleUpdate(list, uid, 50, "meta");
        } else {
            this.pendingItems.set(itemKey, value);
        }
    }

    private matchItemKey(key: string): { list: SharedListKey; uid: string } | undefined {
        for (const list of SHARED_LISTS) {
            const prefix = `${list}.`;
            if (!key.startsWith(prefix)) continue;
            const uid = key.slice(prefix.length);
            if (!uid) return undefined;
            if (list === "notification.list" && uid.endsWith(".delete")) return undefined;
            if (list === "clipboard.list" && (uid.endsWith(".copy") || uid.endsWith(".delete"))) return undefined;
            if (list === "brightness.displays" && uid.endsWith(".brightness")) return undefined;
            if (
                list === "media.list" &&
                (uid.endsWith(".play") ||
                    uid.endsWith(".next") ||
                    uid.endsWith(".previous") ||
                    uid.endsWith(".currentTime"))
            ) {
                return undefined;
            }
            return { list, uid };
        }
        return undefined;
    }

    private matchCompanionKey(key: string): CompanionKey | undefined {
        const mediaPrefix = "media.list.";
        if (key.startsWith(mediaPrefix)) {
            if (key.endsWith(".play")) {
                const uid = key.slice(mediaPrefix.length, -".play".length);
                if (uid && !isRemoteId(uid)) return { list: "media.list", uid, delay: 100, field: "play" };
            }
            if (key.endsWith(".currentTime")) {
                const uid = key.slice(mediaPrefix.length, -".currentTime".length);
                if (uid && !isRemoteId(uid)) return { list: "media.list", uid, delay: 1000, field: "time" };
            }
        }
        const brightnessPrefix = "brightness.displays.";
        const brightnessSuffix = ".brightness";
        if (key.startsWith(brightnessPrefix) && key.endsWith(brightnessSuffix)) {
            const uid = key.slice(brightnessPrefix.length, -brightnessSuffix.length);
            if (uid && !isRemoteId(uid)) return { list: "brightness.displays", uid, delay: 100, field: "brightness" };
        }
        return undefined;
    }

    private collectItem(list: SharedListKey, uid: string, base?: unknown): unknown {
        const value = base ?? this.peekRaw(`${list}.${uid}`);
        if (value === undefined) return undefined;
        if (list === "media.list") {
            return {
                ...valueObject(value),
                play: this.peekRaw(`media.list.${uid}.play`),
                currentTime: this.peekRaw(`media.list.${uid}.currentTime`),
            };
        }
        if (list === "brightness.displays") {
            return {
                ...valueObject(value),
                brightness: this.peekRaw(`brightness.displays.${uid}.brightness`),
            };
        }
        return value;
    }

    private broadcastAdd(list: SharedListKey, uid: string, value: unknown): void {
        if (value === undefined || this.isSuppressedLocal(list, uid)) return;
        this.broadcast({
            op: "add",
            list,
            id: makeRemoteId(this.myId, uid),
            value,
            order: this.orderOf(value),
            ts: Date.now(),
        });
    }

    private broadcastUpdate(list: SharedListKey, uid: string): void {
        if (this.isSuppressedLocal(list, uid)) return;
        const value = this.collectItem(list, uid);
        if (value === undefined) return;
        this.broadcast({
            op: "update",
            list,
            id: makeRemoteId(this.myId, uid),
            value,
            ts: Date.now(),
        });
    }

    private broadcastRemove(list: SharedListKey, uidOrId: string): void {
        const id = isRemoteId(uidOrId) ? uidOrId : makeRemoteId(this.myId, uidOrId);
        this.broadcast({ op: "remove", list, id, ts: Date.now() });
    }

    private broadcast(wire: WireOp): void {
        if (this.disposed) return;
        void this.app
            .send(AnyTarget, "reg", "collection", wire)
            .catch((error: unknown) => console.warn("[interconnect] broadcast failed", error));
    }

    private scheduleUpdate(list: SharedListKey, uid: string, delay: number, field: string): void {
        const key = `${list}:${uid}:${field}`;
        if (this.updateTimers.has(key)) return;
        const timer = setTimeout(() => {
            this.updateTimers.delete(key);
            if (this.disposed) return;
            this.broadcastUpdate(list, uid);
        }, delay);
        this.updateTimers.set(key, timer);
    }

    private async onWire(wire: WireOp): Promise<void> {
        if (this.disposed || !isSharedList(wire.list)) return;
        const parsed = parseRemoteId(wire.id);
        if (!parsed) return;

        if (wire.op === "add") {
            if (parsed.deviceId === this.myId) return;
            this.applyRemoteAdd(wire.list, wire.id, wire.value);
            if (wire.list === "clipboard.list") void this.materializeRemoteClipboard(wire.id);
            return;
        }
        if (wire.op === "update") {
            if (parsed.deviceId === this.myId) return;
            this.applyRemoteUpdate(wire.list, wire.id, wire.value);
            return;
        }
        if (wire.op === "remove") {
            if (parsed.deviceId === this.myId) {
                await this.applyLocalRemove(wire.list, parsed.uid);
            } else {
                this.applyRemoteRemove(wire.list, wire.id);
            }
            return;
        }
        if (wire.op === "action") {
            if (parsed.deviceId !== this.myId) return;
            await this.applyLocalAction(wire.list, parsed.uid, wire.action, wire.value);
        }
    }

    private applyRemoteAdd(list: SharedListKey, id: string, value: unknown): void {
        // 先注册动作，再写 item/list：UI 在 list 更新时就会取绑定，晚注册会拿到 set: undefined
        this.registerActions(list, id);
        const key = `${list}.${id}`;
        this.apply(() => {
            if (!sameValue(this.peekRaw(key), value)) this.setRaw(key, value);
            this.setCompanions(list, id, value);
            this.ensureMember(list, id);
        });
        this.shadow.get(list)?.add(id);
    }

    private applyRemoteUpdate(list: SharedListKey, id: string, value: unknown): void {
        if (!this.op.raw.has(`${list}.${id}`)) {
            this.applyRemoteAdd(list, id, value);
            return;
        }
        this.registerActions(list, id);
        this.apply(() => {
            if (!sameValue(this.peekRaw(`${list}.${id}`), value)) this.setRaw(`${list}.${id}`, value);
            this.setCompanions(list, id, value);
        });
    }

    private applyRemoteRemove(list: SharedListKey, id: string): void {
        if (list === "clipboard.list") {
            const localId = this.remoteClipboardLocal.get(id);
            if (localId) {
                this.remoteClipboardLocal.delete(id);
                this.op.actions.clipboardRemove(localId);
            }
        }
        this.apply(() => {
            const entry = this.listEntry(list, id);
            const current = this.peekList(list).filter((item) => item !== id && item !== entry);
            this.setRaw(list, current);
            this.deleteRaw(`${list}.${id}`);
            this.deleteCompanions(list, id);
        });
        this.shadow.get(list)?.delete(id);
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
    }

    private ensureMember(list: SharedListKey, id: string): void {
        const entry = this.listEntry(list, id);
        const current = this.peekList(list);
        if (current.includes(entry)) return;
        this.setRaw(list, [...current, entry]);
    }

    private setCompanions(list: SharedListKey, id: string, value: unknown): void {
        if (list === "media.list") {
            const data = valueObject(value);
            if ("play" in data) this.setRaw(`media.list.${id}.play`, data.play);
            if ("currentTime" in data) this.setRaw(`media.list.${id}.currentTime`, data.currentTime);
        }
        if (list === "brightness.displays") {
            const data = valueObject(value);
            if ("brightness" in data) {
                this.setRaw(`brightness.displays.${id}.brightness`, data.brightness);
            }
        }
    }

    private deleteCompanions(list: SharedListKey, id: string): void {
        if (list === "media.list") {
            this.deleteRaw(`media.list.${id}.play`);
            this.deleteRaw(`media.list.${id}.currentTime`);
        }
        if (list === "brightness.displays") {
            this.deleteRaw(`brightness.displays.${id}.brightness`);
        }
    }

    private registerActions(list: SharedListKey, id: string): void {
        const registry = list === "clipboard.list" ? this.op.user : this.op.raw;
        const send = (action: string, value?: unknown) => {
            const parsed = parseRemoteId(id);
            if (!parsed) return Promise.resolve();
            return this.app
                .send(parsed.deviceId, "reg", "collection", {
                    op: "action",
                    list,
                    id,
                    action,
                    value,
                    ts: Date.now(),
                } satisfies WireOp)
                .catch((error: unknown) => console.warn("[interconnect] action failed", error));
        };

        if (list === "notification.list") {
            registry.setSetCallback(`notification.list.${id}.delete` as "notification.list[].delete", () =>
                send("delete"),
            );
            return;
        }
        if (list === "clipboard.list") {
            registry.setSetCallback(`clipboard.list.${id}.copy` as "clipboard.list[].copy", async () => {
                await this.copyRemoteClipboard(id);
            });
            registry.setSetCallback(`clipboard.list.${id}.delete` as "clipboard.list[].delete", () => send("delete"));
            return;
        }
        if (list === "media.list") {
            registry.setSetCallback(`media.list.${id}.play` as "media.list[].play", (_value) => send("play", _value));
            registry.setSetCallback(`media.list.${id}.next` as "media.list[].next", () => send("next"));
            registry.setSetCallback(`media.list.${id}.previous` as "media.list[].previous", () => send("previous"));
            registry.setSetCallback(`media.list.${id}.currentTime` as "media.list[].currentTime", (value) =>
                send("currentTime", value),
            );
            return;
        }
        if (list === "brightness.displays") {
            registry.setSetCallback(
                this.op.raw.buildVarId("brightness.displays[].brightness", [id]) as "brightness.displays[].brightness",
                (value) => send("brightness", value),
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
            const value = valueObject(this.peekRaw(`clipboard.list.${id}`));
            const mimes = Array.isArray(value.mimes) ? value.mimes.filter((mime) => typeof mime === "string") : [];
            if (mimes.length === 0) return;
            try {
                const bytes = await this.pullClipboard(parsed.deviceId, parsed.uid, mimes as string[]);
                const localId = await this.op.actions.clipboardApply([...bytes.keys()], bytes, parsed.deviceId);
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

    private async pullClipboard(deviceId: string, uid: string, mimes: string[]): Promise<Map<string, Uint8Array>> {
        await this.app.ensureProtocol(deviceId, "clipboard");
        const incoming = await this.app.streams.request(deviceId, {
            protocol: "clipboard",
            kind: "clipboard",
            meta: { itemId: uid, mimes },
            window: 2 * 1024 * 1024,
        });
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
        return bytes;
    }

    private async handleClipboardRequest(rq: StreamRequest): Promise<void> {
        const meta = rq.meta as { itemId?: unknown; mimes?: unknown } | undefined;
        if (!meta || typeof meta.itemId !== "string" || !Array.isArray(meta.mimes)) {
            return rq.reject("bad clipboard meta");
        }
        const mimes = meta.mimes.filter((mime): mime is string => typeof mime === "string");
        const available = mimes.filter((mime) => this.op.actions.clipboardRead(meta.itemId as string, mime));
        if (available.length === 0) return rq.reject("clipboard item not found");

        const out = await rq.accept({
            meta: { mimes: available },
            window: 2 * 1024 * 1024,
        });
        for (const mime of available) {
            const bytes = this.op.actions.clipboardRead(meta.itemId as string, mime);
            if (!bytes) continue;
            for (let offset = 0; offset < bytes.byteLength; offset += CLIPBOARD_CHUNK) {
                await out.write(bytes.subarray(offset, offset + CLIPBOARD_CHUNK), { mime });
            }
        }
        await out.end();
    }

    private isSuppressedLocal(list: SharedListKey, uid: string): boolean {
        return list === "clipboard.list" && !!this.op.actions.clipboardOrigin(uid);
    }

    private orderOf(value: unknown): number | undefined {
        const data = valueObject(value);
        const time = data.time;
        return typeof time === "number" ? time : undefined;
    }

    private apply(fn: () => void): void {
        this.applying += 1;
        try {
            fn();
        } finally {
            this.applying -= 1;
        }
    }

    private peekList(list: SharedListKey): string[] {
        const value = this.peekRaw(list);
        return Array.isArray(value) ? (value as string[]) : [];
    }

    private peekRaw(key: string): unknown {
        return this.op.raw.peek(key as keyof RegistrySchema & string);
    }

    private setRaw(key: string, value: unknown): void {
        this.op.raw.setData(key as keyof RegistrySchema & string, value as never);
    }

    private deleteRaw(key: string): void {
        this.op.raw.deleteData(key as keyof RegistrySchema & string);
    }
}

export function createInterconnectBridge(op: {
    connect: Connect;
    raw: Registry<RegistrySchema>;
    user: Registry<RegistrySchema>;
    actions: InterconnectActions;
}): InterconnectBridge {
    return new InterconnectBridge(op);
}
