import { describe, expect, it } from "vitest";
import { createIdleTracker, DEFAULT_IDLE_LOCK_MS, normalizeIdleLockMs } from "../src/idle";

function createFakeClock() {
    let now = 0;
    let seq = 0;
    const timers = new Map<number, { at: number; cb: () => void }>();
    return {
        now: () => now,
        delay: (ms: number, cb: () => void) => {
            const id = ++seq;
            timers.set(id, { at: now + ms, cb });
            return () => {
                timers.delete(id);
            };
        },
        advance(ms: number) {
            const target = now + ms;
            for (;;) {
                let next: [number, { at: number; cb: () => void }] | undefined;
                for (const entry of timers) {
                    if (entry[1].at > target) continue;
                    if (!next || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[0] < next[0])) {
                        next = entry;
                    }
                }
                if (!next) break;
                timers.delete(next[0]);
                now = next[1].at;
                next[1].cb();
            }
            now = target;
        },
        get pending() {
            return timers.size;
        },
    };
}

describe("桌面空闲检测", () => {
    it("无输入达到时长后进入空闲，只触发一次", () => {
        const clock = createFakeClock();
        const changes: boolean[] = [];
        let fired = 0;
        const tracker = createIdleTracker({
            getTimeoutMs: () => 1000,
            now: clock.now,
            delay: clock.delay,
            onIdleChange: (idle) => changes.push(idle),
            onIdle: () => fired++,
        });

        expect(changes).toEqual([false]);
        expect(tracker.idle).toBe(false);
        clock.advance(999);
        expect(tracker.idle).toBe(false);
        expect(fired).toBe(0);
        clock.advance(1);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);
        expect(changes).toEqual([false, true]);

        clock.advance(10_000);
        expect(fired).toBe(1);
        tracker.dispose();
    });

    it("输入会取消空闲并重新计时", () => {
        const clock = createFakeClock();
        const changes: boolean[] = [];
        let fired = 0;
        const tracker = createIdleTracker({
            getTimeoutMs: () => 1000,
            now: clock.now,
            delay: clock.delay,
            onIdleChange: (idle) => changes.push(idle),
            onIdle: () => fired++,
        });

        clock.advance(800);
        tracker.activity();
        clock.advance(999);
        expect(tracker.idle).toBe(false);
        expect(fired).toBe(0);
        clock.advance(1);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);

        tracker.activity();
        expect(tracker.idle).toBe(false);
        expect(changes).toEqual([false, true, false]);
        clock.advance(1000);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(2);
        tracker.dispose();
    });

    it("修改时长会按最近输入重新计算，关闭后不再空闲", () => {
        const clock = createFakeClock();
        let timeout = 1000;
        const changes: boolean[] = [];
        let fired = 0;
        const tracker = createIdleTracker({
            getTimeoutMs: () => timeout,
            now: clock.now,
            delay: clock.delay,
            onIdleChange: (idle) => changes.push(idle),
            onIdle: () => fired++,
        });

        clock.advance(600);
        timeout = 500;
        tracker.refresh();
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);

        timeout = 2000;
        tracker.refresh();
        expect(tracker.idle).toBe(false);
        clock.advance(1399);
        expect(tracker.idle).toBe(false);
        clock.advance(1);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(2);

        timeout = 0;
        tracker.refresh();
        expect(tracker.idle).toBe(false);
        clock.advance(10_000);
        expect(tracker.idle).toBe(false);
        expect(fired).toBe(2);
        expect(clock.pending).toBe(0);
        tracker.dispose();
    });

    it("inhibit 暂停空闲，释放后重新计时；已空闲不因抑制撤销", () => {
        const clock = createFakeClock();
        let fired = 0;
        const tracker = createIdleTracker({
            getTimeoutMs: () => 1000,
            now: clock.now,
            delay: clock.delay,
            onIdle: () => fired++,
        });

        clock.advance(600);
        tracker.setInhibited(true);
        expect(tracker.inhibited).toBe(true);
        clock.advance(10_000);
        expect(tracker.idle).toBe(false);
        expect(fired).toBe(0);
        // 抑制期间输入不报错，仍保持抑制
        tracker.activity();
        expect(tracker.idle).toBe(false);
        tracker.setInhibited(false);
        expect(tracker.inhibited).toBe(false);
        clock.advance(999);
        expect(tracker.idle).toBe(false);
        clock.advance(1);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);

        // 已经空闲后申请 suppress 不会把 idle 撤销，也不会重复触发
        tracker.setInhibited(true);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);
        tracker.setInhibited(false);
        expect(tracker.idle).toBe(true);
        expect(fired).toBe(1);
        tracker.activity();
        expect(tracker.idle).toBe(false);
        tracker.dispose();
    });

    it("归一配置值并保留 0 表示关闭", () => {
        expect(normalizeIdleLockMs(0)).toBe(0);
        expect(normalizeIdleLockMs(-1)).toBe(0);
        expect(normalizeIdleLockMs("bad")).toBe(DEFAULT_IDLE_LOCK_MS);
        expect(normalizeIdleLockMs(1234.6)).toBe(1235);
    });
});
