import { describe, expect, it } from "vitest";
import { InputEventCodes } from "../../input_codes/types";
import { initWaylandProtocols } from "../host/server";
import type { ModuleCtx, SeatRecord, SurfaceId, TextInputV3Data, WaylandObjectId2, WaylandWinId } from "../module";
import { waylandProtocolsNameMap } from "../utils/wayland-proto";
import { waylandCoreModule } from "./core/wayland";
import { cursorShapeModule } from "./ext/cursor_shape";
import { textInputV3Module } from "./ext/text_input_v3";
import { xdgShellModule } from "./ext/xdg_shell";
import { assertModuleConflicts, protocolModules } from "./index";

function handler(key: string) {
    const h = cursorShapeModule.requests.get(key as never);
    if (!h) throw new Error(`未声明 ${key}`);
    return h;
}

const msg = (id: number, args: Record<string, unknown>) => ({ id, proto: {}, op: {}, args }) as never;

describe("协议模块注册", () => {
    it("所有模块的请求键互不冲突（重复会静默覆盖，所以启动即校验）", () => {
        expect(() => assertModuleConflicts()).not.toThrow();
    });

    it("core 与扩展都已注册", () => {
        const names = protocolModules.map((m) => m.name).sort();
        expect(names).toContain("wayland");
        expect(names).toContain("cursor-shape");
        expect(names).toContain("linux-dmabuf-v1");
    });

    it("core 模块不声明反向钩子，扩展才有", () => {
        const withHooks = protocolModules
            .filter((m) => m.hooks.onFrame || m.hooks.onCommit || m.hooks.onDestroy)
            .map((m) => m.name)
            .sort();
        expect(withHooks).toEqual([
            "ext-background-effect-v1",
            "fractional-scale-v1",
            "presentation-time",
            "text-input-unstable-v3",
            "viewporter",
            "xdg-shell",
        ]);
    });

    it("registry 一次广播两把 wl_seat，onBind 按广播序命名 seat0/seat1", () => {
        initWaylandProtocols();
        const wlSeatNames = [...waylandProtocolsNameMap]
            .filter(([, proto]) => proto.name === "wl_seat")
            .map(([name]) => name);
        // seat 必须在客户端启动时就已在 registry（Firefox/GTK 不认运行中新增的），所以要一次性广播齐
        expect(wlSeatNames).toHaveLength(2);

        const seatProto = waylandProtocolsNameMap.get(wlSeatNames[0]);
        const globals = waylandCoreModule.globals.find((g) => g.name === "wl_seat");
        expect(globals?.onBind, "core 未声明 wl_seat 的 onBind").toBeDefined();

        const added: string[] = [];
        const announced: string[] = [];
        const ctx = {
            core: {
                registry: {
                    globals: () =>
                        [...waylandProtocolsNameMap]
                            .filter(([, proto]) => proto.name === "wl_seat")
                            .map(([name, protocol]) => ({ name, protocol })),
                },
            },
            domain: { seat: { addSeat: (_id: number, name: string) => added.push(name) } },
            send: (_id: number, event: string, args: Record<string, unknown>) => {
                if (event === "wl_seat.name") announced.push(String(args.name));
            },
        } as unknown as ModuleCtx;

        // 只 bind 第二把的客户端也得叫 seat1（否则 input.* 的 seat 选择器会喂错人）
        globals?.onBind?.(
            { name: wlSeatNames[1], id: 42 as unknown as WaylandObjectId2<"wl_seat">, protocol: seatProto } as never,
            ctx,
        );
        expect(added).toEqual(["seat1"]);
        expect(announced).toEqual(["seat1"]);
    });
});

describe("桌面命令（actions）", () => {
    it("每个命令只有一个声明方，且按协议归属", () => {
        const owner = new Map<string, string>();
        for (const m of protocolModules) {
            for (const key of m.actions.keys()) {
                expect(owner.has(key), `命令 ${key} 同时由 ${owner.get(key)} 与 ${m.name} 声明`).toBe(false);
                owner.set(key, m.name);
            }
        }
        // 输入与剪贴板属 seat/data-device，即 core
        expect(owner.get("input.pointer")).toBe("wayland");
        expect(owner.get("input.scroll")).toBe("wayland");
        expect(owner.get("input.key")).toBe("wayland");
        expect(owner.get("input.text")).toBe("wayland");
        expect(owner.get("clipboard.offer")).toBe("wayland");
        // 窗口命令属 xdg-shell
        for (const key of [
            "window.focus",
            "window.blur",
            "window.close",
            "window.setBox",
            "window.setSize",
            "window.setScale",
            "window.maximize",
            "window.unmaximize",
            "window.fullscreen",
            "window.unfullscreen",
            "window.minimize",
        ]) {
            expect(owner.get(key), `命令 ${key} 没有声明方`).toBe("xdg-shell");
        }
    });

    it("window.setScale 只覆盖单个窗口的 preferred scale", () => {
        const action = xdgShellModule.actions.get("window.setScale");
        expect(action, "xdg-shell 未声明 window.setScale").toBeDefined();
        const overrides = new Map<SurfaceId, number>();
        const sent: { id: number; event: string; args: Record<string, unknown> }[] = [];
        const emitted: string[] = [];
        const ctx = {
            domain: {
                windows: {
                    get: () => ({}),
                },
                xdgSurface: {
                    getXdgSurfaceByToplevel: () => 200,
                    getXdgSurface: () => ({ surface: 100 }),
                },
                output: { scaleOverrides: overrides },
                fractionalScale: { bySurface: new Map<SurfaceId, number>([[100 as SurfaceId, 300]]) },
            },
            objects: { getOption: () => ({ version: 6 }), has: () => true },
            client: {
                output: () => ({ scale: 1 }),
                emit: (event: string) => emitted.push(event),
            },
            sendNow: (id: number, event: string, args: Record<string, unknown>) => sent.push({ id, event, args }),
        } as unknown as ModuleCtx;

        action?.({ winId: 1 as WaylandWinId, args: [1.5] }, ctx);
        expect(overrides.get(100 as SurfaceId)).toBe(1.5);
        expect(emitted).toEqual(["windowScale"]);
        expect(sent.map((item) => item.event)).toEqual([
            "wl_surface.preferred_buffer_scale",
            "wp_fractional_scale_v1.preferred_scale",
        ]);
        expect(sent[0]?.args).toMatchObject({ factor: 2 });
        expect(sent[1]?.args).toMatchObject({ scale: 180 });

        // 相同覆盖值不重复下发 preferred scale，也不触发 window.changed
        sent.length = 0;
        emitted.length = 0;
        action?.({ winId: 1 as WaylandWinId, args: [1.5] }, ctx);
        expect(sent).toEqual([]);
        expect(emitted).toEqual([]);

        action?.({ winId: 1 as WaylandWinId, args: [null] }, ctx);
        expect(overrides.has(100 as SurfaceId)).toBe(false);
        expect(emitted).toEqual(["windowScale"]);
        expect(sent[0]?.args).toMatchObject({ factor: 1 });
        expect(sent[1]?.args).toMatchObject({ scale: 120 });
    });

    it("input.key 组 wl_keyboard.key，修饰键才补发 wl_keyboard.modifiers", () => {
        const action = waylandCoreModule.actions.get("input.key");
        expect(action, "core 未声明 input.key").toBeDefined();

        const sent: { id: number; event: string; args: Record<string, unknown> }[] = [];
        const mods = new Set<number>();
        // per-seat：焦点、键盘、修饰键都挂在 SeatRecord 上
        const seat = {
            name: "seat0",
            keyboards: new Set([7 as WaylandObjectId2<"wl_keyboard">]),
            keyboardFocus: 100 as unknown as SurfaceId,
            pressedKeys: new Set<number>(),
            mods,
        } as unknown as SeatRecord;
        const ctx = {
            domain: {
                serial: { next: () => 5 },
                seat: {
                    byName: (name: string) => (name === "seat0" ? seat : undefined),
                    noteKeyboardPress: () => {},
                    modifierMask: (s: SeatRecord) => {
                        let mask = 0;
                        for (const b of s.mods) mask |= 1 << b;
                        return mask;
                    },
                    isKeyPressed: (s: SeatRecord, k: number) => s.pressedKeys.has(k),
                    pressKey: (s: SeatRecord, k: number) => {
                        if (s.pressedKeys.has(k)) return false;
                        s.pressedKeys.add(k);
                        if (k === InputEventCodes.KEY_LEFTSHIFT) s.mods.add(0);
                        return true;
                    },
                    releaseKey: (s: SeatRecord, k: number) => {
                        if (!s.pressedKeys.delete(k)) return false;
                        if (k === InputEventCodes.KEY_LEFTSHIFT) s.mods.delete(0);
                        return true;
                    },
                    takePressedKeys: (s: SeatRecord) => {
                        const keys = [...s.pressedKeys];
                        const modifiersChanged = s.mods.size > 0;
                        s.pressedKeys.clear();
                        s.mods.clear();
                        return { keys, modifiersChanged };
                    },
                },
                xdgSurface: {
                    getXdgSurfaceByToplevel: () => 200,
                    getXdgSurface: () => ({ surface: 100 }),
                },
            },
            objects: { has: () => true },
            sendNow: (id: number, event: string, args: Record<string, unknown>) => sent.push({ id, event, args }),
            notify: { focus: () => {} },
        } as unknown as ModuleCtx;

        // 普通按键：只有 wl_keyboard.key
        action?.({ winId: 1 as WaylandWinId, args: [30, "pressed"] }, ctx);
        expect(sent.map((s) => s.event)).toEqual(["wl_keyboard.key"]);
        expect(sent[0].id).toBe(7);
        expect(sent[0].args).toMatchObject({ serial: 5, key: 30 });

        // 修饰键：key 之后补发 modifiers，掩码来自该 seat
        sent.length = 0;
        action?.({ winId: 1 as WaylandWinId, args: [InputEventCodes.KEY_LEFTSHIFT, "pressed"] }, ctx);
        expect(sent.map((s) => s.event)).toEqual(["wl_keyboard.key", "wl_keyboard.modifiers"]);
        expect(sent[1].args).toMatchObject({ serial: 5, mods_depressed: 1 << 0 });

        // 没有键盘焦点时，事件自带窗口：先补 enter（带当前按键快照），再发 key
        action?.({ winId: 1 as WaylandWinId, args: [30, "released"] }, ctx);
        sent.length = 0;
        seat.keyboardFocus = null;
        action?.({ winId: 1 as WaylandWinId, args: [30, "pressed"] }, ctx);
        expect(sent.map((s) => s.event)).toEqual(["wl_keyboard.enter", "wl_keyboard.modifiers", "wl_keyboard.key"]);
        expect(sent[0].args).toMatchObject({
            surface: 100,
            keys: new Uint32Array([InputEventCodes.KEY_LEFTSHIFT]),
        });
    });

    it("input.text 只是转发（带 seat），仲裁由各 text_input 模块的 onTextInput 自判", () => {
        const action = waylandCoreModule.actions.get("input.text");
        const calls: [string, string, boolean][] = [];
        const ctx = {
            domain: { seat: { byName: (name: string) => (name.startsWith("seat") ? { name } : undefined) } },
            notify: { textInput: (seat: string, text: string, preedit: boolean) => calls.push([seat, text, preedit]) },
        } as unknown as ModuleCtx;

        // 不传 seat → 缺省 seat0
        action?.({ winId: 1 as WaylandWinId, args: ["hi", true] }, ctx);
        expect(calls).toEqual([["seat0", "hi", true]]);

        // 显式另一把 seat → 透传
        action?.({ winId: 1 as WaylandWinId, args: ["hi", false, "seat1"] }, ctx);
        expect(calls[1]).toEqual(["seat1", "hi", false]);
    });
});

describe("cursor-shape 模块", () => {
    const pointer = 21;
    const device = 11;
    function cursorCtx(shapeCalls: string[], errors: unknown[], enterSerial = 7) {
        return {
            objects: {
                getOption: (id: number | undefined) =>
                    id === device ? { data: { pointer } } : id === pointer ? { data: { enterSerial } } : undefined,
            },
            cursor: { setShape: (s: string) => shapeCalls.push(s) },
            postError: (...a: unknown[]) => errors.push(a),
        } as unknown as ModuleCtx;
    }

    it("set_shape 把枚举名交给 CursorStore（语义光标，后到者生效）", () => {
        const shapeCalls: string[] = [];
        const errors: unknown[] = [];
        const ctx = cursorCtx(shapeCalls, errors);

        handler("wp_cursor_shape_device_v1.set_shape")(msg(device, { serial: 7, shape: 1 }), ctx);

        expect(errors).toHaveLength(0);
        expect(shapeCalls).toHaveLength(1);
        expect(typeof shapeCalls[0]).toBe("string");
    });

    it("serial 不是该 pointer 最近一次 enter 时忽略请求", () => {
        const shapeCalls: string[] = [];
        const errors: unknown[] = [];
        const ctx = cursorCtx(shapeCalls, errors);

        handler("wp_cursor_shape_device_v1.set_shape")(msg(device, { serial: 9, shape: 1 }), ctx);

        expect(errors).toHaveLength(0);
        expect(shapeCalls).toHaveLength(0);
    });

    it("非法 shape 发协议错误，不改光标", () => {
        const shapeCalls: string[] = [];
        const errors: unknown[] = [];
        const ctx = cursorCtx(shapeCalls, errors);

        handler("wp_cursor_shape_device_v1.set_shape")(msg(device, { serial: 7, shape: 0x7ffffff0 }), ctx);

        expect(shapeCalls).toHaveLength(0);
        expect(errors).toHaveLength(1);
    });
});

describe("text-input-unstable-v3 模块", () => {
    const state = () => ({
        enabled: false,
        surroundingText: { text: "", cursor: 0, anchor: 0 },
        textChangeCause: "input_method" as const,
        contentHint: 0,
        contentPurpose: 0,
        cursorRect: null,
    });

    function setup(commitCount = 3) {
        const sent: { id: number; event: string; args: Record<string, unknown> }[] = [];
        const data: TextInputV3Data = {
            seat: "seat0",
            entered: true,
            commitCount,
            current: { ...state(), enabled: true },
            pending: state(),
        };
        const ctx = {
            domain: {
                textInput: { owner: { protocol: "v3", id: 10 } },
                textInputV3: { focus: new Map<string, SurfaceId | null>(), m: new Map([[10, data]]) },
            },
            objects: { has: () => true },
            sendNow: (id: number, event: string, args: Record<string, unknown>) => sent.push({ id, event, args }),
        } as unknown as ModuleCtx;
        const request = (key: string) => {
            const h = textInputV3Module.requests.get(key as never);
            if (!h) throw new Error(`未声明 ${key}`);
            return h;
        };
        return { sent, data, ctx, request };
    }

    it("预编辑带 done 一次性下发，serial 用客户端 commit 计数", () => {
        const { sent, ctx } = setup(3);

        textInputV3Module.hooks.onTextInput?.("seat0", "ni", true, ctx);

        expect(sent.map((s) => s.event)).toEqual(["zwp_text_input_v3.preedit_string", "zwp_text_input_v3.done"]);
        expect(sent[0].args).toMatchObject({ text: "ni", cursor_begin: 2, cursor_end: 2 });
        expect(sent[1].args).toMatchObject({ serial: 3 });
    });

    it("客户端 commit 只更新状态、不回 done（回 done 会让客户端清掉正在显示的预编辑）", () => {
        const { sent, data, ctx, request } = setup(3);

        request("zwp_text_input_v3.set_cursor_rectangle")(msg(10, { x: 1, y: 2, width: 3, height: 4 }), ctx);
        data.pending.enabled = data.current.enabled;
        request("zwp_text_input_v3.commit")(msg(10, {}), ctx);

        expect(sent).toEqual([]);
        expect(data.current.cursorRect).toEqual({ x: 1, y: 2, width: 3, height: 4 });
        expect(data.commitCount).toBe(4);

        // 下一次真正下发预编辑时，done 才带着新的 serial 一起到达
        textInputV3Module.hooks.onTextInput?.("seat0", "ning", true, ctx);
        expect(sent.at(-1)).toMatchObject({ event: "zwp_text_input_v3.done", args: { serial: 4 } });
    });
});
