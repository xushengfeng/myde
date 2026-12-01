/** 桌面页面 CSS 像素的矩形。 */
export interface ScreenCastRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface ScreenCastSize {
    width: number;
    height: number;
}

/**
 * 一个录制源。
 *
 * - `monitor`：整块输出（或 `rect` 指定区域），在主进程用 `webContents.capturePage()` 抓帧
 * - `region`：页面的一块区域，同样在主进程抓帧
 * - `window`：按窗口合成 canvas 抓帧，在渲染进程完成，不会带入遮挡和桌面光标
 */
export interface ScreenCastSource {
    type: "monitor" | "window" | "region";
    /** `window` 为 WinHandle；`monitor` 可写输出名 */
    id?: string;
    /** 页面 CSS 像素矩形；monitor 缺省整个页面，window 用于 portal 的 position/size */
    rect?: ScreenCastRect;
    /** 实际像素尺寸；缺省由抓帧端测量 */
    size?: ScreenCastSize;
}

export interface ScreenCastStartOptions {
    /** 缺省 30 */
    frameRate?: number;
}

export interface ScreenCastStreamInfo {
    /** 本次抓帧会话内的流 id */
    id: number;
    /** PipeWire 节点 id；portal Start 返回给应用 */
    nodeId: number;
    /** PipeWire object.serial */
    serial: number;
    /** xdg ScreenCast source type：1 monitor，2 window */
    sourceType: 1 | 2;
    /** 合成器坐标里的位置，仅 monitor 有 */
    position?: { x: number; y: number };
    /** 逻辑尺寸（CSS px） */
    size: ScreenCastSize;
    /** 实际流像素尺寸 */
    pixelSize: ScreenCastSize;
}

export interface ScreenCastSession {
    readonly id: string;
    readonly streams: ScreenCastStreamInfo[];
    /** 停止抓帧并销毁 PipeWire 节点；可重复调用 */
    stop(): Promise<void>;
}

interface MainStartResult {
    stream: {
        id: number;
        nodeId: number;
        serial: number;
        pixelSize: ScreenCastSize;
    };
}

const nodeRequire = typeof require === "function" ? require : undefined;

function rendererIpc(): typeof import("electron").ipcRenderer {
    if (!nodeRequire) throw new Error("录屏需要 Electron 渲染进程");
    const { ipcRenderer } = nodeRequire("electron") as typeof import("electron");
    return ipcRenderer;
}

function loadProducer(): typeof import("myde-screencast").ScreenCastProducer {
    if (!nodeRequire) throw new Error("窗口录屏需要 Electron 渲染进程");
    const module = nodeRequire("myde-screencast") as typeof import("myde-screencast");
    return module.ScreenCastProducer;
}

// 该文件同时被 node tsconfig 检查，不引入 DOM lib；这些形状在 Electron 渲染进程里由
// OffscreenCanvas 提供。
interface Canvas2DContext {
    drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
    getImageData(x: number, y: number, width: number, height: number): { data: Uint8ClampedArray };
}

interface OffscreenCanvasLike {
    width: number;
    height: number;
    getContext(type: "2d", options?: { willReadFrequently?: boolean }): Canvas2DContext | null;
}

type OffscreenCanvasCtor = new (width: number, height: number) => OffscreenCanvasLike;

/** 桌面创建 Wayland server 后注册；用于读取窗口最新合成帧。 */
export type ScreenCastWindowPreview = (handle: string) => OffscreenCanvasLike | undefined;

interface WindowStreamRuntime {
    handle: string;
    streamId: number;
    width: number;
    height: number;
    context: Canvas2DContext;
}

function createWindowCanvas(width: number, height: number): Canvas2DContext {
    const Ctor = (globalThis as { OffscreenCanvas?: OffscreenCanvasCtor }).OffscreenCanvas;
    if (!Ctor) throw new Error("窗口录屏需要 OffscreenCanvas");
    const canvas = new Ctor(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("窗口录屏需要 OffscreenCanvas 2D");
    return context;
}

let sessionSeq = 0;
function nextSessionId(): string {
    sessionSeq += 1;
    return `screencast-${Date.now()}-${sessionSeq}`;
}

/**
 * 录屏抓帧 API。
 *
 * 主进程负责 `monitor` / `region`（`webContents.capturePage()`），渲染进程负责 `window`
 * （`server.windows.preview()` 的窗口 canvas）。每个源都会创建一个可从其他进程消费的
 * PipeWire `Video/Source` 节点；节点 id 交给 xdg-desktop-portal 的 ScreenCast 后端。
 */
export class screencast {
    private windowPreview?: ScreenCastWindowPreview;

    /** 由 `MSysApi.server()` 注册当前桌面的窗口预览函数。 */
    setWindowPreview(preview: ScreenCastWindowPreview | undefined): void {
        this.windowPreview = preview;
    }

    /** 抓取若干源，返回一个可停止的会话。 */
    async start(sources: ScreenCastSource[], options?: ScreenCastStartOptions): Promise<ScreenCastSession> {
        if (!Array.isArray(sources) || sources.length === 0) throw new Error("录屏至少需要一个源");
        const frameRate = Math.max(1, Math.min(120, Math.round(options?.frameRate ?? 30)));
        const sessionId = nextSessionId();
        const streams: ScreenCastStreamInfo[] = [];
        const mainSources = sources.filter((source) => source.type !== "window");
        const windowSources = sources.filter((source) => source.type === "window");

        let mainStarted = false;
        let producer: InstanceType<ReturnType<typeof loadProducer>> | undefined;
        let windowTimer: ReturnType<typeof setInterval> | undefined;
        let stopped = false;

        const stop = async () => {
            if (stopped) return;
            stopped = true;
            if (windowTimer !== undefined) {
                clearInterval(windowTimer);
                windowTimer = undefined;
            }
            producer?.destroy();
            producer = undefined;
            if (mainStarted) {
                try {
                    await rendererIpc().invoke("screencast:stop", { sessionId });
                } catch (e) {
                    console.warn("[screencast] 停止主进程抓帧失败:", e);
                }
                mainStarted = false;
            }
        };

        try {
            if (mainSources.length > 0) {
                const result = (await rendererIpc().invoke("screencast:start", {
                    sessionId,
                    frameRate,
                    sources: mainSources,
                })) as { streams: MainStartResult["stream"][] };
                mainStarted = true;
                for (let i = 0; i < mainSources.length; i += 1) {
                    const source = mainSources[i];
                    const stream = result.streams[i];
                    if (!stream) throw new Error("主进程没有返回录屏流");
                    const rect = source.rect ?? fullScreenRect();
                    streams.push({
                        id: stream.id,
                        nodeId: stream.nodeId,
                        serial: stream.serial,
                        sourceType: source.type === "window" ? 2 : 1,
                        position: { x: rect.x, y: rect.y },
                        size: { width: rect.width, height: rect.height },
                        pixelSize: stream.pixelSize,
                    });
                }
            }

            if (windowSources.length > 0) {
                const Producer = loadProducer();
                producer = new Producer();
                const previewWindow = this.windowPreview;
                if (!previewWindow) throw new Error("桌面没有注册窗口预览函数");
                const runtimes: WindowStreamRuntime[] = [];
                for (const source of windowSources) {
                    if (!source.id) throw new Error("窗口录屏缺少窗口 handle");
                    const preview = previewWindow(source.id);
                    if (!preview || preview.width <= 1 || preview.height <= 1) {
                        throw new Error(`窗口 ${source.id} 还没有可录制的画面`);
                    }
                    const width = Math.max(1, Math.round(source.size?.width ?? preview.width));
                    const height = Math.max(1, Math.round(source.size?.height ?? preview.height));
                    const info = producer.createStream({
                        width,
                        height,
                        format: "rgba",
                        maxFps: frameRate,
                        name: `myde-window-${source.id}`,
                    });
                    const context = createWindowCanvas(width, height);
                    runtimes.push({
                        handle: source.id,
                        streamId: info.streamId,
                        width,
                        height,
                        context,
                    });
                    const rect = source.rect;
                    streams.push({
                        id: info.streamId,
                        nodeId: info.nodeId,
                        serial: info.serial,
                        sourceType: 2,
                        position: rect ? { x: rect.x, y: rect.y } : { x: 0, y: 0 },
                        size: rect ? { width: rect.width, height: rect.height } : { width, height },
                        pixelSize: { width, height },
                    });
                }

                const interval = Math.max(1, Math.round(1000 / frameRate));
                windowTimer = setInterval(() => {
                    if (stopped || !producer) return;
                    for (const runtime of runtimes) {
                        if (!producer.isActive(runtime.streamId)) continue;
                        const preview = previewWindow(runtime.handle);
                        if (!preview || preview.width <= 1 || preview.height <= 1) continue;
                        runtime.context.drawImage(preview, 0, 0, runtime.width, runtime.height);
                        const image = runtime.context.getImageData(0, 0, runtime.width, runtime.height);
                        producer.pushFrame(runtime.streamId, {
                            data: image.data,
                            stride: runtime.width * 4,
                        });
                    }
                }, interval);
            }

            if (streams.length === 0) throw new Error("没有可用的录屏源");
            return {
                id: sessionId,
                streams,
                stop,
            };
        } catch (e) {
            await stop();
            throw e;
        }
    }
}

function fullScreenRect(): ScreenCastRect {
    return {
        x: 0,
        y: 0,
        width: (globalThis as { innerWidth?: number }).innerWidth || 0,
        height: (globalThis as { innerHeight?: number }).innerHeight || 0,
    };
}
