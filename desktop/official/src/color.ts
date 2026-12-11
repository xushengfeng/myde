import type { Lut3d } from "../../../src/desktop-api";

// 色温/白点计算和 sys_api 的 display 颜色 API 共用一份，避免桌面和 API 算得不一样
export {
    DEFAULT_COLOR_TEMPERATURE,
    DEFAULT_COLOR_TEMPERATURE as SCREEN_COLOR_DEFAULT_TEMPERATURE,
    kelvinWhitePoint,
    MAX_COLOR_TEMPERATURE,
    MIN_COLOR_TEMPERATURE,
    normalizeColorTemperature,
    normalizeColorTemperature as normalizeScreenColorTemperature,
    screenGammaForTemperature,
    temperatureGains,
} from "../../../src/sys_api/color_math";

/** 3D LUT 尺寸上限，和 wrap 的校验保持一致 */
const MAX_CUBE_LUT_SIZE = 48;

/** 解析 Adobe .cube 3D LUT；数据顺序为 r 变化最快，不支持 1D LUT */
export function parseCubeLut(text: string): Lut3d {
    let size = 0;
    const domainMin = [0, 0, 0];
    const domainMax = [1, 1, 1];
    const values: number[] = [];
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/#.*/, "").trim();
        if (!line) continue;
        const parts = line.split(/\s+/);
        const head = parts[0].toUpperCase();
        if (head === "TITLE") continue;
        if (head === "LUT_3D_SIZE") {
            size = Number(parts[1]);
            if (!Number.isInteger(size) || size < 2) throw new Error("LUT_3D_SIZE 无效");
            continue;
        }
        if (head === "LUT_1D_SIZE") throw new Error("暂不支持 1D LUT，请选择 3D .cube 文件");
        if (head === "DOMAIN_MIN" || head === "DOMAIN_MAX") {
            const target = head === "DOMAIN_MIN" ? domainMin : domainMax;
            for (let index = 0; index < 3; index++) {
                const value = Number(parts[index + 1]);
                if (!Number.isFinite(value)) throw new Error(`${head} 无效`);
                target[index] = value;
            }
            continue;
        }
        const numbers = parts.map(Number);
        if (numbers.length !== 3 || numbers.some((value) => !Number.isFinite(value))) {
            throw new Error(`无法解析数据行: ${line.slice(0, 40)}`);
        }
        values.push(...numbers);
    }
    if (size < 2 || size > MAX_CUBE_LUT_SIZE) {
        throw new Error(`3D LUT 尺寸 ${size || "未知"} 超出 2..${MAX_CUBE_LUT_SIZE}`);
    }
    const expected = size ** 3 * 3;
    if (values.length !== expected) {
        throw new Error(`数据行 ${values.length / 3} 与 size=${size} 不符（应为 ${expected / 3}）`);
    }
    const data = values.map((value, index) => {
        const axis = index % 3;
        const span = domainMax[axis] - domainMin[axis];
        const normalized = span > 0 ? (value - domainMin[axis]) / span : 0;
        return Math.min(1, Math.max(0, normalized));
    });
    return { size, data };
}
