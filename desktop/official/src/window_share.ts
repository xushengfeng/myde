/**
 * 窗口共享：把本机顶层窗口的列表和 preview 帧发给已连接设备。
 *
 * - 窗口列表和输入走 `window` 协议；
 * - 预览直接复用 Wayland server 的 `windows.preview()`，通过 video 的 raw 帧传输；
 * - 远端窗口不写入 raw/user registry，合并和订阅状态都在这里维护。
 */

import type {
    AppClient,
    EncodedFrame,
    VideoOptions,
    VideoQuality,
    VideoSink,
    VideoSource,
    VideoSubscription,
} from "../../../src/connect/app";
import type { Connect } from "../../../src/connect/connect";
import { AnyTarget } from "../../../src/connect/connect";
import type { WaylandServer } from "../../../src/wayland";

export interface SharedWindowInfo {
    /** 源设备上的窗口 handle */
    id: string;
    title: string;
    appid: string;
    /** 源设备是否为服务端装饰；接收方需要自己补顶栏 */
    decorated: boolean;
    /** 内容区逻辑尺寸 */
    width: number;
    height: number;
}

export type SharedWindowInput =
    | { type: "pointer"; phase: "move" | "down" | "up"; x: number; y: number; button: number }
    | {
          type: "scroll";
          deltaX: number;
          deltaY: number;
          source?: "wheel" | "finger" | "continuous";
          value120X?: number;
          value120Y?: number;
          stop?: boolean;
      }
    | { type: "key"; code: number; state: "pressed" | "released" };

export interface RemoteWindow {
    /** `${deviceId}/${windowId}` */
    key: string;
    deviceId: string;
    deviceName: string;
    window: SharedWindowInfo;
}

export interface RemoteWindowFrame {
    key: string;
    deviceId: string;
    windowId: string;
    width: number;
    height: number;
    image: ImageData;
}

type WindowListMessage = { windows: SharedWindowInfo[] };
type WindowInputMessage = { window: string; event: SharedWindowInput };

type StreamTier = "low" | "high";

type StreamEntry = {
    key: string;
    deviceId: string;
    windowId: string;
    tier: StreamTier;
    generation: number;
    subscription?: VideoSubscription;
    latest?: { image: ImageData; width: number; height: number };
};

const LOW_QUALITY: VideoOptions = {
    windowId: "",
    codec: "raw",
    maxFps: 2,
    maxBitrate: 0,
    maxWidth: 480,
    maxHeight: 320,
};

const HIGH_QUALITY: VideoOptions = {
    windowId: "",
    codec: "raw",
    maxFps: 15,
    maxBitrate: 0,
    maxWidth: 1280,
    maxHeight: 960,
};

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function fitSize(width: number, height: number, maxWidth?: number, maxHeight?: number) {
    let scale = 1;
    if (maxWidth && width > maxWidth) scale = Math.min(scale, maxWidth / width);
    if (maxHeight && height > maxHeight) scale = Math.min(scale, maxHeight / height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

function toImageData(frame: EncodedFrame, fallbackWidth: number, fallbackHeight: number): ImageData | undefined {
    const width = Math.max(1, Math.round(frame.width ?? fallbackWidth));
    const height = Math.max(1, Math.round(frame.height ?? fallbackHeight));
    const expected = width * height * 4;
    const bytes =
        frame.data.byteOffset === 0 && frame.data.byteLength === frame.data.buffer.byteLength
            ? frame.data
            : frame.data.slice();
    if (bytes.byteLength !== expected) return undefined;
    return new ImageData(new Uint8ClampedArray(bytes), width, height);
}

export class WindowShareHub {
    private readonly windows = new Map<string, RemoteWindow>();
    private readonly byDevice = new Map<string, Set<string>>();
    private readonly streams = new Map<string, StreamEntry>();
    private readonly changes = new Set<() => void>();
    private readonly frameListeners = new Set<(frame: RemoteWindowFrame) => void>();
    private readonly pulled = new Set<string>();
    private readonly cleanups: Array<() => void> = [];
    private overviewActive = false;
    private pushTimer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;

    constructor(
        private readonly op: {
            app: AppClient;
            connect: Connect;
            server: WaylandServer;
            deviceName?: (deviceId: string) => string;
        },
    ) {
        const { app, connect, server } = op;

        this.cleanups.push(
            app.on<WindowListMessage>("window", "list", (event) => {
                if (event.data) this.applyRemoteList(event.from, event.data.windows ?? []);
            }),
        );
        this.cleanups.push(
            app.on<WindowInputMessage>("window", "input", (event) => {
                if (event.data) this.applyInput(event.data);
            }),
        );
        this.cleanups.push(
            app.onRequest("window", "list", () => ({ ok: true, data: { windows: this.localWindows() } })),
        );
        this.cleanups.push(
            app.onRequest<WindowInputMessage>("window", "input", (request) => {
                if (request.data) this.applyInput(request.data);
                return { ok: true };
            }),
        );
        this.cleanups.push(app.video.onRequest((from, options) => this.acceptVideo(from, options)));

        this.cleanups.push(
            app.onPeer((targetId) => {
                void this.pushList(targetId);
                void this.requestList(targetId);
            }),
        );
        this.cleanups.push(
            connect.on("connected", (targetId) => {
                void this.pushList(targetId);
                void this.requestList(targetId);
            }),
        );
        this.cleanups.push(
            connect.on("disconnected", (targetId) => {
                this.dropDevice(targetId);
            }),
        );
        for (const connection of connect.getActiveConnections()) {
            void app.ensurePeer(connection.targetId).then(() => {
                void this.pushList(connection.targetId);
                void this.requestList(connection.targetId);
            });
        }

        this.cleanups.push(server.on("window.created", () => this.schedulePush()));
        this.cleanups.push(server.on("window.changed", () => this.schedulePush()));
        this.cleanups.push(server.on("window.closed", () => this.schedulePush()));
    }

    list(): RemoteWindow[] {
        return [...this.windows.values()];
    }

    get(key: string): RemoteWindow | undefined {
        return this.windows.get(key);
    }

    getFrame(key: string): RemoteWindowFrame | undefined {
        const entry = this.streams.get(key);
        const latest = entry?.latest;
        if (!entry || !latest) return undefined;
        return {
            key,
            deviceId: entry.deviceId,
            windowId: entry.windowId,
            width: latest.width,
            height: latest.height,
            image: latest.image,
        };
    }

    onChange(handler: () => void): () => void {
        this.changes.add(handler);
        return () => this.changes.delete(handler);
    }

    onFrame(handler: (frame: RemoteWindowFrame) => void): () => void {
        this.frameListeners.add(handler);
        return () => this.frameListeners.delete(handler);
    }

    setOverviewActive(active: boolean): void {
        if (this.overviewActive === active) return;
        this.overviewActive = active;
        for (const window of this.windows.values()) {
            if (active || this.pulled.has(window.key)) this.ensureStream(window.key);
            else if (!this.pulled.has(window.key)) this.closeStream(window.key);
        }
    }

    pull(key: string): RemoteWindow | undefined {
        const window = this.windows.get(key);
        if (!window) return undefined;
        this.pulled.add(key);
        this.ensureStream(key);
        return window;
    }

    release(key: string): void {
        if (!this.pulled.delete(key)) return;
        if (!this.overviewActive) this.closeStream(key);
        else this.ensureStream(key);
    }

    input(key: string, event: SharedWindowInput): void {
        const window = this.windows.get(key);
        if (!window) return;
        void this.op.app.send(window.deviceId, "window", "input", {
            window: window.window.id,
            event,
        } satisfies WindowInputMessage);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        if (this.pushTimer) clearTimeout(this.pushTimer);
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const key of [...this.streams.keys()]) this.closeStream(key);
        this.windows.clear();
        this.byDevice.clear();
        this.changes.clear();
        this.frameListeners.clear();
        this.pulled.clear();
    }

    // ── 源端：窗口列表 ─────────────────────────────────────────────────────────

    private localWindows(): SharedWindowInfo[] {
        return this.op.server.windows
            .list()
            .filter((window) => window.parent === null)
            .map((window) => ({
                id: window.handle,
                title: window.title || "未命名窗口",
                appid: window.appid,
                decorated: window.decorated,
                width: Math.max(1, window.rect.w),
                height: Math.max(1, window.rect.h),
            }));
    }

    private schedulePush(): void {
        if (this.disposed || this.pushTimer) return;
        this.pushTimer = setTimeout(() => {
            this.pushTimer = undefined;
            void this.pushList();
        }, 80);
    }

    private async pushList(targetId?: string): Promise<void> {
        if (this.disposed) return;
        try {
            if (targetId) {
                await this.op.app.send(targetId, "window", "list", { windows: this.localWindows() });
            } else {
                await this.op.app.send(AnyTarget, "window", "list", { windows: this.localWindows() });
            }
        } catch (error) {
            console.warn("[window-share] push list failed", error);
        }
    }

    private async requestList(targetId: string): Promise<void> {
        if (this.disposed) return;
        try {
            const result = await this.op.app.request<WindowListMessage>(targetId, "window", "list");
            if (result.ok && result.data) this.applyRemoteList(targetId, result.data.windows ?? []);
        } catch {
            // 对方可能还不支持窗口共享
        }
    }

    // ── 源端：preview 帧 ───────────────────────────────────────────────────────

    private acceptVideo(_from: string, options: VideoOptions): VideoSource | undefined {
        const info = this.op.server.windows.get(options.windowId);
        if (!info || info.parent !== null) return undefined;

        let maxFps = clamp(options.maxFps || 15, 1, 60);
        let maxWidth = options.maxWidth ?? 1280;
        let maxHeight = options.maxHeight ?? 960;
        let paused = false;
        let epoch = 1;
        let stopped = false;

        const capture = () => {
            const preview = this.op.server.windows.preview(options.windowId, { contentOnly: true });
            if (!preview || preview.width <= 1 || preview.height <= 1) return undefined;
            const size = fitSize(preview.width, preview.height, maxWidth, maxHeight);
            let source: OffscreenCanvas = preview;
            if (size.width !== preview.width || size.height !== preview.height) {
                const canvas = new OffscreenCanvas(size.width, size.height);
                const ctx = canvas.getContext("2d");
                if (!ctx) return undefined;
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = "high";
                ctx.drawImage(preview, 0, 0, preview.width, preview.height, 0, 0, size.width, size.height);
                source = canvas;
            }
            const ctx = source.getContext("2d");
            if (!ctx) return undefined;
            const image = ctx.getImageData(0, 0, size.width, size.height);
            return { image, width: size.width, height: size.height };
        };

        return {
            accept: (op) => {
                const preview = this.op.server.windows.preview(options.windowId, { contentOnly: true });
                const width = preview?.width ?? info.rect.w;
                const height = preview?.height ?? info.rect.h;
                const size = fitSize(width, height, op.maxWidth ?? 1280, op.maxHeight ?? 960);
                maxFps = clamp(op.maxFps || 15, 1, 60);
                maxWidth = op.maxWidth ?? 1280;
                maxHeight = op.maxHeight ?? 960;
                return {
                    codec: "raw",
                    width: size.width,
                    height: size.height,
                    fps: maxFps,
                    bitrate: 0,
                    epoch,
                };
            },
            start: (_op, sink) => {
                stopped = false;
                const loop = async () => {
                    while (!stopped) {
                        if (paused) {
                            await sleep(50);
                            continue;
                        }
                        if (!this.op.server.windows.get(options.windowId)) return;
                        const started = performance.now();
                        const frame = capture();
                        if (frame) {
                            if (!sink.writable) {
                                await new Promise<void>((resolve) => {
                                    const timer = setTimeout(() => {
                                        off();
                                        resolve();
                                    }, 100);
                                    const off = sink.onDrain(() => {
                                        clearTimeout(timer);
                                        off();
                                        resolve();
                                    });
                                });
                            }
                            if (!sink.writable) continue;
                            await sink.write({
                                data: new Uint8Array(frame.image.data.buffer),
                                pts: started,
                                keyframe: true,
                                codec: "raw",
                                epoch,
                                width: frame.width,
                                height: frame.height,
                            });
                        }
                        const elapsed = performance.now() - started;
                        await sleep(Math.max(0, 1000 / maxFps - elapsed));
                    }
                };
                void loop();
                return () => {
                    stopped = true;
                };
            },
            setQuality(op: VideoQuality) {
                if (op.maxFps !== undefined) maxFps = clamp(op.maxFps, 1, 60);
                if (op.scale !== undefined) {
                    const scale = clamp(op.scale, 0.1, 1);
                    maxWidth = Math.max(1, Math.round((info.rect.w || 1) * scale));
                    maxHeight = Math.max(1, Math.round((info.rect.h || 1) * scale));
                }
                paused = op.paused === true;
                if (op.paused === false) epoch++;
            },
            pause() {
                paused = true;
            },
            resume() {
                paused = false;
                epoch++;
            },
            requestKeyframe() {},
        } satisfies VideoSource;
    }

    // ── 源端：输入 ─────────────────────────────────────────────────────────────

    private applyInput(message: WindowInputMessage): void {
        const info = this.op.server.windows.get(message.window);
        if (!info || info.parent !== null) return;
        const event = message.event;
        if (!event) return;

        if (event.type === "pointer") {
            if (event.phase === "down") {
                this.op.server.notify("window.focus", info.handle);
                this.op.server.notify("clipboard.offer", info.handle);
            }
            this.op.server.notify("input.pointer", info.handle, {
                type: event.phase,
                x: clamp(event.x, 0, info.rect.w),
                y: clamp(event.y, 0, info.rect.h),
                button: event.button,
            });
            return;
        }
        if (event.type === "scroll") {
            this.op.server.notify("input.scroll", info.handle, {
                deltaX: event.deltaX,
                deltaY: event.deltaY,
                deltaZ: 0,
                source: event.source ?? "wheel",
                value120X: event.value120X,
                value120Y: event.value120Y,
                stop: event.stop,
            });
            return;
        }
        if (event.type === "key") {
            this.op.server.notify("window.focus", info.handle);
            this.op.server.notify("input.key", info.handle, event.code, event.state);
        }
    }

    // ── 接收端：远端窗口和帧 ───────────────────────────────────────────────────

    private applyRemoteList(deviceId: string, windows: SharedWindowInfo[]): void {
        if (this.disposed) return;
        const deviceName = this.op.deviceName?.(deviceId) || deviceId.slice(0, 8);
        const next = new Map<string, SharedWindowInfo>();
        for (const window of windows) {
            if (typeof window.id !== "string" || !window.id) continue;
            next.set(window.id, {
                id: window.id,
                title: window.title || "未命名窗口",
                appid: window.appid ?? "",
                decorated: window.decorated === true,
                width: Math.max(1, Number(window.width) || 1),
                height: Math.max(1, Number(window.height) || 1),
            });
        }

        const previous = this.byDevice.get(deviceId) ?? new Set<string>();
        const current = new Set<string>();
        for (const [windowId, window] of next) {
            const key = `${deviceId}/${windowId}`;
            current.add(key);
            const existing = this.windows.get(key);
            if (existing) {
                existing.deviceName = deviceName;
                existing.window = window;
            } else {
                this.windows.set(key, { key, deviceId, deviceName, window });
            }
            if (this.overviewActive || this.pulled.has(key)) this.ensureStream(key);
        }

        for (const key of previous) {
            if (current.has(key)) continue;
            this.windows.delete(key);
            this.closeStream(key);
        }
        this.byDevice.set(deviceId, current);
        this.emitChange();
    }

    private dropDevice(deviceId: string): void {
        const keys = this.byDevice.get(deviceId);
        if (!keys) return;
        this.byDevice.delete(deviceId);
        for (const key of keys) {
            this.windows.delete(key);
            this.closeStream(key);
        }
        this.emitChange();
    }

    private ensureStream(key: string): void {
        const window = this.windows.get(key);
        if (!window || this.disposed) return;
        const tier: StreamTier = this.pulled.has(key) ? "high" : "low";
        let entry = this.streams.get(key);
        if (entry && entry.tier === tier && entry.subscription) return;
        if (!entry) {
            entry = {
                key,
                deviceId: window.deviceId,
                windowId: window.window.id,
                tier,
                generation: 0,
            };
            this.streams.set(key, entry);
        } else {
            entry.subscription?.close();
            entry.subscription = undefined;
            entry.tier = tier;
        }
        entry.generation++;
        const generation = entry.generation;
        const options = { ...(tier === "high" ? HIGH_QUALITY : LOW_QUALITY), windowId: window.window.id };
        void this.op.app.video
            .subscribe(window.deviceId, options, this.createSink(entry, generation))
            .then((subscription) => {
                if (this.streams.get(key) !== entry || entry.generation !== generation) {
                    subscription.close();
                    return;
                }
                entry.subscription = subscription;
            })
            .catch((error: unknown) => {
                console.warn("[window-share] preview subscribe failed", key, error);
            });
    }

    private closeStream(key: string): void {
        const entry = this.streams.get(key);
        if (!entry) return;
        entry.generation++;
        entry.subscription?.close();
        this.streams.delete(key);
    }

    private createSink(entry: StreamEntry, generation: number): VideoSink {
        let width = 1;
        let height = 1;
        return {
            configure: (meta) => {
                width = meta.width;
                height = meta.height;
            },
            write: async (frame) => {
                if (this.streams.get(entry.key) !== entry || entry.generation !== generation) return;
                const image = toImageData(frame, width, height);
                if (!image) return;
                width = image.width;
                height = image.height;
                entry.latest = { image, width: image.width, height: image.height };
                const remote = this.windows.get(entry.key);
                if (!remote) return;
                const payload: RemoteWindowFrame = {
                    key: entry.key,
                    deviceId: entry.deviceId,
                    windowId: remote.window.id,
                    width: image.width,
                    height: image.height,
                    image,
                };
                for (const listener of this.frameListeners) listener(payload);
            },
            close: () => {
                if (this.streams.get(entry.key) === entry && entry.generation === generation) {
                    this.streams.delete(entry.key);
                }
            },
        };
    }

    private emitChange(): void {
        for (const handler of this.changes) handler();
    }
}

export function createWindowShareHub(op: {
    app: AppClient;
    connect: Connect;
    server: WaylandServer;
    deviceName?: (deviceId: string) => string;
}): WindowShareHub {
    return new WindowShareHub(op);
}
