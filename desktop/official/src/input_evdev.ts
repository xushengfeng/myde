// evdev（input api）相关工具：按键/滚轮/坐标换算
// 事件流解码（useEvdevDevice/useEvdevInput）在主文件 main.ts，与 DOM 聚合、分发在一起
// 设备判定与设置身份见 input_map/device.ts，这里重新导出给桌面使用
import { InputEventCodes } from "../../../src/input_codes/types";

export {
    canKey,
    canPoint,
    hasRelativeXY,
    type InputDeviceKind,
    inputDeviceKey,
    inputDeviceKind,
    isTouchpad,
    isTouchscreen,
    pointerKindOf,
} from "../../../src/input_map/device";

/** 聚合层的指针位置（视口坐标），相对设备位移积分、绝对设备小数映射都写这里 */
export interface InputPointerPos {
    x: number;
    y: number;
}

// evdev 键码 → DOM 按键（0左 1中 2右），BTN_TOUCH（触屏/笔接触）视为左键
export const BTN_TO_BUTTON: Record<number, number> = {
    [InputEventCodes.BTN_LEFT]: 0,
    [InputEventCodes.BTN_MIDDLE]: 1,
    [InputEventCodes.BTN_RIGHT]: 2,
    [InputEventCodes.BTN_TOUCH]: 0,
};

// DOM 滚动一行约 100px，scroll-list 也用 |delta|>=100 识别鼠标滚轮
export const WHEEL_STEP = 100;
// 高精度滚轮每格 120 单位（1/120 格即 Wayland 的 value120），这里换算成像素
export const HI_RES_SCALE = WHEEL_STEP / 120;
// 鼠标滚轮停顿多久算一段结束，用于发 wheelEnd；触摸板抬手有显式结束
export const WHEEL_SEQUENCE_DELAY = 150;

// abs 值统一为小数（MInputMap.absPosMapping），这里按视口映射（需要坐标时再映射）
export function ratioToView(ratio: number, size: number) {
    return Math.min(Math.max(ratio * (size - 1), 0), size - 1);
}
