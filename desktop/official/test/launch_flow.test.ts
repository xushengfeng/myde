// @vitest-environment happy-dom
/**
 * 启动链确定性测试：mock 窗口（假 toplevel）+ 虚拟司机 120Hz 泵帧 + DOM 版 LaunchHost。
 * 不启动桌面/真实应用，事件时刻完全由测试控制——这是 frame 单独 DOM 测试的启动半。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installVirtualClock, type VirtualClock } from "../src/clock";
import { LaunchController, type PendingLaunch } from "../src/launch_controller";
import type { ClientWindowFrame, WindowBox } from "../src/window_frame";
import { createDomLaunchHost, createFakeScreens, frameResizeEvent, makeFakeFrame } from "./launch_harness";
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

    it("飞行逐帧连续：无冻结、单调逼近落点，落地后静止", () => {
        const { launch, host, records } = setup();
        const { state, frame } = beginDefault(launch);
        stepUntil(() => state.phase === "flying");

        // 逐帧采样飞行盒（起飞盒已写入）；e2e 采样版的「有中间帧/无停顿」在此确定化
        const samples: WindowBox[] = [{ ...(host.currentFrameBox(frame) as WindowBox) }];
        while (state.phase === "flying") {
            clock.stepFrame(DT);
            samples.push({ ...(host.currentFrameBox(frame) as WindowBox) });
        }
        expect(samples.length, "飞行段应有多帧（120Hz × 240ms）").toBeGreaterThanOrEqual(10);

        const distOf = (b: WindowBox) =>
            Math.hypot(
                b.left - TARGET_BOX.left,
                b.top - TARGET_BOX.top,
                b.width - TARGET_BOX.width,
                b.height - TARGET_BOX.height,
            );
        const startDist = distOf(samples[0]);
        for (let i = 1; i < samples.length; i++) {
            const prev = samples[i - 1];
            const cur = samples[i];
            expect(distOf(cur), "飞行逐帧单调逼近落点（无来回抖动）").toBeLessThanOrEqual(distOf(prev));
            const stepPx = Math.max(
                Math.abs(cur.left - prev.left),
                Math.abs(cur.top - prev.top),
                Math.abs(cur.width - prev.width),
                Math.abs(cur.height - prev.height),
            );
            expect(stepPx, "单帧位移有界（无跳变）").toBeLessThan(startDist / 2);
            if (i < samples.length - 2) {
                expect(stepPx, "飞行中间帧不冻结（无停顿）").toBeGreaterThan(0);
            }
        }
        expect(distOf(samples.at(-1)!), "飞行落在目标盒").toBeLessThan(1);

        // 落地后静止：动画结束不再写盒、盒值不变（e2e「静止期」的启动半）
        step(20);
        const settled = { ...(host.currentFrameBox(frame) as WindowBox) };
        const writes = records.boxes.length;
        step(300);
        expect(host.currentFrameBox(frame), "落地后盒保持不变").toEqual(settled);
        expect(records.boxes.length, "落地后不再有盒写入").toBe(writes);
    });

    it("飞行中 resize：打断=换方向重开恒定时长，中心留在轨道上不突变", () => {
        const { launch, host, screens } = setup();
        const { state, frame } = beginDefault(launch);
        // 支配先按住：专测飞行中的 resize 语义（落定交接另有用例）
        screens.setSettled(false);
        stepUntil(() => state.phase === "flying");
        const startCenter = {
            x: START_RECT.left + START_RECT.width / 2,
            y: START_RECT.top + START_RECT.height / 2,
        };
        const targetCenter = { x: TARGET_BOX.left + TARGET_BOX.width / 2, y: TARGET_BOX.top + TARGET_BOX.height / 2 };
        frame.semantic.appDecorated = true;
        frame.pending = false;

        // 飞行中窗口到达：首帧带真实尺寸（比默认目标大），尺寸线换目标重开
        frameResizeEvent(host, frame, 1000, 700);
        launch.notifySized(frame);
        const outer1 = frame.semantic.toOuterSize({ width: 1000, height: 700 });
        const outer2 = frame.semantic.toOuterSize({ width: 800, height: 500 });

        const centers: { x: number; y: number }[] = [];
        const sample = () => {
            const box = host.currentFrameBox(frame)!;
            centers.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
            return box;
        };
        for (let i = 0; i < 18; i++) {
            clock.stepFrame(DT);
            sample();
        }
        const widthBefore = host.currentFrameBox(frame)!.width;
        expect(Math.abs(widthBefore - outer1.width), "第一次 resize 朝目标走").toBeLessThan(100);

        // 第二次 resize（尺寸不同的换帧）：打断=从当前值换方向，重开一段恒定时长
        frameResizeEvent(host, frame, 800, 500);
        launch.notifySized(frame);
        const widthAtInterrupt = host.currentFrameBox(frame)!.width;
        expect(widthAtInterrupt, "打断时还没到第一次目标，可以换方向").toBeGreaterThan(outer2.width);

        for (let i = 0; i < 18; i++) {
            clock.stepFrame(DT);
            sample();
        }
        const midWidth = host.currentFrameBox(frame)!.width;
        expect(midWidth, "换方向：朝小目标走").toBeLessThan(widthAtInterrupt);
        expect(Math.abs(midWidth - outer2.width), "最后一次 resize + 150ms 还在途中（恒定 180ms）").toBeGreaterThan(1);

        for (let i = 0; i < 8; i++) {
            clock.stepFrame(DT);
            sample();
        }
        const doneBox = host.currentFrameBox(frame)!;
        expect(Math.abs(doneBox.width - outer2.width), "最后一次 resize + 恒定时长走完").toBeLessThan(2);
        expect(Math.abs(doneBox.height - outer2.height), "最后一次 resize + 恒定时长走完").toBeLessThan(2);

        // 中心全程在轨道上单调逼近落点：resize 不使中心突变
        for (let i = 1; i < centers.length; i++) {
            expect(centers[i].x, "中心 x 在轨道上单调（不突变）").toBeGreaterThanOrEqual(centers[i - 1].x);
            expect(centers[i].y, "中心 y 在轨道上单调（不突变）").toBeGreaterThanOrEqual(centers[i - 1].y);
            expect(centers[i].x, "中心不越过目标").toBeLessThanOrEqual(targetCenter.x + 1);
            expect(centers[i].y, "中心不越过目标").toBeLessThanOrEqual(targetCenter.y + 1);
        }
        expect(centers[0].x, "从起点出发").toBeGreaterThanOrEqual(startCenter.x - 1);
        expect(
            Math.hypot(centers.at(-1)!.x - targetCenter.x, centers.at(-1)!.y - targetCenter.y),
            "落到目标中心",
        ).toBeLessThan(2);
    });

    it("支配交接不随 resize：落定不打断尺寸动画，仍按最后一次 resize + 恒定时长结束", () => {
        const { launch, host } = setup();
        const { state, frame } = beginDefault(launch);
        stepUntil(() => state.phase === "flying");
        frame.semantic.appDecorated = true;
        frame.pending = false;

        // 飞行末段 resize：40ms 后落定支配
        for (let i = 0; i < 24; i++) clock.stepFrame(DT);
        frameResizeEvent(host, frame, 600, 500);
        launch.notifySized(frame);
        const outer = frame.semantic.toOuterSize({ width: 600, height: 500 });

        const centers: { x: number; y: number }[] = [];
        for (let i = 0; i < 18; i++) {
            clock.stepFrame(DT);
            const box = host.currentFrameBox(frame)!;
            centers.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
        }
        expect(state.phase, "飞行 240ms 后落定支配").toBe("embedded");
        const midWidth = host.currentFrameBox(frame)!.width;
        expect(Math.abs(midWidth - outer.width), "最后一次 resize + 150ms 还在途中").toBeGreaterThan(1);

        for (let i = 0; i < 5; i++) {
            clock.stepFrame(DT);
            const box = host.currentFrameBox(frame)!;
            centers.push({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
        }
        const doneBox = host.currentFrameBox(frame)!;
        expect(Math.abs(doneBox.width - outer.width), "最后一次 resize + ~190ms 走完（支配没重开动画）").toBeLessThan(
            2,
        );
        expect(Math.abs(doneBox.height - outer.height), "最后一次 resize + ~190ms 走完（支配没重开动画）").toBeLessThan(
            2,
        );

        // 支配交接前后中心连续（不跳）
        for (let i = 1; i < centers.length; i++) {
            expect(
                Math.hypot(centers[i].x - centers[i - 1].x, centers[i].y - centers[i - 1].y),
                "中心逐帧连续",
            ).toBeLessThan(5);
        }
    });

    it("mask 渐隐独立：飞行中 resize 不打断、不回弹", () => {
        const { launch, host } = setup();
        const { state, frame } = beginDefault(launch);
        stepUntil(() => state.phase === "flying");
        const maskOpacity = () => Number.parseFloat(frame.mask?.el.style.opacity ?? "1");

        // 首帧：mask 开始自管渐隐（固定时长）
        frame.semantic.appDecorated = true;
        frame.pending = false;
        frameResizeEvent(host, frame, 800, 600);
        launch.notifySized(frame);
        expect(maskOpacity(), "渐隐从 1 开始").toBe(1);
        step(50);
        const mid = maskOpacity();
        expect(mid, "渐隐进行中").toBeLessThan(0.99);
        expect(mid, "渐隐进行中").toBeGreaterThan(0.01);

        // 中途 resize（尺寸不同的换帧）：mask 不受影响，不回弹、继续渐隐
        frameResizeEvent(host, frame, 1000, 700);
        launch.notifySized(frame);
        expect(maskOpacity(), "resize 不把 mask 拉回不透明").toBeLessThanOrEqual(mid + 0.001);

        // 渐隐走完：mask 摘掉，状态收尾
        step(200);
        expect(frame.mask, "渐隐完成后 mask 摘掉").toBeUndefined();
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

    it("直建启动状态不参与认领：同应用近同时开的第二个窗口不得共用第一个窗口的 frame", () => {
        const { launch } = setup();
        // 直建 frame 启动（beginTopLevelLaunch 的语义）：状态生来就带着真实窗口
        const frame = makeFakeFrame("w1");
        const state = launch.begin(frame, "App", undefined, { ...START_RECT }, "", "mock.app", 800, 600, undefined, {
            intro: false,
            screen: "view-0",
        });
        state.winHandle = frame.handle;
        // 同应用第二个窗口在启动收尾前到达：不得认领到第一个窗口的启动状态（state.frame
        // 就是 w1 的 frame——认领走 attachWindowToLaunch 会把两个窗口塞进同一个 frame）
        const source = new MockWindowSource({});
        const second = source.create({ appid: "mock.app", title: "App 2", width: 800, height: 600 });
        expect(launch.claim(second.info), "直建状态不参与认领").toBeUndefined();
        // 启动动画照常：状态仍在收尾队列里
        expect(launch.states()).toContain(state);

        // 对照：还没有窗口的占位启动（launchApp 的语义）仍可被认领
        const placeholder = makeFakeFrame("pending-1");
        const pendingState = launch.begin(
            placeholder,
            "App3",
            undefined,
            { ...START_RECT },
            "mock-app3",
            "mock.app",
            800,
            600,
        );
        const third = source.create({ appid: "mock.app", title: "App 3", width: 800, height: 600 });
        expect(launch.claim(third.info), "占位状态照常可认领").toBe(pendingState);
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
