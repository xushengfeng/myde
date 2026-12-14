/**
 * user registry 的 id 规则和旧本地 key 兼容映射。
 *
 * - 共享集合项 id 统一为 `<deviceId>/<encodeURIComponent(localId)>`；
 * - 单设备命名空间在实体位置插入 `<deviceId>`（如 `wifi.<dev>.enabled`、`power.profile.<dev>`）；
 * - raw/store 和已有 hub 策略仍使用旧本地 key，通过 UserKeyMapper 与 user 键空间对应。
 */

export interface UserKeyMapper {
    readonly deviceId: string;
    toUserKey(legacyKey: string): string;
    fromUserKey(userKey: string): string | undefined;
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

/** 当前官方桌面使用的新 user 键映射规则。 */
export const SHARED_LIST_SUFFIXES: Record<string, string[]> = {
    "notification.list": [".delete"],
    "media.list": [".play", ".next", ".previous", ".currentTime"],
    "app.list": [".launch"],
    "tray.list": [".active", ".menu", ".menuClick"],
    "clipboard.list": [".copy", ".delete"],
    "brightness.displays": [".brightness"],
    "power.devices": [],
};

function splitListKey(key: string): { list: string; rest: string; suffix: string } | undefined {
    for (const [list, suffixes] of Object.entries(SHARED_LIST_SUFFIXES)) {
        if (!key.startsWith(`${list}.`)) continue;
        let rest = key.slice(list.length + 1);
        let suffix = "";
        for (const candidate of suffixes) {
            if (rest.endsWith(candidate)) {
                suffix = candidate;
                rest = rest.slice(0, -candidate.length);
                break;
            }
        }
        return { list, rest, suffix };
    }
    return undefined;
}

export function createUserKeyMapper(deviceId: string): UserKeyMapper {
    const devPrefix = (root: string) => `${root}.${deviceId}`;

    function toUserKey(legacyKey: string): string {
        // 共享集合：列表 key 不变；item/action 的本地 uid 换成全网唯一 id
        if (Object.hasOwn(SHARED_LIST_SUFFIXES, legacyKey)) return legacyKey;
        const listKey = splitListKey(legacyKey);
        if (listKey) {
            return `${listKey.list}.${makeUserId(deviceId, listKey.rest)}${listKey.suffix}`;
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

        for (const root of ["wifi", "connect", "blue", "time", "volume", "display", "fingerprint"]) {
            if (legacyKey === root) return `${root}.${deviceId}`;
            if (legacyKey.startsWith(`${root}.`)) {
                return `${root}.${deviceId}.${legacyKey.slice(root.length + 1)}`;
            }
        }
        return legacyKey;
    }

    function fromUserKey(userKey: string): string | undefined {
        if (Object.hasOwn(SHARED_LIST_SUFFIXES, userKey)) return userKey;
        const listKey = splitListKey(userKey);
        if (listKey) {
            const parsed = parseUserId(listKey.rest);
            if (!parsed || parsed.deviceId !== deviceId) return undefined;
            return `${listKey.list}.${parsed.localId}${listKey.suffix}`;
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

        for (const root of ["wifi", "connect", "blue", "time", "volume", "display", "fingerprint"]) {
            if (userKey === `${root}.${deviceId}`) return root;
            if (userKey.startsWith(`${root}.${deviceId}.`)) {
                return `${root}.${userKey.slice(`${root}.${deviceId}.`.length)}`;
            }
        }
        return undefined;
    }

    return { deviceId, toUserKey, fromUserKey };
}
