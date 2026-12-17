/**
 * 动作 key → 可能响应的 state key 匹配表。
 *
 * 只用于 AI 调用 `hub.set` 后建立短时临时订阅，不表示严格因果；
 * 没有匹配或目标 key 当前不存在的动作不会建立临时订阅。
 */

interface ActionWatchRule {
    pattern: RegExp;
    watch: (match: RegExpExecArray, key: string) => string[];
    /** set：状态设置操作，同 key 后来者覆盖；command：一次性命令，按序执行 */
    mode?: "set" | "command";
}

const ACTION_WATCH_RULES: ActionWatchRule[] = [
    {
        pattern: /^power\.([^.]+)\.profile$/,
        watch: (match) => [`power.${match[1]}.profile`],
        mode: "set",
    },
    {
        pattern: /^wifi\.([^.]+)\.enabled$/,
        watch: (match) => [`wifi.${match[1]}.enabled`, `wifi.${match[1]}.accessPoints`],
        mode: "set",
    },
    {
        pattern: /^connect\.([^.]+)\.enabled$/,
        watch: (match) => [`connect.${match[1]}.enabled`, `connect.${match[1]}.devices`],
        mode: "set",
    },
    {
        pattern: /^blue\.([^.]+)\.power$/,
        watch: (match) => [`blue.${match[1]}.power`, `blue.${match[1]}.devices`],
        mode: "set",
    },
    {
        pattern: /^volume\.[^.]+\.(?:output|input)\.default\.(?:volume|muted)$/,
        watch: (_match, key) => [key],
        mode: "set",
    },
    {
        pattern: /^volume\.[^.]+\.(?:outputs|inputs|streams)\..+\.(?:volume|muted)$/,
        watch: (_match, key) => [key],
        mode: "set",
    },
    {
        pattern: /^brightness\.([^.]+)\.displays\..+\.brightness$/,
        watch: (_match, key) => [key],
        mode: "set",
    },
    {
        pattern: /^display\.[^.]+\.screens\..+\.mode$/,
        watch: (_match, key) => [key, `${key.slice(0, -".mode".length)}.refreshRate`],
        mode: "set",
    },
    {
        pattern: /^display\.[^.]+\.screens\..+\.refreshRate$/,
        watch: (_match, key) => [key],
        mode: "set",
    },
    {
        pattern: /^fingerprint\.([^.]+)\.verify\.(request|stop)$/,
        watch: (match) => [`fingerprint.${match[1]}.verify`],
    },
    {
        pattern: /^fingerprint\.([^.]+)\.refresh$/,
        watch: (match) => [`fingerprint.${match[1]}.devices`],
    },
    {
        pattern: /^app\.([^.]+)\.refresh$/,
        watch: (match) => [`app.${match[1]}.set`],
    },
    {
        pattern: /^app\.([^.]+)\.set\.(.+)\.launch$/,
        watch: (match) => [`desktop.${match[1]}.windows`, `desktop.${match[1]}.state`],
    },
    {
        pattern: /^notification\.([^.]+)\.send$/,
        watch: (match) => [`notification.${match[1]}.set`],
    },
    {
        pattern: /^notification\.([^.]+)\.set\.(.+)\.delete$/,
        watch: (match) => [`notification.${match[1]}.set.${match[2]}`, `notification.${match[1]}.set`],
    },
    {
        pattern: /^media\.([^.]+)\.set\.(.+)\.(play|currentTime)$/,
        watch: (match) => [`media.${match[1]}.set.${match[2]}.${match[3]}`],
        mode: "set",
    },
    {
        pattern: /^media\.([^.]+)\.set\.(.+)\.(next|previous)$/,
        watch: (match) => [
            `media.${match[1]}.set.${match[2]}`,
            `media.${match[1]}.set.${match[2]}.play`,
            `media.${match[1]}.set.${match[2]}.currentTime`,
        ],
    },
    {
        pattern: /^tray\.([^.]+)\.set\.(.+)\.(active|menuClick)$/,
        watch: (match) => [`tray.${match[1]}.set.${match[2]}`, `tray.${match[1]}.set.${match[2]}.menu`],
    },
    {
        pattern: /^clipboard\.([^.]+)\.set\.(.+)\.(copy|delete)$/,
        watch: (match) => [`clipboard.${match[1]}.set.${match[2]}`, `clipboard.${match[1]}.set`],
    },
    {
        pattern: /^clipboard\.([^.]+)\.clear$/,
        watch: (match) => [`clipboard.${match[1]}.set`],
    },
    {
        pattern: /^desktop\.([^.]+)\.windows\..+\.focus$/,
        watch: (match) => [`desktop.${match[1]}.state`],
    },
    {
        pattern: /^desktop\.([^.]+)\.idleTime$/,
        watch: (match) => [`desktop.${match[1]}.idle`],
    },
    {
        pattern: /^system\.([^.]+)\.refresh$/,
        watch: (match) => [
            `system.${match[1]}.cpu`,
            `system.${match[1]}.memory`,
            `system.${match[1]}.processes`,
            `system.${match[1]}.topology`,
        ],
    },
    {
        pattern: /^system\.([^.]+)\.processes\.([^.]+)\.inspect$/,
        watch: (match) => [`system.${match[1]}.processes.${match[2]}.detail`],
    },
    {
        pattern: /^system\.([^.]+)\.processes\.([^.]+)\.priority$/,
        watch: (match) => [
            `system.${match[1]}.processes.${match[2]}`,
            `system.${match[1]}.processes.${match[2]}.detail`,
        ],
        mode: "set",
    },
    {
        pattern: /^system\.([^.]+)\.processes\.([^.]+)\.affinity$/,
        watch: (match) => [
            `system.${match[1]}.processes.${match[2]}`,
            `system.${match[1]}.processes.${match[2]}.detail`,
        ],
        mode: "set",
    },
    {
        pattern: /^system\.([^.]+)\.processes\.([^.]+)\.(kill|killTree)$/,
        watch: (match) => [
            `system.${match[1]}.processes.${match[2]}`,
            `system.${match[1]}.processes.${match[2]}.detail`,
            `system.${match[1]}.processes`,
        ],
    },
    {
        pattern: /^system\.([^.]+)\.processes\.([^.]+)\.(suspend|resume)$/,
        watch: (match) => [
            `system.${match[1]}.processes.${match[2]}`,
            `system.${match[1]}.processes.${match[2]}.detail`,
        ],
    },
    {
        pattern: /^search\.([^.]+)\.search$/,
        watch: (match) => [`search.${match[1]}.results`],
    },
    {
        pattern: /^search\.([^.]+)\.select$/,
        watch: (match) => [`search.${match[1]}.selection`],
    },
    {
        pattern: /^search\.([^.]+)\.priority\.create$/,
        watch: (match) => [`search.${match[1]}.priority`],
    },
    {
        pattern: /^search\.([^.]+)\.priority\.(.+)\.(update|delete)$/,
        watch: (match) => [`search.${match[1]}.priority.${match[2]}`, `search.${match[1]}.priority`],
    },
    {
        pattern: /^search\.([^.]+)\.alias\.create$/,
        watch: (match) => [`search.${match[1]}.alias`],
    },
    {
        pattern: /^search\.([^.]+)\.alias\.(.+)\.(update|delete)$/,
        watch: (match) => [`search.${match[1]}.alias.${match[2]}`, `search.${match[1]}.alias`],
    },
    {
        pattern: /^search\.([^.]+)\.provider\.create$/,
        watch: (match) => [`search.${match[1]}.provider`],
    },
    {
        pattern: /^search\.([^.]+)\.provider\.(.+)\.search$/,
        watch: (match) => [`search.${match[1]}.provider.${match[2]}.results`],
    },
    {
        pattern: /^search\.([^.]+)\.provider\.(.+)\.(update|delete)$/,
        watch: (match) => [`search.${match[1]}.provider.${match[2]}`, `search.${match[1]}.provider`],
    },
];

/** 解析动作 key 可能影响到的 state key（保持顺序并去重）。 */
export function resolveActionWatchKeys(actionKey: string): string[] {
    for (const rule of ACTION_WATCH_RULES) {
        const match = rule.pattern.exec(actionKey);
        if (!match) continue;
        const keys: string[] = [];
        const seen = new Set<string>();
        for (const key of rule.watch(match, actionKey)) {
            if (seen.has(key)) continue;
            seen.add(key);
            keys.push(key);
        }
        return keys;
    }
    return [];
}

/** 状态设置操作同 key 后来者覆盖；未声明或命令类动作按序执行。 */
export function isStateSettingAction(actionKey: string): boolean {
    for (const rule of ACTION_WATCH_RULES) {
        if (!rule.pattern.test(actionKey)) continue;
        return rule.mode === "set";
    }
    return false;
}
