import type { GammaLut } from "./display";

/** 默认白点（K）。6500 表示不缩放 RGB 通道 */
export const DEFAULT_COLOR_TEMPERATURE = 6500;
export const MIN_COLOR_TEMPERATURE = 1000;
export const MAX_COLOR_TEMPERATURE = 10000;

/** 桌面上色温滑块的默认条目数；wrap 会再重采样到硬件 LUT 大小 */
const GAMMA_ENTRIES = 256;

export function normalizeColorTemperature(value: unknown): number {
    const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_COLOR_TEMPERATURE;
    return Math.min(MAX_COLOR_TEMPERATURE, Math.max(MIN_COLOR_TEMPERATURE, Math.round(n / 100) * 100));
}

/** 黑体白点近似（Tanner Helland），返回 0..255 */
export function kelvinWhitePoint(kelvin: number): [number, number, number] {
    const t = kelvin / 100;
    let r: number;
    let g: number;
    let b: number;
    if (t <= 66) {
        r = 255;
        g = 99.4708025861 * Math.log(t) - 161.1195681661;
        b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    } else {
        r = 329.698727446 * (t - 60) ** -0.1332047592;
        g = 288.1221695283 * (t - 60) ** -0.0755148492;
        b = 255;
    }
    const clamp = (value: number) => Math.min(255, Math.max(0, value));
    return [clamp(r), clamp(g), clamp(b)];
}

/** 目标色温相对 6500K 的每通道增益；规范化到最大通道为 1，不压整体亮度 */
export function temperatureGains(kelvin: number): [number, number, number] {
    const target = kelvinWhitePoint(kelvin);
    const base = kelvinWhitePoint(DEFAULT_COLOR_TEMPERATURE);
    const gains = target.map((value, index) => (base[index] > 0 ? value / base[index] : 1));
    const max = Math.max(...gains, 1e-6);
    return gains.map((value) => value / max) as [number, number, number];
}

/** 每通道 0..1 的线性 LUT，按增益缩放 */
export function gammaForGains(gains: [number, number, number]): GammaLut {
    const ramp = (scale: number) =>
        Array.from({ length: GAMMA_ENTRIES }, (_, index) => (index / (GAMMA_ENTRIES - 1)) * scale);
    return { red: ramp(gains[0]), green: ramp(gains[1]), blue: ramp(gains[2]) };
}

/** 只按色温生成 LUT；6500K 时接近恒等 */
export function screenGammaForTemperature(kelvin: number): GammaLut {
    return gammaForGains(temperatureGains(kelvin));
}

/** 把每通道增益乘到已有的 gamma LUT 上（用于同时设置色温/RGB 和自定义 LUT） */
export function composeGamma(gamma: GammaLut, gains: [number, number, number]): GammaLut {
    const scale = (values: number[], gain: number) => values.map((value) => Math.min(1, Math.max(0, value * gain)));
    return {
        red: scale(gamma.red, gains[0]),
        green: scale(gamma.green, gains[1]),
        blue: scale(gamma.blue, gains[2]),
    };
}

/** 色温 + RGB 增益合成每通道倍率；两者都为默认时返回 [1,1,1] */
export function combineGains(
    temperature: number | undefined,
    rgbGain: { red: number; green: number; blue: number } | undefined,
): [number, number, number] {
    const temp = temperature && temperature !== DEFAULT_COLOR_TEMPERATURE ? temperatureGains(temperature) : [1, 1, 1];
    const red = rgbGain ? clampPercent(rgbGain.red) / 100 : 1;
    const green = rgbGain ? clampPercent(rgbGain.green) / 100 : 1;
    const blue = rgbGain ? clampPercent(rgbGain.blue) / 100 : 1;
    return [temp[0] * red, temp[1] * green, temp[2] * blue];
}

function clampPercent(value: number): number {
    if (!Number.isFinite(value)) return 100;
    return Math.min(100, Math.max(0, value));
}

export function gainsAreNeutral(gains: [number, number, number]): boolean {
    return gains.every((value) => Math.abs(value - 1) < 1e-6);
}
