import { afterEach, describe, expect, it } from "vitest";
import { createAnimationGear, delay, installVirtualClock, nextFrame, now, type VirtualClock } from "../src/clock";

let clock: VirtualClock | undefined;

afterEach(() => {
    clock?.uninstall();
    clock = undefined;
});

describe("虚拟时钟", () => {
    it("延迟在精确虚拟时刻按（时刻，排程序）顺序触发，取消生效", () => {
        clock = installVirtualClock(0);
        const order: string[] = [];
        delay(10, () => order.push("a"));
        delay(10, () => order.push("b"));
        delay(20, () => {
            order.push("c");
            delay(5, () => order.push("d"));
        });
        const cancel = delay(15, () => order.push("x"));
        cancel();
        clock.advance(15);
        expect(order).toEqual(["a", "b"]);
        clock.advance(10);
        expect(order).toEqual(["a", "b", "c", "d"]);
        expect(clock.now()).toBe(25);
    });

    it("advance 只触发延迟；stepFrame 过帧并执行帧回调", () => {
        clock = installVirtualClock(0);
        const frames: number[] = [];
        nextFrame(() => frames.push(clock?.now() ?? -1));
        clock.advance(5);
        expect(frames).toEqual([]);
        clock.stepFrame(5);
        expect(frames).toEqual([10]);
    });

    it("帧回调续排的下一帧才跑", () => {
        clock = installVirtualClock(0);
        const frames: number[] = [];
        const tick = () => {
            frames.push(clock?.now() ?? -1);
            if (frames.length < 3) nextFrame(tick);
        };
        nextFrame(tick);
        clock.stepFrame(10);
        clock.stepFrame(10);
        clock.stepFrame(10);
        expect(frames).toEqual([10, 20, 30]);
    });

    it("齿轮吃虚拟时间：120Hz 步进值精确、完成回调只触发一次", () => {
        clock = installVirtualClock(0);
        const updates: Array<{ at: number; p: number }> = [];
        const gear = createAnimationGear({ p: 0 });
        gear.setUpdateCallback(({ p }) => updates.push({ at: clock?.now() ?? -1, p }));
        let completed = 0;
        gear.moveTo({ p: 1 }, { duration: 200, map: (t) => t, onComplete: () => completed++ });

        const dt = 1000 / 120;
        for (let i = 0; i < 20; i++) clock.stepFrame(dt);
        expect(completed, "200ms 没走完不应完成").toBe(0);
        for (let i = 0; i < 5; i++) clock.stepFrame(dt);
        expect(completed, "200ms 走完应完成一次").toBe(1);
        clock.stepFrame(dt);
        expect(completed).toBe(1);
        // 每个采样点都精确落在线性插值上
        for (const u of updates) expect(u.p).toBeCloseTo(Math.min(1, u.at / 200), 4);
        expect(updates.at(-1)?.p).toBe(1);
    });

    it("delay 与齿轮同钟：超时在帧之前触发（stepFrame 先推进时间）", () => {
        clock = installVirtualClock(0);
        const order: string[] = [];
        delay(5, () => order.push("timer"));
        const gear = createAnimationGear({ p: 0 });
        gear.setUpdateCallback(() => {
            if (!order.includes("frame")) order.push("frame");
        });
        gear.moveTo({ p: 1 }, { duration: 30, map: (t) => t });
        // moveTo 会同步回调一次初值；断言的是 stepFrame 内部「先延迟后帧」的顺序
        order.length = 0;
        clock.stepFrame(10);
        expect(order).toEqual(["timer", "frame"]);
    });

    it("uninstall 恢复真实司机", async () => {
        clock = installVirtualClock(0);
        clock.uninstall();
        clock = undefined;
        expect(now()).toBeGreaterThan(1_600_000_000_000);
        await new Promise<void>((resolve) => {
            delay(1, () => resolve());
        });
    });
});
