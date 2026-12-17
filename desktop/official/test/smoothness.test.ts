import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { DesktopRunner } from "../../../src/test_runner/desktop_runner";
import {
    formatReport,
    type MotionWindow,
    motionStats,
    responseLatencies,
    type SmoothnessReport,
} from "../../../src/test_runner/smoothness";
import { VirtualFrameRecorder } from "./smoothness_virtual";
import { pauseClock, resetDesktop, startMockDesktop, stepClock } from "./window/helpers";

const META = 4;
const ALT = 1;
const SETTINGS = "internal:settings";

/**
 * “输入到第一帧变化”的容忍上限。
 *
 * 虚拟时钟下每帧固定 1000/60ms；缓动前几帧像素变化可能低于判定阈值，
 * 这里给到 6 帧左右的上限，超过说明动画没有从输入开始，而是在等定时器/延迟。
 */
const RESPONSE_LIMIT_MS = 100;

let desktop: DesktopRunner;

/**
 * 官方桌面动画的确定性逐帧测试。
 *
 * 用 mock 桌面 + 虚拟时钟推进每一帧后截图，时间轴确定、不依赖真实合成帧率和 rAF 抖动。
 * 判定仍来自逐帧像素变化：动画分散到多帧（peakShare）、持续跨度（spanMs）、
 * 不长时间停顿（maxStall）、输入后第一帧就变化（responseLatencies）、方向可反转。
 *
 * 真实合成链路的推流/采样由 `src/test_runner/smoothness.test.ts` 单独验证。
 */
async function prepareDesktop() {
    await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(SETTINGS)})`);
    await resetDesktop(desktop);
    await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
}

function logReport(name: string, report: SmoothnessReport, window: MotionWindow = {}) {
    console.log(`\n[${name}] 采样 ${report.sampling.fps.toFixed(1)} fps\n${formatReport(report, window)}`);
}

function latenciesOf(report: SmoothnessReport) {
    return Object.fromEntries(responseLatencies(report).map((item) => [item.label, item.latencyMs] as const)) as Record<
        string,
        number | undefined
    >;
}

function expectResponded(latency: number | undefined, message: string) {
    expect(latency, message).toBeTypeOf("number");
    expect(latency, message).toBeLessThanOrEqual(RESPONSE_LIMIT_MS);
}

/** 采样太慢时报告的“帧”不代表真实动画，先挡住这种无效结论。 */
function expectUsableSampling(report: SmoothnessReport) {
    expect(report.sampling.fps, "采样率过低，无法判断动画是否平滑").toBeGreaterThan(15);
}

/**
 * 动画中途允许的最大停顿。
 *
 * 虚拟时钟下帧间隔固定；允许偶发一帧没达到变化阈值，但不允许整段停住。
 */
function expectNoStall(report: SmoothnessReport, stats: ReturnType<typeof motionStats>, message: string) {
    const limit = Math.max(120, report.sampling.intervalMedianMs * 7);
    expect(stats.maxStallMs, `${message}（上限 ${limit.toFixed(0)}ms）`).toBeLessThanOrEqual(limit);
}

describe("official desktop smoothness", () => {
    beforeAll(async () => {
        // 安静模式：不产生示例通知/Mpris/互联提示等一次性浮层
        desktop = await startMockDesktop({ quiet: true });
    });

    beforeEach(async () => {
        await prepareDesktop();
    });

    afterEach(async () => {
        await prepareDesktop();
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("启动器开关：按键立即到位，不留下中间帧", { timeout: 60000 }, async () => {
        // 只看顶部区域：启动器滑入/滑出的变化都集中在这里
        const recorder = await VirtualFrameRecorder.start(desktop, {
            region: { x: 0, y: 0, width: 4000, height: 400 },
            flow: false,
        });
        await recorder.advance(120);
        const openAt = recorder.mark("open");
        await desktop.key("Space", { modifiers: ALT });
        await recorder.advance(380);
        const closeAt = recorder.mark("close");
        await desktop.key("Space", { modifiers: ALT });
        await recorder.advance(400);
        const report = await recorder.stop();
        logReport("launcher", report);

        expectUsableSampling(report);
        const latency = latenciesOf(report);
        expectResponded(latency.open, "按下 Alt+Space 后画面应很快变化");
        expectResponded(latency.close, "再按一次后画面应很快变化");

        const opening = motionStats(report, { fromMs: openAt - 20, toMs: closeAt - 20 });
        const closing = motionStats(report, { fromMs: closeAt - 20 });
        for (const [phase, stats] of [
            ["展开", opening],
            ["收起", closing],
        ] as const) {
            // 按键开关搜索直接跳到端点，不播放多帧过渡
            expect(stats.activeFrames, `${phase}应在一帧内到位`).toBeGreaterThanOrEqual(1);
            expect(stats.activeFrames, `${phase}不应有额外中间帧`).toBeLessThanOrEqual(2);
            expect(stats.peakShare, `${phase}单帧变化占比应接近一次完整切换`).toBeGreaterThan(0.6);
        }
    });

    it("全局预览进入/退出：动画分散、不跳变", { timeout: 60000 }, async () => {
        const enter = await VirtualFrameRecorder.start(desktop, { flow: false });
        await enter.advance(120);
        const enterAt = enter.mark("enter");
        await desktop.key("Tab", { modifiers: META });
        await enter.advance(450);
        const enterReport = await enter.stop();
        logReport("overview-enter", enterReport);

        // 预览里启动器输入框会拿到焦点，Escape 会先被它消费（只失焦），先手动失焦
        await desktop.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()");
        const exit = await VirtualFrameRecorder.start(desktop, { flow: false });
        await exit.advance(120);
        const exitAt = exit.mark("exit");
        await desktop.key("Escape");
        await exit.advance(450);
        const exitReport = await exit.stop();
        logReport("overview-exit", exitReport);

        for (const [name, report, markAt] of [
            ["进入预览", enterReport, enterAt],
            ["退出预览", exitReport, exitAt],
        ] as const) {
            expectUsableSampling(report);
            const stats = motionStats(report, { fromMs: markAt - 20 });
            expectResponded(latenciesOf(report)[name === "进入预览" ? "enter" : "exit"], `${name}没有立即响应`);
            // 320ms 的缩放/位移动画，95% 运动量至少跨过半个动画时长
            expect(stats.activeFrames, `${name}几乎没有中间帧`).toBeGreaterThanOrEqual(5);
            expect(stats.spanMs, `${name}动画持续时间太短，像瞬间切过去`).toBeGreaterThanOrEqual(150);
            expect(stats.peakShare, `${name}单帧变化占比过高，看起来是跳变`).toBeLessThanOrEqual(0.5);
            expectNoStall(report, stats, `${name}动画中间停顿过长`);
        }
    });

    it("切屏动画平滑，且中途反向立即响应", { timeout: 60000 }, async () => {
        type ScreenSample = { t: number; x: number };
        const sampleScreens = async () => {
            const current = await desktop.evaluate<{ id: string; x: number }[]>(
                "__mydeTest.state().screens.map((screen) => ({ id: screen.id, x: screen.visual.x }))",
            );
            return current;
        };
        let normalId = "";
        const normalSamples: ScreenSample[] = [];
        const normal = await VirtualFrameRecorder.start(desktop, {
            flow: false,
            onFrame: async (t) => {
                for (const screen of await sampleScreens()) {
                    if (screen.id === normalId) normalSamples.push({ t, x: screen.x });
                }
            },
        });
        normalId = (await sampleScreens()).find((screen) => screen.x === 0)?.id ?? "";
        if (normalSamples.length === 0) normalSamples.push({ t: 0, x: 0 });
        await normal.advance(120);
        const normalAt = normal.mark("switch");
        await desktop.key("ArrowLeft", { modifiers: META });
        await normal.advance(600);
        const normalReport = await normal.stop();
        logReport("screen-switch", normalReport);

        expectUsableSampling(normalReport);
        expectResponded(latenciesOf(normalReport).switch, "切屏输入后画面应很快开始移动");
        const whole = motionStats(normalReport, { fromMs: normalAt - 20 });
        // 320ms 的横滑动画至少跨过半个时长，而不是一帧切过去
        expect(whole.activeFrames, "切屏动画几乎没有中间帧").toBeGreaterThanOrEqual(5);
        expect(whole.spanMs, "切屏动画持续时间太短").toBeGreaterThanOrEqual(100);
        expect(whole.peakShare, "切屏动画单帧变化占比过高").toBeLessThanOrEqual(0.5);
        expectNoStall(normalReport, whole, "切屏动画中间停顿过长");
        // 去右屏时原屏幕整体左移
        const beforeSwitch = normalSamples.filter((s) => s.t <= normalAt).at(-1)?.x ?? 0;
        const afterSwitch = normalSamples.at(-1)?.x ?? 0;
        expect(afterSwitch - beforeSwitch, "切到右屏时内容应整体左移").toBeLessThan(-1000);

        // 回到起始屏，等动画结束
        await desktop.key("ArrowRight", { modifiers: META });
        await stepClock(desktop, 600);

        const targetId = normalId;
        const samples: ScreenSample[] = [];
        const interrupted = await VirtualFrameRecorder.start(desktop, {
            flow: false,
            onFrame: async (t) => {
                const screen = (await sampleScreens()).find((item) => item.id === targetId);
                if (screen) samples.push({ t, x: screen.x });
            },
        });
        await interrupted.advance(120);
        const leftAt = interrupted.mark("left");
        await desktop.key("ArrowLeft", { modifiers: META });
        // 320ms 动画进行到约 1/3 时反向
        await interrupted.advance(110);
        const rightAt = interrupted.mark("right");
        await desktop.key("ArrowRight", { modifiers: META });
        await interrupted.advance(500);
        const report = await interrupted.stop();
        logReport("screen-interrupt", report);

        expectUsableSampling(report);
        const latency = latenciesOf(report);
        expectResponded(latency.left, "切屏输入后画面应很快开始移动");
        expectResponded(latency.right, "打断后画面应继续更新，而不是停住等上一段动画");

        // 方向用逐帧屏幕位移判断，不看整段净位移：反向后的前几帧可能仍在走上一段
        const beforeLeft = samples.filter((s) => s.t <= leftAt).at(-1)?.x ?? 0;
        const atRight = samples.filter((s) => s.t <= rightAt).at(-1)?.x ?? beforeLeft;
        expect(atRight - beforeLeft, "第一次切屏应向左移动").toBeLessThan(-100);

        const afterReverse = samples.filter((s) => s.t > rightAt);
        const deltas = afterReverse.map((s, i) => ({
            t: s.t,
            dx: s.x - (i === 0 ? atRight : afterReverse[i - 1].x),
        }));
        const movingRight = deltas.filter((d) => d.dx > 0);
        const movingLeft = deltas.filter((d) => d.dx < 0);
        expect(movingRight.length, "打断后画面没有再往右移动").toBeGreaterThanOrEqual(3);
        const lastLeftAt = movingLeft.length > 0 ? Math.max(...movingLeft.map((d) => d.t)) : rightAt;
        // 真正可打断的实现会在一两帧内停止向左；等上一段 320ms 动画放完再反向会超过这个上限
        expect(lastLeftAt - rightAt, "反向被推迟到上一段动画结束之后").toBeLessThanOrEqual(200);
        const flipAt = movingRight[0].t;
        expect(flipAt - rightAt, "打断后没有及时改方向").toBeLessThanOrEqual(250);
        const flipped = samples.filter((s) => s.t >= flipAt);
        expect((flipped.at(-1)?.x ?? atRight) - (flipped[0]?.x ?? atRight), "反向阶段应向右移动").toBeGreaterThan(40);

        // 打断点不能出现单帧跳变：整段运动仍应分散在多帧
        const overall = motionStats(report);
        expect(overall.peakShare, "反向过程出现单帧跳变").toBeLessThanOrEqual(0.4);
        expectNoStall(report, overall, "反向过程中间停顿过长");
    });

    it("拖拽窗口跟手：连续输入持续响应、反向立即生效", { timeout: 60000 }, async () => {
        // 直接用内部设置窗口，不依赖搜索/外部应用；标题栏可以直接拖
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        await pauseClock(desktop);
        await desktop.evaluate(`__mydeTest.openSettings({ rect: { left: 600, top: 400, width: 64, height: 64 } })`);
        await stepClock(desktop, 900);
        const titlebar = await desktop.evaluate<{ x: number; y: number; width: number; height: number } | null>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${SETTINGS}']");
                const bar = root?.querySelector("[data-client-titlebar]");
                if (!bar) return null;
                const r = bar.getBoundingClientRect();
                return { x: r.left, y: r.top, width: r.width, height: r.height };
            })()
        `);
        expect(titlebar, "设置窗口应该有客户端样式标题栏").toBeTruthy();
        if (!titlebar) return;
        const startX = titlebar.x + titlebar.width / 2;
        const startY = titlebar.y + titlebar.height / 2;

        const recorder = await VirtualFrameRecorder.start(desktop, {});
        await recorder.advance(120);
        const downAt = recorder.mark("down");
        await desktop.mouse({ type: "down", x: startX, y: startY });
        for (let i = 1; i <= 10; i++) {
            await desktop.mouse({ type: "move", x: startX + i * 20, y: startY });
            await recorder.frame();
        }
        const reverseAt = recorder.mark("reverse");
        for (let i = 9; i >= -10; i--) {
            await desktop.mouse({ type: "move", x: startX + i * 20, y: startY });
            await recorder.frame();
        }
        const upAt = recorder.mark("up");
        await desktop.mouse({ type: "up", x: startX - 200, y: startY });
        const report = await recorder.stop();
        logReport("window-drag", report);

        expectUsableSampling(report);
        const latency = latenciesOf(report);
        expectResponded(latency.down, "按下标题栏后窗口应很快跟手");
        expectResponded(latency.reverse, "反向拖动应立即改变方向");

        const forward = motionStats(report, { fromMs: downAt - 20, toMs: reverseAt - 1 });
        const backward = motionStats(report, { fromMs: reverseAt - 1, toMs: upAt });
        // 连续拖动期间不应该有“输入了但画面没动”的采样帧
        expect(forward.activeRatio, "向右拖动过程中出现静止帧").toBeGreaterThanOrEqual(0.6);
        expect(backward.activeRatio, "向左拖动过程中出现静止帧").toBeGreaterThanOrEqual(0.6);
        expect(forward.flow.x, "向右拖动时内容应右移").toBeGreaterThan(0);
        expect(backward.flow.x, "反向拖动后内容应左移").toBeLessThan(0);
        // 跟手是逐帧小位移，单帧吃掉大部分运动说明出现了跳变
        expect(forward.peakShare, "拖动过程出现跳变").toBeLessThanOrEqual(0.4);
        expect(backward.peakShare, "反向拖动出现跳变").toBeLessThanOrEqual(0.4);
        expectNoStall(report, forward, "向右拖动过程中停顿过长");
        expectNoStall(report, backward, "向左拖动过程中停顿过长");
    });
});
