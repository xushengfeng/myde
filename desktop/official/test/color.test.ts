import { describe, expect, it } from "vitest";
import {
    normalizeScreenColorTemperature,
    parseCubeLut,
    SCREEN_COLOR_DEFAULT_TEMPERATURE,
    screenGammaForTemperature,
    temperatureGains,
} from "../src/color";

const identity2 = `# 2x2x2 identity
LUT_3D_SIZE 2
0 0 0
1 0 0
0 1 0
1 1 0
0 0 1
1 0 1
0 1 1
1 1 1
`;

describe("parseCubeLut", () => {
    it("解析 3D cube，按 r 最快顺序展开", () => {
        const lut = parseCubeLut(identity2);
        expect(lut.size).toBe(2);
        expect(lut.data).toHaveLength(2 ** 3 * 3);
        expect(lut.data.slice(0, 6)).toEqual([0, 0, 0, 1, 0, 0]);
        expect(lut.data.slice(-3)).toEqual([1, 1, 1]);
    });

    it("支持注释、TITLE 和 DOMAIN", () => {
        const lut = parseCubeLut(`TITLE "test"
# comment
LUT_3D_SIZE 2
DOMAIN_MIN 0 0 0
DOMAIN_MAX 2 2 2
${"0 0 0\n".repeat(8)}`);
        expect(lut.data.every((v) => v === 0)).toBe(true);
    });

    it("拒绝 1D LUT、长度不符和超范围尺寸", () => {
        expect(() => parseCubeLut("LUT_1D_SIZE 2\n0 0 0\n")).toThrow();
        expect(() => parseCubeLut("LUT_3D_SIZE 2\n0 0 0\n")).toThrow();
        expect(() => parseCubeLut("LUT_3D_SIZE 64\n")).toThrow();
    });
});

describe("色温", () => {
    it("6500K 不改变通道", () => {
        const [r, g, b] = temperatureGains(SCREEN_COLOR_DEFAULT_TEMPERATURE);
        expect(r).toBeCloseTo(1, 5);
        expect(g).toBeCloseTo(1, 5);
        expect(b).toBeCloseTo(1, 5);
    });

    it("低色温压蓝、高色温压红，并保持最大通道为 1", () => {
        const warm = temperatureGains(2700);
        expect(warm[2]).toBeLessThan(warm[0]);
        expect(Math.max(...warm)).toBeCloseTo(1, 5);

        const cool = temperatureGains(9000);
        expect(cool[0]).toBeLessThan(cool[2]);
        expect(Math.max(...cool)).toBeCloseTo(1, 5);
    });

    it("gamma 表是 256 条且端点正确", () => {
        const gamma = screenGammaForTemperature(6500);
        expect(gamma.red).toHaveLength(256);
        expect(gamma.red[0]).toBe(0);
        expect(gamma.red[255]).toBeCloseTo(1, 5);
    });

    it("色温取值归一化到 1000..10000 且步进 100", () => {
        expect(normalizeScreenColorTemperature(1234)).toBe(1200);
        expect(normalizeScreenColorTemperature(-5)).toBe(1000);
        expect(normalizeScreenColorTemperature(20000)).toBe(10000);
        expect(normalizeScreenColorTemperature("x")).toBe(6500);
    });
});
