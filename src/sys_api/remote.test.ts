import { describe, expect, it } from "vitest";
import type { WaylandServer } from "../wayland";
import { createRemoteInputRouter, createRemoteScreenInputRouter } from "./remote";

function setup(size: { width: number; height: number } | null = { width: 1000, height: 500 }) {
    const calls: { key: string; args: unknown[] }[] = [];
    const server = {
        notify(key: string, ...args: unknown[]) {
            calls.push({ key, args });
        },
    } as unknown as WaylandServer;
    const router = createRemoteInputRouter(server, {
        handle: "win-1",
        size: () => size ?? undefined,
    });
    return { calls, router };
}

describe("remote input router", () => {
    it("maps normalized absolute motion to the target surface", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.25, y: 0.5 });
        expect(calls).toEqual([
            {
                key: "input.pointer",
                args: ["win-1", { type: "move", x: 250, y: 250, button: 0 }, "seat1"],
            },
        ]);
    });

    it("accumulates relative motion from the last position and clamps it", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "relative", dx: 0.1, dy: -0.1 });
        router.handle({ kind: "pointerMove", space: "relative", dx: 5, dy: -5 });
        expect(calls.map((call) => call.args[1])).toEqual([
            { type: "move", x: 600, y: 200, button: 0 },
            { type: "move", x: 1000, y: 0, button: 0 },
        ]);
    });

    it("maps evdev pointer buttons and keeps the press/release pair on the same window", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0, y: 0 });
        router.handle({ kind: "pointerButton", button: 0x111, state: "pressed" });
        router.handle({ kind: "pointerButton", button: 0x111, state: "released" });
        expect(calls.slice(1).map((call) => call.args[1])).toEqual([
            { type: "down", x: 0, y: 0, button: 2 },
            { type: "up", x: 0, y: 0, button: 2 },
        ]);
        expect(calls.every((call) => call.args[0] === "win-1")).toBe(true);
    });

    it("uses the requested seat for clients that do not bind seat1", () => {
        const calls: { key: string; args: unknown[] }[] = [];
        const server = {
            notify(key: string, ...args: unknown[]) {
                calls.push({ key, args });
            },
        } as unknown as WaylandServer;
        const router = createRemoteInputRouter(
            server,
            { handle: "win-1", size: () => ({ width: 100, height: 100 }) },
            { seat: "seat0" },
        );
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.1, y: 0.2 });
        expect(calls[0]?.args[3]).toBe("seat0");
        expect(calls[1]?.args[2]).toBe("seat0");
    });

    it("sends keyboard events on the remote seat", () => {
        const { calls, router } = setup();
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        router.handle({ kind: "key", keycode: 30, state: "released" });
        expect(calls).toEqual([
            { key: "input.key", args: ["win-1", 30, "pressed", "seat1"] },
            { key: "input.key", args: ["win-1", 30, "released", "seat1"] },
        ]);
    });

    it("scales smooth and discrete scroll by the current target size", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerAxis", dx: 0.1, dy: -0.2, finish: true });
        router.handle({ kind: "pointerAxisDiscrete", axis: "vertical", steps: 2 });
        expect(calls[0]?.args[1]).toMatchObject({
            deltaX: 100,
            deltaY: -100,
            source: "continuous",
            stop: true,
            relativeDirection: "identical",
        });
        expect(calls[1]?.args[1]).toMatchObject({
            deltaX: 0,
            deltaY: 200,
            source: "wheel",
            value120Y: 240,
        });
    });

    it("ignores input when the target window is gone", () => {
        const { calls, router } = setup(null);
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.5, y: 0.5 });
        router.handle({ kind: "pointerButton", button: 0x110, state: "pressed" });
        expect(calls).toEqual([]);
    });

    it("releases held keys and buttons, then cancels touches", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.2, y: 0.2 });
        router.handle({ kind: "pointerButton", button: 0x110, state: "pressed" });
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        router.handle({ kind: "touch", phase: "down", target: 0, slot: 1, x: 0.3, y: 0.4 });
        calls.length = 0;

        router.release();
        expect(calls).toEqual([
            { key: "input.pointer", args: ["win-1", { type: "up", x: 200, y: 100, button: 0 }, "seat1"] },
            { key: "input.key", args: ["win-1", 30, "released", "seat1"] },
            { key: "input.touch", args: ["win-1", { type: "cancel" }, "seat1"] },
        ]);

        calls.length = 0;
        router.release();
        expect(calls).toEqual([]);
    });
});

describe("remote screen input router", () => {
    const windows = {
        "win-a": { x: 0, y: 0, width: 500, height: 250, seat: "seat1" },
        "win-b": { x: 500, y: 0, width: 500, height: 250, seat: "seat0" },
    } as const;

    function setup() {
        const calls: { key: string; args: unknown[] }[] = [];
        const focused: string[] = [];
        const server = {
            notify(key: string, ...args: unknown[]) {
                calls.push({ key, args });
            },
        } as unknown as WaylandServer;
        const router = createRemoteScreenInputRouter(server, {
            size: () => ({ width: 1000, height: 500 }),
            hitTest: (x) => (x < 500 ? "win-a" : x < 1000 ? "win-b" : undefined),
            local: (handle, x, y) => {
                const window = windows[handle as keyof typeof windows];
                if (!window) return undefined;
                // 假窗口按 2 倍缩放，验证滚轮从 CSS px 换回 surface-local。
                return { x: (x - window.x) / 2, y: (y - window.y) / 2, scale: 2 };
            },
            focused: () => "win-a",
            seatFor: (handle) => windows[handle as keyof typeof windows]?.seat ?? "seat0",
            focus: (handle) => focused.push(handle),
        });
        return { calls, focused, router };
    }

    it("routes absolute motion to the window under the pointer", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.75, y: 0.5 });
        expect(calls).toEqual([
            { key: "input.pointer", args: ["win-b", { type: "move", x: 125, y: 125, button: 0 }, "seat0"] },
        ]);
    });

    it("starts relative motion at the screen center", () => {
        const { calls, router } = setup();
        // 中心 (500,250) 落在 win-b（x >= 500）。
        router.handle({ kind: "pointerMove", space: "relative", dx: 0.1, dy: 0 });
        expect(calls[0]?.args[0]).toBe("win-b");
        expect((calls[0]?.args[1] as { x: number }).x).toBe(50);
    });

    it("focuses the window on press and keeps the release on it", () => {
        const { calls, focused, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.75, y: 0.5 });
        router.handle({ kind: "pointerButton", button: 0x110, state: "pressed" });
        router.handle({ kind: "pointerButton", button: 0x110, state: "released" });
        expect(focused).toEqual(["win-b"]);
        expect(calls.slice(1).map((call) => call.args[1])).toEqual([
            { type: "down", x: 125, y: 125, button: 0 },
            { type: "up", x: 125, y: 125, button: 0 },
        ]);
    });

    it("sends keys to the pointer window, or the desktop focus before any motion", () => {
        const { calls, router } = setup();
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.75, y: 0.5 });
        router.handle({ kind: "key", keycode: 31, state: "pressed" });
        expect(calls.filter((call) => call.key === "input.key")).toEqual([
            { key: "input.key", args: ["win-a", 30, "pressed", "seat1"] },
            { key: "input.key", args: ["win-b", 31, "pressed", "seat0"] },
        ]);
    });

    it("converts scroll from screen CSS pixels to the target surface", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.75, y: 0.5 });
        router.handle({ kind: "pointerAxis", dx: 0.1, dy: -0.2, finish: true });
        expect(calls[1]?.args[1]).toMatchObject({
            deltaX: 50,
            deltaY: -50,
            source: "continuous",
            stop: true,
        });
    });

    it("drops input over the desktop UI", () => {
        const { calls, router } = setup();
        // 最右侧没有窗口：模拟面板/空桌面。
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 1, y: 0.5 });
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        expect(calls.map((call) => call.key)).toEqual(["input.key"]);
    });

    it("releases held keys and buttons on their own windows", () => {
        const { calls, router } = setup();
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.25, y: 0.5 });
        router.handle({ kind: "pointerButton", button: 0x110, state: "pressed" });
        router.handle({ kind: "key", keycode: 30, state: "pressed" });
        router.handle({ kind: "pointerMove", space: "absolute", target: 0, x: 0.75, y: 0.5 });
        router.handle({ kind: "pointerButton", button: 0x111, state: "pressed" });
        calls.length = 0;

        router.release();
        expect(calls).toEqual([
            { key: "input.pointer", args: ["win-a", { type: "up", x: 375, y: 125, button: 0 }, "seat1"] },
            { key: "input.pointer", args: ["win-b", { type: "up", x: 125, y: 125, button: 2 }, "seat0"] },
            { key: "input.key", args: ["win-a", 30, "released", "seat1"] },
        ]);
    });
});
