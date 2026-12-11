import { describe, expect, it } from "vitest";
import {
    boxAroundCenter,
    canDominate,
    isFlightTakenOver,
    lerpCenter,
    localRectOf,
    rectCenter,
    resolveLaunchStart,
    resolveLaunchTarget,
    screenRectOf,
} from "../src/launch_animation";

describe("启动定位", () => {
    it("起点默认链：显式 from > sourceRect > 屏幕中心 64×64", () => {
        const stage = { width: 1000, height: 800 };
        const from = { left: 10, top: 20, width: 30, height: 40 };
        const source = { left: 1, top: 2, width: 3, height: 4 };
        expect(resolveLaunchStart({ from }, source, stage)).toEqual(from);
        expect(resolveLaunchStart(undefined, source, stage)).toEqual(source);
        expect(resolveLaunchStart(undefined, undefined, stage)).toEqual({
            left: 500 - 32,
            top: 400 - 32,
            width: 64,
            height: 64,
        });
    });

    it("落点：显式 to 用给定左上，缺省用居中锚点", () => {
        const centered = { left: 100, top: 200 };
        expect(resolveLaunchTarget({ to: { left: 7, top: 9 } }, { width: 300, height: 200 }, centered)).toEqual({
            left: 7,
            top: 9,
            width: 300,
            height: 200,
        });
        expect(resolveLaunchTarget(undefined, { width: 300, height: 200 }, centered)).toEqual({
            left: 100,
            top: 200,
            width: 300,
            height: 200,
        });
    });

    it("落点尺寸不小于 1（窗口尺寸未定时的占位）", () => {
        const rect = resolveLaunchTarget({ to: { left: 0, top: 0 } }, { width: 0, height: -5 }, { left: 0, top: 0 });
        expect(rect.width).toBe(1);
        expect(rect.height).toBe(1);
    });
});

describe("视口↔屏内换算", () => {
    const transform = { x: 300, y: 50, scale: 2 };

    it("局部→视口→局部往返一致", () => {
        const local = { left: 10, top: 20, width: 300, height: 400 };
        const viewport = screenRectOf(transform, local);
        expect(viewport).toEqual({ left: 320, top: 90, width: 600, height: 800 });
        expect(localRectOf(transform, viewport)).toEqual(local);
    });

    it("scale 为 0 时按最小 0.0001 收敛，不除零", () => {
        const rect = localRectOf({ x: 0, y: 0, scale: 0 }, { left: 1, top: 1, width: 1, height: 1 });
        expect(Number.isFinite(rect.left)).toBe(true);
    });

    it("中心与盒互逆", () => {
        const rect = { left: 5, top: 7, width: 100, height: 50 };
        expect(boxAroundCenter(rectCenter(rect), { width: 100, height: 50 })).toEqual(rect);
    });

    it("插值两端点精确", () => {
        const from = { x: 0, y: 100 };
        const to = { x: 300, y: -100 };
        expect(lerpCenter(from, to, 0)).toEqual(from);
        expect(lerpCenter(from, to, 1)).toEqual(to);
        expect(lerpCenter(from, to, 0.5)).toEqual({ x: 150, y: 0 });
    });
});

describe("接管与支配判定", () => {
    it("目标缺或基准缺不算接管", () => {
        expect(isFlightTakenOver(undefined, { x: 0, y: 0, scale: 1 })).toBe(false);
        expect(isFlightTakenOver({ x: 0, y: 0, scale: 1 }, undefined)).toBe(false);
    });

    it("阈值内的漂移不算接管，超过才算", () => {
        const base = { x: 100, y: 100, scale: 1 };
        expect(isFlightTakenOver({ x: 100.5, y: 100, scale: 1 }, base)).toBe(false);
        expect(isFlightTakenOver({ x: 101, y: 100, scale: 1 }, base)).toBe(true);
        expect(isFlightTakenOver({ x: 100, y: 100, scale: 1.001 }, base)).toBe(false);
        expect(isFlightTakenOver({ x: 100, y: 100, scale: 1.002 }, base)).toBe(true);
    });

    it("支配：飞行结束才可支配，固定坐标阶段要等屏停稳", () => {
        const flying = { phase: "flying", trackScreen: false, gearRunning: false, screenSettled: true };
        expect(canDominate(flying)).toBe(true);
        expect(canDominate({ ...flying, phase: "press" })).toBe(false);
        expect(canDominate({ ...flying, phase: "embedded" })).toBe(false);
        expect(canDominate({ ...flying, gearRunning: true })).toBe(false);
        expect(canDominate({ ...flying, screenSettled: false })).toBe(false);
        // 接管后跟屏：不要求屏停稳
        expect(canDominate({ ...flying, trackScreen: true, screenSettled: false })).toBe(true);
    });
});
