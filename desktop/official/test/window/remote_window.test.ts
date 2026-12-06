import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { resetDesktop, state } from "./helpers";

let desktop: DesktopRunner;

describe("远端窗口 content", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    afterEach(async () => {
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
                scale: 1,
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
            contentRadius: number;
            titlebarRadius: number;
        }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const contentRoot = root?.querySelector("[data-frame-content]");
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
                    contentRadius: contentRoot ? Number.parseFloat(getComputedStyle(contentRoot).borderRadius) : 0,
                    titlebarRadius: header ? Number.parseFloat(getComputedStyle(header).borderTopLeftRadius) : 0,
                };
            })()
        `);
        expect(content.header, "服务端装饰的远端窗口应有标题栏").toBe(true);
        expect(content.headerText).toContain("远端窗口");
        expect(content.canvas, "远端内容应有 canvas").toBe(true);
        expect(content.body, "canvas 应放在 content body 里").toBe(true);
        expect(content.width).toBeGreaterThan(300);
        expect(content.height).toBeGreaterThan(200);
        expect(content.contentRadius, "普通远端窗口内容应有圆角").toBeGreaterThan(0);
        expect(content.titlebarRadius, "普通远端窗口标题栏应有圆角").toBeGreaterThan(0);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(id)})`);
        await desktop.waitFor(
            `(() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                return (root?.getBoundingClientRect().width ?? 0) > ${content.width + 100};
            })()`,
            5000,
        );
        const maximizedWidth = await desktop.evaluate<number>(
            `document.querySelector("[data-internal-window='${id}']")?.getBoundingClientRect().width ?? 0`,
        );
        const available = (await state(desktop)).available.width;
        expect(Math.abs(maximizedWidth - available)).toBeLessThan(2);
        const maximizedChrome = await desktop.evaluate<{ contentRadius: number; titlebarRadius: number }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const contentRoot = root?.querySelector("[data-frame-content]");
                const header = root?.querySelector("[data-internal-window-header]");
                return {
                    contentRadius: contentRoot ? Number.parseFloat(getComputedStyle(contentRoot).borderRadius) : -1,
                    titlebarRadius: header ? Number.parseFloat(getComputedStyle(header).borderTopLeftRadius) : -1,
                };
            })()
        `);
        expect(maximizedChrome.contentRadius, "最大化的远端内容应与本地窗口一样去掉圆角").toBe(0);
        expect(maximizedChrome.titlebarRadius, "最大化的远端标题栏应与本地窗口一样去掉圆角").toBe(0);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(id)})`);
        await desktop.waitFor(
            `(() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                return (root?.getBoundingClientRect().width ?? 0) < ${maximizedWidth - 100};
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

    it("客户端自绘装饰的远端内容不额外显示服务端标题栏", async () => {
        await desktop.evaluate(`
            __mydeTest.addRemoteTestWindow({
                id: "w2",
                title: "自绘窗口",
                appid: "remote-client-decorated",
                decorated: false,
                width: 640,
                height: 480,
                scale: 1,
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
});
