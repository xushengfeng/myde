import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { DesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { resetDesktop, startMockDesktop, state, waitState, waitVirtual } from "./helpers";

let desktop: DesktopRunner;

describe("远端窗口 content", () => {
    beforeAll(async () => {
        desktop = await startMockDesktop();
    });

    afterEach(async () => {
        // 任一用例失败时也先收掉残留的远端镜像，避免 resetDesktop 等不到空桌面
        await desktop
            .evaluate(`
                (() => {
                    for (const el of document.querySelectorAll("[data-internal-window^='remote-window:']")) {
                        const id = el.getAttribute("data-internal-window");
                        if (id) __mydeTest.closeInternalWindow(id);
                    }
                })()
            `)
            .catch(() => {});
        await resetDesktop(desktop);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("标题栏和 canvas 组成内容，最大化/恢复/全屏复用内部窗口外壳", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w1",
                title: "远端窗口",
                appid: "remote-app",
                decorated: true,
                width: 800,
                height: 600,
            })
        `);
        const id = "remote-window:test-device/w1";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 5000);

        const content = await desktop.evaluate<{
            header: boolean;
            headerText: string;
            canvas: boolean;
            body: boolean;
            width: number;
            height: number;
            decorRadius: number;
            decorOverflow: string;
            canvasFit: string;
            bodyBackground: string;
        }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const decor = root?.querySelector("[data-frame-decor]");
                const header = root?.querySelector("[data-internal-window-header]");
                const body = root?.querySelector("[data-frame-body]");
                const canvas = body?.querySelector("canvas");
                return {
                    header: !!header,
                    headerText: header?.textContent ?? "",
                    canvas: !!canvas,
                    body: !!body,
                    width: root?.getBoundingClientRect().width ?? 0,
                    height: root?.getBoundingClientRect().height ?? 0,
                    decorRadius: decor ? Number.parseFloat(getComputedStyle(decor).borderRadius) : 0,
                    decorOverflow: decor ? getComputedStyle(decor).overflow : "",
                    canvasFit: canvas ? getComputedStyle(canvas).objectFit : "",
                    bodyBackground: body ? getComputedStyle(body).backgroundColor : "",
                };
            })()
        `);
        expect(content.header, "服务端装饰的远端窗口应有标题栏").toBe(true);
        expect(content.headerText).toContain("远端窗口");
        expect(content.canvas, "远端内容应有 canvas").toBe(true);
        expect(content.body, "canvas 应放在 content body 里").toBe(true);
        expect(content.width).toBeGreaterThan(300);
        expect(content.height).toBeGreaterThan(200);
        expect(content.decorRadius, "普通远端窗口装饰层应有圆角").toBeGreaterThan(0);
        expect(content.decorOverflow, "装饰层应裁剪标题栏和主体").toBe("hidden");
        expect(content.canvasFit, "远端 canvas 应拉伸铺满，不露背景").toBe("fill");
        expect(content.bodyBackground, "远端主体不应有常驻背景").toBe("rgba(0, 0, 0, 0)");

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(id)})`);
        const available = (await state(desktop)).available.width;
        await desktop.waitFor(
            `(() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                return Math.abs((root?.getBoundingClientRect().width ?? 0) - ${available}) < 2;
            })()`,
            5000,
        );
        const maximizedChrome = await desktop.evaluate<{ decorRadius: number }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const decor = root?.querySelector("[data-frame-decor]");
                return {
                    decorRadius: decor ? Number.parseFloat(getComputedStyle(decor).borderRadius) : -1,
                };
            })()
        `);
        expect(maximizedChrome.decorRadius, "最大化的远端装饰层应与本地窗口一样去掉圆角").toBe(0);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(id)})`);
        await desktop.waitFor(
            `(() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                return Math.abs((root?.getBoundingClientRect().width ?? 0) - ${content.width}) < 2;
            })()`,
            5000,
        );

        await desktop.evaluate(`__mydeTest.toggleFullscreen(${JSON.stringify(id)})`);
        await desktop.waitFor(
            `document.querySelector("[data-internal-window='${id}']")?.hasAttribute("data-fullscreen") === true`,
            5000,
        );
        const fullscreen = await desktop.evaluate<{ header: string; width: number }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const header = root?.querySelector("[data-internal-window-header]");
                return {
                    header: header ? getComputedStyle(header).display : "missing",
                    width: root?.getBoundingClientRect().width ?? 0,
                };
            })()
        `);
        expect(fullscreen.header, "全屏时标题栏应隐藏").toBe("none");
        expect(fullscreen.width).toBeGreaterThan(0);

        await desktop.evaluate(`__mydeTest.toggleFullscreen(${JSON.stringify(id)})`);
        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("拖拽只更新位置并等待源窗口的尺寸提交", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w3",
                title: "拖拽测试",
                appid: "remote-drag",
                decorated: true,
                width: 800,
                height: 600,
            })
        `);
        const id = "remote-window:test-device/w3";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 5000);
        // 打开时会短暂忽略在途的旧元数据
        await waitVirtual(desktop, 800);
        const uiScale = await desktop.evaluate<number>(
            `Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--desktop-ui-scale")) || 1`,
        );
        const before = await desktop.evaluate<{
            width: number;
            height: number;
            titlebar: number;
            x: number;
            y: number;
        }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const handle = root?.querySelector("[data-resize-edge='se']");
                const bar = root?.querySelector("[data-client-titlebar]");
                const rect = root?.getBoundingClientRect();
                const h = handle?.getBoundingClientRect();
                return {
                    width: rect?.width ?? 0,
                    height: rect?.height ?? 0,
                    titlebar: bar?.getBoundingClientRect().height ?? 0,
                    x: h ? h.left + h.width / 2 : -1,
                    y: h ? h.top + h.height / 2 : -1,
                };
            })()
        `);
        expect(before.width).toBeGreaterThan(300);
        expect(before.x).toBeGreaterThan(0);

        // 向右下拖 80/60：位置/请求立即发生，但宽高等源窗口提交。
        await desktop.mouse({ type: "move", x: before.x, y: before.y });
        await desktop.mouse({ type: "down", x: before.x, y: before.y });
        await desktop.mouse({ type: "move", x: before.x + 80, y: before.y + 60 });
        await desktop.mouse({ type: "up", x: before.x + 80, y: before.y + 60 });
        const afterDrag = await desktop.evaluate<{ width: number; height: number }>(`
            (() => {
                const rect = document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect();
                return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
            })()
        `);
        expect(afterDrag.width, "拖拽本身不写宽").toBeCloseTo(before.width, 0);
        expect(afterDrag.height, "拖拽本身不写高").toBeCloseTo(before.height, 0);

        // 模拟源窗口按请求重排后，window.list 提交的新内容尺寸。
        await desktop.evaluate(`__mydeTest.setRemoteTestWindowSize("test-device/w3", 900, 600)`);
        await desktop.waitFor(
            `(() => {
                const rect = document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect();
                return Math.abs((rect?.width ?? 0) - ${900 * uiScale}) < 2;
            })()`,
            5000,
        );
        const afterCommit = await desktop.evaluate<{ width: number; height: number }>(`
            (() => {
                const rect = document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect();
                return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
            })()
        `);
        expect(afterCommit.width, "宽度跟源窗口提交").toBeCloseTo(900 * uiScale, 0);
        expect(afterCommit.height, "高度跟源窗口提交").toBeCloseTo(600 * uiScale + before.titlebar, 0);

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("源窗口最大化时按源状态打开，尺寸由窗口管理给出", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w4",
                title: "源最大化",
                appid: "remote-maximized",
                decorated: true,
                width: 800,
                height: 600,
                states: { maximized: true },
            })
        `);
        const id = "remote-window:test-device/w4";
        const available = (await state(desktop)).available;
        await desktop.waitFor(
            `(() => {
                const rect = document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect();
                return Math.abs((rect?.width ?? 0) - ${available.width}) < 2 &&
                    Math.abs((rect?.height ?? 0) - ${available.height}) < 2;
            })()`,
            5000,
        );

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("源窗口全屏时按全屏状态打开，铺满整块输出", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w9",
                title: "源全屏",
                appid: "remote-fullscreen",
                decorated: true,
                width: 800,
                height: 600,
                states: { fullscreen: true },
            })
        `);
        const id = "remote-window:test-device/w9";
        const stage = (await state(desktop)).stage;
        await desktop.waitFor(
            `(() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const rect = root?.getBoundingClientRect();
                return !!root && root.hasAttribute("data-fullscreen") &&
                    Math.abs((rect?.width ?? 0) - ${stage.width}) < 2 &&
                    Math.abs((rect?.height ?? 0) - ${stage.height}) < 2;
            })()`,
            5000,
        );
        const fullscreen = await desktop.evaluate<{ header: string }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const header = root?.querySelector("[data-internal-window-header]");
                return { header: header ? getComputedStyle(header).display : "missing" };
            })()
        `);
        expect(fullscreen.header, "全屏时标题栏应隐藏").toBe("none");

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("源窗口超过可用区时由窗口管理夹取镜像尺寸", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w5",
                title: "超大源窗口",
                appid: "remote-oversize",
                decorated: true,
                width: 4000,
                height: 3000,
            })
        `);
        const id = "remote-window:test-device/w5";
        const available = (await state(desktop)).available;
        await desktop.waitFor(
            `(() => {
                const rect = document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect();
                return !!rect && rect.width <= ${available.width} + 2 && rect.height <= ${available.height} + 2;
            })()`,
            5000,
        );

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("未拉取的远端窗口占最旧的待拉取屏，尺寸/状态跟随源窗口，拉取后原地换成镜像", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w6",
                title: "待拉取窗口",
                appid: "remote-pending",
                decorated: true,
                width: 800,
                height: 600,
            }, false)
        `);
        const pendingId = "remote-pending:test-device/w6";
        const mirrorId = "remote-window:test-device/w6";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${pendingId}']")`, 5000);

        const before = await state(desktop);
        const pendingScreen = before.screens.find((screen) => screen.windows.includes(pendingId));
        expect(pendingScreen?.pendingRemote, "未拉取窗口应有独立的待拉取屏").toBe(true);
        expect(before.current, "创建待拉取窗口不应切屏").not.toBe(pendingScreen?.id);
        expect(
            before.windows.some((win) => win.handle === mirrorId),
            "未拉取时不应建立镜像",
        ).toBe(false);
        const emptyIndex = before.screens.findIndex((screen) => screen.empty);
        const pendingIndex = before.screens.findIndex((screen) => screen.id === pendingScreen?.id);
        expect(pendingIndex, "待拉取屏排在最旧一端").toBeLessThan(emptyIndex);

        const uiScale = await desktop.evaluate<number>(
            `Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--desktop-ui-scale")) || 1`,
        );
        const maskBox = () =>
            desktop.evaluate<{ width: number; height: number; titlebar: number }>(`
                (() => {
                    const root = document.querySelector("[data-internal-window='${pendingId}']");
                    const rect = root?.getBoundingClientRect();
                    const bar = root?.querySelector("[data-client-titlebar]");
                    return {
                        width: rect?.width ?? 0,
                        height: rect?.height ?? 0,
                        titlebar: bar?.getBoundingClientRect().height ?? 0,
                    };
                })()
            `);
        const normal = await maskBox();
        expect(normal.width, "待拉取 mask 尺寸直接取源窗口内容尺寸").toBeCloseTo(800 * uiScale, 0);
        expect(normal.height).toBeCloseTo(600 * uiScale + normal.titlebar, 0);
        expect(
            await desktop.evaluate<boolean>(
                `!!document.querySelector("[data-internal-window='${pendingId}'] [data-desktop-ui='pending-pull']")`,
            ),
            "常规模式下有待拉取按钮",
        ).toBe(true);
        const maskBody = await desktop.evaluate<{ background: string; backdrop: string }>(`
            (() => {
                const body = document.querySelector("[data-internal-window='${pendingId}'] [data-frame-body]");
                const style = body ? getComputedStyle(body) : undefined;
                return {
                    background: style?.backgroundColor ?? "",
                    backdrop: style?.backdropFilter ?? "",
                };
            })()
        `);
        expect(maskBody.background, "待拉取 mask 背景为纯白").toBe("rgb(255, 255, 255)");
        expect(maskBody.backdrop, "待拉取 mask 不再叠背景模糊").toBe("none");

        // 全局预览里按钮也不隐藏，且可以直接点
        await desktop.key("Tab", { modifiers: 4 });
        await waitState(desktop, (value) => value.overview, 8000, "进入全局预览");
        const overviewButton = await desktop.evaluate<{ display: string; pointerEvents: string }>(`
            (() => {
                const button = document.querySelector("[data-internal-window='${pendingId}'] [data-desktop-ui='pending-pull']");
                const style = button ? getComputedStyle(button) : undefined;
                return { display: style?.display ?? "", pointerEvents: style?.pointerEvents ?? "" };
            })()
        `);
        expect(overviewButton.display, "全局预览里不隐藏拉取按钮").not.toBe("none");
        expect(overviewButton.pointerEvents, "全局预览里按钮可以直接点").toBe("auto");
        await desktop.key("Tab", { modifiers: 4 });
        await waitState(desktop, (value) => !value.overview, 8000, "退出全局预览");

        const available = (await state(desktop)).available;
        await desktop.evaluate(`__mydeTest.setRemoteTestWindowSize("test-device/w6", 900, 600, { maximized: true })`);
        await desktop.waitFor(
            `(() => {
                const rect = document.querySelector("[data-internal-window='${pendingId}']")?.getBoundingClientRect();
                return Math.abs((rect?.width ?? 0) - ${available.width}) < 2 &&
                    Math.abs((rect?.height ?? 0) - ${available.height}) < 2;
            })()`,
            5000,
        );

        await desktop.evaluate(
            `__mydeTest.setRemoteTestWindowSize("test-device/w6", 900, 600, { maximized: false, fullscreen: false })`,
        );
        await desktop.waitFor(
            `(() => {
                const rect = document.querySelector("[data-internal-window='${pendingId}']")?.getBoundingClientRect();
                return Math.abs((rect?.width ?? 0) - ${900 * uiScale}) < 2;
            })()`,
            5000,
        );

        await desktop.evaluate(
            `document.querySelector("[data-internal-window='${pendingId}'] [data-desktop-ui='pending-pull']")?.click()`,
        );
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${mirrorId}']")`, 5000);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${pendingId}']")`, 5000);
        // 等拉取后的整框过渡收尾再测尺寸
        await desktop.waitFor(
            `Math.abs((document.querySelector("[data-internal-window='${mirrorId}']")?.getBoundingClientRect().width ?? 0) - ${900 * uiScale}) < 0.05`,
            5000,
        );
        // 普通状态拉取后沿用源窗口当前尺寸，视觉尺寸乘接收方界面缩放
        const mirrorBox = await desktop.evaluate<{ width: number; height: number; titlebar: number }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${mirrorId}']");
                const rect = root?.getBoundingClientRect();
                const bar = root?.querySelector("[data-client-titlebar]");
                return {
                    width: rect?.width ?? 0,
                    height: rect?.height ?? 0,
                    titlebar: bar?.getBoundingClientRect().height ?? 0,
                };
            })()
        `);
        expect(mirrorBox.width, "镜像宽度按源窗口内容尺寸").toBeCloseTo(900 * uiScale, 0);
        expect(mirrorBox.height, "镜像高度按源窗口内容尺寸加标题栏").toBeCloseTo(600 * uiScale + mirrorBox.titlebar, 0);
        const after = await state(desktop);
        const mirrorScreen = after.screens.find((screen) => screen.windows.includes(mirrorId));
        expect(mirrorScreen?.id, "拉取后沿用待拉取窗口所在的屏").toBe(pendingScreen?.id);
        expect(mirrorScreen?.pendingRemote, "拉取后转为普通屏").toBe(false);
        expect(after.current, "拉取后切到镜像所在屏").toBe(mirrorScreen?.id);

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(mirrorId)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${mirrorId}']")`, 5000);
    }, 20000);

    it("全局预览里取消订阅原地换成待拉取 mask，并按选屏动画退出预览", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w7",
                title: "取消订阅测试",
                appid: "remote-unsubscribe",
                decorated: true,
                width: 700,
                height: 500,
            })
        `);
        const mirrorId = "remote-window:test-device/w7";
        const pendingId = "remote-pending:test-device/w7";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${mirrorId}']")`, 5000);

        await desktop.key("Tab", { modifiers: 4 });
        const overviewState = await waitState(desktop, (value) => value.overview, 8000, "进入全局预览");
        const mirrorScreen = overviewState.screens.find((screen) => screen.windows.includes(mirrorId));
        expect(mirrorScreen).toBeTruthy();

        await desktop.evaluate(
            `document.querySelector("[data-internal-window='${mirrorId}'] [data-desktop-ui='window-unsubscribe']")?.click()`,
        );
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${pendingId}']")`, 5000);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${mirrorId}']")`, 5000);
        const reverted = await state(desktop);
        // 只换内容：同一张屏退回待拉取 mask，并按“点击这张虚拟屏”的路径退出预览
        const pendingScreen = reverted.screens.find((screen) => screen.windows.includes(pendingId));
        expect(pendingScreen?.id, "原地退回同一张屏").toBe(mirrorScreen?.id);
        expect(pendingScreen?.pendingRemote, "退回后重新成为待拉取屏").toBe(true);
        expect(reverted.overview, "退出预览").toBe(false);
        expect(reverted.current, "退出后落到该屏").toBe(mirrorScreen?.id);
        expect(reverted.overviewProgress, "退出预览仍按选屏动画过渡").toBeGreaterThan(0.05);
        await waitState(desktop, (value) => value.overviewProgress < 0.01, 8000, "预览动画结束");
    });

    it("客户端自绘装饰的远端内容不额外显示服务端标题栏", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w2",
                title: "自绘窗口",
                appid: "remote-client-decorated",
                decorated: false,
                width: 640,
                height: 480,
            })
        `);
        const id = "remote-window:test-device/w2";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 5000);

        const content = await desktop.evaluate<{
            header: string;
            bodyTop: number;
            rootTop: number;
            canvas: boolean;
        }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const header = root?.querySelector("[data-internal-window-header]");
                const body = root?.querySelector("[data-frame-body]");
                return {
                    header: header ? getComputedStyle(header).display : "missing",
                    bodyTop: body?.getBoundingClientRect().top ?? -1,
                    rootTop: root?.getBoundingClientRect().top ?? 0,
                    canvas: !!body?.querySelector("canvas"),
                };
            })()
        `);
        expect(content.header, "客户端自绘装饰时不应再补服务端标题栏").toBe("none");
        expect(content.canvas, "远端内容仍应有 canvas").toBe(true);
        expect(content.bodyTop, "没有标题栏时 canvas 应从窗口顶部开始").toBeCloseTo(content.rootTop, 0);

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });

    it("待拉取 mask 不跟随源窗口装饰，始终显示桌面标题栏", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w3",
                title: "待拉取自绘窗口",
                appid: "remote-pending-client-decorated",
                decorated: false,
                width: 640,
                height: 480,
            }, false)
        `);
        const id = "remote-pending:test-device/w3";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 5000);

        const content = await desktop.evaluate<{
            bar: string;
            barHeight: number;
            decorated: boolean;
            rootHeight: number;
        }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const bar = root?.querySelector("[data-client-titlebar]");
                const frame = root?.querySelector("[data-frame-content]");
                return {
                    bar: bar ? getComputedStyle(bar).display : "missing",
                    barHeight: bar?.getBoundingClientRect().height ?? 0,
                    decorated: frame?.hasAttribute("data-decorated") ?? false,
                    rootHeight: root?.getBoundingClientRect().height ?? 0,
                };
            })()
        `);
        expect(content.bar, "源窗口自绘装饰也应有桌面标题栏").toBe("flex");
        expect(content.decorated, "待拉取 mask 始终按服务端装饰布局").toBe(true);
        expect(content.barHeight, "标题栏高度计入 mask 外框").toBeGreaterThan(0);
        expect(content.rootHeight, "外框高度应包含标题栏").toBeGreaterThan(content.barHeight);

        // mask 内容在内部窗口的 zoom 子树里：标题栏高度按视觉尺寸缩放一次，不能再被 transform 放大
        const scaled = await desktop.evaluate<{ barHeight: number; scale: string }>(`
            (() => {
                __mydeTest.applyUiScale(1.5);
                const root = document.querySelector("[data-internal-window='${id}']");
                const bar = root?.querySelector("[data-client-titlebar]");
                const result = {
                    barHeight: bar?.getBoundingClientRect().height ?? 0,
                    scale: getComputedStyle(document.documentElement).getPropertyValue("--desktop-ui-scale"),
                };
                __mydeTest.applyUiScale(1);
                return result;
            })()
        `);
        expect(scaled.scale).toBe("1.5");
        expect(scaled.barHeight, "缩放后标题栏只放大一次").toBeCloseTo(38 * 1.5, 0);

        await desktop.evaluate(`__mydeTest.closeInternalWindow(${JSON.stringify(id)})`);
        await desktop.waitFor(`!document.querySelector("[data-internal-window='${id}']")`, 5000);
    });
});
