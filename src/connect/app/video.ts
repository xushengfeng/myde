/**
 * 视频订阅协议。
 *
 * 接收方订阅一次；源按自己的节奏 push 编码帧。关闭取消订阅，中途用 control 消息
 * 调质量/请求关键帧/暂停。帧本身走可靠流，不进 registry。
 */

import type { AppClient } from "./client";
import type { AppEvent, VideoCodecCapability } from "./protocol";
import type { IncomingStream, StreamRequest } from "./stream";

export interface VideoOptions {
    windowId: string;
    codec: string;
    /** 帧率上限 */
    maxFps: number;
    /** 目标码率上限，不是质量指标；源端可用质量模型换算实际码率 */
    maxBitrate: number;
    scale?: number;
    maxWidth?: number;
    maxHeight?: number;
    keyframeIntervalMs?: number;
    /** 传输层未确认字节上限，缺省 4 MiB */
    window?: number;
    /**
     * 接收方可解码的 codec，按优先级从高到低排列。
     * 源端会先用本地编码能力探测，再和这份列表求交，选择双方共同的 codec；
     * 不传时退回 `codec`（老版本对端/单 codec 调用）。
     */
    codecs?: VideoCodecCapability[];
}

export interface VideoAcceptMeta {
    codec: string;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
    epoch: number;
    profile?: string;
    pixelFormat?: string;
    colorSpace?: string;
    /** 编码是否使用硬件加速；仅供调试/展示 */
    hardware?: boolean;
    /** 编码器 extradata；二进制建议用 base64，或后续单独 config 流 */
    extradata?: string;
}

export interface EncodedFrame {
    data: Uint8Array;
    pts: number;
    keyframe: boolean;
    codec: string;
    epoch: number;
    dts?: number;
    duration?: number;
    width?: number;
    height?: number;
    frameId?: number;
    damage?: { x: number; y: number; w: number; h: number }[];
    temporalLayer?: number;
    captureTs?: number;
    encodeMs?: number;
    /** H.264/HEVC 的 decoder config description（base64）；Annex B 不需要 */
    description?: string;
}

export interface VideoFrameMeta {
    frameId?: number;
    pts?: number;
    dts?: number;
    duration?: number;
    keyframe?: boolean;
    codec?: string;
    epoch?: number;
    width?: number;
    height?: number;
    size?: number;
    damage?: { x: number; y: number; w: number; h: number }[];
    temporalLayer?: number;
    captureTs?: number;
    encodeMs?: number;
    description?: string;
}

export interface VideoFeedback {
    receivedSeq?: number;
    decodedSeq?: number;
    decodeQueue?: number;
    decodeMs?: number;
    dropped?: number;
    needsKeyframe?: boolean;
    visible?: boolean;
    rtt?: number;
}

export interface VideoSink {
    configure(meta: VideoAcceptMeta): void;
    /** 帧进入有界解码队列后 resolve；流层等它完成才 ack */
    write(frame: EncodedFrame): Promise<void>;
    close(): void;
}

/** 源写帧用的 sink，由协议绑定到可靠流。 */
export interface VideoSourceSink {
    readonly writable: boolean;
    onDrain(fn: () => void): () => void;
    write(frame: EncodedFrame): Promise<void>;
    /** 源端主动结束流（窗口关闭/不再提供帧），接收方会收到 end 而不是一直等下一帧 */
    end?(): Promise<void>;
}

export interface VideoQuality {
    /** 帧率上限 */
    maxFps?: number;
    /** 码率上限，不是质量指标 */
    maxBitrate?: number;
    scale?: number;
    paused?: boolean;
}

export interface VideoControl {
    method: "keyframe" | "quality" | "pause" | "resume" | "feedback";
    subscriptionId: string;
    quality?: VideoQuality;
    feedback?: VideoFeedback;
}

export interface VideoSource {
    /** 订阅时协商最终 codec/分辨率/fps/码率；不支持时抛错。 */
    accept(options: VideoOptions): VideoAcceptMeta | Promise<VideoAcceptMeta>;
    /** 开始 push；返回停止函数，取消订阅时调用。 */
    start(options: VideoOptions, sink: VideoSourceSink): () => void;

    setQuality?(op: VideoQuality): void;
    requestKeyframe?(): void;
    pause?(): void;
    resume?(): void;
    feedback?(data: VideoFeedback): void;
}

export interface VideoSubscription {
    readonly id: string;
    readonly meta: VideoAcceptMeta;

    setQuality(op: VideoQuality): void;
    requestKeyframe(): void;
    pause(): void;
    resume(): void;
    feedback(data: VideoFeedback): void;
    close(): void;
}

type VideoRequestHandler = (
    from: string,
    options: VideoOptions,
) => VideoSource | undefined | Promise<VideoSource | undefined>;

const DEFAULT_WINDOW = 4 * 1024 * 1024;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

class VideoSubscriptionImpl implements VideoSubscription {
    readonly id: string;
    readonly meta: VideoAcceptMeta;

    private closed = false;

    constructor(
        private readonly app: AppClient,
        private readonly target: string,
        private readonly incoming: IncomingStream,
        meta: VideoAcceptMeta,
    ) {
        this.id = incoming.id;
        this.meta = meta;
    }

    setQuality(op: VideoQuality): void {
        this.send({ method: "quality", subscriptionId: this.id, quality: op });
    }

    requestKeyframe(): void {
        this.send({ method: "keyframe", subscriptionId: this.id });
    }

    pause(): void {
        this.send({ method: "pause", subscriptionId: this.id });
    }

    resume(): void {
        this.send({ method: "resume", subscriptionId: this.id });
    }

    feedback(data: VideoFeedback): void {
        this.send({ method: "feedback", subscriptionId: this.id, feedback: data });
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.incoming.cancel("closed");
    }

    private send(control: VideoControl): void {
        if (this.closed) return;
        void this.app.send(this.target, "video", "control", control).catch((error: unknown) => {
            console.warn("[video] control failed", errorText(error));
        });
    }
}

export class VideoProtocol {
    private readonly active = new Map<string, { source: VideoSource; stop: () => void }>();
    private readonly cleanups: Array<() => void> = [];
    private requestHandler?: VideoRequestHandler;
    private disposed = false;

    constructor(private readonly app: AppClient) {
        this.cleanups.push(app.streams.onRequest("video", (rq) => this.handleRequest(rq)));
        this.cleanups.push(
            app.on<VideoControl>("video", "control", (event: AppEvent<VideoControl>) => {
                if (event.data) this.handleControl(event.data);
            }),
        );
    }

    onRequest(handler: VideoRequestHandler): () => void {
        if (this.requestHandler) throw new Error("video request handler already registered");
        this.requestHandler = handler;
        return () => {
            if (this.requestHandler === handler) this.requestHandler = undefined;
        };
    }

    /** 订阅源；sink 负责解码队列和显示。 */
    async subscribe(target: string, options: VideoOptions, sink: VideoSink): Promise<VideoSubscription> {
        await this.app.ensureProtocol(target, "video");
        const incoming = await this.app.streams.request(target, {
            protocol: "video",
            kind: "video",
            meta: options,
            window: options.window ?? DEFAULT_WINDOW,
        });
        const accepted = incoming.meta as VideoAcceptMeta;
        if (!accepted || typeof accepted.codec !== "string") {
            incoming.cancel("bad video accept meta");
            throw new Error("bad video accept meta");
        }

        let closed = false;
        const closeSink = () => {
            if (closed) return;
            closed = true;
            sink.close();
        };

        try {
            sink.configure(accepted);
        } catch (error) {
            incoming.cancel(errorText(error));
            throw error;
        }
        incoming.onData(async (chunk, info) => {
            const meta = (info.meta ?? {}) as VideoFrameMeta;
            await sink.write({
                data: chunk,
                pts: meta.pts ?? 0,
                keyframe: meta.keyframe ?? false,
                codec: meta.codec ?? accepted.codec,
                epoch: meta.epoch ?? accepted.epoch,
                dts: meta.dts,
                duration: meta.duration,
                width: meta.width,
                height: meta.height,
                frameId: meta.frameId,
                damage: meta.damage,
                temporalLayer: meta.temporalLayer,
                captureTs: meta.captureTs,
                encodeMs: meta.encodeMs,
                description: meta.description,
            });
        });
        incoming.onEnd(closeSink);
        incoming.onCancel(closeSink);

        return new VideoSubscriptionImpl(this.app, target, incoming, accepted);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const entry of this.active.values()) entry.stop();
        this.active.clear();
        this.requestHandler = undefined;
    }

    private async handleRequest(rq: StreamRequest): Promise<void> {
        if (rq.kind !== "video") return rq.reject(`unsupported kind: ${rq.kind}`);
        const options = rq.meta as VideoOptions | undefined;
        if (!options || typeof options.windowId !== "string") return rq.reject("bad video meta");
        const handler = this.requestHandler;
        if (!handler) return rq.reject("video unsupported");

        let source: VideoSource | undefined;
        try {
            source = await handler(rq.origin, options);
        } catch (error) {
            return rq.reject(errorText(error));
        }
        if (!source) return rq.reject("video unsupported");

        let accepted: VideoAcceptMeta;
        try {
            accepted = await source.accept(options);
        } catch (error) {
            return rq.reject(errorText(error));
        }
        if (!accepted || typeof accepted.codec !== "string") {
            return rq.reject("bad video accept meta");
        }

        const out = await rq.accept({
            meta: accepted,
            window: options.window ?? DEFAULT_WINDOW,
        });

        const entry = { source, stop: () => {} };
        this.active.set(out.id, entry);
        let cancelled = false;
        out.onCancel(() => {
            cancelled = true;
            this.active.delete(out.id);
            entry.stop();
        });
        try {
            const stop = source.start(options, {
                get writable() {
                    return out.writable;
                },
                onDrain: (fn) => out.onDrain(fn),
                end: () => out.end(),
                write: async (frame) => {
                    await out.write(frame.data, {
                        frameId: frame.frameId,
                        pts: frame.pts,
                        dts: frame.dts,
                        duration: frame.duration,
                        keyframe: frame.keyframe,
                        codec: frame.codec,
                        epoch: frame.epoch,
                        width: frame.width,
                        height: frame.height,
                        size: frame.data.byteLength,
                        damage: frame.damage,
                        temporalLayer: frame.temporalLayer,
                        captureTs: frame.captureTs,
                        encodeMs: frame.encodeMs,
                        description: frame.description,
                    } satisfies VideoFrameMeta);
                },
            });
            entry.stop = typeof stop === "function" ? stop : () => {};
            if (cancelled) entry.stop();
        } catch (error) {
            this.active.delete(out.id);
            await out.cancel(errorText(error));
        }
    }

    private handleControl(control: VideoControl): void {
        const entry = this.active.get(control.subscriptionId);
        if (!entry) return;
        switch (control.method) {
            case "keyframe":
                entry.source.requestKeyframe?.();
                return;
            case "quality":
                if (control.quality) entry.source.setQuality?.(control.quality);
                return;
            case "pause":
                entry.source.pause?.();
                return;
            case "resume":
                entry.source.resume?.();
                return;
            case "feedback":
                if (control.feedback) entry.source.feedback?.(control.feedback);
                return;
        }
    }
}
