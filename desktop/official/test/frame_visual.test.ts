/**
 * frame 视觉断言：真渲染层（renderToolsHtmlEl）喂 mock buffer，浏览器截图验像素。
 *
 * 页面是裸 harness（`:frame-harness`，无 myde/wayland 注入），动画时刻由虚拟司机定死
 * （`step(ms)`），截图/断言没有 wall-clock 采样抖动。mock 只切在窗口事件/内容源，
 * buffer→canvas→CSS 渲染管线保真。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";
import { decodePng, toLuma } from "../../../src/test_runner/png";

type Rect = { x: number; y: number; width: number; height: number };
type HarnessState = {
    frameRect: Rect | null;
    bodyRect: Rect | null;
    maskVisible: boolean;
    fadeActive: boolean;
    committed: number;
};

/** 棋盘格两色（#3b3b3b / #d9d9d9）的平均亮度 */
const CHECKER_LUMA = 138;
/** 标签 buffer 的底色（#b0c4de），比棋盘亮 */
const LABEL_LUMA = 193;

let desktop: DesktopRunner;
let scale = 1;

async function api<T>(expr: string): Promise<T> {
    return desktop.evaluate<T>(`window.__frameHarness.${expr}`);
}

async function shot(): Promise<{ luma: Uint8Array; width: number; height: number }> {
    const png = decodePng(await desktop.screenshot());
    return { luma: toLuma(png), width: png.width, height: png.height };
}

/** 区域平均亮度（CSS px 坐标 → 截图像素） */
function avgLuma(
    image: { luma: Uint8Array; width: number },
    rect: Rect,
    opts: { yTop?: number; yBottom?: number } = {},
): number {
    const x0 = Math.floor(rect.x * scale);
    const x1 = Math.ceil((rect.x + rect.width) * scale);
    const y0 = Math.floor((rect.y + rect.height * (opts.yTop ?? 0)) * scale);
    const y1 = Math.ceil((rect.y + rect.height * (opts.yBottom ?? 1)) * scale);
    let sum = 0;
    let count = 0;
    for (let y = Math.max(0, y0); y < Math.min(image.height, y1); y++) {
        for (let x = Math.max(0, x0); x < Math.min(image.width, x1); x++) {
            sum += image.luma[y * image.width + x];
            count++;
        }
    }
    return count > 0 ? sum / count : Number.NaN;
}

/** 一行（或一列）上棋盘格的平均游程长度（px）：量出格子被拉伸/压缩成多大 */
function avgRun(
    image: { luma: Uint8Array; width: number; height: number },
    line: { vertical?: boolean; at: number; from: number; to: number },
): number {
    const mid = CHECKER_LUMA;
    let runs = 0;
    let total = 0;
    let runLen = 0;
    let last = -1;
    for (let t = Math.floor(line.from * scale); t < Math.ceil(line.to * scale); t++) {
        const x = line.vertical ? Math.round(line.at * scale) : t;
        const y = line.vertical ? t : Math.round(line.at * scale);
        const v = image.luma[y * image.width + x] > mid ? 1 : 0;
        if (v !== last) {
            if (last !== -1) {
                runs++;
                total += runLen;
            }
            last = v;
            runLen = 0;
        }
        runLen++;
    }
    if (last !== -1) {
        runs++;
        total += runLen;
    }
    return runs > 0 ? total / runs : Number.NaN;
}

describe("frame 视觉（真渲染层喂 buffer + 截图）", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({
            desktop: ":frame-harness",
            timeout: 60000,
            showWindow: true,
        });
        await desktop.waitFor("document.documentElement.dataset.harnessReady === '1'", 30000);
        const viewport = await api<{ width: number; height: number }>("viewport()");
        const png = await shot();
        scale = png.width / viewport.width;
    }, 90000);

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("首帧替换：白底 mask → 真 buffer 内容（棋盘格画上来了）", async () => {
        const id = await api<number>("createWindow({ x: 100, y: 60, width: 800, height: 600 })");
        const before = await api<HarnessState>(`state(${id})`);
        expect(before.maskVisible, "mask 阶段").toBe(true);
        const maskShot = await shot();
        expect(avgLuma(maskShot, before.frameRect!), "mask 是白底").toBeGreaterThan(235);

        await api(`commit(${id}, "checker")`);
        await api("step(300)");
        const after = await api<HarnessState>(`state(${id})`);
        expect(after.maskVisible, "替换后 mask 摘掉").toBe(false);
        expect(after.committed, "首帧已提交").toBe(1);
        const contentShot = await shot();
        const luma = avgLuma(contentShot, after.bodyRect!);
        expect(luma, "客户端内容（棋盘格）真的画上来了").toBeGreaterThan(110);
        expect(luma, "客户端内容（棋盘格）真的画上来了").toBeLessThan(165);
    });

    it("拉伸：盒缩小时棋盘格跟着内容区压缩，且可非等比", async () => {
        const id = await api<number>("createWindow({ x: 60, y: 40, width: 800, height: 600 })");
        await api(`commit(${id}, "checker")`);
        await api("step(300)");

        // 基准：800×600 内容 1:1 摆放，棋盘格 8px
        let st = await api<HarnessState>(`state(${id})`);
        let image = await shot();
        const base = avgRun(image, {
            at: st.bodyRect!.y + st.bodyRect!.height / 2,
            from: st.bodyRect!.x,
            to: st.bodyRect!.x + st.bodyRect!.width,
        });
        expect(base, "未拉伸：格子 8px").toBeGreaterThan(6.5);
        expect(base, "未拉伸：格子 8px").toBeLessThan(9.5);

        // 等比压缩一半（内容 400×300）：格子 4px
        await api(`setBox(${id}, 60, 40, 400, 338)`);
        await api("step(30)");
        st = await api<HarnessState>(`state(${id})`);
        image = await shot();
        const half = avgRun(image, {
            at: st.bodyRect!.y + st.bodyRect!.height / 2,
            from: st.bodyRect!.x,
            to: st.bodyRect!.x + st.bodyRect!.width,
        });
        expect(half, "等比压缩一半：格子 4px").toBeGreaterThan(2.8);
        expect(half, "等比压缩一半：格子 4px").toBeLessThan(5.2);

        // 非等比（内容 400×600）：横向 4px、纵向 8px——像素内容按已画尺寸非等比拉伸
        await api(`setBox(${id}, 60, 40, 400, 638)`);
        await api("step(30)");
        st = await api<HarnessState>(`state(${id})`);
        image = await shot();
        const body = st.bodyRect!;
        const runX = avgRun(image, { at: body.y + body.height / 2, from: body.x, to: body.x + body.width });
        const runY = avgRun(image, {
            vertical: true,
            at: body.x + body.width / 2,
            from: body.y,
            to: body.y + body.height,
        });
        expect(runX, "非等比：横向压缩到 4px").toBeGreaterThan(2.8);
        expect(runX, "非等比：横向压缩到 4px").toBeLessThan(5.2);
        expect(runY, "非等比：纵向保持 8px").toBeGreaterThan(6.5);
        expect(runY, "非等比：纵向保持 8px").toBeLessThan(9.5);
    });

    it("ghost 交叉淡化：旧内容快照与新内容合成，完成后只有新内容", async () => {
        const id = await api<number>("createWindow({ x: 120, y: 60, width: 800, height: 600 })");
        await api(`commit(${id}, "checker")`);
        await api("step(300)");
        let st = await api<HarnessState>(`state(${id})`);
        let image = await shot();
        const before = avgLuma(image, st.bodyRect!, { yTop: 0, yBottom: 0.5 });
        expect(Math.abs(before - CHECKER_LUMA), "替换前是棋盘").toBeLessThan(15);

        // 客户端 resize（640×480 内容）：ghost 旧快照与新 buffer（标签底色）交叉淡化
        await api(`resize(${id}, 640, 480, { label: "B" })`);
        await api("step(80)");
        st = await api<HarnessState>(`state(${id})`);
        image = await shot();
        const mid = avgLuma(image, st.bodyRect!, { yTop: 0, yBottom: 0.5 });
        expect(mid, "淡化中途：新旧内容合成（介于两者之间）").toBeGreaterThan(before + 5);
        expect(mid, "淡化中途：新旧内容合成（介于两者之间）").toBeLessThan(LABEL_LUMA - 8);

        await api("step(220)");
        st = await api<HarnessState>(`state(${id})`);
        expect(st.fadeActive, "淡化完成").toBe(false);
        image = await shot();
        const after = avgLuma(image, st.bodyRect!, { yTop: 0, yBottom: 0.5 });
        expect(Math.abs(after - LABEL_LUMA), "完成后只剩新内容").toBeLessThan(15);
    });
});
