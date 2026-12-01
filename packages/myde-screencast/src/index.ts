import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(typeof __filename === "string" ? __filename : import.meta.url);

const packageRoot =
    typeof __dirname === "string" ? join(__dirname, "..") : dirname(dirname(fileURLToPath(import.meta.url)));

/** 像素字节序；`rgba` 用于 canvas ImageData，`bgra` 用于 Electron NativeImage。 */
export type ScreenCastPixelFormat = "rgba" | "bgra";

export interface ScreenCastStreamOptions {
    width: number;
    height: number;
    format: ScreenCastPixelFormat;
    /** 广告给消费者的最大帧率，缺省 30 */
    maxFps?: number;
    /** PipeWire node.name，缺省 myde-screencast */
    name?: string;
}

export interface ScreenCastStreamInfo {
    /** 本 producer 内的流 id，调用 pushFrame/closeStream 时使用 */
    streamId: number;
    /** PipeWire 节点 id（portal Start 返回给应用的值） */
    nodeId: number;
    /** PipeWire object.serial，0 表示还没拿到 */
    serial: number;
}

export interface ScreenCastFrame {
    /** 原始像素。长度至少是 stride * height */
    data: Uint8Array | Uint8ClampedArray;
    /** 行字节数，缺省 width * 4 */
    stride?: number;
    /** 缺省由 Rust 侧取单调时钟 */
    timestampUs?: number;
}

interface NativeModule {
    createProducer(): number;
    createStream(
        handle: number,
        options: {
            width: number;
            height: number;
            format: string;
            maxFps?: number;
            name?: string;
        },
    ): ScreenCastStreamInfo;
    pushFrame(handle: number, streamId: number, data: Buffer, stride: number, timestampUs: number): boolean;
    closeStream(handle: number, streamId: number): boolean;
    isActive(handle: number, streamId: number): boolean;
    destroyProducer(handle: number): boolean;
}

function loadNative(): NativeModule {
    const prebuilt = join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "index.node");
    const legacy = join(packageRoot, "index.node");
    if (existsSync(prebuilt)) return require(prebuilt) as NativeModule;
    if (existsSync(legacy)) return require(legacy) as NativeModule;
    throw new Error(`myde-screencast: 没有 ${process.platform}-${process.arch} 的原生模块，请先运行 pnpm build:native`);
}

/**
 * 一个 PipeWire 视频源 producer。
 *
 * 每个 producer 拥有一个 PipeWire 线程；`createStream` 会创建可从其他进程消费的
 * `Video/Source` 节点。帧通过 `pushFrame` 推入，消费者连接后由 PipeWire 的
 * process 回调复制到 memfd 缓冲区。
 */
export class ScreenCastProducer {
    private native: NativeModule;
    private handle: number;
    private streams = new Map<number, ScreenCastStreamInfo>();
    private destroyed = false;

    constructor() {
        this.native = loadNative();
        this.handle = this.native.createProducer();
    }

    createStream(options: ScreenCastStreamOptions): ScreenCastStreamInfo {
        if (this.destroyed) throw new Error("myde-screencast: producer 已销毁");
        if (!Number.isInteger(options.width) || options.width <= 0 || !Number.isInteger(options.height)) {
            throw new Error("myde-screencast: width/height 必须是正整数");
        }
        const info = this.native.createStream(this.handle, {
            width: options.width,
            height: options.height,
            format: options.format,
            maxFps: options.maxFps,
            name: options.name,
        });
        this.streams.set(info.streamId, info);
        return info;
    }

    /**
     * 推一帧。非阻塞；流不存在或数据长度不够时返回 false。消费者没连接时帧会
     * 留在最新帧槽里，等消费者连上后再送出。
     * 允许传入 `ImageData.data` 这类 `Uint8ClampedArray`，内部会转成 Buffer 视图。
     */
    pushFrame(streamId: number, frame: ScreenCastFrame): boolean {
        if (this.destroyed) return false;
        const info = this.streams.get(streamId);
        if (!info) return false;
        const stride = frame.stride ?? 0;
        const data = Buffer.isBuffer(frame.data)
            ? frame.data
            : Buffer.from(frame.data.buffer as ArrayBuffer, frame.data.byteOffset, frame.data.byteLength);
        return this.native.pushFrame(this.handle, streamId, data, stride, frame.timestampUs ?? 0);
    }

    /** 消费者是否已连接并处于 streaming 状态。 */
    isActive(streamId: number): boolean {
        if (this.destroyed) return false;
        return this.native.isActive(this.handle, streamId);
    }

    closeStream(streamId: number): void {
        if (this.destroyed) return;
        this.streams.delete(streamId);
        this.native.closeStream(this.handle, streamId);
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.streams.clear();
        this.native.destroyProducer(this.handle);
    }
}
