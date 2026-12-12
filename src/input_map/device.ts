// 输入设备判定：设备类型（相对鼠标 / 触摸板 / 绝对定位 / 触屏）和设置使用的设备身份
// 只看 DeviceInfo 的能力与名称，不依赖桌面环境；桌面据此区分不同类型的指针设置
import type { DeviceInfo } from "myde-input";
import { InputEventCodes } from "../input_codes/types";
import { absPosMapping } from "./abs";

export function hasRelativeXY(info: DeviceInfo) {
    const relAxes = info.capabilities.relAxes;
    return relAxes.includes(InputEventCodes.REL_X) && relAxes.includes(InputEventCodes.REL_Y);
}

export function pointerKindOf(info: DeviceInfo): "mouse" | "touch" | "pen" {
    if (info.type === "tablet") return "pen";
    // 触摸板按相对指针处理（绝对坐标在 main.ts 里转成位移）
    if (isTouchpad(info)) return "mouse";
    if (info.type === "touchscreen" || info.capabilities.hasTouchscreen) return "touch";
    return "mouse";
}

/** 手指接触/手指数信号；虚拟机绝对指针（VBox/QEMU 等）没有这些键 */
const TOOL_FINGER_CODES = new Set([
    InputEventCodes.BTN_TOOL_FINGER,
    InputEventCodes.BTN_TOOL_DOUBLETAP,
    InputEventCodes.BTN_TOOL_TRIPLETAP,
    InputEventCodes.BTN_TOOL_QUADTAP,
    InputEventCodes.BTN_TOOL_QUINTTAP,
]);

function hasFingerSignal(info: DeviceInfo) {
    return (
        info.capabilities.keyCodes.includes(InputEventCodes.BTN_TOUCH) ||
        info.capabilities.keyCodes.some((code) => TOOL_FINGER_CODES.has(code))
    );
}

function hasAbsXY(info: DeviceInfo) {
    const absAxes = info.capabilities.absAxes;
    return absAxes.includes(InputEventCodes.ABS_X) && absAxes.includes(InputEventCodes.ABS_Y);
}

/**
 * 虚拟机/平板的绝对指针：有 ABS_X/ABS_Y 和普通鼠标键，但没有手指接触信号。
 * 这类设备（VirtualBox/QEMU USB Tablet、数位板）的坐标是绝对位置，不能当触摸板做相对位移和加速。
 */
function isAbsoluteVirtualPointer(info: DeviceInfo) {
    if (!hasAbsXY(info) || hasFingerSignal(info)) return false;
    const name = info.name.toLowerCase();
    return (
        name.includes("tablet") ||
        name.includes("virtual") ||
        name.includes("qemu") ||
        name.includes("vmware") ||
        name.includes("vbox") ||
        name.includes("parallels")
    );
}

/**
 * 触摸板：绝对坐标只用于算位移，不能直接映射到屏幕。
 * hasTouchpad 只看 ABS_X/ABS_Y，虚拟机绝对指针也满足，所以用名称和手指信号再区分；
 * 没有接触信号的物理触摸板仍按触摸板处理（能力上无法和绝对指针区分）。
 */
export function isTouchpad(info: DeviceInfo) {
    if (info.type === "tablet" || info.type === "touchscreen") return false;
    if (isAbsoluteVirtualPointer(info)) return false;
    return info.type === "touchpad" || info.capabilities.hasTouchpad;
}

/** 触屏：绝对坐标直接映射到屏幕，按一次接触对应一次指针按下/抬起（数位板按笔处理，不算触屏） */
export function isTouchscreen(info: DeviceInfo) {
    if (info.type === "tablet") return false;
    return info.type === "touchscreen" || info.capabilities.hasTouchscreen;
}

export function canPoint(info: DeviceInfo) {
    return hasRelativeXY(info) || absPosMapping(info) !== undefined;
}

/**
 * 设置里的设备分组：
 * - mouse：相对位移（普通鼠标）
 * - touchpad：绝对接触坐标，桌面换算成相对指针位移（速度/加速度作用于换算后的位移）
 * - absolute：绝对定位设备（虚拟机平板、数位板），位置直接映射到屏幕，没有相对位移可调
 * - touchscreen：触屏，接触点就是指针位置
 */
export type InputDeviceKind = "mouse" | "touchpad" | "absolute" | "touchscreen";

/** 按指针行为分类；顺序保证触摸板/触屏优先于 abs 轴判定 */
export function inputDeviceKind(info: DeviceInfo): InputDeviceKind {
    if (isTouchpad(info)) return "touchpad";
    if (isTouchscreen(info)) return "touchscreen";
    if (hasRelativeXY(info)) return "mouse";
    return "absolute";
}

/**
 * 保存设备设置用的身份：phys 是设备节点在总线上的位置，能区分同型号的两只鼠标；
 * 没有 phys 时退回名称和 USB id。换 USB 接口会得到新身份。
 */
export function inputDeviceKey(info: DeviceInfo): string {
    const phys = info.phys?.trim();
    if (phys) return phys;
    return `${info.name}|${info.vendor.toString(16)}:${info.product.toString(16)}`;
}

/** 桌面会处理的媒体/亮度/键盘灯等系统键：WMI/hotkey 节点可能只有这些键，没有字母键 */
const SYSTEM_KEY_CODES = new Set([
    InputEventCodes.KEY_MUTE,
    InputEventCodes.KEY_VOLUMEDOWN,
    InputEventCodes.KEY_VOLUMEUP,
    InputEventCodes.KEY_BRIGHTNESSDOWN,
    InputEventCodes.KEY_BRIGHTNESSUP,
    InputEventCodes.KEY_MICMUTE,
    InputEventCodes.KEY_KBDILLUMTOGGLE,
    InputEventCodes.KEY_KBDILLUMDOWN,
    InputEventCodes.KEY_KBDILLUMUP,
    InputEventCodes.KEY_PLAYPAUSE,
    InputEventCodes.KEY_PLAY,
    InputEventCodes.KEY_PLAYCD,
    InputEventCodes.KEY_PAUSECD,
    InputEventCodes.KEY_NEXTSONG,
    InputEventCodes.KEY_PREVIOUSSONG,
    InputEventCodes.KEY_STOPCD,
]);

function hasSystemKeys(info: DeviceInfo) {
    return info.capabilities.keyCodes.some((code) => SYSTEM_KEY_CODES.has(code));
}

export function canKey(info: DeviceInfo) {
    // 仅纯键盘设备产生键盘事件，排除带按键的鼠标/触控板等复合设备
    if (info.type === "keyboard") return true;
    if (
        info.capabilities.hasMouse ||
        info.capabilities.hasTouchpad ||
        info.capabilities.hasTouchscreen ||
        canPoint(info)
    )
        return false;
    return info.capabilities.hasKeyboard || hasSystemKeys(info);
}
