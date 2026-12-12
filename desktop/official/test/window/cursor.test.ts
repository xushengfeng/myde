import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { sleep } from "../../../../src/test_runner/process_utils";
import { drag, frameBox, launchMock, mockAppPath, resetDesktop, state, waitState } from "./helpers";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry) && fs.existsSync(mockAppPath());
const run = hasBuild ? it : it.skip;
const META = 4;

let desktop: DesktopRunner;

type CursorSnapshot = {
    window?: string;
    state: { type: string; shape?: string };
    localShape?: string;
    remote?: unknown;
};

const cursorState = () => desktop.evaluate<CursorSnapshot>("__mydeTest.cursorState()");
/** 按快照字段断言归属/内容；`expression` 里用 `c` 指代快照 */
const waitCursor = (expression: string, timeout = 6000) =>
    desktop.waitFor(`(() => { const c = __mydeTest.cursorState(); return ${expression}; })()`, timeout);

/** 空旷角落：任何屏上都没有窗口、也不在桌面 UI 上 */
async function emptyPoint() {
    const value = await state(desktop);
    return { x: 40, y: value.stage.height - 40 };
}

/** 窗口内容中心 */
async function centerPoint(handle: string) {
    const box = await frameBox(desktop, handle);
    if (!box) throw new Error(`没有窗口 ${handle}`);
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

describe("光标判断", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    beforeEach(async () => {
        // 上个用例可能在锁屏中途失败：先解锁再复位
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

    run("悬停归属跟输入路由，抬起后按坐标重判", { timeout: 60000 }, async () => {
        const win = await launchMock(desktop, { appid: "cursor-hover", width: 400, height: 300 });
        const clientId = win.clientId;
        expect(clientId, "窗口应有客户端 id").not.toBe("");
        const center = await centerPoint(win.handle);
        const away = await emptyPoint();

        // 悬停窗口：归属该客户端，客户端光标记忆生效
        await desktop.mouse({ type: "move", ...center });
        await waitCursor(`c.window === ${JSON.stringify(win.handle)}`);
        await desktop.evaluate(
            `__mydeTest.setWindowCursor(${JSON.stringify(win.handle)}, { kind: "shape", shape: "text" })`,
        );
        await waitCursor("c.state.shape === 'text'");

        // 移开：恢复默认光标
        await desktop.mouse({ type: "move", ...away });
        await waitCursor("c.window === undefined && c.state.type === 'default'");

        // 回来：恢复该客户端记忆的光标
        await desktop.mouse({ type: "move", ...center });
        await waitCursor("c.state.shape === 'text'");

        // 按住拖出窗口（隐式 grab）：归属保持按下时的客户端
        await desktop.mouse({ type: "down", ...center });
        await desktop.mouse({ type: "move", ...away });
        await waitCursor(`c.window === ${JSON.stringify(win.handle)}`);
        // 抬起结束 grab：指针已经不在窗口上，立刻重判
        await desktop.mouse({ type: "up", ...away });
        await waitCursor("c.window === undefined");
    });

    run("远端 mask 后不再触发该窗口的光标事件", { timeout: 60000 }, async () => {
        const win = await launchMock(desktop, { appid: "cursor-mask", width: 400, height: 300 });
        const center = await centerPoint(win.handle);

        await desktop.mouse({ type: "move", ...center });
        await waitCursor(`c.window === ${JSON.stringify(win.handle)}`);
        await desktop.evaluate(
            `__mydeTest.setWindowCursor(${JSON.stringify(win.handle)}, { kind: "shape", shape: "text" })`,
        );
        await waitCursor("c.state.shape === 'text'");

        // 滚动转发先确认正常；mask 后同一位置要被丢弃
        await desktop.evaluate(`__mydeTest.clearNotifyCalls(); __mydeTest.testScroll(${center.x}, ${center.y})`);
        await desktop.waitFor(`__mydeTest.notifyCalls().some((call) => call.key === 'input.scroll')`, 5000);

        await desktop.evaluate(`__mydeTest.showRemoteMask(${JSON.stringify(win.handle)}, "设备 A", "远端窗口")`);
        await desktop.waitFor(
            `!!document.querySelector("[data-client-window='${win.handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );
        // 指针还停在窗口上：mask 接管后归属清空、客户端光标不上遮罩
        await waitCursor("c.window === undefined && c.state.type === 'default'");

        // mask 按本地新窗口走：点它激活，键盘焦点不给源客户端
        await desktop.mouse({ type: "click", ...center });
        await desktop.waitFor(`__mydeTest.state().focus === ${JSON.stringify(win.handle)}`, 5000);

        // mask 自带手动 resize handle：边缘出缩放光标，拖拽只写本地盒子，源客户端不收 setSize
        const masked = await frameBox(desktop, win.handle);
        if (masked) {
            const edge = { x: masked.x + masked.width - 2, y: masked.y + masked.height / 2 };
            await desktop.mouse({ type: "move", ...edge });
            await waitCursor("c.localShape === 'ew-resize'");
            await desktop.evaluate("__mydeTest.clearWindowSetSizeCalls()");
            await drag(desktop, edge, { x: edge.x - 120, y: edge.y });
            const resized = await frameBox(desktop, win.handle);
            expect(resized?.width ?? 0, "mask 手动缩放只写本地盒子").toBeLessThan(masked.width - 60);
            expect(await desktop.evaluate<string[]>("__mydeTest.windowSetSizeCalls()"), "源客户端不收 setSize").toEqual(
                [],
            );
            await desktop.mouse({ type: "move", ...center });
        }
        // 滚动不穿透到被占用的窗口
        await desktop.evaluate(`__mydeTest.clearNotifyCalls(); __mydeTest.testScroll(${center.x}, ${center.y})`);
        await sleep(200);
        const calls = await desktop.evaluate<{ key: string }[]>("__mydeTest.notifyCalls()");
        expect(
            calls.some((call) => call.key === "input.scroll"),
            `mask 期间滚动泄漏 ${JSON.stringify(calls)}`,
        ).toBe(false);

        // mask 期间客户端换光标：本地记忆和显示都不能动
        await desktop.evaluate(
            `__mydeTest.setWindowCursor(${JSON.stringify(win.handle)}, { kind: "shape", shape: "pointer" })`,
        );
        await sleep(200);
        expect((await cursorState()).state.type, "mask 期间的光标事件不该上屏").toBe("default");

        // 取回：归属恢复、记忆回到 mask 之前（期间被忽略的更新不生效）
        await desktop.evaluate(`__mydeTest.hideRemoteMask(${JSON.stringify(win.handle)})`);
        await desktop.waitFor(
            `!document.querySelector("[data-client-window='${win.handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );
        await waitCursor(`c.window === ${JSON.stringify(win.handle)} && c.state.shape === 'text'`);
    });

    run("重排不挑时机：按住期间照常发生，grab 归属不漂", { timeout: 60000 }, async () => {
        const first = await launchMock(desktop, { appid: "cursor-reorder-a", width: 400, height: 300 });
        const second = await launchMock(desktop, { appid: "cursor-reorder-b", width: 400, height: 300 });
        const value = await state(desktop);
        expect(value.current).toBe(second.screen);
        const center = await centerPoint(second.handle);
        const away = await emptyPoint();
        const usedOfFirst = (snapshot: { screens: { id: string; used: number }[] }) =>
            snapshot.screens.find((screen) => screen.id === first.screen)?.used ?? -1;

        await desktop.evaluate("__mydeTest.setReorderDelay(200)");
        // 按住窗口拖出窗口范围（隐式 grab）：归属锁定按下时的客户端
        await desktop.mouse({ type: "down", ...center });
        await desktop.mouse({ type: "move", ...away });
        await waitCursor(`c.window === ${JSON.stringify(second.handle)}`);
        const baseline = await state(desktop);

        // 切屏重启重排定时；两轴停稳即可重排，不要求用户静止
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (next) => next.current === first.screen, 8000, "切到左屏");
        await sleep(700);
        const during = await state(desktop);
        expect(usedOfFirst(during), "按住期间重排应照常发生").toBeGreaterThan(usedOfFirst(baseline));
        expect((await cursorState()).window, "重排/切屏不能改判 grab 归属").toBe(second.handle);

        // 抬起结束 grab：按坐标重判
        await desktop.mouse({ type: "up", ...away });
        await waitCursor("c.window === undefined");
    });

    run("锁屏期间客户端光标不上锁屏，解锁恢复", { timeout: 60000 }, async () => {
        const win = await launchMock(desktop, { appid: "cursor-lock", width: 400, height: 300 });
        const center = await centerPoint(win.handle);
        await desktop.mouse({ type: "move", ...center });
        await waitCursor(`c.window === ${JSON.stringify(win.handle)}`);
        await desktop.evaluate(
            `__mydeTest.setWindowCursor(${JSON.stringify(win.handle)}, { kind: "shape", shape: "text" })`,
        );
        await waitCursor("c.state.shape === 'text'");

        await desktop.key("l", { modifiers: META });
        await desktop.waitFor("__mydeTest.lock().sub === 'lock'", 5000);
        // 锁屏盖住后重判：窗口归属和形状都不能留在锁屏上
        await waitCursor("c.window === undefined && c.state.type === 'default'", 8000);

        await desktop.evaluate("__mydeTest.fingerprintMatch()");
        await desktop.waitFor("__mydeTest.lock().state === 'normal'", 5000);
        await waitCursor(`c.window === ${JSON.stringify(win.handle)} && c.state.shape === 'text'`, 8000);
    });

    run("客户端隐藏光标后，指针移开/切屏再回来仍保持隐藏", { timeout: 60000 }, async () => {
        const first = await launchMock(desktop, { appid: "cursor-hidden-a", width: 400, height: 300 });
        const second = await launchMock(desktop, { appid: "cursor-hidden-b", width: 400, height: 300 });
        const value = await state(desktop);
        expect(value.current).toBe(second.screen);
        const center = await centerPoint(second.handle);
        const away = await emptyPoint();

        await desktop.mouse({ type: "move", ...center });
        await waitCursor(`c.window === ${JSON.stringify(second.handle)}`);
        // 视频播放：客户端隐藏光标
        await desktop.evaluate(`__mydeTest.setWindowCursor(${JSON.stringify(second.handle)})`);
        await waitCursor("c.state.type === 'hidden'");

        // 指针移开再回来：hidden 和形状/图片一样进记忆
        await desktop.mouse({ type: "move", ...away });
        await waitCursor("c.window === undefined && c.state.type === 'default'");
        await desktop.mouse({ type: "move", ...center });
        await waitCursor(`c.window === ${JSON.stringify(second.handle)} && c.state.type === 'hidden'`);

        // 切屏离开再回来（指针不动，布局带动指针下的内容换）：同样按记忆恢复
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (next) => next.current === first.screen, 8000, "切到另一屏");
        await waitCursor(`c.window !== ${JSON.stringify(second.handle)}`);
        await desktop.key("ArrowLeft", { modifiers: META });
        await waitState(desktop, (next) => next.current === second.screen, 8000, "切回窗口屏");
        await waitCursor(`c.window === ${JSON.stringify(second.handle)} && c.state.type === 'hidden'`, 8000);
    });
});
