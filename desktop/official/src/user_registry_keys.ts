/**
 * registry 的共享集合 key 规则。
 *
 * - 每个设备在顶层有独立的共享集合：`<entity>.<deviceId>.<name>`（如 `notification.<dev>.set`）；
 * - item/action 的 id 是全局 `<deviceId>/<encodeURIComponent(localId)>`；
 * - 物理 item key 允许设备段重复：`notification.devA.set.devA/42`，动作后缀直接追加；
 * - 其他单设备命名空间在实体位置插入 `<deviceId>`，item 用设备内本地 id。
 */

export type SharedSetKey =
    | "notification.set"
    | "media.set"
    | "clipboard.set"
    | "brightness.displays"
    | "power.devices"
    | "app.set"
    | "tray.set"
    | "search.priority"
    | "search.alias"
    | "search.provider"
    | "desktop.virtualScreens"
    | "desktop.windows"
    | "desktop.idle";

export interface SharedCollectionSpec {
    /** 互联 wire 上的集合名 */
    key: SharedSetKey;
    /** user key 的实体前缀 */
    entity: string;
    /** user key 的集合名 */
    name: string;
    /** item 上的动作/伴随键后缀 */
    suffixes: string[];
}

export const SHARED_COLLECTIONS: SharedCollectionSpec[] = [
    { key: "notification.set", entity: "notification", name: "set", suffixes: [".delete"] },
    { key: "media.set", entity: "media", name: "set", suffixes: [".play", ".next", ".previous", ".currentTime"] },
    { key: "app.set", entity: "app", name: "set", suffixes: [".launch"] },
    { key: "tray.set", entity: "tray", name: "set", suffixes: [".active", ".menu", ".menuClick"] },
    { key: "clipboard.set", entity: "clipboard", name: "set", suffixes: [".copy", ".delete"] },
    { key: "brightness.displays", entity: "brightness", name: "displays", suffixes: [".brightness"] },
    { key: "power.devices", entity: "power", name: "devices", suffixes: [] },
    { key: "desktop.virtualScreens", entity: "desktop", name: "virtualScreens", suffixes: [] },
    { key: "desktop.windows", entity: "desktop", name: "windows", suffixes: [".focus"] },
    { key: "desktop.idle", entity: "desktop", name: "idle", suffixes: [] },
    { key: "search.priority", entity: "search", name: "priority", suffixes: [".update", ".delete"] },
    { key: "search.alias", entity: "search", name: "alias", suffixes: [".update", ".delete"] },
    {
        key: "search.provider",
        entity: "search",
        name: "provider",
        suffixes: [".update", ".delete", ".search"],
    },
];

export const SHARED_SETS: SharedSetKey[] = SHARED_COLLECTIONS.map((spec) => spec.key);

export type SharedDeviceKey = never;

export interface SharedDeviceKeySpec {
    /** 互联 wire 上的字段名 */
    key: SharedDeviceKey;
    /** user key 的实体前缀 */
    entity: string;
    /** user key 的字段名 */
    name: string;
}

/** 设备级共享只读状态（不是集合）：key 为 `<entity>.<deviceId>.<name>` */
export const SHARED_DEVICE_KEYS: SharedDeviceKeySpec[] = [];

/** 某台设备的共享设备级状态 key，如 `desktop.devA.idle` */
export function sharedDeviceKey(key: SharedDeviceKey, deviceId: string): string {
    const spec = SHARED_DEVICE_KEYS.find((item) => item.key === key);
    if (!spec) throw new Error(`unknown shared device key: ${key}`);
    return `${spec.entity}.${deviceId}.${spec.name}`;
}

export function isSharedDeviceKeyForDevice(key: string, deviceId: string): boolean {
    return SHARED_DEVICE_KEYS.some((spec) => key === `${spec.entity}.${deviceId}.${spec.name}`);
}

/** 共享实体上的设备级动作（不在集合根下，互联同样按属主路由） */
export const SHARED_DEVICE_ACTIONS = [
    { key: "notification.send", entity: "notification", action: "send" },
    { key: "desktop.idleTime", entity: "desktop", action: "idleTime" },
] as const;

/** 是否为某台设备的共享设备级动作 key，如 `notification.devA.send` */
export function isSharedDeviceActionKeyForDevice(key: string, deviceId: string): boolean {
    return SHARED_DEVICE_ACTIONS.some((spec) => key === `${spec.entity}.${deviceId}.${spec.action}`);
}

const USER_ID_SEPARATOR = "/";

export function makeUserId(deviceId: string, localId: string): string {
    return `${deviceId}${USER_ID_SEPARATOR}${encodeURIComponent(localId)}`;
}

export function parseUserId(id: string): { deviceId: string; localId: string } | undefined {
    const index = id.indexOf(USER_ID_SEPARATOR);
    if (index <= 0 || index === id.length - 1) return undefined;
    const deviceId = id.slice(0, index);
    const local = id.slice(index + 1);
    try {
        return { deviceId, localId: decodeURIComponent(local) };
    } catch {
        return undefined;
    }
}

export function userIdOwner(id: string): string | undefined {
    const index = id.indexOf(USER_ID_SEPARATOR);
    return index > 0 ? id.slice(0, index) : undefined;
}

export function userIdLocal(id: string): string | undefined {
    return parseUserId(id)?.localId;
}

export function isLocalUserId(id: string, deviceId: string): boolean {
    return userIdOwner(id) === deviceId;
}

export function sharedCollectionSpec(key: string): SharedCollectionSpec | undefined {
    return SHARED_COLLECTIONS.find((item) => item.key === key);
}

/** 某台设备在 registry 里的共享集合 key，如 `notification.devA.set` */
export function sharedCollectionKey(key: string, deviceId: string): string {
    const spec = sharedCollectionSpec(key);
    if (!spec) throw new Error(`unknown shared collection: ${key}`);
    return `${spec.entity}.${deviceId}.${spec.name}`;
}

/** 共享集合项的 key，如 `notification.devA.set.devA/42.delete`；id 为全局 id */
export function sharedItemKey(key: string, deviceId: string, id: string, suffix = ""): string {
    return `${sharedCollectionKey(key, deviceId)}.${id}${suffix}`;
}

/** 本机共享集合项的 key：localId 自动转换成该设备的全局 id */
export function sharedLocalItemKey(key: string, deviceId: string, localId: string, suffix = ""): string {
    return sharedItemKey(key, deviceId, makeUserId(deviceId, localId), suffix);
}

/** 某台设备的全部共享集合 key，用于本地 raw 集合镜像到 user */
export function sharedCollectionKeys(deviceId: string): string[] {
    return SHARED_SETS.map((key) => sharedCollectionKey(key, deviceId));
}
