import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { sleep } from "../../../../src/test_runner/process_utils";
import {
    cardPoint,
    currentScreen,
    drag,
    elementBox,
    forceCloseWindow,
    launchMock,
    mockAppPath,
    resetDesktop,
    screenById,
    state,
    waitCloseRequest,
    waitState,
    windowByAppid,
} from "./helpers";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry) && fs.existsSync(mockAppPath());
const run = hasBuild ? it : it.skip;
const META = 4;
const ALT = 1;

let desktop: DesktopRunner;

const enterOverview = async () => {
    await desktop.key("Tab", { modifiers: META });
    return waitState(
        desktop,
        (value) => value.overview && value.launcher?.binding.kind === "line" && value.launcher.binding.level === 1,
        8000,
        "进入全局预览",
    );
};

describe("全局预览", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    beforeEach(async () => {
        await resetDesktop(desktop);
    });

    afterEach(async () => {
        await resetDesktop(desktop);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("Super+Tab 进入和退出预览，当前屏不变", { timeout: 30000 }, async () => {
        const before = await state(desktop);

        const entered = await enterOverview();
        expect(entered.current).toBe(before.current);
        expect(entered.launcher?.focused).toBe(true);

        await desktop.key("Tab", { modifiers: META });
        const exited = await waitState(
            desktop,
            (value) => !value.overview && value.launcher?.binding.kind === "line" && value.launcher.binding.level === 0,
        );
        expect(exited.current).toBe(before.current);
        expect(exited.launcher?.visible).toBe(false);
    });

    run("快捷键进入预览也显示聚焦面板", { timeout: 30000 }, async () => {
        await enterOverview();
        await desktop.waitFor(
            `(() => { const el = document.querySelector("[data-desktop-ui='focus-panel']"); return !!el && Number(getComputedStyle(el).opacity) >= 0.95; })()`,
            5000,
        );
        const transform = await desktop.evaluate<string>(
            `(() => { const el = document.querySelector("[data-desktop-ui='focus-panel']"); return el ? getComputedStyle(el).transform : "none"; })()`,
        );
        expect(transform).not.toBe("none");

        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => !value.overview);
        await desktop.waitFor(
            `(() => { const el = document.querySelector("[data-desktop-ui='focus-panel']"); return !!el && Number(getComputedStyle(el).opacity) <= 0.05; })()`,
            5000,
        );
    });

    run("窗口左上角显示图标和标题角标，只在预览里出现", { timeout: 30000 }, async () => {
        const win = await launchMock(desktop, { appid: "overview-badge", width: 640, height: 420 });
        const badgeSelector = `[data-client-window='${win.handle}'] [data-desktop-ui='window-overview-badge']`;
        const readBadge = () =>
            desktop.evaluate<{ opacity: number; title: string; height: number }>(`
                (() => {
                    const el = document.querySelector("${badgeSelector}");
                    const rect = el?.getBoundingClientRect();
                    return {
                        opacity: el ? Number(getComputedStyle(el).opacity) : -1,
                        title: el?.getAttribute("title") ?? "",
                        height: rect?.height ?? -1,
                    };
                })()
            `);

        // 常规模式角标已经挂在窗口上，但和关闭按钮一样完全透明
        const normal = await readBadge();
        expect(normal.title).toBe("Window Open Test");
        expect(normal.opacity).toBe(0);

        await enterOverview();
        await desktop.waitFor(
            `(() => {
                const el = document.querySelector("${badgeSelector}");
                return !!el && Number(getComputedStyle(el).opacity) > 0.95;
            })()`,
            5000,
        );
        const shown = await readBadge();
        expect(shown.opacity).toBeGreaterThan(0.9);
        expect(shown.title).toBe("Window Open Test");
        // 卡片整体缩小后角标仍保持固定的 24px 视觉高度
        expect(shown.height).toBeGreaterThan(20);
        expect(shown.height).toBeLessThan(30);
    });

    run("预览里 Esc 第一次只失焦，第二次退出", { timeout: 30000 }, async () => {
        await enterOverview();
        const focused = await waitState(desktop, (value) => value.launcher?.focused === true);

        await desktop.key("Escape");
        const blurred = await waitState(desktop, (value) => value.overview && value.launcher?.focused === false);
        expect(blurred.overview).toBe(true);
        expect(blurred.launcher?.binding).toEqual(focused.launcher?.binding);

        await desktop.key("Escape");
        const exited = await waitState(
            desktop,
            (value) => !value.overview && value.launcher?.binding.kind === "line" && value.launcher.binding.level === 0,
        );
        expect(exited.overview).toBe(false);
    });

    run("点击应用卡片退出预览并切到该屏", { timeout: 30000 }, async () => {
        const first = await launchMock(desktop, { appid: "overview-a" });
        const second = await launchMock(desktop, { appid: "overview-b" });
        expect((await state(desktop)).current).toBe(second.screen);

        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);
        const point = await cardPoint(desktop, first.screen);
        await desktop.click(point.x, point.y);

        const selected = await waitState(desktop, (value) => !value.overview);
        expect(selected.current).toBe(first.screen);
        expect(screenById(selected, second.screen)?.windows, "另一张屏不受影响").toEqual([second.handle]);
    });

    run("完全展开时点击远处卡片：focus 直接跳到目标屏，level 照常退出", { timeout: 30000 }, async () => {
        const first = await launchMock(desktop, { appid: "overview-jump-a" });
        await launchMock(desktop, { appid: "overview-jump-b" });
        await desktop.key("Tab", { modifiers: META });
        await waitState(
            desktop,
            (value) => value.overview && value.launcher?.binding.kind === "line" && value.launcher.binding.level === 1,
            8000,
            "进入全局预览",
        );
        await sleep(400);
        // 用 1x 时间轴观察 level 的退出动画
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");
        await desktop.evaluate(`(() => {
            const samples = [];
            window.__focusSamples = samples;
            const tick = () => {
                const value = __mydeTest.state();
                samples.push({ focus: value.axis.focus, target: value.axis.focusTarget, level: value.axis.level });
                if (samples.length < 600 && (value.axis.level > 0.001 || value.overview)) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
            return true;
        })()`);

        const point = await cardPoint(desktop, first.screen);
        await desktop.click(point.x, point.y);
        await waitState(
            desktop,
            (value) => !value.overview && value.current === first.screen && value.axis.level === 0,
            8000,
            "退出预览并切到点击的屏",
        );

        const samples =
            await desktop.evaluate<Array<{ focus: number; target: number; level: number }>>(
                "window.__focusSamples ?? []",
            );
        expect(samples.length).toBeGreaterThan(2);
        expect(
            samples.some((sample) => sample.level > 0.05 && sample.level < 0.95),
            "采样期间应看到 level 的退出动画",
        ).toBe(true);
        expect(
            Math.max(...samples.map((sample) => Math.abs(sample.focus - sample.target))),
            "focus 应直接停在目标屏，不播放横向滑动",
        ).toBeLessThan(1e-6);
    });

    run("进入预览动画途中点击卡片：focus 也直接定位", { timeout: 30000 }, async () => {
        const first = await launchMock(desktop, { appid: "overview-enter-jump-a" });
        await launchMock(desktop, { appid: "overview-enter-jump-b" });
        await desktop.evaluate("__mydeTest.setAnimationSpeed(6)");
        // 同一帧里先打开预览、再点第一张应用卡片：此时 level 还在起点，仍在进入动画途中
        const instant = await desktop.evaluate<{ focus: number; target: number; level: number; current: string }>(`
            (() => {
                document.querySelector("[data-tool='overview']")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
                document.querySelector("[data-view-id='${first.screen}']")?.dispatchEvent(
                    new MouseEvent("click", { bubbles: true }),
                );
                const value = __mydeTest.state();
                return {
                    focus: value.axis.focus,
                    target: value.axis.focusTarget,
                    level: value.axis.level,
                    current: value.current,
                };
            })()
        `);
        expect(instant.current).toBe(first.screen);
        expect(instant.level, "点击应发生在进入动画途中").toBeLessThan(1);
        expect(Math.abs(instant.focus - instant.target), "进入动画途中选屏也不应播放 focus 横向滑动").toBeLessThan(
            1e-6,
        );
        await waitState(desktop, (value) => !value.overview && value.current === first.screen);
    });

    run("点击空桌面和启动台卡片可以切换过去", { timeout: 30000 }, async () => {
        const before = await state(desktop);
        const launchpad = before.screens.find((screen) => screen.launchpad);
        const empty = before.screens.find((screen) => screen.empty);
        expect(launchpad && empty).toBeTruthy();
        if (!launchpad || !empty) return;

        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);
        const padPoint = await cardPoint(desktop, launchpad.id);
        await desktop.click(padPoint.x, padPoint.y);
        await waitState(desktop, (value) => !value.overview && value.current === launchpad.id);

        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);
        const emptyPoint = await cardPoint(desktop, empty.id);
        await desktop.click(emptyPoint.x, emptyPoint.y);
        const selected = await waitState(desktop, (value) => !value.overview && value.current === empty.id);
        expect(currentScreen(selected)?.empty).toBe(true);
    });

    run("点击预览空白退出，当前屏不变", { timeout: 30000 }, async () => {
        const before = await state(desktop);
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);

        const blank = await desktop.evaluate<{ x: number; y: number }>(`
            (() => {
                const rects = [...document.querySelectorAll("[data-view-id]")].map((el) => el.getBoundingClientRect());
                for (let y = innerHeight - 8; y > 8; y -= 8) {
                    for (let x = 8; x < innerWidth; x += 8) {
                        if (!rects.some((rect) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) {
                            return { x, y };
                        }
                    }
                }
                return { x: 5, y: 5 };
            })()
        `);
        await desktop.click(blank.x, blank.y);
        const exited = await waitState(desktop, (value) => !value.overview);
        expect(exited.current).toBe(before.current);
    });

    run("预览里 Super+←/→ 和 ←/→ 移动聚焦屏", { timeout: 30000 }, async () => {
        const win = await launchMock(desktop, { appid: "overview-c", width: 640, height: 420 });
        await desktop.key("Tab", { modifiers: META });
        const before = await waitState(desktop, (value) => value.overview && value.launcher?.focused === true);
        await desktop.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()");

        // Super+左右键在预览里也能移动聚焦屏
        await desktop.key("ArrowLeft", { modifiers: META });
        const superLeft = await waitState(desktop, (value) => value.overview && value.current !== before.current);
        await desktop.key("ArrowRight", { modifiers: META });
        await waitState(desktop, (value) => value.overview && value.current === before.current);

        // 搜索框聚焦且为空时，普通左右键同样移动聚焦屏
        await desktop.evaluate(`document.querySelector("[data-launcher-input] input")?.focus()`);
        await desktop.key("ArrowLeft");
        const plainLeft = await waitState(desktop, (value) => value.overview && value.current === superLeft.current);
        await desktop.key("ArrowRight");
        await waitState(desktop, (value) => value.overview && value.current === before.current);

        // 其余桌面快捷键仍然被吞掉
        for (const [key, modifiers] of [
            ["KeyD", META],
            ["KeyF", META],
            ["Space", ALT],
        ] as const) {
            await desktop.key(key, { modifiers });
        }
        await sleep(300);

        const after = await state(desktop);
        expect(after.overview).toBe(true);
        expect(after.current).toBe(before.current);
        expect(windowByAppid(after, "overview-c")?.handle).toBe(win.handle);
        expect(windowByAppid(after, "overview-c")?.fullscreen).toBe(false);
        expect(after.screens.map((screen) => screen.id)).toEqual(before.screens.map((screen) => screen.id));
        expect(plainLeft.overview).toBe(true);
    });

    run("预览里其它按键交给搜索，回车选择聚焦的屏", { timeout: 30000 }, async () => {
        await launchMock(desktop, { appid: "overview-enter", width: 640, height: 420 });
        await desktop.key("Tab", { modifiers: META });
        const entered = await waitState(desktop, (value) => value.overview && value.launcher?.focused === true);

        // 聚焦的屏先移到旁边的卡片
        await desktop.key("ArrowLeft");
        const focused = await waitState(desktop, (value) => value.overview && value.current !== entered.current);
        const targetScreen = focused.current;

        // 搜索框有内容时普通左右键留给光标，不移动聚焦屏
        await desktop.key("o");
        await desktop.key("k");
        const inputValue = await desktop.evaluate<string>(
            `document.querySelector("[data-launcher-input] input")?.value ?? ""`,
        );
        expect(inputValue).toBe("ok");
        await desktop.key("ArrowRight");
        await sleep(300);
        expect((await state(desktop)).current).toBe(targetScreen);

        // 清空后在聚焦屏上回车，退出预览并切过去
        await desktop.evaluate(`(() => {
            const el = document.querySelector("[data-launcher-input] input");
            if (el instanceof HTMLInputElement) {
                el.value = "";
                el.dispatchEvent(new Event("input", { bubbles: true }));
            }
        })()`);
        await desktop.key("Enter");
        const selected = await waitState(
            desktop,
            (value) => !value.overview && value.launcher?.binding.kind === "line" && value.launcher.binding.level === 0,
        );
        expect(selected.current).toBe(targetScreen);
        expect(selected.launcher?.visible).toBe(false);
    });

    run("预览里搜索框没聚焦时，其它按键也能继续搜索", { timeout: 30000 }, async () => {
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview && value.launcher?.focused === true);
        await desktop.evaluate("document.activeElement instanceof HTMLElement && document.activeElement.blur()");

        await desktop.key("s");
        await desktop.key("e");
        const typed = await waitState(desktop, (value) => value.overview && value.launcher?.focused === true);
        const inputValue = await desktop.evaluate<string>(
            `document.querySelector("[data-launcher-input] input")?.value ?? ""`,
        );
        expect(typed.overview).toBe(true);
        expect(inputValue).toBe("se");

        await desktop.key("Tab", { modifiers: META });
        const exited = await waitState(desktop, (value) => !value.overview);
        expect(exited.overview).toBe(false);
    });

    run("预览里关闭按钮关窗并回收屏，预览保持", { timeout: 30000 }, async () => {
        const win = await launchMock(desktop, { appid: "overview-d" });
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);

        const before = await state(desktop);
        const anchor = before.screens.find((screen) => screen.empty);
        expect(anchor, "应该有空桌面卡片").toBeTruthy();
        await desktop.evaluate("__mydeTest.setAnimationSpeed(1)");

        const button = await elementBox(
            desktop,
            `[data-window-screen='${win.screen}'] [data-desktop-ui='window-close']`,
        );
        expect(button, "预览里应该有窗口关闭按钮").toBeTruthy();
        if (!button) return;
        await desktop.evaluate("__mydeTest.clearCloseRequests()");
        await desktop.click(button.x + button.width / 2, button.y + button.height / 2);
        await waitCloseRequest(desktop, win.handle);
        // 客户端退出后的 peer end 在测试环境里可能延迟，先确认请求再回收桌面侧窗口
        await forceCloseWindow(desktop, win.handle);

        // 回收一张卡片后，其余卡片应该重新排布，而不是直接跳到新位置
        const samples: { dx: number; ds: number }[] = [];
        const deadline = Date.now() + 700;
        while (Date.now() < deadline) {
            const value = await state(desktop);
            if (!value.windows.some((item) => item.handle === win.handle)) {
                const card = anchor ? value.screens.find((screen) => screen.id === anchor.id) : undefined;
                if (card)
                    samples.push({ dx: card.visual.x - card.target.x, ds: card.visual.scale - card.target.scale });
            }
            await sleep(20);
        }
        expect(
            samples.some((item) => Math.abs(item.dx) > 1 || Math.abs(item.ds) > 0.001),
            "关窗回收屏后应该播放重新布局动画",
        ).toBe(true);

        const closed = await waitState(desktop, (value) => !value.windows.some((item) => item.handle === win.handle));
        expect(closed.overview).toBe(true);
        expect(closed.screens.some((screen) => screen.id === win.screen)).toBe(false);
    });

    run("关闭面板所在的应用屏时聚焦面板滑动不跳变", { timeout: 30000 }, async () => {
        const first = await launchMock(desktop, { appid: "panel-a", width: 480, height: 360 });
        const second = await launchMock(desktop, { appid: "panel-b", width: 480, height: 360 });
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview && value.launcher?.binding.level === 1);
        // 面板停在最后一张应用屏（新窗口所在屏），关掉它触发回收
        await waitState(desktop, (value) => value.current === second.screen, 8000, "面板在最后一张应用屏");
        await desktop.evaluate(`(() => {
            const samples = [];
            window.__panelSamples = samples;
            const read = () => {
                const el = document.querySelector("[data-desktop-ui='focus-panel']");
                const transform = el ? getComputedStyle(el).transform : "none";
                const m = transform === "none" ? undefined : new DOMMatrix(transform);
                samples.push(m ? { x: m.e, y: m.f } : null);
            };
            read();
            const tick = () => { read(); requestAnimationFrame(tick); };
            requestAnimationFrame(tick);
            return true;
        })()`);
        await forceCloseWindow(desktop, second.handle);
        await waitState(
            desktop,
            (value) => !value.screens.some((screen) => screen.id === second.screen),
            8000,
            "回收最后一张应用屏",
        );
        await sleep(600);
        const samples = (
            await desktop.evaluate<Array<{ x: number; y: number } | null>>("window.__panelSamples")
        ).filter((item): item is { x: number; y: number } => item !== null);
        let maxStep = 0;
        for (let i = 1; i < samples.length; i++) {
            maxStep = Math.max(maxStep, Math.hypot(samples[i].x - samples[i - 1].x, samples[i].y - samples[i - 1].y));
        }
        expect(maxStep, `面板滑动出现跳变（单帧位移 ${maxStep.toFixed(1)}px）`).toBeLessThan(100);
        const after = await state(desktop);
        const card = after.screens.find((screen) => screen.id === after.current);
        expect(card, "回收后应有当前屏").toBeTruthy();
        const last = samples[samples.length - 1];
        if (card && last) {
            // 面板最终贴住当前屏卡片（1.04 外扩的偏移只有百分之几）
            expect(Math.abs(last.x - card.visual.x), "面板应停在当前屏卡片上").toBeLessThan(30);
        }
        expect(after.screens.some((screen) => screen.id === first.screen)).toBe(true);
    });

    run("把卡片拖到另一张卡片：窗口换屏，预览保持", { timeout: 40000 }, async () => {
        const first = await launchMock(desktop, { appid: "overview-e", width: 640, height: 420 });
        const second = await launchMock(desktop, { appid: "overview-f", width: 640, height: 420 });
        expect((await state(desktop)).current).toBe(second.screen);

        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);
        await sleep(400);

        const from = await cardPoint(desktop, first.screen, 0.2, 0.5);
        const to = await cardPoint(desktop, second.screen, 0.5, 0.5);
        await drag(desktop, from, to, 8);
        await sleep(400);

        const moved = await waitState(
            desktop,
            (value) => windowByAppid(value, "overview-e")?.screen === second.screen,
            8000,
            "卡片拖动换屏",
        );
        expect(moved.overview).toBe(true);
        expect(moved.current).toBe(second.screen);
        expect(
            moved.screens.some((screen) => screen.id === first.screen),
            "拖空的源屏应该回收",
        ).toBe(false);
        expect(screenById(moved, second.screen)?.windows).toEqual([second.handle, first.handle]);
    });

    run("预览中启动应用：自动退出预览并落到新屏", { timeout: 40000 }, async () => {
        await desktop.key("Tab", { modifiers: META });
        await waitState(desktop, (value) => value.overview);

        const win = await launchMock(desktop, { appid: "overview-g", width: 640, height: 420 });
        const value = await waitState(desktop, (next) => !next.overview && next.current === win.screen);
        expect(currentScreen(value)?.windows).toEqual([win.handle]);
    });
});
