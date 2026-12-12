import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { sleep } from "../../../../src/test_runner/process_utils";
import { currentScreen, resetDesktop, state, waitState } from "./helpers";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry);
const run = hasBuild ? it : it.skip;

let desktop: DesktopRunner;

/** 模拟一次真实点击：先 pointerdown（会走“点击外部收起搜索栏”），再 click */
const clickTool = (tool: string) =>
    desktop.evaluate(`(() => {
        const el = document.querySelector('[data-tool=${JSON.stringify(tool)}]');
        if (!el) return false;
        el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, button: 0 }));
        el.click();
        return true;
    })()`);

/** 在工具栏按钮上滚轮 */
const wheelTool = (tool: string, deltaY: number) =>
    desktop.evaluate(`(() => {
        const el = document.querySelector('[data-tool=${JSON.stringify(tool)}]');
        if (!el) return false;
        el.dispatchEvent(new WheelEvent("wheel", { deltaY: ${deltaY}, bubbles: true, cancelable: true }));
        return true;
    })()`);

/**
 * 合成带原生序列语义的滚轮（evdev 事件由 inputSim 挂同样的语义）。
 * 缺省触摸板；`mouse` 用离散步进；`meta` 走 Super+滚轮；`body` 模拟序列中途移出按钮。
 */
const wheelSemantic = (
    deltaY: number,
    opts: { start?: boolean; end?: boolean; meta?: boolean; body?: boolean; mouse?: boolean } = {},
) =>
    desktop.evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(opts.body ? "body" : '[data-tool="overview"]')});
        if (!el) return false;
        const e = new WheelEvent("wheel", { deltaY: ${deltaY}, metaKey: ${opts.meta === true}, bubbles: true, cancelable: true });
        Object.defineProperty(e, "wheelDevice", { value: ${JSON.stringify(opts.mouse ? "mouse" : "touchpad")} });
        Object.defineProperty(e, "wheelSource", { value: ${JSON.stringify(opts.mouse ? "wheel" : "finger")} });
        ${opts.start ? 'Object.defineProperty(e, "wheelStart", { value: true });' : ""}
        ${opts.end ? 'Object.defineProperty(e, "wheelEnd", { value: true });' : ""}
        el.dispatchEvent(e);
        return true;
    })()`);

/** 默认 switchGestureGain = 4：一屏 = stage.width / 4 的滚动位移（与三指手势同口径） */
const scrollPerScreen = (value: { stage: { width: number } }) => value.stage.width / 4;

describe("顶部工具栏", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("全局预览按钮滚轮切换虚拟屏", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);

        await wheelTool("overview", 120);
        await waitState(desktop, (value) => currentScreen(value)?.launchpad === true, 5000, "滚轮切到启动台");
        await sleep(150);
        await wheelTool("overview", -120);
        await waitState(desktop, (value) => currentScreen(value)?.empty === true, 5000, "滚轮切回空桌面");
    });

    run("Super+滚轮切换虚拟屏", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const meta = {
            key: "Meta",
            code: "MetaLeft",
            windowsVirtualKeyCode: 91,
            nativeVirtualKeyCode: 91,
        };
        await desktop.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...meta, modifiers: 4 });
        await sleep(150);
        try {
            await desktop.send("Input.dispatchMouseEvent", {
                type: "mouseWheel",
                x: 600,
                y: 300,
                deltaX: 0,
                deltaY: 120,
                modifiers: 4,
            });
            await waitState(desktop, (value) => currentScreen(value)?.launchpad === true, 5000, "Super+滚轮切到启动台");
            await sleep(150);
            await desktop.send("Input.dispatchMouseEvent", {
                type: "mouseWheel",
                x: 600,
                y: 300,
                deltaX: 0,
                deltaY: -120,
                modifiers: 4,
            });
            await waitState(desktop, (value) => currentScreen(value)?.empty === true, 5000, "Super+滚轮切回空桌面");
        } finally {
            await desktop.send("Input.dispatchKeyEvent", { type: "keyUp", ...meta, modifiers: 0 });
        }
    });

    run("触控板滚轮连续驱动滑动，停在中间值，抬手才吸附", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const perScreen = scrollPerScreen(await state(desktop));

        await wheelSemantic(perScreen * 0.4, { start: true });
        await waitState(
            desktop,
            (value) =>
                value.gesture?.mode === "wheel" &&
                value.axis.focusTarget === 0 &&
                value.axis.focus > 0.2 &&
                value.axis.focus < 0.45,
            5000,
            "滚动位移驱动到两屏之间",
        );
        expect(currentScreen(await state(desktop))?.empty, "中间值不算切屏").toBe(true);
        // 停顿不会自动吸附：中间值由用户支配
        await sleep(300);
        const held = await state(desktop);
        expect(held.axis.focus, "停顿保持中间值").toBeGreaterThan(0.2);
        expect(held.axis.focus).toBeLessThan(0.45);

        await wheelSemantic(0, { end: true });
        await waitState(
            desktop,
            (value) => value.gesture === undefined && value.axis.focusTarget === 0 && Math.abs(value.axis.focus) < 0.01,
            5000,
            "抬手吸附回原屏",
        );
    });

    run("触控板滚轮滚过半屏实时换屏，抬手吸附下一屏", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const perScreen = scrollPerScreen(await state(desktop));

        await wheelSemantic(perScreen * 0.9, { start: true });
        await waitState(
            desktop,
            (value) =>
                value.gesture?.mode === "wheel" &&
                value.axis.focus > 0.55 &&
                value.axis.focus < 1 &&
                value.axis.focusTarget === 1 &&
                currentScreen(value)?.launchpad === true,
            5000,
            "过半实时选中下一屏",
        );
        await wheelSemantic(0, { end: true });
        await waitState(
            desktop,
            (value) =>
                value.gesture === undefined && value.axis.focusTarget === 1 && Math.abs(value.axis.focus - 1) < 0.01,
            5000,
            "抬手吸附到下一屏",
        );
    });

    run("滚屏序列中途移出按钮、松开 Super 仍归切屏管", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const perScreen = scrollPerScreen(await state(desktop));

        await wheelSemantic(perScreen * 0.2, { start: true });
        await waitState(
            desktop,
            (value) => value.gesture?.mode === "wheel" && value.axis.focus > 0.05,
            5000,
            "序列开始",
        );
        // 移出按钮、不按 Super：序列中途继续驱动，不把滚动丢给应用
        await wheelSemantic(perScreen * 0.3, { body: true });
        await waitState(desktop, (value) => value.axis.focus > 0.4 && value.axis.focus < 0.6, 5000, "序列继续驱动");
        await wheelSemantic(0, { end: true, body: true });
        await waitState(
            desktop,
            (value) => value.gesture === undefined && Math.abs(value.axis.focus - value.axis.focusTarget) < 0.01,
            5000,
            "抬手吸附",
        );
    });

    run("Super+触控板滚轮连续驱动滑动", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const perScreen = scrollPerScreen(await state(desktop));

        await wheelSemantic(perScreen * 0.4, { start: true, meta: true, body: true });
        await waitState(
            desktop,
            (value) => value.gesture?.mode === "wheel" && value.axis.focus > 0.2 && value.axis.focus < 0.45,
            5000,
            "Super+滚轮驱动到两屏之间",
        );
        await wheelSemantic(0, { end: true, meta: true, body: true });
        await waitState(
            desktop,
            (value) => value.gesture === undefined && Math.abs(value.axis.focus) < 0.01,
            5000,
            "抬手吸附回原屏",
        );
    });

    run("总览里触控板滚轮连续滑动选中卡片", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        const perScreen = scrollPerScreen(await state(desktop));

        await clickTool("overview");
        await waitState(desktop, (value) => value.overview === true, 5000, "打开全局预览");
        await wheelSemantic(perScreen * 0.4, { start: true });
        await waitState(
            desktop,
            (value) => value.gesture?.mode === "wheel" && value.axis.focus > 0.2 && value.axis.focus < 0.45,
            5000,
            "选中框滑到两张卡片之间",
        );
        await wheelSemantic(0, { end: true });
        await waitState(
            desktop,
            (value) => value.gesture === undefined && Math.abs(value.axis.focus) < 0.01,
            5000,
            "抬手吸附回原卡",
        );
    });

    run("鼠标滚轮按格数累计，一格一屏", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);
        // 高精度滚轮一格会拆成多个小事件：两个半格凑满一格才切一屏
        const result = await desktop.evaluate<{ stillEmptyAfterHalf: boolean; stillEmptyAfterFull: boolean }>(`(() => {
            const el = document.querySelector('[data-tool="overview"]');
            if (!el) return { stillEmptyAfterHalf: true, stillEmptyAfterFull: true };
            const wheel = (deltaY, start, end) => {
                const e = new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
                Object.defineProperty(e, "wheelDevice", { value: "mouse" });
                Object.defineProperty(e, "wheelSource", { value: "wheel" });
                if (start) Object.defineProperty(e, "wheelStart", { value: true });
                if (end) Object.defineProperty(e, "wheelEnd", { value: true });
                el.dispatchEvent(e);
            };
            const stillEmpty = () => __mydeTest.state().screens.find((s) => s.current)?.empty === true;
            wheel(50, true, false);
            const afterHalf = stillEmpty();
            wheel(50, false, false);
            const afterFull = stillEmpty();
            wheel(0, false, true);
            return { stillEmptyAfterHalf: afterHalf, stillEmptyAfterFull: afterFull };
        })()`);
        expect(result.stillEmptyAfterHalf, "半格不切屏").toBe(true);
        expect(result.stillEmptyAfterFull, "凑满一格切一屏").toBe(false);
    });

    run("搜索按钮开关搜索栏，启动台按钮切到启动台", { timeout: 60000 }, async () => {
        await resetDesktop(desktop);

        await clickTool("search");
        await waitState(
            desktop,
            (value) => value.launcher?.visible === true && value.launcher.focused === true,
            5000,
            "打开搜索栏",
        );
        // 搜索栏已经显示时，再点一次搜索按钮收起；pointerdown 不能被“点击外部隐藏”提前关掉
        await clickTool("search");
        await waitState(desktop, (value) => value.launcher?.visible === false, 5000, "收起搜索栏");

        await clickTool("launchpad");
        await waitState(desktop, (next) => currentScreen(next)?.launchpad === true, 5000, "切换到启动台");
    });
});
