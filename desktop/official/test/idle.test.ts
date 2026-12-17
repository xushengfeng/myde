import { describe, expect, it } from "vitest";
import { createIdleTracker, createIdleTriggerStore, DEFAULT_IDLE_LOCK_MS, normalizeIdleLockMs } from "../src/idle";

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
        expect(clock.pending).toBe(1);
        tracker.dispose();
        expect(clock.pending).toBe(0);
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

    it("空闲秒数每秒更新，输入归零，关闭自动锁屏后仍计数", () => {
        const clock = createFakeClock();
        let timeout = 0;
        const seconds: number[] = [];
        const tracker = createIdleTracker({
            getTimeoutMs: () => timeout,
            now: clock.now,
            delay: clock.delay,
            onIdleSecondsChange: (value) => seconds.push(value),
        });

        expect(tracker.idleSeconds).toBe(0);
        expect(seconds).toEqual([0]);
        clock.advance(999);
        expect(tracker.idleSeconds).toBe(0);
        clock.advance(1);
        expect(tracker.idleSeconds).toBe(1);
        clock.advance(2500);
        expect(tracker.idleSeconds).toBe(3);
        expect(seconds).toEqual([0, 1, 2, 3]);

        tracker.activity();
        expect(tracker.idleSeconds).toBe(0);
        clock.advance(1500);
        expect(tracker.idleSeconds).toBe(1);

        timeout = 5000;
        tracker.refresh();
        clock.advance(500);
        expect(tracker.idleSeconds).toBe(2);
        timeout = 0;
        tracker.refresh();
        clock.advance(1000);
        expect(tracker.idleSeconds).toBe(3);
        expect(seconds).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);

        tracker.dispose();
        clock.advance(5000);
        expect(seconds).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
    });

    it("inhibit 期间空闲秒数保持 0，释放后重新计数", () => {
        const clock = createFakeClock();
        const seconds: number[] = [];
        const tracker = createIdleTracker({
            getTimeoutMs: () => 10_000,
            now: clock.now,
            delay: clock.delay,
            onIdleSecondsChange: (value) => seconds.push(value),
        });

        clock.advance(2500);
        expect(tracker.idleSeconds).toBe(2);
        tracker.setInhibited(true);
        expect(tracker.idleSeconds).toBe(0);
        clock.advance(5000);
        expect(tracker.idleSeconds).toBe(0);
        expect(seconds).toEqual([0, 1, 2, 0]);

        tracker.setInhibited(false);
        clock.advance(1000);
        expect(tracker.idleSeconds).toBe(1);
        expect(seconds).toEqual([0, 1, 2, 0, 1]);
        tracker.dispose();
    });

    it("idleTime 注册任意秒数阈值，每个空闲周期按阈值触发一次", () => {
        const store = createIdleTriggerStore();
        expect(store.register({ t: 2, promptId: "a" })).toEqual({ type: "set", promptId: "a", added: true });
        expect(store.register({ t: 1, promptId: "b" })).toEqual({ type: "set", promptId: "b", added: true });
        expect(store.list()).toEqual([
            { promptId: "a", t: 2 },
            { promptId: "b", t: 1 },
        ]);
        expect(store.poll(1)).toEqual(["b"]);
        expect(store.poll(2)).toEqual(["a"]);
        expect(store.poll(3)).toEqual([]);
        // 输入后重新开始周期
        expect(store.poll(0)).toEqual([]);
        expect(store.poll(1)).toEqual(["b"]);
        expect(store.poll(2)).toEqual(["a"]);
        // 同 promptId 覆盖阈值，t<=0 取消
        expect(store.register({ t: 5, promptId: "a" })).toEqual({ type: "set", promptId: "a", added: false });
        expect(store.poll(3)).toEqual([]);
        expect(store.poll(5)).toEqual(["a"]);
        expect(store.register({ t: 0, promptId: "a" })).toEqual({ type: "removed", promptId: "a", existed: true });
        expect(store.poll(10)).toEqual([]);
        store.register({ t: 3, promptId: "c" });
        expect(store.register(null)).toEqual({ type: "cleared", promptIds: ["b", "c"] });
        expect(store.list()).toEqual([]);
        expect(store.poll(20)).toEqual([]);
    });

    it("idleTime 参数校验", () => {
        const store = createIdleTriggerStore();
        expect(() => store.register("bad")).toThrow();
        expect(() => store.register({ t: 1, promptId: "" })).toThrow();
        expect(() => store.register({ t: Number.NaN, promptId: "a" })).toThrow();
    });

    it("归一配置值并保留 0 表示关闭", () => {
        expect(normalizeIdleLockMs(0)).toBe(0);
        expect(normalizeIdleLockMs(-1)).toBe(0);
        expect(normalizeIdleLockMs("bad")).toBe(DEFAULT_IDLE_LOCK_MS);
        expect(normalizeIdleLockMs(1234.6)).toBe(1235);
    });
});
