import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";
import { sleep } from "../../../../src/test_runner/process_utils";
import { frameBox, launchMock, resetDesktop, state } from "./helpers";

let desktop: DesktopRunner;

describe("远端 mask 内容替换", () => {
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

    it("原窗口最大化时，mask 恢复用最大化前的尺寸，取回后仍最大化", async () => {
        const win = await launchMock(desktop, {
            appid: "remote-mask-max",
            width: 480,
            height: 360,
            env: { DECORATED: "1" },
        });
        const handle = win.handle;
        const normal = await frameBox(desktop, handle);
        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `(() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                return frame?.hasAttribute("data-maximized") === true &&
                    Math.abs((frame?.getBoundingClientRect().width ?? 0) - __mydeTest.state().available.width) < 2;
            })()`,
            5000,
        );
        const maximized = await frameBox(desktop, handle);

        await desktop.evaluate(`__mydeTest.showRemoteMask(${JSON.stringify(handle)}, "设备 A", "远端窗口")`);
        await desktop.waitFor(
            `!!document.querySelector("[data-client-window='${handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );
        const maskMax = await frameBox(desktop, handle);
        expect(maskMax?.width).toBeCloseTo(maximized?.width ?? 0, 0);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `document.querySelector("[data-client-window='${handle}']")?.hasAttribute("data-maximized") === false`,
            5000,
        );
        const restored = await frameBox(desktop, handle);
        expect(restored?.width).toBeCloseTo(normal?.width ?? 0, 0);

        await desktop.evaluate(`__mydeTest.hideRemoteMask(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `(() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                return frame?.hasAttribute("data-maximized") === true &&
                    Math.abs((frame?.getBoundingClientRect().width ?? 0) - ${maximized?.width ?? 0}) < 2;
            })()`,
            5000,
        );
        const back = await frameBox(desktop, handle);
        expect(back?.width).toBeCloseTo(maximized?.width ?? 0, 0);
    });

    it("替换本地 content，可最大化/恢复，取回后恢复原内容", async () => {
        const win = await launchMock(desktop, {
            appid: "remote-mask-test",
            width: 480,
            height: 360,
            env: { DECORATED: "1" },
        });
        const handle = win.handle;
        const before = await frameBox(desktop, handle);
        const bodyId = await desktop.evaluate<string>(`
            document.querySelector("[data-client-window='${handle}'] [data-frame-body]")?.id ?? ""
        `);
        expect(bodyId, "本地窗口应有 xdg content body").not.toBe("");

        await desktop.evaluate(`__mydeTest.showRemoteMask(${JSON.stringify(handle)}, "设备 A", "远端窗口")`);
        await desktop.waitFor(
            `!!document.querySelector("[data-client-window='${handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );

        const mask = await desktop.evaluate<{
            title: string;
            width: number;
            maskBody: boolean;
            localDetached: boolean;
        }>(`
            (() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                const bar = frame?.querySelector("[data-client-titlebar]");
                const body = frame?.querySelector("[data-frame-body]");
                return {
                    title: bar?.textContent ?? "",
                    width: frame?.getBoundingClientRect().width ?? 0,
                    maskBody: !!body?.querySelector("[data-desktop-ui='remote-source-mask-card']"),
                    localDetached: !document.getElementById(${JSON.stringify(bodyId)}),
                };
            })()
        `);
        expect(mask.title).toContain("设备 A");
        expect(mask.maskBody, "frame 里应是 mask 卡片").toBe(true);
        expect(mask.localDetached, "本地 xdg 内容应从 frame 摘掉").toBe(true);
        expect(mask.width).toBeCloseTo(before?.width ?? 0, 0);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `document.querySelector("[data-client-window='${handle}']")?.hasAttribute("data-maximized") === true`,
            5000,
        );
        const maximized = await desktop.evaluate<{ width: number; available: number }>(`
            (() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                return {
                    width: frame?.getBoundingClientRect().width ?? 0,
                    available: __mydeTest.state().available.width,
                };
            })()
        `);
        expect(Math.abs(maximized.width - maximized.available)).toBeLessThan(2);

        await desktop.evaluate(`__mydeTest.toggleMaximize(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `document.querySelector("[data-client-window='${handle}']")?.hasAttribute("data-maximized") === false`,
            5000,
        );
        const restored = await frameBox(desktop, handle);
        expect(restored?.width).toBeCloseTo(before?.width ?? 0, 0);

        await desktop.evaluate(`__mydeTest.hideRemoteMask(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `!document.querySelector("[data-client-window='${handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );
        const after = await desktop.evaluate<{ localBack: boolean; width: number }>(`
            (() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                return {
                    localBack: !!document.getElementById(${JSON.stringify(bodyId)}),
                    width: frame?.getBoundingClientRect().width ?? 0,
                };
            })()
        `);
        expect(after.localBack, "取回后本地 xdg 内容应重新挂回").toBe(true);
        expect(after.width).toBeCloseTo(before?.width ?? 0, 0);
        expect((await state(desktop)).windows.find((item) => item.handle === handle)?.maximized).toBe(false);
    });

    it("源窗口在远端被放大/最大化时，mask 保持本机可用区尺寸", { timeout: 30000 }, async () => {
        const win = await launchMock(desktop, {
            appid: "remote-mask-independent",
            width: 480,
            height: 360,
            env: { DECORATED: "1", SIZE_MODE: "configure" },
        });
        const handle = win.handle;
        const available = (await state(desktop)).available;

        // 源窗口已经被远端显示器放大到超过本机可用区
        await desktop.evaluate(`__mydeTest.setSourceWindowSize(${JSON.stringify(handle)}, 1600, 1000)`);
        await desktop.waitFor(
            `(document.querySelector("[data-client-window='${handle}']")?.getBoundingClientRect().width ?? 0) > ${available.width}`,
            5000,
        );

        await desktop.evaluate(`__mydeTest.showRemoteMask(${JSON.stringify(handle)}, "设备 A", "远端窗口")`);
        await desktop.waitFor(
            `!!document.querySelector("[data-client-window='${handle}'] [data-desktop-ui='remote-source-mask-card']")`,
            5000,
        );
        const mask = await frameBox(desktop, handle);
        expect(mask?.width ?? 0, "mask 不应超过本机可用区").toBeLessThanOrEqual(available.width + 1);

        // 远端把源窗口切到最大化，源客户端按更大的尺寸重绘
        await desktop.evaluate(`__mydeTest.maximizeSourceWindow(${JSON.stringify(handle)}, 1900, 1200)`);
        await desktop.waitFor(
            `__mydeTest.state().windows.find((item) => item.handle === '${handle}')?.maximized === true`,
            5000,
        );
        await sleep(300);
        const frozen = await desktop.evaluate<{ width: number; height: number; maximized: boolean }>(`
            (() => {
                const frame = document.querySelector("[data-client-window='${handle}']");
                return {
                    width: frame?.getBoundingClientRect().width ?? 0,
                    height: frame?.getBoundingClientRect().height ?? 0,
                    maximized: frame?.hasAttribute("data-maximized") ?? false,
                };
            })()
        `);
        expect(frozen.width, "源窗口最大化不应改变 mask 宽度").toBeCloseTo(mask?.width ?? 0, 0);
        expect(frozen.height, "源窗口最大化不应改变 mask 高度").toBeCloseTo(mask?.height ?? 0, 0);
        expect(frozen.maximized, "mask 不应跟着源窗口进入最大化").toBe(false);
    });
});
