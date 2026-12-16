import { describe, expect, it } from "vitest";
import { createDesktopViewPublisher, type LocalDesktopView, parseDesktopState } from "../src/desktop_view";
import { createHub } from "../src/hub";
import { Registry } from "../src/registry";

function peek(registry: Registry<any>, id: string): unknown {
    return (registry.peek as (id: string) => unknown)(id);
}

async function flush() {
    await Promise.resolve();
    await Promise.resolve();
}

describe("desktop view registry", () => {
    it("发布屏、窗口和导航状态，并给 id 加设备前缀", async () => {
        const raw = new Registry<any>();
        const user = new Registry<any>();
        createHub({ raw, view: user });
        const view: LocalDesktopView = {
            screens: [{ id: "view-1", kind: "workspace", windowIds: ["win-1"] }],
            windows: [{ id: "win-1", title: "终端", appId: "foot", kind: "wayland", pid: 4321, frameRate: 30 }],
            currentScreen: "view-1",
            focusedWindow: "win-1",
            locked: false,
        };
        const actions: string[] = [];
        const states: unknown[] = [];
        const publisher = createDesktopViewPublisher({
            deviceId: "devA",
            raw,
            capture: () => view,
            registerFocusAction: (id) => actions.push(id),
            onState: (state) => states.push(state),
        });
        await flush();

        expect(actions).toEqual(["devA/win-1"]);
        expect(peek(raw, "desktop.devA.virtualScreens")).toEqual(["devA/view-1"]);
        expect(peek(raw, "desktop.devA.virtualScreens.devA/view-1")).toEqual({
            id: "devA/view-1",
            index: 0,
            kind: "workspace",
            windowIds: ["devA/win-1"],
        });
        expect(peek(raw, "desktop.devA.windows")).toEqual(["devA/win-1"]);
        expect(peek(raw, "desktop.devA.windows.devA/win-1")).toEqual({
            id: "devA/win-1",
            title: "终端",
            appId: "foot",
            kind: "wayland",
            pid: 4321,
            frameRate: 30,
        });
        expect(peek(user, "desktop.devA.state")).toEqual({
            currentScreen: "devA/view-1",
            focusedWindow: "devA/win-1",
            locked: false,
        });
        expect(states).toEqual([{ currentScreen: "devA/view-1", focusedWindow: "devA/win-1", locked: false }]);

        // 切屏与聚焦只更新状态；窗口标题变化只更新窗口项
        view.currentScreen = "view-2";
        view.focusedWindow = null;
        view.screens = [
            { id: "view-2", kind: "empty", windowIds: [] },
            { id: "view-1", kind: "workspace", windowIds: ["win-1"] },
        ];
        view.windows[0].title = "编辑器";
        view.windows[0].frameRate = null;
        publisher.schedule();
        await flush();

        expect(peek(raw, "desktop.devA.virtualScreens")).toEqual(["devA/view-2", "devA/view-1"]);
        expect(peek(raw, "desktop.devA.virtualScreens.devA/view-1")).toMatchObject({ index: 1 });
        expect(peek(raw, "desktop.devA.windows.devA/win-1")).toMatchObject({ title: "编辑器", frameRate: null });
        expect(peek(user, "desktop.devA.state")).toEqual({
            currentScreen: "devA/view-2",
            focusedWindow: null,
            locked: false,
        });
        expect(actions).toEqual(["devA/win-1"]);

        // 锁屏/解锁作为 state 变化向外发布
        view.locked = true;
        publisher.schedule();
        await flush();
        expect(peek(user, "desktop.devA.state")).toEqual({
            currentScreen: "devA/view-2",
            focusedWindow: null,
            locked: true,
        });
        expect(states.at(-1)).toEqual({ currentScreen: "devA/view-2", focusedWindow: null, locked: true });
        publisher.dispose();
    });

    it("删除窗口和虚拟屏时同步移除清单项", async () => {
        const raw = new Registry<any>();
        const view: LocalDesktopView = {
            screens: [{ id: "view-1", kind: "workspace", windowIds: ["win-1"] }],
            windows: [{ id: "win-1", title: "窗口", appId: "", kind: "wayland" }],
            currentScreen: "view-1",
            focusedWindow: "win-1",
            locked: false,
        };
        const publisher = createDesktopViewPublisher({
            deviceId: "devA",
            raw,
            capture: () => view,
            registerFocusAction: () => {},
            onState: () => {},
        });
        await flush();

        view.screens = [
            { id: "view-2", kind: "empty", windowIds: [] },
            { id: "view-1", kind: "workspace", windowIds: [] },
        ];
        view.windows = [];
        view.currentScreen = "view-2";
        view.focusedWindow = null;
        publisher.schedule();
        await flush();

        expect(peek(raw, "desktop.devA.windows")).toEqual([]);
        expect(peek(raw, "desktop.devA.windows.devA/win-1")).toBeUndefined();
        expect(peek(raw, "desktop.devA.virtualScreens.devA/view-1")).toMatchObject({ windowIds: [] });
        publisher.dispose();
    });

    it("只接受属于该设备且带前缀的远程导航状态", () => {
        expect(
            parseDesktopState("devB", {
                currentScreen: "devB/view-1",
                focusedWindow: "devB/win-1",
                locked: true,
            }),
        ).toEqual({ currentScreen: "devB/view-1", focusedWindow: "devB/win-1", locked: true });
        expect(parseDesktopState("devB", { currentScreen: "devB/view-1", focusedWindow: null })).toEqual({
            currentScreen: "devB/view-1",
            focusedWindow: null,
            locked: false,
        });
        expect(parseDesktopState("devB", { currentScreen: "devA/view-1", focusedWindow: null })).toBeUndefined();
        expect(parseDesktopState("devB", { currentScreen: "view-1", focusedWindow: null })).toBeUndefined();
        expect(
            parseDesktopState("devB", { currentScreen: "devB/view-1", focusedWindow: "devA/win-1" }),
        ).toBeUndefined();
    });
});
