// @vitest-environment happy-dom
/**
 * 统一盒动画（frame_box 机器）确定性测试：打断=换方向重开恒定时长、
 * 收尾钩子链式合并、换轨/取消（rebase）后旧时间线不打新状态。
 * 虚拟司机 120Hz 泵帧，逐帧断言不抖动。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installVirtualClock, type VirtualClock } from "../src/clock";
import { type BoxHost, cancelWindowBoxTransition, startWindowBoxTransition } from "../src/frame_box";
import type { WindowBox, WindowBoxState } from "../src/window_frame";

const DT = 1000 / 120;

let clock: VirtualClock;

beforeEach(() => {
    clock = installVirtualClock(0);
});

afterEach(() => {
    clock.uninstall();
});

function step(ms: number): void {
    for (let done = 0; done < ms; done += DT) clock.stepFrame(DT);
}

function setup() {
    const writes: WindowBox[] = [];
    let current: WindowBox = { left: 0, top: 0, width: 100, height: 100 };
    const state: WindowBoxState = { centered: false, pausedCentering: false };
    const host: BoxHost = {
        handle: "w1",
        current: () => current,
        write: (box) => {
            current = { ...box };
            writes.push({ ...box });
        },
    };
    return { host, state, writes, currentBox: () => current };
}

describe("统一盒动画（frame_box 机器）", () => {
    it("换轨（rebase）：旧时间线不打新状态，盒照常走到新目标、收尾照常触发", () => {
        const { host, state, currentBox } = setup();
        // 第一段：100×100 → 800×600
        startWindowBoxTransition(host, state, { left: 0, top: 0, width: 800, height: 600 });
        step(60);
        const mid = currentBox();
        expect(mid.width, "途中朝大目标走").toBeGreaterThan(100);
        expect(mid.width, "途中还没到").toBeLessThan(800);

        // 换轨（接管跟屏的语义）：取消旧动画、从当前值重开一段到新目标
        cancelWindowBoxTransition(state);
        let finished = false;
        startWindowBoxTransition(
            host,
            state,
            { left: 0, top: 0, width: 400, height: 300 },
            { onFinish: () => (finished = true) },
        );
        const atRebase = currentBox();
        step(400);
        const done = currentBox();
        // 回归点：旧时间线在 180ms 处跑完时，若把新齿轮的 state.gear 清掉，
        // 新动画的写全被挡、盒冻结在换轨点附近——这里必须走到新目标
        expect(Math.abs(done.width - 400), "换轨后走到新目标宽").toBeLessThan(2);
        expect(Math.abs(done.height - 300), "换轨后走到新目标高").toBeLessThan(2);
        expect(atRebase.width, "换轨点在途中（不是从头）").toBeGreaterThan(100);
        expect(finished, "新一段的收尾照常触发").toBe(true);
    });

    it("打断不丢收尾钩子：两段的 onFinish 都跑，先旧后新", () => {
        const { host, state, currentBox } = setup();
        const events: string[] = [];
        startWindowBoxTransition(
            host,
            state,
            { left: 0, top: 0, width: 800, height: 600 },
            {
                onFinish: () => events.push("first"),
            },
        );
        step(30);
        startWindowBoxTransition(
            host,
            state,
            { left: 0, top: 0, width: 200, height: 150 },
            {
                onFinish: () => events.push("second"),
            },
        );
        step(400);
        expect(Math.abs(currentBox().width - 200), "打断=换方向重开，走到新目标").toBeLessThan(2);
        expect(events, "收尾链式合并，不被后一段顶掉").toEqual(["first", "second"]);
    });

    it("打断=恒定时长：最后一次目标变更后固定 180ms 结束，中途仍在途中", () => {
        const { host, state, currentBox } = setup();
        startWindowBoxTransition(host, state, { left: 0, top: 0, width: 800, height: 600 });
        step(60);
        startWindowBoxTransition(host, state, { left: 0, top: 0, width: 300, height: 220 });
        // 第二次打断后 150ms：按恒定时长还在途中
        step(150);
        const mid = currentBox();
        expect(Math.abs(mid.width - 300), "150ms 时还在途中").toBeGreaterThan(1);
        // 再走完余量：必须已落定（不许拖过最后一次打断 + 180ms）
        step(80);
        const done = currentBox();
        expect(Math.abs(done.width - 300), "最后一次打断 + 恒定时长走完").toBeLessThan(2);
    });
});
