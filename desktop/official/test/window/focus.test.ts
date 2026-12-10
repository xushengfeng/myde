import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { sleep } from "../../../../src/test_runner/process_utils";
import { launchMock, mockAppPath, resetDesktop, startFingerGesture, state, waitState } from "./helpers";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry) && fs.existsSync(mockAppPath());
const run = hasBuild ? it : it.skip;
const META = 4;

let desktop: DesktopRunner;

/** 两个窗口各占一屏；返回两屏和当前屏下标 */
async function twoScreens() {
    const first = await launchMock(desktop, { appid: "focus-a", width: 400, height: 300 });
    const second = await launchMock(desktop, { appid: "focus-b", width: 400, height: 300 });
    const value = await state(desktop);
    const firstIndex = value.screens.findIndex((screen) => screen.id === first.screen);
    const secondIndex = value.screens.findIndex((screen) => screen.id === second.screen);
    expect(firstIndex).toBeGreaterThanOrEqual(0);
    expect(secondIndex).toBeGreaterThanOrEqual(0);
    expect(value.current).toBe(second.screen);
    expect(value.focus).toBe(second.handle);
    return { first, second, firstIndex, secondIndex };
}

/**
 * 手势横滑到目标屏下标（不抬起手指）：手指往左 = 焦点下标 +1，往右 = -1。
 * 位移倍率 4，约 1/4 舞台宽一屏；死区 12px 一并补上。
 */
async function swipeToScreen(
    gesture: { move: (dx: number, dy: number, frames?: number) => Promise<void> },
    targetIndex: number,
) {
    const value = await state(desktop);
    const current = value.screens.findIndex((screen) => screen.current);
    const base = -((targetIndex - current) * (value.stage.width - 1)) / 4;
    await gesture.move(base + (base < 0 ? -16 : 16), 0, 12);
}

describe("键盘焦点跟随", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    beforeEach(async () => {
        // 上个用例可能在锁屏中途失败：先解锁再复位，避免把锁屏状态带进后面的用例
        if ((await desktop.evaluate<{ state?: string }>("__mydeTest.lock()")).state !== "normal") {
            await desktop.evaluate("__mydeTest.fingerprintMatch()");
            await desktop.waitFor("__mydeTest.lock().state === 'normal'", 5000).catch(() => {});
        }
        await resetDesktop(desktop);
    });

    afterEach(async () => {
        await resetDesktop(desktop);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("快捷键切屏后焦点跟随目标屏的记忆窗口", { timeout: 60000 }, async () => {
        const { first, second } = await twoScreens();
        // Super+→ 去左屏（下标 -1）
        await desktop.key("ArrowRight", { modifiers: META });
        const value = await waitState(desktop, (next) => next.current === first.screen, 8000, "切到左屏");
        expect(value.focus).toBe(first.handle);

        // 切回来也要把焦点还给右屏
        await desktop.key("ArrowLeft", { modifiers: META });
        const back = await waitState(desktop, (next) => next.current === second.screen, 8000, "切回右屏");
        expect(back.focus).toBe(second.handle);
    });

    run("手势横滑切屏后焦点跟随目标屏的记忆窗口", { timeout: 60000 }, async () => {
        const { first, second, firstIndex } = await twoScreens();
        const gesture = await startFingerGesture(desktop);
        await swipeToScreen(gesture, firstIndex);
        // level=0 的常规横滑也要在过中点时切当前屏和焦点，而不是等松手
        const mid = await gesture.state();
        expect(mid.axis.level).toBe(0);
        expect(mid.current, "常规手势过中点就切当前屏").toBe(first.screen);
        expect(mid.focus, "常规手势过中点就切焦点").toBe(first.handle);
        await gesture.end();
        const value = await waitState(desktop, (next) => next.current === first.screen, 8000, "手势切到左屏");
        expect(value.focus).toBe(first.handle);
        expect(value.focus).not.toBe(second.handle);
    });

    run("预览里切屏后退出预览，焦点跟随目标屏", { timeout: 60000 }, async () => {
        const { first } = await twoScreens();
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (next) => next.overview, 8000, "进入预览");
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (next) => next.current === first.screen, 8000, "预览里移动到左屏");
        // 不等总览停稳就退出：焦点也要跟上（不依赖搜索栏接管过键盘）
        await desktop.key("Escape");
        await waitState(desktop, (next) => !next.overview, 8000, "退出预览");
        const value = await waitState(desktop, (next) => next.focus === first.handle, 8000, "退出预览后焦点");
        expect(value.focus).toBe(first.handle);
    });

    run("预览手势横滑切屏再下滑退出，焦点跟随目标屏", { timeout: 60000 }, async () => {
        const { first, firstIndex } = await twoScreens();
        // 三指上滑进预览
        const gesture = await startFingerGesture(desktop);
        await gesture.move(0, -260, 10);
        await waitState(desktop, (next) => next.overviewProgress > 0, 8000, "手势进预览");
        // 横滑到左屏（预览里只改选择）
        await swipeToScreen(gesture, firstIndex);
        // 下滑退出预览
        await gesture.move(0, 320, 12);
        await gesture.end();
        await waitState(desktop, (next) => !next.overview, 8000, "手势退出预览");
        const value = await waitState(desktop, (next) => next.focus === first.handle, 8000, "手势退出后焦点");
        expect(value.focus).toBe(first.handle);
    });

    run("锁屏解锁后焦点还给锁屏前的窗口", { timeout: 60000 }, async () => {
        const { second } = await twoScreens();
        await desktop.key("l", { modifiers: META });
        await desktop.waitFor("__mydeTest.lock().sub === 'lock'", 5000);
        await desktop.evaluate("__mydeTest.fingerprintMatch()");
        await desktop.waitFor("__mydeTest.lock().state === 'normal'", 5000);
        const value = await waitState(desktop, (next) => next.focus === second.handle, 8000, "解锁后焦点");
        expect(value.focus).toBe(second.handle);
    });

    run("锁屏期间布局帧不得把焦点还给客户端，解锁后再恢复", { timeout: 60000 }, async () => {
        const { first } = await twoScreens();
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (next) => next.current === first.screen, 8000, "切到左屏");
        await desktop.key("l", { modifiers: META });
        await desktop.waitFor("__mydeTest.lock().sub === 'lock'", 5000);
        // 锁屏里跑一次布局帧（重排定时器、窗口增删都会触发）：焦点不能提前还给客户端
        await desktop.evaluate(
            `__mydeTest.placeWindow(${JSON.stringify(first.handle)}, ${JSON.stringify(first.screen)}, 0, 0)`,
        );
        await sleep(300);
        const locked = await state(desktop);
        expect(locked.focus, `锁屏期间焦点泄漏 ${JSON.stringify({ focus: locked.focus })}`).toBeUndefined();
        await desktop.evaluate("__mydeTest.fingerprintMatch()");
        await desktop.waitFor("__mydeTest.lock().state === 'normal'", 5000);
        const value = await waitState(desktop, (next) => next.focus === first.handle, 8000, "解锁后焦点");
        expect(value.focus).toBe(first.handle);
    });

    run("锁屏期间息屏唤醒后解锁，焦点还给锁屏前的窗口", { timeout: 60000 }, async () => {
        const { first, firstIndex } = await twoScreens();
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (next) => next.current === first.screen, 8000, "切到左屏");
        await desktop.key("l", { modifiers: META });
        await desktop.waitFor("__mydeTest.lock().sub === 'lock'", 5000);
        await desktop.key("Escape");
        await desktop.waitFor("__mydeTest.lock().sub === 'xipin'", 5000);
        await desktop.key("Escape");
        await desktop.waitFor("__mydeTest.lock().sub === 'lock'", 5000);
        await desktop.evaluate("__mydeTest.fingerprintMatch()");
        await desktop.waitFor("__mydeTest.lock().state === 'normal'", 5000);
        const value = await waitState(desktop, (next) => next.focus === first.handle, 8000, "解锁后焦点");
        expect(value.focus, `firstIndex=${firstIndex}`).toBe(first.handle);
    });
});
