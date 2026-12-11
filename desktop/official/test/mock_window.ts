/**
 * mock 窗口：假 toplevel 的事件与内容源，替代真实应用。
 *
 * 时序完全由调用方控制——在虚拟司机推进到想要的时刻调用 `create`/`configure`/`commit`/`close`
 * （或直接手动调用），不需要 weston/Xwayland/真实客户端。buffer 是真像素数据：
 * `MockBuffer.draw` 把图案画进调用方给的 canvas，真渲染管线（renderTools）照常消费。
 */
import type { WindowInfo } from "../../../src/wayland";

export type MockWindowInit = {
    appid?: string;
    title?: string;
    /** 逻辑尺寸（surface px） */
    width: number;
    height: number;
    scale?: number;
    decorated?: boolean;
    maximized?: boolean;
    fullscreen?: boolean;
    parent?: string | null;
    modal?: boolean;
};

/** buffer 图案：棋盘格（首帧检测）、纯色、渐变、带文字标签 */
export type MockBufferPattern = "checker" | "solid" | "gradient" | { label: string };

export type MockBuffer = {
    /** 显示尺寸（px，已乘 scale） */
    width: number;
    height: number;
    /** 把图案画进 canvas（OffscreenCanvas 或普通 canvas 的 2d 上下文） */
    draw(target: { getContext(type: "2d"): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null }): void;
};

export type MockWindowEvents = {
    /** 窗口创建（window.created 语义） */
    onCreated?(info: WindowInfo): void;
    /** 尺寸/状态变化（window.changed 语义） */
    onChanged?(info: WindowInfo): void;
    /** buffer 提交；第一帧即首帧（first buffer）语义 */
    onBuffer?(info: WindowInfo, buffer: MockBuffer): void;
    /** 关闭（window.closed 语义） */
    onClosed?(info: WindowInfo): void;
};

let nextId = 1;

function drawPattern(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
    pattern: MockBufferPattern,
): void {
    if (typeof pattern === "object") {
        // 带标签的纯色：肉眼和截图 diff 都能认出是哪一个 buffer
        ctx.fillStyle = "#b0c4de";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#1c2b46";
        ctx.font = `${Math.max(12, Math.round(height / 8))}px sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pattern.label, width / 2, height / 2);
        return;
    }
    if (pattern === "solid") {
        ctx.fillStyle = "#4f7cac";
        ctx.fillRect(0, 0, width, height);
        return;
    }
    if (pattern === "gradient") {
        const g = ctx.createLinearGradient(0, 0, width, height);
        g.addColorStop(0, "#2b5876");
        g.addColorStop(1, "#4e4376");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, width, height);
        return;
    }
    // 棋盘格：8px 方格，深浅交替——首帧替换白底时亮度变化明显
    const tile = 8;
    for (let y = 0; y < height; y += tile) {
        for (let x = 0; x < width; x += tile) {
            ctx.fillStyle = ((x / tile + y / tile) & 1) === 0 ? "#3b3b3b" : "#d9d9d9";
            ctx.fillRect(x, y, tile, tile);
        }
    }
}

/** 一个假 toplevel：元数据 + 可控事件 */
export class MockToplevel {
    readonly info: WindowInfo;
    private bufferCount = 0;

    constructor(
        info: WindowInfo,
        private readonly events: MockWindowEvents,
    ) {
        this.info = info;
    }

    /** 已提交的 buffer 数（首帧判定用） */
    get committed(): number {
        return this.bufferCount;
    }

    /** 改尺寸并通知（window.changed 语义） */
    configure(width: number, height: number): void {
        this.info.rect = { ...this.info.rect, w: width, h: height };
        this.events.onChanged?.(this.info);
    }

    /** 提交一帧 buffer；第一次提交即首帧（first buffer）语义 */
    commit(pattern: MockBufferPattern = "checker"): MockBuffer {
        this.bufferCount++;
        const scale = this.info.scale || 1;
        const buffer: MockBuffer = {
            width: Math.max(1, Math.round(this.info.rect.w * scale)),
            height: Math.max(1, Math.round(this.info.rect.h * scale)),
            draw: (target) => {
                const ctx = target.getContext("2d");
                if (ctx) drawPattern(ctx, buffer.width, buffer.height, pattern);
            },
        };
        this.events.onBuffer?.(this.info, buffer);
        return buffer;
    }

    /** 关闭（window.closed 语义） */
    close(): void {
        this.events.onClosed?.(this.info);
    }
}

/** 假窗口源：批量制造 toplevel，事件回调一次接线 */
export class MockWindowSource {
    constructor(private readonly events: MockWindowEvents = {}) {}

    /** 创建窗口并立即发 created；调用时机=事件时机 */
    create(init: MockWindowInit): MockToplevel {
        const n = nextId++;
        const info: WindowInfo = {
            handle: `mock-win-${n}`,
            clientId: `mock-client-${n}`,
            appid: init.appid ?? `mock.app.${n}`,
            title: init.title ?? `Mock Window ${n}`,
            decorated: init.decorated ?? true,
            rect: { x: 0, y: 0, w: init.width, h: init.height },
            scale: init.scale ?? 1,
            states: {
                activated: true,
                maximized: init.maximized ?? false,
                minimized: false,
                fullscreen: init.fullscreen ?? false,
            },
            parent: init.parent ?? null,
            modal: init.modal ?? false,
            minSize: { width: 1, height: 1 },
            maxSize: { width: 0, height: 0 },
            renderId: `mock-render-${n}`,
        };
        const toplevel = new MockToplevel(info, this.events);
        this.events.onCreated?.(info);
        return toplevel;
    }
}
