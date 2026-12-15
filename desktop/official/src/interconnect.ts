/**
 * 互联桥：raw（本地观测）→ hub（diff、广播、远端应用）→ user（UI 统一读取）。
 *
 * 本地 publisher 只写 raw，远端条目只写 user：
 * - raw 里永远没有远端设备条目；
 * - user 的同步列表是「本地列表 + 远端条目」的合并结果；
 * - 每个 collection 的 id 约定集中在 adapter 里，桥不再判断具体列表。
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
import type { Registry } from "./registry";
import type { UserRegistrySchema } from "./registry_schema";
import { makeUserId, parseUserId, sharedCollectionKey, sharedItemKey, userIdOwner } from "./user_registry_keys";

export type SharedListKey =
    | "notification.list"
    | "media.list"
    | "clipboard.list"
    | "brightness.displays"
    | "power.devices"
    | "app.list"
    | "tray.list"
    | "search.priority"
    | "search.alias"
    | "search.provider"
    | "desktop.virtualScreens"
    | "desktop.windows";

export const SHARED_LISTS: SharedListKey[] = [
    "notification.list",
    "media.list",
    "clipboard.list",
    "brightness.displays",
    "power.devices",
    "app.list",
    "tray.list",
    "search.priority",
    "search.alias",
    "search.provider",
    "desktop.virtualScreens",
    "desktop.windows",
];

const CLIPBOARD_CHUNK = 256 * 1024;

const SHARED_KEY =
    /^raw\.(notification\.list|media\.list|clipboard\.list|brightness\.displays|power\.devices|app\.list|tray\.list|search\.priority|search\.alias|search\.provider|desktop\.virtualScreens|desktop\.windows)(\..*)?$/;

export interface CollectionCompanion {
    field: string;
    /** item key 后缀，如 `.play` */
    suffix: string;
    delay: number;
}

export interface CollectionDynamicMatch {
    uid: string;
    /** 相对集合项的动态路径段，例如 ["results", "dev/sid", "icon"] */
    path: string[];
    /** 存在时表示这是动作叶子，不存状态 */
    action?: string;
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
    /** 集合项下的动态子键（状态或动作） */
    matchDynamic?(key: string): CollectionDynamicMatch | undefined;
    /** 某个动态状态路径下需要暴露的动作 key */
    dynamicActionsFor?(path: string[]): Array<{ path: string[]; action: string }>;
    /** 随 item 一起同步的伴随键 */
    companions: CollectionCompanion[];
    /** 排名/时间字段 */
    order(value: unknown): number | undefined;
    /** 发送前剥掉只在本机可用的值（函数等），保证对端拿到纯数据 */
    toWire?(value: unknown, uid: string): unknown;
    /** 值里可能带 IconRef（流式图标），远端写入 user 前需要按需解析成可显示 URL */
    iconRefs?: boolean;
}

function createAdapter(config: {
    key: SharedListKey;
    /** power.devices 的 list 项是完整 item key */
    fullEntry?: boolean;
    companions?: CollectionCompanion[];
    /** 只用于动作、不随 item 同步的后缀 */
    actions?: string[];
    dynamic?: {
        match(key: string): CollectionDynamicMatch | undefined;
        actionsFor?(path: string[]): Array<{ path: string[]; action: string }>;
    };
    order?(value: unknown): number | undefined;
    toWire?(value: unknown, uid: string): unknown;
    iconRefs?: boolean;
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
            if (config.dynamic?.match(key)) return undefined;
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
        matchDynamic: config.dynamic?.match,
        dynamicActionsFor: config.dynamic?.actionsFor,
        order(value) {
            if (config.order) return config.order(value);
            const time = valueObject(value).time;
            return typeof time === "number" ? time : undefined;
        },
        toWire: config.toWire,
        iconRefs: config.iconRefs,
    };
}

/** 小图标内联进 registry；大图标 / 本机文件来源改走 icon 流 */
const INLINE_ICON_MAX_LENGTH = 32 * 1024;

function iconRevision(value: string): string {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return `${value.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}

export function trayIconId(uid: string, icon: string): string {
    return `tray-icon:${encodeURIComponent(uid)}:${iconRevision(icon)}`;
}

export function trayMenuIconId(uid: string, menuId: number, icon: string): string {
    return `tray-menu-icon:${encodeURIComponent(uid)}:${menuId}:${iconRevision(icon)}`;
}

export function notificationAppIconId(uid: string, icon: string): string {
    return `notification-app-icon:${encodeURIComponent(uid)}:${iconRevision(icon)}`;
}

export function notificationImageId(uid: string, image: string): string {
    return `notification-image:${encodeURIComponent(uid)}:${iconRevision(image)}`;
}

export function mediaCoverId(uid: string, cover: string): string {
    return `media-cover:${encodeURIComponent(uid)}:${iconRevision(cover)}`;
}

export function appIconId(uid: string, size: number): string {
    return `app-icon:${encodeURIComponent(uid)}:${Math.max(1, Math.round(size))}`;
}

export type IconTarget =
    | { kind: "tray"; uid: string }
    | { kind: "tray-menu"; uid: string; menuId: number }
    | { kind: "notification"; uid: string; field: "appIcon" | "image" }
    | { kind: "media"; uid: string }
    | { kind: "app"; uid: string; size: number };

export function parseIconTarget(id: string): IconTarget | undefined {
    const parts = id.split(":");
    if (parts.length < 2) return undefined;
    const encodedUid = parts[1];
    if (!encodedUid) return undefined;
    let uid: string;
    try {
        uid = decodeURIComponent(encodedUid);
    } catch {
        return undefined;
    }
    if (parts[0] === "tray-icon") return { kind: "tray", uid };
    if (parts[0] === "tray-menu-icon") {
        const menuId = Number(parts[2]);
        if (!Number.isFinite(menuId)) return undefined;
        return { kind: "tray-menu", uid, menuId };
    }
    if (parts[0] === "notification-app-icon") return { kind: "notification", uid, field: "appIcon" };
    if (parts[0] === "notification-image") return { kind: "notification", uid, field: "image" };
    if (parts[0] === "media-cover") return { kind: "media", uid };
    if (parts[0] === "app-icon") {
        const size = Number(parts[2]);
        if (!Number.isFinite(size)) return undefined;
        return { kind: "app", uid, size };
    }
    return undefined;
}

function shareIcon(icon: unknown, id: string): IconValue | undefined {
    if (typeof icon !== "string" || !icon) return undefined;
    if (/^https?:\/\//i.test(icon)) return icon;
    if (icon.startsWith("data:") && icon.length <= INLINE_ICON_MAX_LENGTH) return icon;
    return { type: "icon", id };
}

/** 托盘菜单只同步数据和图标引用，点击函数留在属主设备 */
function wireTrayMenu(value: unknown, uid: string): unknown {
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
        if (typeof item.icon === "string" && item.icon) {
            const menuId = Number(item.id);
            const icon = Number.isFinite(menuId)
                ? shareIcon(item.icon, trayMenuIconId(uid, menuId, item.icon))
                : item.icon;
            if (icon !== undefined) out.icon = icon;
        }
        if (item.shortcut !== undefined) out.shortcut = item.shortcut;
        if (item.toggleType !== undefined) out.toggleType = item.toggleType;
        if (item.toggleState !== undefined) out.toggleState = item.toggleState;
        if (Array.isArray(item.children)) out.children = wireTrayMenu(item.children, uid);
        return out;
    });
}

export const ADAPTERS: Record<SharedListKey, CollectionAdapter> = {
    "notification.list": createAdapter({
        key: "notification.list",
        actions: [".delete"],
        iconRefs: true,
        toWire(value, uid) {
            const data = valueObject(value);
            const wire: Record<string, unknown> = { ...data };
            const appIcon = shareIcon(
                data.appIcon,
                typeof data.appIcon === "string" ? notificationAppIconId(uid, data.appIcon) : "",
            );
            if (typeof data.appIcon === "string") wire.appIcon = appIcon ?? "";
            if (typeof data.image === "string" && data.image) {
                wire.image = shareIcon(data.image, notificationImageId(uid, data.image)) ?? "";
            }
            return wire;
        },
    }),
    "media.list": createAdapter({
        key: "media.list",
        companions: [
            { field: "play", suffix: ".play", delay: 100 },
            { field: "currentTime", suffix: ".currentTime", delay: 1000 },
        ],
        actions: [".next", ".previous"],
        iconRefs: true,
        toWire(value, uid) {
            const data = valueObject(value);
            const wire: Record<string, unknown> = { ...data };
            if (typeof data.cover === "string" && data.cover) {
                wire.cover = shareIcon(data.cover, mediaCoverId(uid, data.cover)) ?? "";
            }
            return wire;
        },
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
    // 桌面布局：屏按 index 排序，窗口按集合同步；聚焦动作路由回属主设备
    "desktop.virtualScreens": createAdapter({
        key: "desktop.virtualScreens",
        order(value) {
            const index = valueObject(value).index;
            return typeof index === "number" ? index : undefined;
        },
    }),
    "desktop.windows": createAdapter({
        key: "desktop.windows",
        actions: [".focus"],
    }),
    // 远程图标启动：本地应用列表同步给对端，`.launch` 动作路由回属主设备启动
    "app.list": createAdapter({
        key: "app.list",
        actions: [".launch"],
    }),
    // 搜索优先级规则：规则本身同步给对端，修改/删除路由回属主设备
    "search.priority": createAdapter({
        key: "search.priority",
        actions: [".update", ".delete"],
    }),
    "search.alias": createAdapter({
        key: "search.alias",
        actions: [".update", ".delete"],
    }),
    // 搜索提供器：定义同步给对端，项下的 results/requests 动态子键和 invoke 动作通用转发
    "search.provider": createAdapter({
        key: "search.provider",
        actions: [".update", ".delete", ".search"],
        dynamic: {
            match(key) {
                const prefix = "search.provider.";
                if (!key.startsWith(prefix)) return undefined;
                const rest = key.slice(prefix.length);
                const dot = rest.indexOf(".");
                if (dot <= 0) return undefined;
                const uid = rest.slice(0, dot);
                const parts = rest.slice(dot + 1).split(".");
                if (parts[0] === "results") {
                    if (parts.length === 1) return { uid, path: ["results"] };
                    if (parts.length === 2 && parts[1]) return { uid, path: ["results", parts[1]] };
                    if (parts.length === 3 && parts[2] === "icon" && parts[1]) {
                        return { uid, path: ["results", parts[1], "icon"] };
                    }
                    if (parts.length === 3 && parts[2] === "invoke" && parts[1]) {
                        return { uid, path: ["results", parts[1]], action: "invoke" };
                    }
                    return undefined;
                }
                if (parts[0] === "requests" && parts.length === 2 && parts[1]) {
                    return { uid, path: ["requests", parts[1]] };
                }
                return undefined;
            },
            actionsFor(path) {
                if (path.length >= 2 && path[0] === "results" && path[1]) {
                    return [{ path: ["results", path[1]], action: "invoke" }];
                }
                return [];
            },
        },
    }),
    // 托盘：图标、标题和菜单同步给对端，激活/菜单点击路由回属主设备
    "tray.list": createAdapter({
        key: "tray.list",
        companions: [{ field: "menu", suffix: ".menu", delay: 100 }],
        actions: [".active", ".menuClick"],
        iconRefs: true,
        toWire(value, uid) {
            const data = valueObject(value);
            const wire: Record<string, unknown> = { ...data };
            const icon = shareIcon(data.icon, typeof data.icon === "string" ? trayIconId(uid, data.icon) : "");
            wire.icon = icon ?? "";
            if ("menu" in data) wire.menu = wireTrayMenu(data.menu, uid);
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
    appLaunch(uid: string, actionId?: string, args?: string[]): void | Promise<void>;
    /** 本机应用图标的可传输形式（data URL）；解析不到返回 undefined */
    appIcon(uid: string, size: number): Promise<string | undefined>;

    /** 远端点托盘项：激活本机托盘项 */
    trayActivate(uid: string): void | Promise<void>;
    /** 远端点托盘菜单项：在本机托盘菜单里点击对应 id */
    trayMenuClick(uid: string, menuId: number): void | Promise<void>;

    /** 远端修改/删除本机拥有的搜索优先级规则 */
    searchPriorityUpdate?(uid: string, value: unknown): void | Promise<void>;
    searchPriorityDelete?(uid: string): void | Promise<void>;
    /** 搜索别名 */
    searchAliasUpdate?(uid: string, value: unknown): void | Promise<void>;
    searchAliasDelete?(uid: string): void | Promise<void>;
    /** 搜索 provider 定义与动态动作 */
    searchProviderUpdate?(uid: string, value: unknown): void | Promise<void>;
    searchProviderDelete?(uid: string): void | Promise<void>;
    searchProviderSearch?(uid: string, value: unknown): void | Promise<void>;
    searchProviderInvoke?(
        uid: string,
        resultId: string,
        value: unknown,
        requesterDeviceId?: string,
    ): void | Promise<void>;
    /** 其他设备的 provider 要启动远端应用：在本机准备启动占位并 markAutoPull */
    remoteLaunchPrepare?(info: { deviceId: string; appId: string; title: string }): void | Promise<void>;
    /** 收到其他设备广播的搜索选择事件 */
    searchSelection?(selection: unknown): void;
    /** 远端请求聚焦本机桌面上的窗口（uid 是本机窗口 id） */
    desktopWindowFocus?(uid: string, value: unknown): void | Promise<void>;
    /** 收到其他设备的桌面导航状态（当前屏与聚焦窗口） */
    desktopViewState?(deviceId: string, state: unknown): void;
    /** 当前桌面导航状态；新设备连上时补发一次 */
    desktopViewStateSnapshot?(): unknown;
}

type WireOp =
    | { op: "add"; list: SharedListKey; id: string; value: unknown; order?: number; ts: number; path?: string[] }
    | { op: "remove"; list: SharedListKey; id: string; ts: number; path?: string[] }
    | { op: "update"; list: SharedListKey; id: string; value: unknown; ts: number; path?: string[] }
    | {
          op: "action";
          list: SharedListKey;
          id: string;
          action: string;
          path?: string[];
          value?: unknown;
          ts: number;
      };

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
 * 桥的读写：
 * - 读 raw（本地观测，旧本地 key）；
 * - 写 user：共享集合按设备放在顶层（`notification.<dev>.set`），item 用全局 id
 *   （`notification.devA.set.devA/42`），UI 通过 `*` 聚合访问；
 * - 动作回调按具体设备 key 注册在 user 上。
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
    private readonly remoteViewStateDevices = new Set<string>();
    /** 远端应用图标缓存：`设备|uid|尺寸` → data URL；空串表示对端也没有 */
    private readonly appIconCache = new Map<string, string>();
    private readonly appIconPending = new Map<string, Promise<string | undefined>>();
    /** 远端流式图标：`设备|iconId` → 本机 blob URL */
    private readonly remoteIconUrls = new Map<string, string>();
    private readonly remoteIconPending = new Map<string, Promise<string | undefined>>();
    private readonly remoteIconRefCounts = new Map<string, number>();
    /** 每个远端条目的最新 wire 值及其引用的流式图标 id */
    private readonly remotePayloads = new Map<string, unknown>();
    private readonly payloadIconRefs = new Map<string, Set<string>>();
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
            user: Registry<UserRegistrySchema>;
            actions: InterconnectActions;
        },
    ) {
        this.myId = op.connect.getId();
        this.app = createAppClient(op.connect);
        this.scope = op.hub.scope("interconnect", {
            reads: [SHARED_KEY],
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
        const dynamic = adapter.matchDynamic?.(key);
        if (dynamic) {
            this.onLocalDynamic(adapter, dynamic, value);
            return;
        }
        const companion = adapter.matchCompanion(key);
        if (companion) {
            this.onLocalCompanion(adapter, companion, value);
            return;
        }
        const uid = adapter.matchItem(key);
        if (uid !== undefined) this.onLocalItem(adapter, uid, value);
    }

    private onLocalDynamic(
        adapter: CollectionAdapter,
        match: { uid: string; path: string[]; action?: string },
        value: unknown,
    ): void {
        if (match.action) return;
        const id = this.globalId(match.uid);
        const key = `${this.userItemKey(adapter, id)}.${match.path.join(".")}`;
        if (value === undefined) {
            this.deleteUser(key);
            this.broadcast({
                op: "remove",
                list: adapter.key,
                id,
                path: match.path,
                ts: Date.now(),
            });
            return;
        }
        this.setUser(key, value);
        this.broadcast({
            op: "update",
            list: adapter.key,
            id,
            path: match.path,
            value,
            ts: Date.now(),
        });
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
            const id = this.globalId(uid);
            this.deleteUser(this.userItemKey(adapter, id));
            this.deleteUserCompanions(adapter, id);
            this.deleteUserChildren(adapter, id);
            this.broadcastRemove(adapter, uid);
        }

        this.refreshUserList(adapter);
    }

    private onLocalItem(adapter: CollectionAdapter, uid: string, value: unknown): void {
        if (this.disposed) return;
        const local = this.local.get(adapter.key) ?? new Set<string>();
        const announced = this.announced.get(adapter.key) ?? new Set<string>();
        const id = this.globalId(uid);

        if (value === undefined) {
            this.deleteUser(this.userItemKey(adapter, id));
            this.deleteUserCompanions(adapter, id);
            this.deleteUserChildren(adapter, id);
            if (!local.has(uid)) return;
            this.removeLocalUid(adapter, uid);
            announced.delete(uid);
            this.broadcastRemove(adapter, uid);
            return;
        }

        this.setUserItem(adapter, id, value);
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
        const id = this.globalId(companion.uid);
        const key = `${this.userItemKey(adapter, id)}${this.companionSuffix(adapter, companion.field)}`;
        if (value === undefined) this.deleteUser(key);
        else this.setUser(key, value);

        const local = this.local.get(adapter.key) ?? new Set<string>();
        const announced = this.announced.get(adapter.key) ?? new Set<string>();
        if (!local.has(companion.uid) || !announced.has(companion.uid)) return;
        this.scheduleUpdate(adapter, companion.uid, companion.delay, companion.field);
    }

    private mirrorLocalItem(adapter: CollectionAdapter, uid: string): void {
        const value = this.peekRaw(adapter.itemKey(uid));
        if (value !== undefined) this.setUserItem(adapter, this.globalId(uid), value);
    }

    private mirrorLocalCompanions(adapter: CollectionAdapter, uid: string): void {
        const id = this.globalId(uid);
        for (const companion of adapter.companions) {
            const key = `${this.userItemKey(adapter, id)}${companion.suffix}`;
            const value = this.peekRaw(`${adapter.key}.${uid}${companion.suffix}`);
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
        const entries = (this.localEntries.get(adapter.key) ?? []).map((entry) => this.globalId(adapter.uidOf(entry)));
        const key = this.userSetKey(adapter, this.myId);
        const previous = (this.op.user.peek as (id: string) => unknown)(key) as string[] | undefined;
        if (sameList(previous, entries)) return;
        this.setUser(key, entries);
    }

    private refreshRemoteSet(adapter: CollectionAdapter, deviceId: string): void {
        const remote = this.remote.get(adapter.key);
        const entries = [...(remote?.entries() ?? [])].filter(([id]) => userIdOwner(id) === deviceId);
        entries.sort((a, b) => {
            const orderA = a[1].order ?? Number.NEGATIVE_INFINITY;
            const orderB = b[1].order ?? Number.NEGATIVE_INFINITY;
            if (orderA !== orderB) return orderA - orderB;
            return a[1].seq - b[1].seq;
        });
        const key = this.userSetKey(adapter, deviceId);
        const ids = entries.map(([id]) => id);
        if (ids.length === 0) {
            this.deleteUser(key);
            return;
        }
        const previous = (this.op.user.peek as (id: string) => unknown)(key) as string[] | undefined;
        if (sameList(previous, ids)) return;
        this.setUser(key, ids);
    }

    private setUser(key: string, value: unknown): void {
        (this.op.user.setData as (id: string, value: unknown) => void)(key, value);
    }

    private deleteUser(key: string): void {
        if (!this.op.user.has(key)) return;
        this.op.user.deleteData(key);
    }

    private userSetKey(adapter: CollectionAdapter, deviceId: string): string {
        return sharedCollectionKey(adapter.key, deviceId);
    }

    private userItemKey(adapter: CollectionAdapter, id: string): string {
        return this.collectionItemKey(adapter.key, id);
    }

    private collectionItemKey(list: SharedListKey, id: string): string {
        const owner = userIdOwner(id);
        if (!owner) throw new Error(`invalid shared item id: ${id}`);
        return sharedItemKey(list, owner, id);
    }

    private globalId(uid: string): string {
        return makeUserId(this.myId, uid);
    }

    private userItemValue(adapter: CollectionAdapter, id: string, value: unknown): unknown {
        const data = { ...valueObject(value) };
        if (adapter.key === "notification.list") {
            if (typeof data.id === "number") data.sourceId = data.id;
            data.id = id;
        } else if ("id" in data) {
            data.id = id;
        }
        return data;
    }

    private setUserItem(adapter: CollectionAdapter, id: string, value: unknown): void {
        const key = this.userItemKey(adapter, id);
        const item = this.userItemValue(adapter, id, value);
        if (sameValue((this.op.user.peek as (id: string) => unknown)(key), item)) return;
        this.setUser(key, item);
    }

    private deleteUserCompanions(adapter: CollectionAdapter, id: string): void {
        const base = this.userItemKey(adapter, id);
        for (const companion of adapter.companions) {
            this.deleteUser(`${base}${companion.suffix}`);
        }
    }

    private deleteUserChildren(adapter: CollectionAdapter, id: string): void {
        const prefix = `${this.userItemKey(adapter, id)}.`;
        for (const key of [...this.op.user.keys()]) {
            if (key.startsWith(prefix)) this.deleteUser(key);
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
                        ? uids.filter((uid) => !this.isSuppressedLocal(adapter.key, uid)).slice(0, 1)
                        : uids;
                for (const uid of snapshot) {
                    if (this.isSuppressedLocal(adapter.key, uid)) continue;
                    const value = this.collectItem(adapter, uid);
                    if (value === undefined) continue;
                    await this.app.send(targetId, "reg", "collection", {
                        op: "add",
                        list: adapter.key,
                        id: this.globalId(uid),
                        value,
                        order: adapter.order(value),
                        ts: Date.now(),
                    } satisfies WireOp);
                }
                if (adapter.matchDynamic) {
                    for (const rawKey of this.op.hub.raw.keys()) {
                        const dynamic = adapter.matchDynamic(rawKey);
                        if (!dynamic || dynamic.action) continue;
                        const uid = dynamic.uid;
                        if (!snapshot.includes(uid) || this.isSuppressedLocal(adapter.key, uid)) continue;
                        const value = this.peekRaw(rawKey);
                        if (value === undefined) continue;
                        await this.app.send(targetId, "reg", "collection", {
                            op: "update",
                            list: adapter.key,
                            id: this.globalId(uid),
                            path: dynamic.path,
                            value,
                            ts: Date.now(),
                        } satisfies WireOp);
                    }
                }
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
        if (this.disposed || !isSharedList(wire.list)) return;
        const adapter = ADAPTERS[wire.list];
        const parsed = parseUserId(wire.id);
        if (!parsed) return;
        const owner = userIdOwner(wire.id);

        if (wire.op === "add") {
            if (owner === this.myId) return;
            if (wire.path?.length) this.applyRemoteChild(adapter, wire.id, wire.path, wire.value);
            else this.applyRemoteAdd(adapter, wire.id, wire.value);
            if (adapter.key === "clipboard.list") void this.materializeRemoteClipboard(wire.id);
            return;
        }
        if (wire.op === "update") {
            if (owner === this.myId) return;
            if (wire.path?.length) this.applyRemoteChild(adapter, wire.id, wire.path, wire.value);
            else this.applyRemoteUpdate(adapter, wire.id, wire.value);
            return;
        }
        if (wire.op === "remove") {
            if (wire.path?.length) {
                if (owner !== this.myId) this.applyRemoteChild(adapter, wire.id, wire.path, undefined);
                return;
            }
            if (owner === this.myId) {
                await this.applyLocalRemove(adapter.key, parsed.localId);
            } else {
                this.applyRemoteRemove(adapter, wire.id);
            }
            return;
        }
        if (wire.op === "action") {
            if (owner !== this.myId || !wire.action) return;
            await this.applyLocalAction(adapter.key, parsed.localId, wire.action, wire.value, wire.path, from);
        }
    }

    private applyRemoteChild(adapter: CollectionAdapter, id: string, path: string[], value: unknown): void {
        const key = `${this.userItemKey(adapter, id)}.${path.join(".")}`;
        if (value === undefined) {
            this.deleteUser(key);
            return;
        }
        this.setUser(key, value);
        this.registerDynamicActions(adapter, id, path);
        if (Array.isArray(value) && path.length === 1) {
            for (const item of value) {
                if (typeof item === "string") this.registerDynamicActions(adapter, id, [...path, item]);
            }
        }
    }

    private registerDynamicActions(adapter: CollectionAdapter, id: string, path: string[]): void {
        if (!adapter.dynamicActionsFor) return;
        const base = this.userItemKey(adapter, id);
        for (let len = path.length; len >= 1; len--) {
            const actions = adapter.dynamicActionsFor(path.slice(0, len)) ?? [];
            for (const action of actions) {
                const actionKey = `${base}.${action.path.join(".")}.${action.action}`;
                this.op.user.setSetCallback(actionKey as never, (value) =>
                    this.sendAction(adapter.key, id, action.action, value, action.path),
                );
            }
        }
    }

    private applyRemoteAdd(adapter: CollectionAdapter, id: string, value: unknown): void {
        // 先注册动作，再写 item/list：UI 在 list 更新时就会取绑定
        this.registerActions(adapter, id);
        const prepared = this.prepareRemoteValue(adapter, id, value);
        this.setUserItem(adapter, id, prepared);
        this.setRemoteCompanions(adapter, id, prepared);
        const remote = this.remote.get(adapter.key);
        if (remote) {
            const previous = remote.get(id);
            remote.set(id, {
                order: adapter.order(value) ?? previous?.order,
                seq: previous?.seq ?? ++this.remoteSeq,
            });
        }
        this.refreshRemoteSet(adapter, this.idOwner(id));
    }

    private applyRemoteUpdate(adapter: CollectionAdapter, id: string, value: unknown): void {
        if (!this.op.user.has(this.userItemKey(adapter, id))) {
            this.applyRemoteAdd(adapter, id, value);
            return;
        }
        this.registerActions(adapter, id);
        const prepared = this.prepareRemoteValue(adapter, id, value);
        this.setUserItem(adapter, id, prepared);
        this.setRemoteCompanions(adapter, id, prepared);
        const meta = this.remote.get(adapter.key)?.get(id);
        if (meta) {
            meta.order = adapter.order(value) ?? meta.order;
        }
        this.refreshRemoteSet(adapter, this.idOwner(id));
    }

    private idOwner(id: string): string {
        const owner = userIdOwner(id);
        if (!owner) throw new Error(`invalid shared item id: ${id}`);
        return owner;
    }

    /** 远端 wire 值里的 IconRef 换成已缓存的 blob URL；未缓存的挂起流式拉取，完成后刷新 user */
    private prepareRemoteValue(adapter: CollectionAdapter, id: string, value: unknown): unknown {
        if (!adapter.iconRefs) return value;
        const deviceId = parseUserId(id)?.deviceId;
        if (!deviceId) return value;
        this.remotePayloads.set(id, value);
        this.setPayloadIcons(id, value);
        const pending = new Set<string>();
        const prepared = this.materializeRemoteIcons(deviceId, value, pending);
        for (const iconId of pending) {
            void this.loadRemoteIcon(deviceId, iconId).then((url) => {
                if (!url || this.disposed) return;
                // 拉取期间条目被更新或删除则丢弃旧结果
                if (this.remotePayloads.get(id) !== value) return;
                const next = this.materializeRemoteIcons(deviceId, value, new Set());
                this.setUserItem(adapter, id, next);
                this.setRemoteCompanions(adapter, id, next);
            });
        }
        return prepared;
    }

    private materializeRemoteIcons(deviceId: string, value: unknown, pending?: Set<string>): unknown {
        if (isIconRef(value)) {
            const key = `${deviceId}|${value.id}`;
            const url = this.remoteIconUrls.get(key);
            if (url) return url;
            pending?.add(value.id);
            return "";
        }
        if (Array.isArray(value)) {
            return value.map((item) => this.materializeRemoteIcons(deviceId, item, pending));
        }
        if (typeof value === "object" && value !== null) {
            const out: Record<string, unknown> = {};
            for (const [key, item] of Object.entries(value)) {
                out[key] = this.materializeRemoteIcons(deviceId, item, pending);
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

    private setPayloadIcons(id: string, value: unknown): void {
        const deviceId = parseUserId(id)?.deviceId;
        if (!deviceId) return;
        const next = this.collectIconRefs(value);
        const prev = this.payloadIconRefs.get(id) ?? new Set<string>();
        for (const iconId of prev) {
            if (!next.has(iconId)) this.releaseIconRef(deviceId, iconId);
        }
        for (const iconId of next) {
            if (!prev.has(iconId)) this.acquireIconRef(deviceId, iconId);
        }
        if (next.size > 0) this.payloadIconRefs.set(id, next);
        else this.payloadIconRefs.delete(id);
    }

    private clearPayloadIcons(id: string): void {
        const prev = this.payloadIconRefs.get(id);
        if (!prev) return;
        const deviceId = parseUserId(id)?.deviceId;
        if (deviceId) {
            for (const iconId of prev) this.releaseIconRef(deviceId, iconId);
        }
        this.payloadIconRefs.delete(id);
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
            if (key.startsWith(prefix)) this.remoteIconRefCounts.delete(key);
        }
    }

    private applyRemoteRemove(adapter: CollectionAdapter, id: string): void {
        const owner = this.idOwner(id);
        this.removeRemoteEntry(adapter, id);
        this.refreshRemoteSet(adapter, owner);
    }

    /** 删除一个远端条目的 user 镜像和伴随键，不刷新列表 */
    private removeRemoteEntry(adapter: CollectionAdapter, id: string): void {
        if (adapter.iconRefs) {
            this.remotePayloads.delete(id);
            this.clearPayloadIcons(id);
        }
        this.deleteUserChildren(adapter, id);
        if (adapter.key === "clipboard.list") {
            const localId = this.remoteClipboardLocal.get(id);
            if (localId) {
                this.remoteClipboardLocal.delete(id);
                this.op.actions.clipboardRemove(localId);
            }
        }
        this.remote.get(adapter.key)?.delete(id);
        this.deleteUser(this.userItemKey(adapter, id));
        this.deleteUserCompanions(adapter, id);
    }

    /** 断开一台设备后清掉它留在 user 里的所有远端条目（电源、媒体、通知等） */
    private clearRemoteDevice(deviceId: string): void {
        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            const remote = this.remote.get(adapter.key);
            if (remote) {
                for (const id of [...remote.keys()]) {
                    if (userIdOwner(id) !== deviceId) continue;
                    this.removeRemoteEntry(adapter, id);
                }
            }
            this.deleteUser(this.userSetKey(adapter, deviceId));
        }
        this.deleteUser(`desktop.${deviceId}.state`);
        this.remoteViewStateDevices.delete(deviceId);
        for (const id of [...this.remotePayloads.keys()]) {
            if (userIdOwner(id) !== deviceId) continue;
            this.remotePayloads.delete(id);
            this.clearPayloadIcons(id);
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

    /** 关闭互联或销毁桥时清掉所有远端条目 */
    private clearRemote(): void {
        for (const adapter of SHARED_LISTS.map((key) => ADAPTERS[key])) {
            const remote = this.remote.get(adapter.key);
            if (!remote || remote.size === 0) continue;
            const devices = new Set<string>();
            for (const id of [...remote.keys()]) {
                const owner = userIdOwner(id);
                if (owner) devices.add(owner);
                this.removeRemoteEntry(adapter, id);
            }
            for (const deviceId of devices) this.deleteUser(this.userSetKey(adapter, deviceId));
        }
        for (const deviceId of this.remoteViewStateDevices) this.deleteUser(`desktop.${deviceId}.state`);
        this.remoteViewStateDevices.clear();
        this.remotePayloads.clear();
        this.payloadIconRefs.clear();
        for (const url of this.remoteIconUrls.values()) URL.revokeObjectURL(url);
        this.remoteIconUrls.clear();
        this.remoteIconRefCounts.clear();
        for (const value of this.appIconCache.values()) {
            if (value.startsWith("blob:")) URL.revokeObjectURL(value);
        }
        this.appIconCache.clear();
        this.appIconPending.clear();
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

    private async applyLocalAction(
        list: SharedListKey,
        uid: string,
        action: string,
        value: unknown,
        path?: string[],
        requesterDeviceId?: string,
    ): Promise<void> {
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
                let actionId = typeof value === "string" ? value : undefined;
                let args: string[] | undefined;
                if (value && typeof value === "object" && !Array.isArray(value)) {
                    const data = valueObject(value);
                    if (typeof data.actionId === "string") actionId = data.actionId;
                    if (Array.isArray(data.args))
                        args = data.args.filter((item): item is string => typeof item === "string");
                }
                await this.op.actions.appLaunch(uid, actionId, args);
            }
            return;
        }
        if (list === "search.priority") {
            if (action === "update") await this.op.actions.searchPriorityUpdate?.(uid, value);
            else if (action === "delete") await this.op.actions.searchPriorityDelete?.(uid);
            return;
        }
        if (list === "search.alias") {
            if (action === "update") await this.op.actions.searchAliasUpdate?.(uid, value);
            else if (action === "delete") await this.op.actions.searchAliasDelete?.(uid);
            return;
        }
        if (list === "search.provider") {
            if (action === "update") await this.op.actions.searchProviderUpdate?.(uid, value);
            else if (action === "delete") await this.op.actions.searchProviderDelete?.(uid);
            else if (action === "search") await this.op.actions.searchProviderSearch?.(uid, value);
            else if (action === "invoke" && path?.[0] === "results" && path[1]) {
                await this.op.actions.searchProviderInvoke?.(uid, path[1], value, requesterDeviceId);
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
            return;
        }
        if (list === "desktop.windows" && action === "focus") {
            await this.op.actions.desktopWindowFocus?.(uid, value);
        }
    }

    private setRemoteCompanions(adapter: CollectionAdapter, id: string, value: unknown): void {
        const data = valueObject(value);
        const base = this.userItemKey(adapter, id);
        for (const companion of adapter.companions) {
            if (!(companion.field in data)) continue;
            this.setUser(`${base}${companion.suffix}`, data[companion.field]);
        }
    }

    private sendAction(
        list: SharedListKey,
        id: string,
        action: string,
        value?: unknown,
        path?: string[],
    ): Promise<void> {
        const parsed = parseUserId(id);
        if (!parsed) return Promise.resolve();
        return this.app
            .send(parsed.deviceId, "reg", "collection", {
                op: "action",
                list,
                id,
                action,
                ...(path?.length ? { path } : {}),
                value,
                ts: Date.now(),
            } satisfies WireOp)
            .catch((error: unknown) => console.warn("[interconnect] action failed", error));
    }

    private registerActions(adapter: CollectionAdapter, id: string): void {
        const send = (action: string, value?: unknown) => this.sendAction(adapter.key, id, action, value);
        const base = this.userItemKey(adapter, id);

        if (adapter.key === "notification.list") {
            this.op.user.setSetCallback(`${base}.delete` as "notification[].set[].delete", () => send("delete"));
            return;
        }
        if (adapter.key === "clipboard.list") {
            this.op.user.setSetCallback(`${base}.copy` as "clipboard[].set[].copy", async () => {
                await this.copyRemoteClipboard(id);
            });
            this.op.user.setSetCallback(`${base}.delete` as "clipboard[].set[].delete", () => send("delete"));
            return;
        }
        if (adapter.key === "app.list") {
            // true 启动应用；字符串是快捷动作 id，一起路由回属主设备
            this.op.user.setSetCallback(`${base}.launch` as "app[].set[].launch", (value) => send("launch", value));
            return;
        }
        if (adapter.key === "search.priority" || adapter.key === "search.alias") {
            this.op.user.setSetCallback(`${base}.update` as never, (value) => send("update", value));
            this.op.user.setSetCallback(`${base}.delete` as never, () => send("delete"));
            return;
        }
        if (adapter.key === "search.provider") {
            this.op.user.setSetCallback(`${base}.update` as never, (value) => send("update", value));
            this.op.user.setSetCallback(`${base}.delete` as never, () => send("delete"));
            this.op.user.setSetCallback(`${base}.search` as never, (value) => send("search", value));
            return;
        }
        if (adapter.key === "media.list") {
            this.op.user.setSetCallback(`${base}.play` as "media[].set[].play", (_value) => send("play", _value));
            this.op.user.setSetCallback(`${base}.next` as "media[].set[].next", () => send("next"));
            this.op.user.setSetCallback(`${base}.previous` as "media[].set[].previous", () => send("previous"));
            this.op.user.setSetCallback(`${base}.currentTime` as "media[].set[].currentTime", (value) =>
                send("currentTime", value),
            );
            return;
        }
        if (adapter.key === "brightness.displays") {
            this.op.user.setSetCallback(`${base}.brightness` as "brightness[].displays[].brightness", (value) =>
                send("brightness", value),
            );
            return;
        }
        if (adapter.key === "tray.list") {
            this.op.user.setSetCallback(`${base}.active` as "tray[].set[].active", () => send("active"));
            this.op.user.setSetCallback(`${base}.menuClick` as "tray[].set[].menuClick", (value) =>
                send("menuClick", value),
            );
            return;
        }
        if (adapter.key === "desktop.windows") {
            this.op.user.setSetCallback(`${base}.focus` as "desktop[].windows[].focus", (value) =>
                send("focus", value),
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
            const parsed = parseUserId(id);
            if (!parsed) return;
            const key = this.collectionItemKey("clipboard.list", id);
            const value = valueObject((this.op.user.peek as (id: string) => unknown)(key));
            const mimes = Array.isArray(value.mimes) ? value.mimes.filter((mime) => typeof mime === "string") : [];
            if (mimes.length === 0) return;
            try {
                const pulled = await this.pullClipboard(parsed.deviceId, parsed.localId, mimes as string[]);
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
        return adapter.toWire ? adapter.toWire(data, uid) : data;
    }

    private broadcastAdd(adapter: CollectionAdapter, uid: string, value: unknown): void {
        if (value === undefined || this.isSuppressedLocal(adapter.key, uid)) return;
        this.broadcast({
            op: "add",
            list: adapter.key,
            id: this.globalId(uid),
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
            id: this.globalId(uid),
            value,
            ts: Date.now(),
        });
    }

    private broadcastRemove(adapter: CollectionAdapter, uid: string): void {
        this.broadcast({ op: "remove", list: adapter.key, id: this.globalId(uid), ts: Date.now() });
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
    user: Registry<UserRegistrySchema>;
    actions: InterconnectActions;
}): InterconnectBridge {
    return new InterconnectBridge(op);
}
