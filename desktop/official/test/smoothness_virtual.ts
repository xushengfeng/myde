import type { DesktopRunner } from "../../../src/test_runner/desktop_runner";
import {
    buildSmoothnessReport,
    decodePngDimensions,
    type FrameMark,
    type RawSmoothnessFrame,
    type SmoothnessAnalysisOptions,
    type SmoothnessReport,
} from "../../../src/test_runner/smoothness";

type FrameOptions = SmoothnessAnalysisOptions & {
    frameMs?: number;
    /** 每采集完一帧回调（参数为相对开始记录的虚拟时间 ms），用来同步采样 DOM/状态 */
    onFrame?: (at: number) => void | Promise<void>;
};

const DEFAULT_FRAME_MS = 1000 / 60;
const DEFAULT_MAX_SIDE = 800;

type Rect = { x: number; y: number; width: number; height: number };

/**
 * 虚拟时钟下的逐帧采集：暂停 mock 时钟，每次推进一虚拟帧后截一张图，
 * 用和 screencast 相同的分析得到 SmoothnessReport。时间轴是确定的虚拟时间。
 */
export class VirtualFrameRecorder {
    private readonly raw: RawSmoothnessFrame[] = [];
    private readonly marks: FrameMark[] = [];
    private viewport = { width: 0, height: 0 };
    private regionRect: Rect | undefined;
    private origin = 0;
    private current = 0;
    private scale = 1;

    private constructor(
        private readonly desktop: DesktopRunner,
        private readonly options: FrameOptions,
    ) {}

    static async start(desktop: DesktopRunner, options: FrameOptions): Promise<VirtualFrameRecorder> {
        const recorder = new VirtualFrameRecorder(desktop, options);
        await recorder.begin();
        return recorder;
    }

    private async begin() {
        await this.desktop.evaluate("__desktopMock.clock.pause()");
        this.viewport = await this.desktop.evaluate<{ width: number; height: number }>(
            "({ width: window.innerWidth, height: window.innerHeight })",
        );
        await this.resolveRegion();
        const maxSide = this.options.maxSide ?? DEFAULT_MAX_SIDE;
        this.scale = Math.min(1, maxSide / Math.max(1, this.viewport.width, this.viewport.height));
        this.origin = await this.desktop.evaluate<number>("__desktopMock.clock.now()");
        this.current = this.origin;
        await this.capture();
    }

    private async resolveRegion() {
        const region = this.options.region;
        if (!region) return;
        if (!region.selector) {
            this.regionRect = {
                x: region.x ?? 0,
                y: region.y ?? 0,
                width: region.width ?? this.viewport.width,
                height: region.height ?? this.viewport.height,
            };
            return;
        }
        const rect = await this.desktop.evaluate<Rect | null>(`
            (() => {
                const el = document.querySelector(${JSON.stringify(region.selector)});
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { x: r.left, y: r.top, width: r.width, height: r.height };
            })()
        `);
        if (!rect) throw new Error(`记录区域的选择器没有命中元素: ${region.selector}`);
        this.regionRect = rect;
    }

    private async capture() {
        const png = await this.desktop.screenshot({
            format: "png",
            clip: { x: 0, y: 0, width: this.viewport.width, height: this.viewport.height, scale: this.scale },
        });
        this.raw.push({ time: this.current, ...decodePngDimensions(png), png });
    }

    /** 推进一虚拟帧并采集这一帧 */
    async frame(): Promise<number> {
        const dt = this.options.frameMs ?? DEFAULT_FRAME_MS;
        this.current = await this.desktop.evaluate<number>(
            `(() => { __desktopMock.clock.stepFrame(${dt}); return __desktopMock.clock.now(); })()`,
        );
        await this.capture();
        const at = this.current - this.origin;
        await this.options.onFrame?.(at);
        return at;
    }

    /** 推进至少 ms 虚拟时间（按固定虚拟帧长采集每一帧） */
    async advance(ms: number): Promise<void> {
        const dt = this.options.frameMs ?? DEFAULT_FRAME_MS;
        const frames = Math.max(0, Math.ceil(ms / dt - 1e-9));
        for (let i = 0; i < frames; i++) await this.frame();
    }

    /** 记一个时间点；返回相对开始记录的虚拟时间（ms） */
    mark(label = "mark"): number {
        const at = this.current - this.origin;
        this.marks.push({ label, at: this.current });
        return at;
    }

    async stop(): Promise<SmoothnessReport> {
        const { region, maxSide, tileThreshold, tileSize, flow } = this.options;
        return buildSmoothnessReport(
            this.raw,
            this.marks,
            { region, maxSide, tileThreshold, tileSize, flow },
            this.regionRect,
            this.viewport,
            this.origin,
        );
    }
}
