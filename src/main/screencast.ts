import type { NativeImage, WebContents } from "electron";
import type { ScreenCastSize, ScreenCastSource } from "../sys_api/screencast";

const nodeRequire = typeof require === "function" ? require : undefined;

function loadProducer(): typeof import("myde-screencast").ScreenCastProducer {
    if (!nodeRequire) throw new Error("录屏需要 Electron 主进程");
    const module = nodeRequire("myde-screencast") as typeof import("myde-screencast");
    return module.ScreenCastProducer;
}

export interface MainScreenCastRequest {
    sessionId: string;
    frameRate?: number;
    sources: ScreenCastSource[];
}

interface CaptureRuntime {
    rect?: Electron.Rectangle;
    streamId: number;
    width: number;
    height: number;
    last?: Buffer;
    wasActive?: boolean;
}

interface CaptureSession {
    id: string;
    contents: WebContents;
    producer: InstanceType<ReturnType<typeof loadProducer>>;
    sources: CaptureRuntime[];
    timer?: ReturnType<typeof setTimeout>;
    stopped: boolean;
    onDestroyed?: () => void;
}

const sessions = new Map<string, CaptureSession>();

/** 由 `NativeImage` 得到实际像素尺寸和对应 bitmap；尺寸不一致时缩放到目标尺寸。 */
function readBitmap(image: NativeImage, width: number, height: number): Buffer | undefined {
    const scales = image.getScaleFactors();
    const scale = scales.length > 0 ? Math.max(1, ...scales) : 1;
    const size = image.getSize();
    const expectedWidth = Math.max(1, Math.round(size.width * scale));
    const expectedHeight = Math.max(1, Math.round(size.height * scale));
    if (expectedWidth === width && expectedHeight === height) {
        const bitmap = image.toBitmap({ scaleFactor: scale });
        if (bitmap.length === width * height * 4) return bitmap;
    }
    const resized = image.resize({ width, height, quality: "best" });
    const bitmap = resized.toBitmap();
    return bitmap.length === width * height * 4 ? bitmap : undefined;
}

function measure(image: NativeImage, desired?: ScreenCastSize): ScreenCastSize {
    if (desired && desired.width > 0 && desired.height > 0) {
        return { width: Math.round(desired.width), height: Math.round(desired.height) };
    }
    const size = image.getSize();
    if (size.width <= 0 || size.height <= 0) throw new Error("录屏源尺寸为空");
    const scales = image.getScaleFactors();
    const scale = scales.length > 0 ? Math.max(1, ...scales) : 1;
    return {
        width: Math.max(1, Math.round(size.width * scale)),
        height: Math.max(1, Math.round(size.height * scale)),
    };
}

function normalizeRect(rect: ScreenCastSource["rect"]): Electron.Rectangle | undefined {
    if (!rect) return undefined;
    return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
    };
}

function stopSession(session: CaptureSession): void {
    if (session.stopped) return;
    session.stopped = true;
    if (session.timer !== undefined) {
        clearTimeout(session.timer);
        session.timer = undefined;
    }
    session.producer.destroy();
    sessions.delete(session.id);
    if (session.onDestroyed) {
        session.contents.removeListener("destroyed", session.onDestroyed);
        session.onDestroyed = undefined;
    }
}

export async function startScreenCast(
    contents: WebContents,
    request: MainScreenCastRequest,
): Promise<{ streams: { id: number; nodeId: number; serial: number; pixelSize: ScreenCastSize }[] }> {
    if (contents.isDestroyed()) throw new Error("页面已销毁");
    if (!request?.sessionId || !Array.isArray(request.sources) || request.sources.length === 0) {
        throw new Error("录屏请求缺少源");
    }
    if (sessions.has(request.sessionId)) throw new Error("录屏会话已存在");

    const Producer = loadProducer();
    const producer = new Producer();
    const session: CaptureSession = {
        id: request.sessionId,
        contents,
        producer,
        sources: [],
        stopped: false,
    };
    sessions.set(session.id, session);

    try {
        const streams: { id: number; nodeId: number; serial: number; pixelSize: ScreenCastSize }[] = [];
        for (const source of request.sources) {
            if (source.type === "window") continue;
            if (source.type === "region" && !source.rect) throw new Error("region 源缺少 rect");
            const rect = normalizeRect(source.rect);
            const image = await contents.capturePage(rect);
            if (image.isEmpty()) throw new Error("录屏源没有画面");
            const pixelSize = measure(image, source.size);
            const info = producer.createStream({
                width: pixelSize.width,
                height: pixelSize.height,
                format: "bgra",
                maxFps: request.frameRate,
                name: source.type === "monitor" ? "myde-monitor" : "myde-region",
            });
            const runtime: CaptureRuntime = {
                rect,
                streamId: info.streamId,
                width: pixelSize.width,
                height: pixelSize.height,
            };
            const bitmap = readBitmap(image, pixelSize.width, pixelSize.height);
            if (bitmap) {
                runtime.last = bitmap;
                producer.pushFrame(info.streamId, { data: bitmap, stride: pixelSize.width * 4 });
            }
            session.sources.push(runtime);
            streams.push({
                id: info.streamId,
                nodeId: info.nodeId,
                serial: info.serial,
                pixelSize,
            });
        }

        if (streams.length === 0) throw new Error("没有可用的录屏源");
        const frameRate = Math.max(1, Math.min(120, Math.round(request.frameRate ?? 30)));
        const interval = Math.max(1, Math.round(1000 / frameRate));

        const tick = async () => {
            if (session.stopped) return;
            if (contents.isDestroyed()) {
                stopSession(session);
                return;
            }
            for (const source of session.sources) {
                if (session.stopped) return;
                const active = producer.isActive(source.streamId);
                if (!active) {
                    source.wasActive = false;
                    continue;
                }
                // 消费者刚连上时即使画面没变也要再推一帧：初始帧可能是在没有 buffer 时写入的。
                if (!source.wasActive) {
                    source.wasActive = true;
                    source.last = undefined;
                }
                try {
                    const image = await contents.capturePage(source.rect);
                    if (session.stopped || image.isEmpty()) continue;
                    const bitmap = readBitmap(image, source.width, source.height);
                    if (!bitmap) continue;
                    if (source.last?.equals(bitmap)) continue;
                    source.last = bitmap;
                    producer.pushFrame(source.streamId, { data: bitmap, stride: source.width * 4 });
                } catch (e) {
                    if (session.stopped) return;
                    console.warn("[screencast] 抓帧失败:", e);
                }
            }
            if (!session.stopped) session.timer = setTimeout(tick, interval);
        };
        session.timer = setTimeout(tick, interval);

        session.onDestroyed = () => stopSession(session);
        contents.once("destroyed", session.onDestroyed);

        return { streams };
    } catch (e) {
        stopSession(session);
        throw e;
    }
}

export function stopScreenCast(sessionId: string): boolean {
    const session = sessions.get(sessionId);
    if (!session) return false;
    stopSession(session);
    return true;
}

export function stopAllScreenCast(): void {
    for (const session of [...sessions.values()]) stopSession(session);
}
