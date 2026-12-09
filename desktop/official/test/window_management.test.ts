import { describe, expect, it } from "vitest";
import {
    createWindowLayoutSpec,
    WINDOW_MIN_CONTENT_HEIGHT,
    WINDOW_MIN_CONTENT_WIDTH,
    WindowLayoutManager,
} from "../src/window_management";

function createManager() {
    const manager = new WindowLayoutManager();
    manager.setMetrics({
        workArea: { left: 100, top: 50, width: 1000, height: 700 },
        output: { width: 1920, height: 1080 },
        titlebar: 40,
        minContent: { width: 200, height: 150 },
    });
    return manager;
}

describe("window management", () => {
    it("布局输入工厂统一补默认值", () => {
        const spec = createWindowLayoutSpec({
            content: { width: 0, height: 0 },
            scale: 0,
            decorated: false,
            minSize: { width: 0, height: 0 },
        });
        expect(spec.content).toEqual({ width: 1, height: 1 });
        expect(spec.scale).toBe(1);
        expect(spec.decorated).toBe(false);
        expect(spec.minSize).toEqual({ width: 0, height: 0 });
    });

    it("缺省 minContent 使用窗口管理默认的最小内容尺寸", () => {
        const manager = new WindowLayoutManager();
        manager.setMetrics({
            workArea: { left: 0, top: 0, width: 1000, height: 700 },
            output: { width: 1920, height: 1080 },
            titlebar: 0,
        });
        expect(manager.limits({ content: { width: 10, height: 10 }, scale: 1, decorated: false }).min).toEqual({
            width: WINDOW_MIN_CONTENT_WIDTH,
            height: WINDOW_MIN_CONTENT_HEIGHT,
        });
    });

    it("合并窗口自己的 min/max 和可用区限制", () => {
        const manager = createManager();
        const limits = manager.limits({
            content: { width: 800, height: 600 },
            scale: 1,
            decorated: true,
            minSize: { width: 300, height: 250 },
            maxSize: { width: 1200, height: 900 },
        });
        expect(limits.min).toEqual({ width: 300, height: 250 });
        // 宽度受可用区 1000 限制，高度再减去标题栏 40
        expect(limits.max).toEqual({ width: 1000, height: 660 });
    });

    it("窗口自己的最大尺寸比可用区更小时取窗口自己的", () => {
        const manager = createManager();
        const limits = manager.limits({
            content: { width: 800, height: 600 },
            scale: 1,
            decorated: false,
            maxSize: { width: 640, height: 480 },
        });
        expect(limits.max).toEqual({ width: 640, height: 480 });
    });

    it("普通状态按内容尺寸输出外框，最大化/全屏铺满", () => {
        const manager = createManager();
        const spec = {
            content: { width: 400, height: 300 },
            scale: 2,
            decorated: true,
        };
        expect(manager.outerSize("normal", spec)).toEqual({ width: 800, height: 640 });
        expect(manager.content("normal", spec)).toEqual({ width: 400, height: 300 });
        expect(manager.outerSize("maximized", spec)).toEqual({ width: 1000, height: 700 });
        expect(manager.box("maximized", spec)).toEqual({ left: 100, top: 50, width: 1000, height: 700 });
        expect(manager.content("maximized", spec)).toEqual({ width: 500, height: 330 });
        expect(manager.outerSize("fullscreen", spec)).toEqual({ width: 1920, height: 1080 });
        expect(manager.content("fullscreen", spec)).toEqual({ width: 960, height: 540 });
    });

    it("外框按可用区和 min/max 夹取", () => {
        const manager = createManager();
        const spec = {
            content: { width: 400, height: 300 },
            scale: 1,
            decorated: true,
            minSize: { width: 300, height: 250 },
            maxSize: { width: 1200, height: 900 },
        };
        expect(manager.clampOuterBox({ left: -100, top: -100, width: 4000, height: 3000 }, spec)).toEqual({
            left: 100,
            top: 50,
            width: 1000,
            height: 700,
        });
        expect(manager.clampOuterBox({ left: 200, top: 200, width: 10, height: 10 }, spec)).toEqual({
            left: 200,
            top: 200,
            width: 300,
            height: 290,
        });
    });

    it("超过上限的内容被夹住，小于下限的内容被抬到下限", () => {
        const manager = createManager();
        expect(
            manager.clampContent({
                content: { width: 4000, height: 3000 },
                scale: 1,
                decorated: true,
            }),
        ).toEqual({ width: 1000, height: 660 });
        expect(
            manager.clampContent({
                content: { width: 100, height: 100 },
                scale: 1,
                decorated: true,
            }),
        ).toEqual({ width: 200, height: 150 });
    });
});
