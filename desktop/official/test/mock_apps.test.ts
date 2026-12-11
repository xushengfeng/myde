import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";
import { sleep } from "../../../src/test_runner/process_utils";
import { getProjectRoot } from "../../../src/test_runner/test_runner";

const entry = path.join(__dirname, "../dist/index.js");
const mockApp = path.join(getProjectRoot(), "test/simple_app/target/debug/window_open");
const hasBuild = fs.existsSync(entry) && fs.existsSync(mockApp);
const run = hasBuild ? it : it.skip;

type ScreenState = {
    id: string;
    windows: string[];
    empty: boolean;
    launchpad: boolean;
    current: boolean;
};

type DesktopState = {
    screens: ScreenState[];
    current: string;
    focus: string | undefined;
    launcher?: { visible: boolean; focused: boolean };
    windows: { handle: string; screen: string; appid: string }[];
};

let desktop: DesktopRunner;

const state = () => desktop.evaluate<DesktopState>("__mydeTest.state()");

/** 假应用：exec 指向可控制的 mock 客户端，点启动时走真实的启动动画和 Wayland 窗口链路 */
const apps = () => [
    {
        name: "Mock Editor",
        nameLocal: "Mock Editor",
        comment: "",
        commentLocal: "",
        icon: "",
        exec: mockApp,
        env: { APP_ID: "mock-editor", LIFETIME_MS: "60000", WIDTH: "640", HEIGHT: "420" },
        desktopFile: "mock-editor",
        actions: [
            {
                id: "new-window",
                name: "New Window",
                nameLocal: "新建窗口",
                icon: "",
                exec: mockApp,
                env: { APP_ID: "mock-editor-action", LIFETIME_MS: "60000", WIDTH: "500", HEIGHT: "380" },
            },
            {
                id: "new-private-window",
                name: "New Private Window",
                nameLocal: "新建隐私窗口",
                icon: "",
                exec: mockApp,
                env: { APP_ID: "mock-editor-private", LIFETIME_MS: "60000", WIDTH: "500", HEIGHT: "380" },
            },
        ],
    },
    {
        name: "Mock Terminal",
        nameLocal: "Mock Terminal",
        comment: "",
        commentLocal: "",
        icon: "",
        exec: mockApp,
        env: { APP_ID: "mock-terminal", LIFETIME_MS: "60000", WIDTH: "800", HEIGHT: "600" },
        desktopFile: "mock-terminal",
    },
];

describe("mock 应用", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("假应用列表进入启动台和搜索，点击后打开 mock 窗口", { timeout: 60000 }, async () => {
        await desktop.evaluate(`__mydeTest.setApps(${JSON.stringify(apps())})`);
        await desktop.waitFor(
            `document.querySelector("[data-desktop-ui='launchpad']")?.textContent.includes("Mock Editor")`,
            10000,
        );
        const launchpad = await desktop.evaluate<string>(
            `document.querySelector("[data-desktop-ui='launchpad']")?.textContent ?? ""`,
        );
        expect(launchpad).toContain("Mock Terminal");

        await desktop.key("Space", { modifiers: 1 });
        await desktop.waitFor("__mydeTest.state().launcher?.focused === true", 10000);
        await desktop.text("mock editor");
        await desktop.waitFor(
            `document.querySelector("[data-launcher-input]")?.textContent.includes("Mock Editor")`,
            10000,
        );

        // 走真实结果：启动动画、窗口创建、appid 认领、占空桌面并补一张新的空桌面
        await desktop.key("Enter");
        await desktop.waitFor(`document.querySelectorAll("[data-client-frame]").length === 1`, 15000);
        await desktop.waitFor("__mydeTest.state().focus !== undefined", 15000);

        const opened = await state();
        const occupied = opened.screens.filter((screen) => screen.windows.length > 0);
        expect(occupied.length, "窗口应该只占一张虚拟屏").toBe(1);
        expect(occupied[0].windows.length).toBe(1);
        expect(opened.focus).toBe(occupied[0].windows[0]);
        expect(opened.screens.length, "应用屏 + 补出来的空桌面 + 启动台").toBe(3);
        expect(opened.screens.filter((screen) => screen.empty).length).toBe(1);
        expect(
            opened.windows.map((win) => win.appid),
            "应该是假应用启动的 mock 窗口",
        ).toEqual(["mock-editor"]);

        await desktop.evaluate("__mydeTest.closeWindows(); __mydeTest.closeLaunchPanels();");
        try {
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 1500);
        } catch {
            await desktop.evaluate("__mydeTest.forceCloseWindows(); __mydeTest.closeLaunchPanels();");
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 3000);
        }
        const closed = await state();
        expect(closed.screens.some((screen) => screen.windows.length > 0)).toBe(false);
    });

    run("启动器右键和长按打开快捷动作菜单", { timeout: 60000 }, async () => {
        await desktop.evaluate(`__mydeTest.setApps(${JSON.stringify(apps())})`);
        await desktop.waitFor(`document.querySelector("[data-app-tile='mock-editor']") !== null`, 10000);

        // 从搜索切到启动台
        await desktop.key("Space", { modifiers: 1 });
        await desktop.waitFor("__mydeTest.state().launcher?.focused === true", 10000);
        await desktop.text("launchpad");
        await desktop.waitFor(`document.querySelector("[data-launcher-input]")?.textContent.includes("启动台")`, 10000);
        await desktop.key("Enter");
        await desktop.waitFor("__mydeTest.state().screens.some((screen) => screen.launchpad && screen.current)", 10000);
        // 等切屏动画结束，格子矩形才是最终位置
        await sleep(800);

        const point = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const el = document.querySelector("[data-app-tile='mock-editor']");
                if (!el) return null;
                const rect = el.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(point).toBeTruthy();
        if (!point) return;

        // 右键
        await desktop.click(point.x, point.y, "right");
        await desktop.waitFor(
            `document.querySelector("[data-desktop-ui='app-menu']")?.textContent.includes("新建窗口") === true`,
            5000,
            "右键应打开快捷动作菜单",
        );
        const menuText = await desktop.evaluate<string>(
            `document.querySelector("[data-desktop-ui='app-menu']")?.textContent ?? ""`,
        );
        expect(menuText).toContain("新建窗口");
        expect(menuText).toContain("新建隐私窗口");

        // Esc 收起
        await desktop.key("Escape");
        await desktop.waitFor(`document.querySelector("[data-desktop-ui='app-menu']") === null`, 5000);

        // 长按：按住触发，松手不能启动应用
        await desktop.mouse({ type: "down", x: point.x, y: point.y });
        await desktop.waitFor(
            `document.querySelector("[data-desktop-ui='app-menu']") !== null`,
            5000,
            "长按应打开快捷动作菜单",
        );
        await desktop.mouse({ type: "up", x: point.x, y: point.y });
        await sleep(300);
        expect((await state()).windows.length, "长按松手不应启动应用").toBe(0);
        expect(await desktop.evaluate(`document.querySelector("[data-desktop-ui='app-menu']") !== null`)).toBe(true);

        // 点动作行：走真实启动，窗口 appid 来自动作自己的环境
        const rowPoint = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const row = Array.from(document.querySelectorAll("[data-desktop-ui='app-menu'] *")).find(
                    (el) => el.textContent === "新建窗口",
                );
                if (!row) return null;
                const rect = row.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(rowPoint).toBeTruthy();
        if (!rowPoint) return;
        await desktop.click(rowPoint.x, rowPoint.y);
        await desktop.waitFor("__mydeTest.state().windows.length === 1", 15000);
        expect((await state()).windows[0]?.appid).toBe("mock-editor-action");

        await desktop.evaluate("__mydeTest.closeWindows(); __mydeTest.closeLaunchPanels();");
        try {
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 1500);
        } catch {
            await desktop.evaluate("__mydeTest.forceCloseWindows(); __mydeTest.closeLaunchPanels();");
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 3000);
        }
    });

    run("快捷动作名称作为搜索结果", { timeout: 60000 }, async () => {
        await desktop.evaluate(`__mydeTest.setApps(${JSON.stringify(apps())})`);

        await desktop.key("Space", { modifiers: 1 });
        await desktop.waitFor("__mydeTest.state().launcher?.focused === true", 10000);
        await desktop.text("new window");
        await desktop.waitFor(
            `document.querySelector("[data-search-result='action:mock-editor:new-window']") !== null`,
            10000,
            "动作名应作为搜索结果出现",
        );

        // 结果是动作本身，不是应用；副标题标明所属应用
        const rowText = await desktop.evaluate<string>(
            `document.querySelector("[data-search-result='action:mock-editor:new-window']")?.textContent ?? ""`,
        );
        expect(rowText).toContain("新建窗口");
        expect(rowText).toContain("Mock Editor");

        // 搜索结果不再提供右键动作菜单
        const point = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const el = document.querySelector("[data-search-result='action:mock-editor:new-window']");
                if (!el) return null;
                const rect = el.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(point).toBeTruthy();
        if (!point) return;
        await desktop.click(point.x, point.y, "right");
        await sleep(300);
        expect(
            await desktop.evaluate(`document.querySelector("[data-desktop-ui='app-menu']") !== null`),
            "搜索结果右键不应打开动作菜单",
        ).toBe(false);

        // 回车/点击直接执行动作自己的 exec/env
        await desktop.key("Enter");
        await desktop.waitFor("__mydeTest.state().windows.length === 1", 15000);
        expect((await state()).windows[0]?.appid).toBe("mock-editor-action");
        expect((await state()).launcher?.visible, "执行结果后搜索栏应收起").toBe(false);

        await desktop.evaluate("__mydeTest.closeWindows(); __mydeTest.closeLaunchPanels();");
        try {
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 1500);
        } catch {
            await desktop.evaluate("__mydeTest.forceCloseWindows(); __mydeTest.closeLaunchPanels();");
            await desktop.waitFor("__mydeTest.state().screens.length === 2", 3000);
        }
    });
});
