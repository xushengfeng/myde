import { buildXkb, US_LAYOUT } from "myde-xcb";
import type { ModuleCtx, SurfaceId, WaylandObjectId2 } from "../../module";
import { newFd } from "../../utils/fd";
import { getEnumValue } from "../../utils/wayland-proto";

/**
 * 原生输入事件出口：方法名和参数与 `wl_pointer` / `wl_keyboard` / `wl_touch` 事件一一对应。
 *
 * 这一层**不维护焦点**、不去重、不补事件；谁该 enter/leave、什么时候补 release
 * 由 `SeatStore` 上的状态机决定。所有 `wl_pointer.*` / `wl_keyboard.*` / `wl_touch.*` 事件都从这里发。
 */

export function pointerEnter(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    serial: number,
    surface: SurfaceId,
    x: number,
    y: number,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    const info = ctx.objects.getOption(pointer);
    if (info === undefined) return;
    ctx.objects.setData(pointer, { ...info.data, enterSerial: serial });
    send(pointer, "wl_pointer.enter", { serial, surface, surface_x: x, surface_y: y });
}

export function pointerLeave(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    serial: number,
    surface: SurfaceId,
): void {
    ctx.sendNow(pointer, "wl_pointer.leave", { serial, surface });
}

export function pointerMotion(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    time: number,
    x: number,
    y: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.motion", { time, surface_x: x, surface_y: y });
}

export function pointerButton(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    serial: number,
    time: number,
    button: number,
    state: "pressed" | "released",
): void {
    ctx.sendNow(pointer, "wl_pointer.button", {
        serial,
        time,
        button,
        state: getEnumValue("wl_pointer.button_state", state),
    });
}

export function pointerFrame(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    send(pointer, "wl_pointer.frame", {});
}

export function pointerAxisSource(ctx: ModuleCtx, pointer: WaylandObjectId2<"wl_pointer">, source: number): void {
    ctx.sendNow(pointer, "wl_pointer.axis_source", { axis_source: source });
}

export function pointerAxis(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    time: number,
    axis: number,
    value: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.axis", { time, axis, value });
}

export function pointerAxisDiscrete(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    axis: number,
    discrete: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.axis_discrete", { axis, discrete });
}

export function pointerAxisValue120(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    axis: number,
    value120: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.axis_value120", { axis, value120 });
}

export function pointerAxisStop(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    time: number,
    axis: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.axis_stop", { time, axis });
}

export function pointerAxisRelativeDirection(
    ctx: ModuleCtx,
    pointer: WaylandObjectId2<"wl_pointer">,
    axis: number,
    direction: number,
): void {
    ctx.sendNow(pointer, "wl_pointer.axis_relative_direction", { axis, direction });
}

export function touchDown(
    ctx: ModuleCtx,
    touch: WaylandObjectId2<"wl_touch">,
    serial: number,
    time: number,
    surface: SurfaceId,
    id: number,
    x: number,
    y: number,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    send(touch, "wl_touch.down", { serial, time, surface, id, x, y });
}

export function touchUp(
    ctx: ModuleCtx,
    touch: WaylandObjectId2<"wl_touch">,
    serial: number,
    time: number,
    id: number,
): void {
    ctx.sendNow(touch, "wl_touch.up", { serial, time, id });
}

export function touchMotion(
    ctx: ModuleCtx,
    touch: WaylandObjectId2<"wl_touch">,
    time: number,
    id: number,
    x: number,
    y: number,
): void {
    ctx.sendNow(touch, "wl_touch.motion", { time, id, x, y });
}

export function touchFrame(ctx: ModuleCtx, touch: WaylandObjectId2<"wl_touch">): void {
    ctx.sendNow(touch, "wl_touch.frame", {});
}

export function touchCancel(ctx: ModuleCtx, touch: WaylandObjectId2<"wl_touch">): void {
    ctx.sendNow(touch, "wl_touch.cancel", {});
}

/**
 * 数字键盘要两套符号：NumLock 关（Level1）是导航键，开（Level2）是数字。
 * myde-xcb 的默认 US_LAYOUT 只有数字、且没指定 KEYPAD 类型，NumLock 位对它们不起作用。
 */
const KEYPAD_SYMBOLS: Record<string, string[]> = {
    KP0: ["KP_Insert", "KP_0"],
    KP1: ["KP_End", "KP_1"],
    KP2: ["KP_Down", "KP_2"],
    KP3: ["KP_Next", "KP_3"],
    KP4: ["KP_Left", "KP_4"],
    KP5: ["KP_Begin", "KP_5"],
    KP6: ["KP_Right", "KP_6"],
    KP7: ["KP_Home", "KP_7"],
    KP8: ["KP_Up", "KP_8"],
    KP9: ["KP_Prior", "KP_9"],
    KPDL: ["KP_Delete", "KP_Decimal"],
};

const KEYMAP_KEYS = Object.entries(US_LAYOUT).map(([key, symbols]) => {
    const navigation = KEYPAD_SYMBOLS[key];
    if (navigation) return { key, type: "KEYPAD", symbols: [navigation] };
    return { key, symbols };
});

/**
 * 生成 keymap 的 modifier_map：myde-xcb 默认只映射 Ctrl/Alt/Super，
 * 这里补上 Shift、CapsLock(Lock) 和 NumLock(Mod2)，让客户端 xkb 状态和锁定位对应。
 */
const KEYMAP_MODIFIER_MAP = [
    { key: "<LFSH>", modifier: "Shift" },
    { key: "<RTSH>", modifier: "Shift" },
    { key: "<LCTL>", modifier: "Control" },
    { key: "<RCTL>", modifier: "Control" },
    { key: "<LALT>", modifier: "Mod1" },
    { key: "<RALT>", modifier: "Mod1" },
    { key: "<LMTA>", modifier: "Mod4" },
    { key: "<RMTA>", modifier: "Mod4" },
    { key: "<CAPS>", modifier: "Lock" },
    { key: "<NMLK>", modifier: "Mod2" },
];

export function keyboardKeymap(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    const { fd, size } = newFd(buildXkb({ symbols: { keys: KEYMAP_KEYS, modifierMap: KEYMAP_MODIFIER_MAP } }));
    send(keyboard, "wl_keyboard.keymap", {
        format: getEnumValue("wl_keyboard.keymap_format", "xkb_v1"),
        fd,
        size,
    });
}

export function keyboardRepeatInfo(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    send(keyboard, "wl_keyboard.repeat_info", { rate: 25, delay: 600 });
}

export function keyboardEnter(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    serial: number,
    surface: SurfaceId,
    keys: Uint32Array,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    send(keyboard, "wl_keyboard.enter", { serial, surface, keys });
}

export function keyboardLeave(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    serial: number,
    surface: SurfaceId,
): void {
    ctx.sendNow(keyboard, "wl_keyboard.leave", { serial, surface });
}

export function keyboardKey(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    serial: number,
    time: number,
    key: number,
    state: "pressed" | "released",
): void {
    ctx.sendNow(keyboard, "wl_keyboard.key", {
        serial,
        time,
        key,
        state: getEnumValue("wl_keyboard.key_state", state),
    });
}

export function keyboardModifiers(
    ctx: ModuleCtx,
    keyboard: WaylandObjectId2<"wl_keyboard">,
    serial: number,
    modsDepressed: number,
    modsLocked: number,
    send: ModuleCtx["send"] = ctx.sendNow,
): void {
    send(keyboard, "wl_keyboard.modifiers", {
        serial,
        mods_depressed: modsDepressed,
        mods_latched: 0,
        mods_locked: modsLocked,
        group: 0,
    });
}
