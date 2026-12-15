/**
 * user registry 的 id 规则和旧本地 key 兼容映射。
 *
 * - 跨设备共享集合按设备放在顶层：`<entity>.<deviceId>.<name>`（如 `notification.<dev>.set`）；
 * - 共享集合 item/action 的 id 保留全局 `<deviceId>/<encodeURIComponent(localId)>`，
 *   物理 key 允许设备段重复：`notification.devA.set.devA/42`；
 * - `*` 匹配设备段：`notification.*.set` 合并所有设备集合，`notification.*.set.devA/42` 匹配具体 item；
 * - 单设备命名空间在实体位置插入 `<deviceId>`（如 `wifi.<dev>.enabled`、`power.profile.<dev>`）；
 * - raw/store 和已有 hub 策略仍使用旧本地 key，通过 UserKeyMapper 与 user 键空间对应。
 */

export interface UserKeyMapper {
    readonly deviceId: string;
    toUserKey(legacyKey: string): string;
    fromUserKey(userKey: string): string | undefined;
}

export interface SharedCollectionSpec {
    /** raw/hub 里的旧本地集合 key */
    legacy: string;
    /** user key 的实体前缀 */
    entity: string;
    /** user key 的集合名 */
    name: string;
    /** item 上的动作/伴随键后缀 */
    suffixes: string[];
}

export const SHARED_COLLECTIONS: SharedCollectionSpec[] = [
    { legacy: "notification.list", entity: "notification", name: "set", suffixes: [".delete"] },
    { legacy: "media.list", entity: "media", name: "set", suffixes: [".play", ".next", ".previous", ".currentTime"] },
    { legacy: "app.list", entity: "app", name: "set", suffixes: [".launch"] },
    { legacy: "tray.list", entity: "tray", name: "set", suffixes: [".active", ".menu", ".menuClick"] },
    { legacy: "clipboard.list", entity: "clipboard", name: "set", suffixes: [".copy", ".delete"] },
    { legacy: "brightness.displays", entity: "brightness", name: "displays", suffixes: [".brightness"] },
    { legacy: "power.devices", entity: "power", name: "devices", suffixes: [] },
    { legacy: "desktop.virtualScreens", entity: "desktop", name: "virtualScreens", suffixes: [] },
    { legacy: "desktop.windows", entity: "desktop", name: "windows", suffixes: [".focus"] },
    { legacy: "search.priority", entity: "search", name: "priority", suffixes: [".update", ".delete"] },
    { legacy: "search.alias", entity: "search", name: "alias", suffixes: [".update", ".delete"] },
    {
        legacy: "search.provider",
        entity: "search",
        name: "provider",
        suffixes: [".update", ".delete", ".search"],
    },
];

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

export function sharedCollectionSpec(legacyKey: string): SharedCollectionSpec | undefined {
    return SHARED_COLLECTIONS.find((item) => item.legacy === legacyKey);
}

/** 某台设备在 user registry 里的共享集合 key，如 `notification.devA.set` */
export function sharedCollectionKey(legacyKey: string, deviceId: string): string {
    const spec = sharedCollectionSpec(legacyKey);
    if (!spec) throw new Error(`unknown shared collection: ${legacyKey}`);
    return `${spec.entity}.${deviceId}.${spec.name}`;
}

/** 共享集合项的 user key，如 `notification.devA.set.devA/42.delete`；id 为全局 id */
export function sharedItemKey(legacyKey: string, deviceId: string, id: string, suffix = ""): string {
    return `${sharedCollectionKey(legacyKey, deviceId)}.${id}${suffix}`;
}

function splitSharedLegacyKey(
    legacyKey: string,
): { spec: SharedCollectionSpec; rest: string; suffix: string } | undefined {
    for (const spec of SHARED_COLLECTIONS) {
        if (!legacyKey.startsWith(`${spec.legacy}.`)) continue;
        let rest = legacyKey.slice(spec.legacy.length + 1);
        let suffix = "";
        for (const candidate of spec.suffixes) {
            if (rest.endsWith(candidate)) {
                suffix = candidate;
                rest = rest.slice(0, -candidate.length);
                break;
            }
        }
        return { spec, rest, suffix };
    }
    return undefined;
}

export function createUserKeyMapper(deviceId: string): UserKeyMapper {
    const devPrefix = (root: string) => `${root}.${deviceId}`;

    function toUserKey(legacyKey: string): string {
        const collection = sharedCollectionSpec(legacyKey);
        if (collection) return sharedCollectionKey(legacyKey, deviceId);
        const shared = splitSharedLegacyKey(legacyKey);
        if (shared) {
            const id = makeUserId(deviceId, shared.rest);
            return sharedItemKey(shared.spec.legacy, deviceId, id, shared.suffix);
        }

        if (legacyKey === "power.profile") return devPrefix("power.profile");
        if (legacyKey === "power.battery" || legacyKey.startsWith("power.battery.")) {
            return `${legacyKey}.${deviceId}`;
        }
        if (legacyKey === "power.profiles") return devPrefix("power.profiles");
        if (legacyKey.startsWith("power.profiles.")) {
            return `power.profiles.${deviceId}.${legacyKey.slice("power.profiles.".length)}`;
        }

        if (legacyKey === "app.refresh") return `app.${deviceId}.refresh`;
        if (legacyKey === "clipboard.clear") return `clipboard.${deviceId}.clear`;

        for (const root of ["wifi", "connect", "blue", "time", "volume", "display", "fingerprint", "search"]) {
            if (legacyKey === root) return `${root}.${deviceId}`;
            if (legacyKey.startsWith(`${root}.`)) {
                return `${root}.${deviceId}.${legacyKey.slice(root.length + 1)}`;
            }
        }
        return legacyKey;
    }

    function fromUserKey(userKey: string): string | undefined {
        for (const spec of SHARED_COLLECTIONS) {
            const base = `${spec.entity}.${deviceId}.${spec.name}`;
            if (userKey === base) return spec.legacy;
            if (!userKey.startsWith(`${base}.`)) continue;
            let rest = userKey.slice(base.length + 1);
            let suffix = "";
            for (const candidate of spec.suffixes) {
                if (rest.endsWith(candidate)) {
                    suffix = candidate;
                    rest = rest.slice(0, -candidate.length);
                    break;
                }
            }
            const parsed = parseUserId(rest);
            if (!parsed || parsed.deviceId !== deviceId) return undefined;
            return `${spec.legacy}.${parsed.localId}${suffix}`;
        }

        if (userKey === `power.profile.${deviceId}`) return "power.profile";
        if (userKey.endsWith(`.${deviceId}`)) {
            const base = userKey.slice(0, -deviceId.length - 1);
            if (base === "power.battery" || base.startsWith("power.battery.")) return base;
        }
        if (userKey === `power.profiles.${deviceId}`) return "power.profiles";
        if (userKey.startsWith(`power.profiles.${deviceId}.`)) {
            return `power.profiles.${userKey.slice(`power.profiles.${deviceId}.`.length)}`;
        }

        if (userKey === `app.${deviceId}.refresh`) return "app.refresh";
        if (userKey === `clipboard.${deviceId}.clear`) return "clipboard.clear";

        for (const root of ["wifi", "connect", "blue", "time", "volume", "display", "fingerprint", "search"]) {
            if (userKey === `${root}.${deviceId}`) return root;
            if (userKey.startsWith(`${root}.${deviceId}.`)) {
                return `${root}.${userKey.slice(`${root}.${deviceId}.`.length)}`;
            }
        }
        return undefined;
    }

    return { deviceId, toUserKey, fromUserKey };
}
