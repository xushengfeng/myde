import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

let desktop: DesktopRunner;

const pendingIds = () =>
    desktop.evaluate<string[]>(
        `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
    );

const pendingTitleOf = (text: string) =>
    desktop.evaluate<string>(`
        (() => {
            const el = [...document.querySelectorAll("[data-internal-window^='remote-pending:']")].find((item) =>
                item.textContent?.includes(${JSON.stringify(text)}),
            );
            return el?.getAttribute("data-internal-window") ?? "";
        })()
    `);

const mirrorFrame = (id: string) =>
    desktop.evaluate<{ width: number; height: number; nonBlank: boolean } | null>(`
        (() => {
            const root = document.querySelector("[data-internal-window='${id}']");
            const canvas = root?.querySelector("canvas");
            if (!canvas || canvas.width < 2) return null;
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            const d = ctx.getImageData(0, 0, Math.min(8, canvas.width), Math.min(8, canvas.height)).data;
            let sum = 0;
            for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
            return { width: canvas.width, height: canvas.height, nonBlank: sum > 0 };
        })()
    `);

describe("远程桌面 mock", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: ":desktop-peer", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);
        await desktop.waitFor("__desktopMock.remoteDesktop?.ready === true", 30000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("远端桌面启动默认 mock 软件，窗口进入待拉取", { timeout: 30000 }, async () => {
        await desktop.waitFor(
            `document.querySelectorAll("[data-internal-window^='remote-pending:']").length === 2`,
            10000,
        );
        const ids = await pendingIds();
        expect(ids).toContain("remote-pending:remote/w1");
        expect(ids).toContain("remote-pending:remote/w2");
        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("Remote Bouncing Ball");
        expect(text).toContain("Remote Rotating Shape");
        // 远端桌面自己也有这两个窗口
        const windows = await desktop.evaluate<unknown[]>("__desktopMock.remoteDesktop.api.state().windows");
        expect(windows.length).toBe(2);
    });

    it("拉取后收到 mock 软件的真实画面，输入转发到远端应用", { timeout: 60000 }, async () => {
        const pending = await pendingTitleOf("Remote Bouncing Ball");
        expect(pending).toBeTruthy();
        const handle = pending.replace("remote-pending:", "");
        const key = `remote-window:${handle}`;

        await desktop.evaluate(`
            (() => {
                const root = document.querySelector("[data-internal-window='${pending}']");
                const el = [...(root?.querySelectorAll("button") ?? [])].find(
                    (item) => item.textContent?.trim() === "拉取窗口",
                );
                el?.click();
            })()
        `);
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${key}'] canvas")`, 10000);
        await desktop.evaluate("__desktopMock.clock.step(2000); __desktopMock.clock.resume()");
        await desktop.waitFor(
            `(() => {
                const canvas = document.querySelector("[data-internal-window='${key}'] canvas");
                if (!canvas) return false;
                const ctx = canvas.getContext("2d");
                if (!ctx) return false;
                const d = ctx.getImageData(0, 0, 4, 4).data;
                return d.some((value) => value > 0);
            })()`,
            15000,
        );
        const frame = await mirrorFrame(key);
        expect(frame?.nonBlank).toBe(true);
        expect(frame?.width).toBeGreaterThan(100);

        const point = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const canvas = document.querySelector("[data-internal-window='${key}'] canvas");
                if (!canvas) return null;
                const rect = canvas.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(point).toBeTruthy();
        if (!point) return;
        await desktop.mouse({ type: "move", x: point.x, y: point.y });
        await desktop.mouse({ type: "down", x: point.x, y: point.y });
        await desktop.mouse({ type: "up", x: point.x, y: point.y });
        await desktop.waitFor(
            `__desktopMock.remoteDesktop.inputs().some((call) => call.key === "input.pointer")`,
            5000,
        );
    });

    it("在远端桌面启动新软件，本机待拉取列表跟着更新", { timeout: 30000 }, async () => {
        await desktop.evaluate(`
            __desktopMock.remoteDesktop.launch("custom", {
                name: "Remote Notes",
                width: 520,
                height: 360,
                color: "#6b4f8a",
                label: "Notes",
            })
        `);
        // 本机 step 会同时推进远端桌面时钟，启动动画和窗口创建都走完
        await desktop.evaluate("__desktopMock.clock.step(2000); __desktopMock.clock.resume()");
        await desktop.waitFor(
            `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].some((el) =>
                el.textContent?.includes("Remote Notes"),
            )`,
            10000,
        );
        // 已拉取的 Bouncing Ball 不再是待拉取卡片，另一张 + 新窗口共 2 张
        const ids = await pendingIds();
        expect(ids.length).toBe(2);
        expect(await desktop.evaluate<number>("__desktopMock.remoteDesktop.api.state().windows.length")).toBe(3);
    });

    it("dispose 移除 iframe、断开连接并清掉待拉取窗口", { timeout: 20000 }, async () => {
        // 远端桌面的电源设备通过互联桥同步到本机 user registry
        await desktop.waitFor(
            `(__mydeTest.userRegistry.peek("power.*.devices") ?? []).some((key) => key.includes("remote/"))`,
            10000,
        );
        await desktop.evaluate("__desktopMock.remoteDesktop.dispose()");
        await desktop.waitFor("!document.querySelector('iframe[data-desktop-mock-peer]')", 5000);
        expect(await desktop.evaluate("__desktopMock.remoteDesktop.ready")).toBe(false);
        await desktop.waitFor(
            `document.querySelectorAll("[data-internal-window^='remote-pending:']").length === 0`,
            5000,
        );
        await desktop.waitFor(
            `document.querySelectorAll("[data-internal-window^='remote-window:']").length === 0`,
            5000,
        );
        // 断开后远端条目不残留（含电源设备）
        await desktop.waitFor(
            `!(__mydeTest.userRegistry.peek("power.*.devices") ?? []).some((key) => key.includes("remote/")) &&
             !__mydeTest.userRegistry.keys().some((key) => key.includes("remote/"))`,
            5000,
        );
        // 幂等：页面 pagehide 还会再调一次
        await desktop.evaluate("__desktopMock.remoteDesktop.dispose()");
    });
});
