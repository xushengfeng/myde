// @vitest-environment happy-dom
/**
 * 启动链确定性测试：mock 窗口（假 toplevel）+ 虚拟司机 120Hz 泵帧 + DOM 版 LaunchHost。
 * 不启动桌面/真实应用，事件时刻完全由测试控制——这是 frame 单独 DOM 测试的启动半。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installVirtualClock, type VirtualClock } from "../src/clock";
import { LaunchController, type PendingLaunch } from "../src/launch_controller";
import type { ClientWindowFrame } from "../src/window_frame";
import { createDomLaunchHost, createFakeScreens, makeFakeFrame } from "./launch_harness";
import { MockWindowSource } from "./mock_window";

const DT = 1000 / 120;
const START_RECT = { left: 100, top: 200, width: 64, height: 64 };
/** 800×600 在 1280×800 工作区里的居中落点 */
const TARGET_BOX = { left: 240, top: 100, width: 800, height: 600 };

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

function stepUntil(cond: () => boolean, budgetMs = 8000): void {
    for (let done = 0; done < budgetMs && !cond(); done += DT) clock.stepFrame(DT);
    expect(cond(), "应在预算内达成").toBe(true);
}

function setup() {
    const { host, records } = createDomLaunchHost();
    const screens = createFakeScreens();
    const launch = new LaunchController(screens.port, host);
    return { launch, host, records, screens };
}

function beginDefault(launch: LaunchController): { state: PendingLaunch; frame: ClientWindowFrame } {
    const frame = makeFakeFrame();
    const state = launch.begin(frame, "App", undefined, { ...START_RECT }, "mock-app", "mock.app", 800, 600);
    return { state, frame };
}

describe("启动链（mock 窗口 + 虚拟司机）", () => {
    it("按下回弹后起飞：盒从图标矩形飞向居中落点，屏停稳即支配", () => {
        const { launch, records, screens } = setup();
        const { state, frame } = beginDefault(launch);
        expect(state.phase).toBe("press");
        expect(records.panels.map((p) => p.name)).toEqual(["App"]);

        // intro（按下 130 + 回弹 180）播完进飞行
        stepUntil(() => state.phase === "flying");
        // 起飞盒 = 图标矩形
        expect(records.boxes[0]).toMatchObject(START_RECT);

        // 飞行 240ms 结束、屏停稳：支配进 embedded；还没有窗口，留着等
        stepUntil(() => state.phase === "embedded");
        expect(frame.pending, "还没有窗口").toBe(true);
        expect(launch.states()).toContain(state);
        // 落点 = 工作区居中的 800×600
        expect(records.boxes.at(-1)).toMatchObject(TARGET_BOX);
        // 屏停稳不再要求重新支配；占位屏已建
        expect(screens.createdScreens.length).toBeGreaterThanOrEqual(2);
    });

    it("intro 按压：图标逐帧压下回弹，帧序列非零（点击反馈确定性断言）", () => {
        const { launch, records } = setup();
        beginDefault(launch);
        const panel = records.panels[0].panel;
        const scaleOf = () => {
            const match = panel.el.style.transform.match(/scale\(([\d.]+)\)/);
            return match ? Number.parseFloat(match[1]) : 1;
        };
        // 按下 130ms：scale 1 → 0.86；回弹 180ms：0.86 → 1
        const samples: number[] = [];
        for (let done = 0; done < 320; done += DT) {
            clock.stepFrame(DT);
            samples.push(scaleOf());
        }
        expect(new Set(samples).size, "按压段有多帧不同值（不是冻结）").toBeGreaterThan(3);
        expect(Math.min(...samples), "压下去过").toBeLessThan(0.9);
        expect(samples.at(-1), "回弹回来到接近原大").toBeGreaterThan(0.98);
    });

    it("窗口晚到：mock 事件驱动认领，首帧 buffer 触发 mask 替换与收尾", () => {
        const { launch, records, screens } = setup();
        const { state, frame } = beginDefault(launch);
        stepUntil(() => state.phase === "embedded");
        expect(state.revealed).toBe(false);

        // mock 窗口在飞行落地后才创建；事件回调扮演 attach 的最小胶水
        const source = new MockWindowSource({
            onCreated: (info) => {
                expect(launch.claim(info), "认领匹配").toBe(state);
                state.winHandle = info.handle;
                frame.handle = info.handle;
                frame.pending = false;
                screens.setWindowScreen(info.handle, state.screen);
            },
            onBuffer: (info, buffer) => {
                frame.surfaceWidth = buffer.width;
                frame.surfaceHeight = buffer.height;
                launch.notifySized(frame);
            },
        });
        const win = source.create({ appid: "mock.app", title: "App", width: 800, height: 600 });
        expect(state.claimed).toBe(true);

        // 首帧 buffer 到达：mask 替换 + 盒 resize 同段 180ms
        const buffer = win.commit("checker");
        expect(buffer.width).toBe(800);
        expect(buffer.height).toBe(600);
        stepUntil(() => state.revealed);

        // 收尾：mask 移除、焦点交给窗口、启动状态清空
        expect(frame.mask).toBeUndefined();
        expect(records.focused).toEqual([win.info.handle]);
        expect(launch.states()).toHaveLength(0);
    });

    it("永不首帧：取消按钮淡入；取消杀进程树并回收占位屏", async () => {
        const { launch, records, screens } = setup();
        const { state, frame } = beginDefault(launch);
        await launch.spawn(state, "mock-app");
        stepUntil(() => state.phase === "embedded");

        // 空槽落地：取消按钮 220ms 淡入
        step(260);
        expect(frame.killBtn?.el.style.pointerEvents).toBe("auto");

        // 取消：还没有窗口 → 杀进程树 → 关闭淡出后回收
        launch.cancel(state);
        expect(records.killedPids).toEqual([4242]);
        step(300);
        expect(launch.states()).toHaveLength(0);
        expect(screens.discards.length).toBe(1);
    });

    it("屏幕被接管：飞入转跟屏追踪，追平后支配", () => {
        const { launch, records, screens } = setup();
        const { state } = beginDefault(launch);
        stepUntil(() => state.phase === "flying");
        step(60);

        // 飞行中手势接管：这一帧后转跟屏
        expect(state.trackScreen).toBe(false);
        screens.setTakeover(true);
        stepUntil(() => state.trackScreen === true);
        screens.setTakeover(false);

        // 追平齿轮（剩余飞行时间或屏过渡 320ms）跑完后支配
        stepUntil(() => state.phase === "embedded");
        expect(records.slotTransforms.length, "接管后槽跟屏写过 transform").toBeGreaterThan(0);
    });
});
