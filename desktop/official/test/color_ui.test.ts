import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

let desktop: DesktopRunner;

describe("设置 · 色彩", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 90000 });
    }, 120000);

    afterAll(async () => {
        await desktop.close();
    });

    it("显示统一的色彩分区", async () => {
        await desktop.waitFor("!!window.__mydeTest", 60000);
        await desktop.evaluate("window.__mydeTest.openSettings()");
        await desktop.waitFor("document.body.innerText.includes('显示')");
        const clicked = await desktop.evaluate<boolean>(`(() => {
            const el = [...document.querySelectorAll('*')].find(
                (node) => node.textContent === '色彩',
            );
            if (el instanceof HTMLElement) { el.click(); return true; }
            return false;
        })()`);
        expect(clicked).toBe(true);
        await desktop.waitFor("document.body.innerText.includes('没有找到可调颜色的显示器')");

        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("色彩");
    }, 60000);
});
