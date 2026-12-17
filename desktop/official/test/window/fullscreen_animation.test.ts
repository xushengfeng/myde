import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DesktopRunner } from "../../../../src/test_runner/desktop_runner";
import {
    backgroundEffectAppPath,
    frameBox,
    launchMock,
    pauseClock,
    resetDesktop,
    startMockDesktop,
    state,
    stepClock,
    waitState,
    windowByAppid,
} from "./helpers";

const run = it;

/** 内容画布和它应该铺满的内容区之间允许的误差（CSS px） */
const FIT_TOLERANCE = 2;

type ContentSample = {
    phase: "maximized" | "fullscreen";
    t: number;
    frameRect: { x: number; y: number; w: number; h: number };
    contentTop: number;
    contentSize: { w: number; h: number };
    canvasRect: { x: number; y: number; w: number; h: number } | null;
    ghostSize: { w: number; h: number } | null;
    contentOpacity: number;
    ghostOpacity: number;
};

let desktop: DesktopRunner;

beforeAll(async () => {
    desktop = await startMockDesktop();
});

afterAll(async () => {
    if (desktop) await desktop.close();
});

/** 按 120Hz 步进虚拟时钟并逐帧采样 */
const sampleFrames = (frames: number) =>
    desktop.evaluate<ContentSample[]>(`
        (() => {
            window.__contentSamples ??= [];
            const dt = 1000 / 120;
            const start = __desktopMock.clock.now();
            for (let i = 1; i <= ${frames}; i++) {
                __desktopMock.clock.stepFrame(dt);
                const now = __desktopMock.clock.now();
                const t = now - start;
                (() => {
                    const frame = document.querySelector("[data-client-frame]:not([data-pending-frame])");
                    if (!frame) return;
                    const content = frame.querySelector("[data-frame-body]");
                    const canvas = content?.querySelector("canvas");
                    const phase = frame.hasAttribute("data-fullscreen")
                        ? "fullscreen"
                        : frame.hasAttribute("data-maximized")
                          ? "maximized"
                          : null;
                    if (!phase || !content) return;
                    const inlineOpacity = (el) =>
                        el.style.opacity === "" ? 1 : Number.parseFloat(el.style.opacity) || 0;
                    const computedOpacity = (el) => {
                        const value = Number.parseFloat(getComputedStyle(el).opacity);
                        return Number.isFinite(value) ? value : 1;
                    };
                    const f = frame.getBoundingClientRect();
                    const c = canvas ? canvas.getBoundingClientRect() : null;
                    const ghost =
                        [...frame.querySelectorAll("canvas")].find((el) => !el.closest("[data-frame-body]")) ?? null;
                    window.__contentSamples.push({
                        phase,
                        t,
                        frameRect: { x: f.left, y: f.top, w: f.width, h: f.height },
                        contentTop: Number.parseFloat(content.style.top) || 0,
                        contentSize: {
                            w: Number.parseFloat(content.style.width) || 0,
                            h: Number.parseFloat(content.style.height) || 0,
                        },
                        canvasRect: c ? { x: c.left, y: c.top, w: c.width, h: c.height } : null,
                        ghostSize: ghost ? { w: ghost.width, h: ghost.height } : null,
                        contentOpacity: canvas ? computedOpacity(canvas) : 1,
                        ghostOpacity: ghost ? inlineOpacity(ghost) : 0,
                    });
                })();
            }
            return [...window.__contentSamples];
        })()
    `);

function expectContentFitsFrame(samples: ContentSample[], label: string) {
    for (const sample of samples) {
        if (!sample.canvasRect) continue;
        const expectedHeight = sample.frameRect.h - sample.contentTop;
        const where = `${label} @${sample.t.toFixed(0)}ms (${sample.phase})`;
        expect(
            Math.abs(sample.canvasRect.w - sample.frameRect.w),
            `${where}：内容宽度没有跟随外框`,
        ).toBeLessThanOrEqual(FIT_TOLERANCE);
        expect(Math.abs(sample.canvasRect.h - expectedHeight), `${where}：内容高度没有跟随内容区`).toBeLessThanOrEqual(
            FIT_TOLERANCE,
        );
        expect(
            Math.abs(sample.canvasRect.y - (sample.frameRect.y + sample.contentTop)),
            `${where}：内容顶部没有贴住内容区`,
        ).toBeLessThanOrEqual(FIT_TOLERANCE);
        // resize 硬切：没有旧内容快照层
        expect(sample.ghostSize, `${where}：不应有旧内容快照`).toBeNull();
    }
}

async function runFullscreenCycle(appid: string, env: Record<string, string>) {
    await resetDesktop(desktop);
    await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");

    const win = await launchMock(desktop, {
        appid,
        width: 480,
        height: 360,
        env: { DECORATED: "1", SIZE_MODE: "configure", ...env },
    });
    await waitState(desktop, (next) => windowByAppid(next, appid)?.painted === true);
    await pauseClock(desktop);
    await desktop.evaluate("window.__contentSamples = []");
    await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(win.handle)})`);
    await stepClock(desktop, 500);
    const maximized = await waitState(desktop, (next) => {
        const current = windowByAppid(next, appid);
        return !!current && current.maximized && !current.resizing;
    });
    expect(windowByAppid(maximized, appid)?.maximized).toBe(true);

    await desktop.evaluate(`__mydeTest.toggleFullscreen(${JSON.stringify(win.handle)})`);
    await sampleFrames(120);
    await desktop.evaluate(`__mydeTest.toggleFullscreen(${JSON.stringify(win.handle)})`);
    const samples = await sampleFrames(120);

    const settled = await state(desktop);
    const current = windowByAppid(settled, appid);
    expect(current?.maximized).toBe(true);
    expect(current?.fullscreen).toBe(false);
    expect(current?.resizing).toBe(false);

    return { handle: win.handle, samples };
}

describe("全屏动画", () => {
    run("最大化 → 全屏 → 最大化时，内容始终铺满动画中的外框", { timeout: 60000 }, async () => {
        const { handle, samples } = await runFullscreenCycle("fullscreen-anim", {});
        expect(samples.length, "没有采到动画帧").toBeGreaterThan(10);
        expect(
            samples.some((sample) => sample.phase === "fullscreen"),
            "没有采到全屏阶段",
        ).toBe(true);
        // resize 硬切：全程没有旧内容快照，内容层不变透明
        for (const sample of samples) {
            expect(sample.contentOpacity, `@${sample.t.toFixed(0)}ms 内容层不应变透明`).toBeGreaterThan(0.99);
        }

        expectContentFitsFrame(samples, "全屏动画");

        // 结束后客户端已经提交新尺寸，不应再保留拉伸或 surface 淡化
        const contentStyle = await desktop.evaluate<{ transform: string; fading: boolean; opacity: number }>(`
            (() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                const content = frame?.querySelector("[data-frame-body]");
                const canvas = content?.querySelector("canvas");
                const opacity = canvas ? Number.parseFloat(getComputedStyle(canvas).opacity) : 1;
                return {
                    transform: content?.style.transform ?? "",
                    fading: content?.hasAttribute("data-content-fade") ?? false,
                    opacity,
                };
            })()
        `);
        expect(contentStyle.transform).toBe("");
        expect(contentStyle.fading).toBe(false);
        expect(contentStyle.opacity).toBe(1);
    });

    run("半透明窗口尺寸过渡不改内容透明度", { timeout: 60000 }, async () => {
        const { samples } = await runFullscreenCycle("fullscreen-alpha", { ALPHA: "128" });
        // 硬切：没有快照/淡化参与，半透明窗口的合成 alpha 就是它自己像素的 alpha
        for (const sample of samples) {
            expect(sample.ghostSize, `@${sample.t.toFixed(0)}ms 不应有旧内容快照`).toBeNull();
            expect(sample.contentOpacity, `@${sample.t.toFixed(0)}ms 内容层不应变透明`).toBeGreaterThan(0.99);
        }

        expectContentFitsFrame(samples, "半透明全屏动画");
    });

    run("背景模糊窗口尺寸过渡时模糊层保持不透明", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        await desktop.evaluate(`
            __mydeTest.launchApp({
                exec: ${JSON.stringify(backgroundEffectAppPath())},
                name: "Background Effect",
                appid: "background_effect_test",
            })
        `);
        const opened = await waitState(
            desktop,
            (next) => windowByAppid(next, "background_effect_test")?.painted === true,
        );
        const win = windowByAppid(opened, "background_effect_test");
        if (!win) throw new Error("background_effect 窗口没有出现");
        await desktop.waitFor(
            `(() => {
                const content = document.querySelector("[data-client-frame] [data-frame-body]");
                return !!content && !!content.querySelector("[data-background-blur]");
            })()`,
            5000,
        );
        await desktop.waitFor("__mydeTest.state().launches.length === 0", 5000);
        await pauseClock(desktop);

        const samples = await desktop.evaluate<
            {
                t: number;
                width: number;
                ghost: boolean;
                surfaceOpacity: number | null;
                blur: boolean;
                blurOpacity: number | null;
                blurEffectiveOpacity: number | null;
                blurFilter: string | null;
            }[]
        >(`
                (() => {
                    const samples = [];
                    const dt = 1000 / 120;
                    const number = (value) => {
                        const parsed = Number.parseFloat(value);
                        return Number.isFinite(parsed) ? parsed : null;
                    };
                    const read = (t) => {
                        const frame = document.querySelector("[data-client-frame]:not([data-pending-frame])");
                        if (!frame) return;
                        const content = frame.querySelector("[data-frame-body]");
                        const canvas = content?.querySelector("canvas");
                        const ghost = [...frame.querySelectorAll("canvas")].find((el) => !el.closest("[data-frame-body]")) ?? null;
                        const blur = content?.querySelector("[data-background-blur]") ?? null;
                        let effectiveOpacity = null;
                        if (blur) {
                            effectiveOpacity = 1;
                            for (let node = blur; node; node = node.parentElement) {
                                const value = number(getComputedStyle(node).opacity);
                                if (value !== null) effectiveOpacity *= value;
                                if (node === frame) break;
                            }
                        }
                        samples.push({
                            t,
                            width: frame.getBoundingClientRect().width,
                            ghost: !!ghost,
                            surfaceOpacity: canvas ? number(getComputedStyle(canvas).opacity) : null,
                            blur: !!blur,
                            blurOpacity: blur ? number(getComputedStyle(blur).opacity) : null,
                            blurEffectiveOpacity: effectiveOpacity,
                            blurFilter: blur ? getComputedStyle(blur).backdropFilter : null,
                        });
                    };
                    const start = __desktopMock.clock.now();
                    __mydeTest.toggleMaximize(${JSON.stringify(win.handle)});
                    for (let i = 1; i <= 120; i++) {
                        __desktopMock.clock.stepFrame(dt);
                        read(__desktopMock.clock.now() - start);
                    }
                    __mydeTest.toggleMaximize(${JSON.stringify(win.handle)});
                    for (let i = 1; i <= 120; i++) {
                        __desktopMock.clock.stepFrame(dt);
                        read(__desktopMock.clock.now() - start);
                    }
                    return samples;
                })()
            `);
        expect(samples.length, "应该采到尺寸过渡").toBeGreaterThan(10);
        for (const sample of samples) {
            expect(sample.ghost, `@${sample.t.toFixed(0)}ms 模糊窗口不应使用 ghost 快照`).toBe(false);
            expect(sample.blur, `@${sample.t.toFixed(0)}ms 模糊层不应消失`).toBe(true);
            expect(sample.blurFilter, `@${sample.t.toFixed(0)}ms 模糊层应保持生效`).not.toBe("none");
            expect(sample.blurOpacity, `@${sample.t.toFixed(0)}ms 模糊层自身不应变透明`).toBe(1);
            expect(sample.blurEffectiveOpacity, `@${sample.t.toFixed(0)}ms 模糊层及祖先不应变透明`).toBeCloseTo(1, 3);
            expect(sample.surfaceOpacity, `@${sample.t.toFixed(0)}ms surface 不应淡化`).toBeCloseTo(1, 3);
        }
        const widths = samples.map((sample) => sample.width);
        expect(Math.max(...widths) - Math.min(...widths), "最大化/恢复应该真的发生尺寸变化").toBeGreaterThan(200);
    });

    run("恢复动画中途进入全屏仍然铺满整块输出", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        const win = await launchMock(desktop, {
            appid: "fullscreen-mid",
            width: 480,
            height: 360,
            env: { DECORATED: "1", SIZE_MODE: "configure" },
        });
        await waitState(desktop, (next) => windowByAppid(next, "fullscreen-mid")?.painted === true);
        await pauseClock(desktop);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(win.handle)})`);
        await stepClock(desktop, 500);
        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(win.handle)})`);
        await stepClock(desktop, 40);
        const mid = await state(desktop);
        expect(windowByAppid(mid, "fullscreen-mid")?.resizing, "应该还在恢复动画里").toBe(true);
        await desktop.evaluate(`__mydeTest.toggleFullscreen(${JSON.stringify(win.handle)})`);
        await stepClock(desktop, 500);
        const full = await state(desktop);
        const current = windowByAppid(full, "fullscreen-mid");
        expect(current?.fullscreen).toBe(true);
        expect(current?.resizing).toBe(false);

        const rect = await frameBox(desktop, win.handle);
        expect(rect).toBeTruthy();
        expect(rect?.x).toBe(0);
        expect(rect?.y).toBe(0);
        expect(rect?.width).toBe(full.stage.width);
        expect(rect?.height).toBe(full.stage.height);
    });
});
