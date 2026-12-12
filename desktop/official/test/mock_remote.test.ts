import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

let desktop: DesktopRunner;

const pendingIds = () =>
    desktop.evaluate<string[]>(
        `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
    );

const mirrorCanvas = (id: string) =>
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

describe("远程互联 mock", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: ":desktop-mock", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("默认远端窗口进入待拉取", async () => {
        await desktop.waitFor(
            `document.querySelectorAll("[data-internal-window^='remote-pending:']").length === 2`,
            10000,
        );
        const ids = await pendingIds();
        expect(ids).toContain("remote-pending:remote/w1");
        expect(ids).toContain("remote-pending:remote/w2");
        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("Remote Editor");
        expect(text).toContain("Remote Terminal");
    });

    it("拉取后收到真实视频帧，输入转发到源端", async () => {
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "拉取窗口");
            el?.click();
        })()`);
        const id = "remote-window:remote/w1";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}'] canvas")`, 10000);
        // 让镜像的盒动画/切屏走完
        await desktop.evaluate("__desktopMock.clock.step(2000)");
        await desktop.waitFor(
            `(() => {
                const canvas = document.querySelector("[data-internal-window='${id}'] canvas");
                if (!canvas) return false;
                const ctx = canvas.getContext("2d");
                if (!ctx) return false;
                const d = ctx.getImageData(0, 0, 4, 4).data;
                return d.some((value) => value > 0);
            })()`,
            15000,
        );
        const frame = await mirrorCanvas(id);
        expect(frame?.nonBlank).toBe(true);
        expect(frame?.width).toBeGreaterThan(100);

        const point = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const canvas = document.querySelector("[data-internal-window='${id}'] canvas");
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
        await desktop.waitFor(`__desktopMock.remote.inputs.some((item) => item.key === "input.pointer")`, 5000);
    });

    it("增删改源窗口实时同步", async () => {
        await desktop.evaluate(`
            __desktopMock.remote.updateWindow("w1", { title: "Remote Editor Renamed" })
        `);
        await desktop.waitFor(`document.body.innerText.includes("Remote Editor Renamed")`, 5000);

        const handle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "notes",
                clientId: "remote-notes",
                appid: "mock.remote.notes",
                title: "Remote Notes",
                width: 500,
                height: 360,
            })
        `);
        expect(handle).toBeTruthy();
        await desktop.waitFor(
            `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].some((el) =>
                el.textContent?.includes("Remote Notes"),
            )`,
            5000,
        );

        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `![...document.querySelectorAll("[data-internal-window^='remote-pending:']")].some((el) =>
                el.textContent?.includes("Remote Notes"),
            )`,
            5000,
        );
    });
});
