import type { Hub } from "./hub";
import { buildLocalKey } from "./registry";

/** 自动化策略；新增策略直接加在这个文件里。 */

export interface LidPowerPolicyOptions {
    deviceId: string;
    /** 合盖时切换到的 profile，默认 power-saver（界面上的“静音”） */
    profile?: string;
    /** 策略 id，测试或多实例时覆盖 */
    id?: string;
    /** 自动化实际执行动作时的文本描述和受影响 key，供外部观察（如 AI 事件流） */
    onRun?: (description: string, keys: string[]) => void;
}

export interface LidPowerPolicyHandle {
    dispose(): void;
}

/**
 * 合盖切到低功耗 profile，开盖恢复合盖前的值。
 *
 * 生命周期与记忆都在策略实例内部：
 * - idle → 合盖观测开启生命周期，记下当时的 profile；profile 未就绪则等待；
 * - active / waiting 期间，任何非本策略对 profile 的操作意图都会取消本次生命周期；
 * - 开盖结束生命周期：被取消则只清记忆；否则发出恢复操作；
 * - 下一次合盖是新的生命周期。
 */
export function createLidPowerPolicy(hub: Hub, options: LidPowerPolicyOptions): LidPowerPolicyHandle {
    const profile = options.profile ?? "power-saver";
    const profileKey = buildLocalKey(options.deviceId, "power.profile[]");
    const lidKey = buildLocalKey(options.deviceId, "power[].lidClosed");
    const policyId = options.id ?? "lid.power";

    type Stage = "idle" | "waiting" | "active";
    let stage: Stage = "idle";
    let cancelled = false;
    let restore: string | undefined;

    function currentProfile(): string | undefined {
        const value = hub.read(profileKey).value;
        return typeof value === "string" && value ? value : undefined;
    }

    function issue(value: string, description: string) {
        void hub.operate(profileKey, value, { kind: "policy", id: policyId });
        options.onRun?.(description, [profileKey]);
    }

    function takeover(baseline: string) {
        stage = "active";
        restore = baseline;
        issue(profile, `合盖电源策略运行：切换性能模式到 ${profile}`);
    }

    function close() {
        if (stage !== "idle") return;
        cancelled = false;
        restore = undefined;
        const baseline = currentProfile();
        if (!baseline) {
            stage = "waiting";
            return;
        }
        takeover(baseline);
    }

    function open() {
        if (stage === "idle") return;
        const wasCancelled = cancelled;
        const saved = restore;
        stage = "idle";
        cancelled = false;
        restore = undefined;
        if (wasCancelled || !saved) return;
        issue(saved, `开盖电源策略运行：恢复性能模式 ${saved}`);
    }

    const offLid = hub.onObservation(lidKey, (event) => {
        if (event.value === true) close();
        else if (event.value === false) open();
    });

    const offProfile = hub.onObservation(profileKey, (event) => {
        if (stage !== "waiting" || cancelled) return;
        if (typeof event.value !== "string" || !event.value) return;
        takeover(event.value);
    });

    const offIntent = hub.onIntent(profileKey, (intent) => {
        if (stage === "idle") return;
        if (intent.origin.kind === "policy" && intent.origin.id === policyId) return;
        cancelled = true;
        restore = undefined;
    });

    if (hub.read(lidKey).value === true) close();

    return {
        dispose() {
            offLid();
            offProfile();
            offIntent();
            stage = "idle";
            cancelled = false;
            restore = undefined;
        },
    };
}
