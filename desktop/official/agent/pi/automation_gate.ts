import type { AgentAutomationEvent } from "../../src/agent_protocol";

export const AUTOMATION_WINDOW_MS = 3_000;

export interface AutomationGateOptions {
    windowMs?: number;
    now?: () => number;
    onRelease: (event: AgentAutomationEvent) => void;
}

/**
 * adapter 侧 automation 放行窗口。
 *
 * 桌面不知道 automation 和某个 state 值是否因果对应；adapter 只在某个值最终给到 AI 时
 * 记录放行，并放行时间窗口内影响同一 key 的 automation（先到或后到都支持）。
 */
export class AutomationGate {
    private readonly windowMs: number;
    private readonly now: () => number;
    private readonly onRelease: (event: AgentAutomationEvent) => void;
    private readonly recentReleases = new Map<string, number>();
    private readonly pending = new Map<number, { event: AgentAutomationEvent; timer: ReturnType<typeof setTimeout> }>();
    private seq = 0;

    constructor(options: AutomationGateOptions) {
        this.windowMs = options.windowMs ?? AUTOMATION_WINDOW_MS;
        this.now = options.now ?? Date.now;
        this.onRelease = options.onRelease;
    }

    handleAutomation(event: AgentAutomationEvent): void {
        const at = event.at;
        if (event.keys.some((key) => this.hasRecentRelease(key, at))) {
            this.onRelease(event);
            return;
        }
        const id = ++this.seq;
        const timer = setTimeout(() => {
            this.pending.delete(id);
        }, this.windowMs);
        timer.unref?.();
        this.pending.set(id, { event, timer });
    }

    recordRelease(keys: Iterable<string>, at = this.now()): void {
        const released = [...new Set([...keys].filter((key) => typeof key === "string" && key))];
        if (released.length === 0) return;
        for (const key of released) this.recentReleases.set(key, at);
        this.prune(at);
        const keySet = new Set(released);
        for (const [id, item] of [...this.pending]) {
            if (!item.event.keys.some((key) => keySet.has(key))) continue;
            if (Math.abs(at - item.event.at) > this.windowMs) continue;
            clearTimeout(item.timer);
            this.pending.delete(id);
            this.onRelease(item.event);
        }
    }

    clear(): void {
        for (const item of this.pending.values()) clearTimeout(item.timer);
        this.pending.clear();
        this.recentReleases.clear();
    }

    dispose(): void {
        this.clear();
    }

    private hasRecentRelease(key: string, at: number): boolean {
        const releasedAt = this.recentReleases.get(key);
        if (releasedAt === undefined) return false;
        if (Math.abs(at - releasedAt) <= this.windowMs) return true;
        if (at - releasedAt > this.windowMs) this.recentReleases.delete(key);
        return false;
    }

    private prune(at: number): void {
        const cutoff = at - this.windowMs;
        for (const [key, releasedAt] of this.recentReleases) {
            if (releasedAt < cutoff) this.recentReleases.delete(key);
        }
    }
}
