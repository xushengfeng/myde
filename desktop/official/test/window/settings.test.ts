import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { resetDesktop, state } from "./helpers";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry);
const run = hasBuild ? it : it.skip;

const SETTINGS = "internal:settings";

let desktop: DesktopRunner;

const closeSettings = () => desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(SETTINGS)})`);

describe("设置窗口", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    beforeEach(async () => {
        await closeSettings();
        await resetDesktop(desktop);
    });

    afterEach(async () => {
        await closeSettings();
        await resetDesktop(desktop);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("从图标启动并飞入，落地后露出设置内容", { timeout: 30000 }, async () => {
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        // 先开始采样，再打开设置：飞行时间很短，轮询状态可能错过中间帧
        await desktop.evaluate(`
            (() => {
                window.__settingsLaunchSamples = [];
                const started = performance.now();
                const tick = () => {
                    const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                    const rect = el?.getBoundingClientRect();
                    window.__settingsLaunchSamples.push({
                        t: performance.now() - started,
                        width: rect?.width ?? 0,
                        mask: !!el?.querySelector("[data-desktop-ui='pending-frame']"),
                    });
                    if (performance.now() - started < 3000) requestAnimationFrame(tick);
                };
                requestAnimationFrame(tick);
            })()
        `);
        await desktop.evaluate(`
            __mydeTest.openSettings({
                rect: { left: 600, top: 400, width: 64, height: 64 },
            })
        `);

        await desktop.waitFor("__mydeTest.state().launches.length === 0", 10000);
        await desktop.waitFor(
            `!document.querySelector("[data-internal-window='${SETTINGS}'] [data-desktop-ui='pending-frame']")`,
            5000,
        );
        const samples = await desktop.evaluate<{ t: number; width: number; mask: boolean }[]>(
            "window.__settingsLaunchSamples ?? []",
        );
        const widths = samples.flatMap((sample) => (sample.width > 0 ? [sample.width] : []));
        expect(widths.length).toBeGreaterThan(5);
        expect(Math.min(...widths), "飞入时窗口还比最终尺寸小").toBeLessThan(500);
        expect(
            samples.some((sample) => sample.mask),
            "飞入期间由启动 mask 盖住设置内容",
        ).toBe(true);

        const opened = await state(desktop);
        const win = opened.windows.find((item) => item.handle === SETTINGS);
        expect(win).toBeTruthy();
        expect(win?.rect).toBeTruthy();
        const finalWidth = await desktop.evaluate<number>(`
            (() => {
                const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                return el ? el.getBoundingClientRect().width : -1;
            })()
        `);
        expect(finalWidth, "起飞后回到正常窗口宽度").toBeGreaterThan(600);
        // 客户端样式标题栏带最大化按钮
        const hasMaximize = await desktop.evaluate<boolean>(
            `!!document.querySelector("[data-internal-window='${SETTINGS}'] [data-client-control='maximize']")`,
        );
        expect(hasMaximize).toBe(true);
    });

    run("最大化/恢复由 frame 播放动画并处理装饰状态", { timeout: 40000 }, async () => {
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        await desktop.evaluate(`__mydeTest.openSettings({ rect: { left: 600, top: 400, width: 64, height: 64 } })`);
        await desktop.waitFor("__mydeTest.state().launches.length === 0", 10000);
        const before = await state(desktop);
        const beforeWin = before.windows.find((item) => item.handle === SETTINGS);
        expect(beforeWin?.rect).toBeTruthy();
        const normal = beforeWin?.rect;
        const startSampling = (key: string) =>
            desktop.evaluate(`
                (() => {
                    window.${key} = [];
                    const started = performance.now();
                    const tick = () => {
                        const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                        const rect = el?.getBoundingClientRect();
                        if (rect) window.${key}.push({ t: performance.now() - started, w: rect.width });
                        if (performance.now() - started < 2000) requestAnimationFrame(tick);
                    };
                    requestAnimationFrame(tick);
                })()
            `);

        await startSampling("__maxSamples");
        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(SETTINGS)})`);
        await desktop.waitFor(
            `(() => {
                const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                if (!el) return false;
                const box = el.getBoundingClientRect();
                return Math.abs(box.width - ${before.available.width}) < 2 &&
                    Math.abs(box.height - ${before.available.height}) < 2 &&
                    Math.abs(box.left - ${before.available.x}) < 2 &&
                    Math.abs(box.top - ${before.available.y}) < 2;
            })()`,
            5000,
        );
        const maxSamples = await desktop.evaluate<{ t: number; w: number }[]>("window.__maxSamples ?? []");
        const growing = maxSamples.filter(
            (sample) => sample.w > (normal?.w ?? 0) + 5 && sample.w < before.available.width - 5,
        );
        expect(growing.length, "最大化应该由 frame 动画到可用区，而不是瞬间跳").toBeGreaterThan(2);
        const maxedState = await state(desktop);
        expect(maxedState.windows.find((item) => item.handle === SETTINGS)?.maximized).toBe(true);
        const maxChrome = await desktop.evaluate<{ radius: string; maximized: boolean }>(`
            (() => {
                const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                return { radius: el ? getComputedStyle(el).borderRadius : "missing", maximized: !!el?.hasAttribute("data-maximized") };
            })()
        `);
        expect(maxChrome.maximized).toBe(true);
        expect(maxChrome.radius, "最大化时由 frame 收掉圆角").toBe("0px");

        await startSampling("__unmaxSamples");
        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(SETTINGS)})`);
        await desktop.waitFor(
            `(() => {
                const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                if (!el) return false;
                return Math.abs(el.getBoundingClientRect().width - ${normal?.w ?? 0}) < 2;
            })()`,
            5000,
        );
        const unmaxSamples = await desktop.evaluate<{ t: number; w: number }[]>("window.__unmaxSamples ?? []");
        const shrinking = unmaxSamples.filter(
            (sample) => sample.w < before.available.width - 5 && sample.w > (normal?.w ?? 0) + 5,
        );
        expect(shrinking.length, "恢复也应该由 frame 动画回正常尺寸").toBeGreaterThan(2);
        const restoredState = await state(desktop);
        expect(restoredState.windows.find((item) => item.handle === SETTINGS)?.maximized).toBe(false);
        const restoredChrome = await desktop.evaluate<{ radius: string; maximized: boolean }>(`
            (() => {
                const el = document.querySelector("[data-internal-window='${SETTINGS}']");
                return { radius: el ? getComputedStyle(el).borderRadius : "missing", maximized: !!el?.hasAttribute("data-maximized") };
            })()
        `);
        expect(restoredChrome.maximized).toBe(false);
        expect(restoredChrome.radius, "恢复后由 frame 写回圆角").not.toBe("0px");
    });

    run("输入设备分区在窗口模式下说明由宿主处理", { timeout: 20000 }, async () => {
        await desktop.evaluate("__mydeTest.openSettings()");
        await desktop.waitFor(`document.querySelector("[data-internal-window='${SETTINGS}']") !== null`, 10000);
        const clicked = await desktop.evaluate<boolean>(`
            (() => {
                const win = document.querySelector("[data-internal-window='${SETTINGS}']");
                const items = [...(win?.querySelectorAll("div") ?? [])];
                const item = items.find((el) => el.textContent?.trim() === "输入设备" && el.childElementCount <= 1);
                if (!item) return false;
                item.click();
                return true;
            })()
        `);
        expect(clicked, "设置导航里有输入设备分区").toBe(true);
        await desktop.waitFor(`document.body.innerText.includes("当前为窗口模式")`, 5000);
    });

    run("显示分区使用自绘下拉框", { timeout: 20000 }, async () => {
        await desktop.evaluate("__mydeTest.openSettings()");
        await desktop.waitFor(`document.querySelector("[data-internal-window='${SETTINGS}']") !== null`, 10000);
        const opened = await desktop.evaluate<{ triggers: number; visible: boolean; items: number }>(`
            (() => {
                const display = myde.MSysApi.display;
                const original = display.supports;
                display.supports = (feature) => (feature === "screen-mode" ? true : original.call(display, feature));
                try {
                    const win = document.querySelector("[data-internal-window='${SETTINGS}']");
                    const navItem = [...(win?.querySelectorAll("div") ?? [])].find(
                        (el) => el.textContent?.trim() === "显示" && el.childElementCount <= 1,
                    );
                    navItem?.click();
                    const trigger = win?.querySelector("[data-dropdown-trigger]");
                    trigger?.click();
                    const list = win?.querySelector("[data-dropdown-list]");
                    return {
                        triggers: win?.querySelectorAll("[data-dropdown]").length ?? 0,
                        visible: list instanceof HTMLElement && getComputedStyle(list).display !== "none",
                        items: list?.childElementCount ?? 0,
                    };
                } finally {
                    display.supports = original;
                }
            })()
        `);
        expect(opened.triggers, "分辨率和刷新率都换成自绘下拉框").toBe(2);
        expect(opened.visible, "点击后展开自绘列表").toBe(true);
        expect(opened.items, "空列表也有占位项，不会闪出空白").toBeGreaterThan(0);
    });
});
