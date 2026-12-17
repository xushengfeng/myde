/**
 * 桌面空闲检测：记录最近一次用户输入，超过配置的时长后进入空闲状态并触发回调。
 * 时间源由调用方注入（生产走 clock.ts，测试可用虚拟时钟）。
 */

export const DEFAULT_IDLE_LOCK_MS = 5 * 60_000;
const MAX_IDLE_LOCK_MS = 24 * 60 * 60_000;

/** 归一无操作自动锁屏时间（毫秒）；0 表示关闭 */
export function normalizeIdleLockMs(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_IDLE_LOCK_MS;
    if (value <= 0) return 0;
    return Math.min(MAX_IDLE_LOCK_MS, Math.max(1, Math.round(value)));
}

export interface IdleTriggerInput {
    /** 空闲秒数；<=0 取消该 promptId 的注册 */
    t: number;
    /** 触发时写入 desktop[].idle.id 的标识 */
    promptId: string;
}

export type IdleTriggerChange =
    | { type: "set"; promptId: string; added: boolean }
    | { type: "removed"; promptId: string; existed: boolean }
    | { type: "cleared"; promptIds: string[] };

export interface IdleTriggerStore {
    /** 注册/更新/取消一个空闲触发；null 清空全部 */
    register(value: unknown): IdleTriggerChange;
    /** 当前所有注册（按注册顺序） */
    list(): Array<{ promptId: string; t: number }>;
    /** 当前空闲秒数变化时调用，返回本次新触发的 promptId（按注册顺序） */
    poll(seconds: number): string[];
    /** 用户输入/非空闲时重置本周期已触发记录 */
    reset(): void;
}

/**
 * 按空闲秒数触发任意时长的订阅。
 * 同一 promptId 重复注册覆盖阈值；注册持久保留，每个空闲周期达到阈值触发一次。
 */
export function createIdleTriggerStore(): IdleTriggerStore {
    const thresholds = new Map<string, number>();
    const fired = new Set<string>();

    return {
        register(value) {
            if (value === null) {
                const promptIds = [...thresholds.keys()];
                thresholds.clear();
                fired.clear();
                return { type: "cleared", promptIds };
            }
            if (typeof value !== "object" || value === null || Array.isArray(value)) {
                throw new Error("idleTime: 参数应为 { t, promptId } 或 null");
            }
            const { t, promptId } = value as { t?: unknown; promptId?: unknown };
            if (typeof promptId !== "string" || promptId === "") {
                throw new Error("idleTime: promptId 必须是非空字符串");
            }
            if (typeof t !== "number" || !Number.isFinite(t)) {
                throw new Error("idleTime: t 必须是有限数字秒数");
            }
            if (t <= 0) {
                const existed = thresholds.delete(promptId);
                fired.delete(promptId);
                return { type: "removed", promptId, existed };
            }
            const added = !thresholds.has(promptId);
            thresholds.set(promptId, t);
            fired.delete(promptId);
            return { type: "set", promptId, added };
        },
        list() {
            return [...thresholds].map(([promptId, t]) => ({ promptId, t }));
        },
        poll(seconds) {
            if (seconds <= 0) {
                fired.clear();
                return [];
            }
            const triggered: string[] = [];
            for (const [promptId, t] of [...thresholds]) {
                if (fired.has(promptId) || seconds < t) continue;
                fired.add(promptId);
                triggered.push(promptId);
            }
            return triggered;
        },
        reset() {
            fired.clear();
        },
    };
}

export interface IdleTrackerOptions {
    getTimeoutMs: () => number;
    now: () => number;
    delay: (ms: number, cb: () => void) => () => void;
    /** 空闲状态翻转（初始会先通知一次 false） */
    onIdleChange?: (idle: boolean) => void;
    /** 空闲秒数（初始会先通知一次 0）；每秒变化时通知，抑制期间为 0 */
    onIdleSecondsChange?: (seconds: number) => void;
    /** 从非空闲变为空闲时触发，用于空闲自动锁屏 */
    onIdle?: () => void;
}

export interface IdleTracker {
    readonly idle: boolean;
    readonly inhibited: boolean;
    /** 距最近一次输入的整秒数；抑制期间为 0 */
    readonly idleSeconds: number;
    /** 任意用户输入 */
    activity(): void;
    /** 配置的时长变化后重新按最近输入时间计算 */
    refresh(): void;
    /** Wayland 客户端持有 idle inhibitor 时暂停空闲；释放后重新计时 */
    setInhibited(inhibited: boolean): void;
    dispose(): void;
}

export function createIdleTracker(op: IdleTrackerOptions): IdleTracker {
    let lastActivity = op.now();
    let idle = false;
    let inhibited = false;
    let idleSeconds = 0;
    let cancel: (() => void) | undefined;
    let tickCancel: (() => void) | undefined;
    let disposed = false;

    function clearTimer() {
        cancel?.();
        cancel = undefined;
    }

    function clearTick() {
        tickCancel?.();
        tickCancel = undefined;
    }

    function setSeconds(next: number) {
        next = Math.max(0, Math.floor(next));
        if (idleSeconds === next) return;
        idleSeconds = next;
        op.onIdleSecondsChange?.(idleSeconds);
    }

    function scheduleTick() {
        clearTick();
        if (disposed || inhibited) return;
        const elapsed = Math.max(0, op.now() - lastActivity);
        // 浮点虚拟时刻可能落在整秒边界内侧极近处；至少等 1ms，避免 0 延迟自我续排
        const wait = Math.max(1, 1000 - (elapsed % 1000));
        tickCancel = op.delay(wait, () => {
            tickCancel = undefined;
            if (disposed || inhibited) return;
            setSeconds(Math.floor(Math.max(0, op.now() - lastActivity) / 1000));
            scheduleTick();
        });
    }

    function setIdle(next: boolean) {
        if (idle === next) return;
        idle = next;
        op.onIdleChange?.(idle);
    }

    function trigger() {
        clearTimer();
        if (disposed || idle) return;
        setIdle(true);
        op.onIdle?.();
    }

    function schedule() {
        clearTimer();
        if (disposed || inhibited) return;
        const timeout = op.getTimeoutMs();
        if (!(timeout > 0)) {
            setIdle(false);
            return;
        }
        const elapsed = Math.max(0, op.now() - lastActivity);
        const remaining = timeout - elapsed;
        if (remaining <= 0) {
            trigger();
            return;
        }
        cancel = op.delay(remaining, () => {
            cancel = undefined;
            if (disposed) return;
            const current = op.getTimeoutMs();
            if (!(current > 0)) {
                setIdle(false);
                return;
            }
            if (Math.max(0, op.now() - lastActivity) < current) {
                schedule();
                return;
            }
            trigger();
        });
    }

    op.onIdleChange?.(false);
    op.onIdleSecondsChange?.(0);
    schedule();
    scheduleTick();

    return {
        get idle() {
            return idle;
        },
        get inhibited() {
            return inhibited;
        },
        get idleSeconds() {
            return idleSeconds;
        },
        activity() {
            if (disposed) return;
            lastActivity = op.now();
            setIdle(false);
            setSeconds(0);
            schedule();
            scheduleTick();
        },
        refresh() {
            if (disposed) return;
            const timeout = op.getTimeoutMs();
            if (!(timeout > 0)) {
                clearTimer();
                setIdle(false);
                return;
            }
            if (inhibited) {
                clearTimer();
                return;
            }
            const elapsed = Math.max(0, op.now() - lastActivity);
            if (elapsed >= timeout) {
                trigger();
                return;
            }
            setIdle(false);
            schedule();
        },
        setInhibited(next) {
            if (disposed || inhibited === next) return;
            inhibited = next;
            clearTimer();
            clearTick();
            if (inhibited) {
                // 已经进入空闲/锁屏的不因后来申请的 inhibit 撤销；只是不再继续计时。
                setSeconds(0);
                return;
            }
            // 抑制结束从当前重新计时，避免长时间播放后立刻进入空闲。
            lastActivity = op.now();
            setSeconds(0);
            if (idle) return;
            schedule();
            scheduleTick();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            clearTimer();
            clearTick();
        },
    };
}
