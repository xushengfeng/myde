import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

let desktop: DesktopRunner;

describe("设置 · 文件共享弹窗", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: ":desktop-mock", timeout: 90000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);
    }, 120000);

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("从共享目录打开统一映射配置", async () => {
        await desktop.evaluate("window.__mydeTest.openSettings()");
        await desktop.waitFor("document.body.innerText.includes('互联')");
        await desktop.evaluate(
            `[...document.querySelectorAll("*")].find((node) => node.textContent === "互联")?.click()`,
        );
        await desktop.waitFor("document.body.innerText.includes('文件共享')");

        const clicked = await desktop.evaluate<boolean>(`(() => {
            const button = [...document.querySelectorAll("button")].find((node) => node.textContent === "配置…");
            if (button instanceof HTMLElement) {
                button.click();
                return true;
            }
            return false;
        })()`);
        expect(clicked).toBe(true);

        await desktop.waitFor("document.body.innerText.includes('添加目录')");
        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("共享目录");
        expect(text).toContain("对方看到的是虚拟路径");
    }, 60000);

    it("选完目录后仍停留在共享弹窗里设置对方路径", async () => {
        const clicked = await desktop.evaluate<boolean>(`(() => {
            const button = [...document.querySelectorAll("button")].find((node) => node.textContent === "添加目录");
            if (button instanceof HTMLElement) {
                button.click();
                return true;
            }
            return false;
        })()`);
        expect(clicked).toBe(true);

        const chooser = `document.querySelector('[data-internal-window^="internal:share-dir-chooser"]')`;
        await desktop.waitFor(`!!${chooser}`, 30000);
        await desktop.waitFor(
            `(() => {
            const win = ${chooser};
            const button = win && [...win.querySelectorAll("button")].find((node) => node.textContent === "选择");
            return !!button && !button.disabled;
        })()`,
            30000,
        );

        const accepted = await desktop.evaluate<boolean>(`(() => {
            const win = ${chooser};
            const button = win && [...win.querySelectorAll("button")].find((node) => node.textContent === "选择");
            if (!(button instanceof HTMLElement)) return false;
            // 模拟真实点击先到的 pointerdown：它不该被当成点到设置窗口外面
            button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
            button.click();
            return true;
        })()`);
        expect(accepted).toBe(true);

        await desktop.waitFor(
            "!document.querySelector('[data-internal-window^=\"internal:share-dir-chooser\"]')",
            30000,
        );
        await desktop.waitFor(
            `[...document.querySelectorAll("input[type=text]")].some(
                (node) => node instanceof HTMLInputElement && node.value.startsWith("/"),
            )`,
            30000,
        );
        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("添加目录");
        expect(text).toContain("共享目录");
        const remote = await desktop.evaluate<string>(`(() => {
            const input = [...document.querySelectorAll("input[type=text]")].find(
                (node) => node instanceof HTMLInputElement && node.value.startsWith("/"),
            );
            return input instanceof HTMLInputElement ? input.value : "";
        })()`);
        expect(remote.startsWith("/")).toBe(true);
    }, 60000);
});
