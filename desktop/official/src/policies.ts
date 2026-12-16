import type { Hub, Scope } from "./hub";
import { buildLocalKey } from "./registry";

/** 本地 raw → user 的镜像 scope；这个来源写 user 只代表观测值镜像，不是用户操作。 */
export const UI_MIRROR_SCOPE = "ui.mirror";

/** hub 上的全部策略；新增策略直接加在这个文件里。 */

export interface LidPowerPolicyOptions {
    deviceId: string;
    /** 合盖时切换到的 profile，默认 power-saver（界面上的“静音”） */
    profile?: string;
    /** scope id，测试或多实例时覆盖 */
    id?: string;
    /** 自动化实际执行动作时的文本描述和受影响 key，供外部观察（如 AI 事件流） */
    onRun?: (description: string, keys: string[]) => void;
}

export interface LidPowerPolicyHandle {
    scope: Scope;
    dispose(): void;
}

/**
 * 合盖切到低功耗 profile，开盖恢复合盖前的值。
 *
 * 状态只放在 `lid.power.mem`：
 * - `active` 本次合盖是否已经接管；
 * - `restore` 接管前的 effective profile；
 * - `userOverride` 用户在本次合盖期间改过 profile，开盖前都不再接管。
 *
 * 用户合盖期间手动改 profile 时清掉 `restore`；如果策略还没接管（例如 profile
 * 尚未就绪），也记下 `userOverride`，避免 daemon 稍后上报时又把它压回低功耗。
 * 别的策略/AI 在合盖期间改过 store 时，开盖也不抢回来。
 */
export function createLidPowerPolicy(hub: Hub, options: LidPowerPolicyOptions): LidPowerPolicyHandle {
    const profile = options.profile ?? "power-saver";
    const profileKey = buildLocalKey(options.deviceId, "power.profile[]");
    const lidKey = buildLocalKey(options.deviceId, "power[].lidClosed");
    const scope = hub.scope(options.id ?? "lid.power", {
        reads: [`raw.${lidKey}`, `raw.${profileKey}`, `user.${profileKey}`],
        writes: [`store.${profileKey}`, "lid.power.*"],
    });
    const mem = scope.ns("mem");

    const close = (restore = hub.get<string>(profileKey)) => {
        if (mem.get<boolean>("userOverride")) return;
        if (mem.get<boolean>("active")) return;
        // profile 还没就绪时先不接管，等 raw profile 到了再补
        if (!restore) return;
        mem.set("active", true);
        mem.set("restore", restore);
        scope.set(profileKey, profile);
        options.onRun?.(`合盖电源策略运行：切换性能模式到 ${profile}`, [profileKey]);
    };

    const open = () => {
        mem.delete("userOverride");
        if (!mem.get<boolean>("active")) return;
        const restore = mem.get<string>("restore");
        mem.set("active", false);
        mem.delete("restore");
        if (!restore) return;
        // 只在 store 还是自己写下的值（或被清空）时恢复；别的策略改过就不抢
        const current = hub.get<string>(`store.${profileKey}`);
        if (current !== undefined && current !== profile) return;
        scope.set(profileKey, restore);
        options.onRun?.(`开盖电源策略运行：恢复性能模式 ${restore}`, [profileKey]);
    };

    scope.on(`raw.${lidKey}`, (closed) => {
        if (closed) close();
        else open();
    });

    // 合盖时 profile 才就绪：例如启动时 lid 已经关闭，daemon 稍后才上报
    scope.on(`raw.${profileKey}`, (value) => {
        if (scope.raw.get<boolean>(lidKey) === true) {
            close(value as string);
        }
    });

    // 合盖期间用户改 profile：本次不再恢复旧值，也不再接管
    scope.on(`user.${profileKey}`, (_value, event) => {
        // ui.mirror 写的是 raw 的展示镜像，不代表用户操作
        if (event.origin === UI_MIRROR_SCOPE) return;
        if (scope.raw.get<boolean>(lidKey) === true) {
            mem.set("userOverride", true);
        }
        mem.delete("restore");
    });

    // 启动时 lid 可能已经合上
    if (scope.raw.get<boolean>(lidKey) === true) close();

    return {
        scope,
        dispose: () => scope.dispose(),
    };
}
