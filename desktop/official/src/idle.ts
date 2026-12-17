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

export interface IdleTrackerOptions {
    getTimeoutMs: () => number;
    now: () => number;
    delay: (ms: number, cb: () => void) => () => void;
    /** 空闲状态翻转（初始会先通知一次 false） */
    onIdleChange?: (idle: boolean) => void;
    /** 从非空闲变为空闲时触发，用于空闲自动锁屏 */
    onIdle?: () => void;
}

export interface IdleTracker {
    readonly idle: boolean;
    readonly inhibited: boolean;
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
    let cancel: (() => void) | undefined;
    let disposed = false;

    function clearTimer() {
        cancel?.();
        cancel = undefined;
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
    schedule();

    return {
        get idle() {
            return idle;
        },
        get inhibited() {
            return inhibited;
        },
        activity() {
            if (disposed) return;
            lastActivity = op.now();
            setIdle(false);
            schedule();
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
            if (inhibited) {
                // 已经进入空闲/锁屏的不因后来申请的 inhibit 撤销；只是不再继续计时。
                return;
            }
            // 抑制结束从当前重新计时，避免长时间播放后立刻进入空闲。
            lastActivity = op.now();
            if (idle) return;
            schedule();
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            clearTimer();
        },
    };
}
