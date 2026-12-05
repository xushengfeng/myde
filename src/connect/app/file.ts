/**
 * 文件订阅协议。
 *
 * 源侧注册 `FileSource`，接收方用 transferId + offset 拉取；源按 offset 读片段并写流。
 * 字节不过 registry，只走可靠流。
 */

import type { AppClient, AppTarget } from "./client";
import type { AppEvent } from "./protocol";
import type { StreamRequest } from "./stream";

export interface FileMeta {
    transferId: string;
    name?: string;
    size: number;
    mime?: string;
    hash?: string;
}

export interface FileOpenMeta {
    transferId: string;
    offset?: number;
    chunkSize?: number;
    /** 接收端支持的 hash 算法；源可选择一个写进 accept */
    hashes?: string[];
}

export interface FileAcceptMeta {
    size: number;
    /** 实际开始读取的位置 */
    offset: number;
    chunkSize: number;
    resume: boolean;
    hash?: string;
}

export interface FileSource {
    readonly transferId: string;
    readonly size: number;
    /** 返回最多 length 字节；空数组表示 EOF */
    read(offset: number, length: number): Promise<Uint8Array>;
    close?(): void;
}

export interface FileSink {
    open(meta: FileAcceptMeta): Promise<void>;
    /** offset 是流里的期望写入位置；写盘完成后再 resolve */
    write(offset: number, data: Uint8Array): Promise<void>;
    close(meta: FileAcceptMeta): Promise<void>;
    abort(reason: string): void;
}

export interface FilePullResult {
    size: number;
    received: number;
}

const DEFAULT_CHUNK = 256 * 1024;
const MIN_CHUNK = 16 * 1024;
const MAX_CHUNK = 1024 * 1024;

function clampChunk(value: number | undefined): number {
    if (!Number.isFinite(value)) return DEFAULT_CHUNK;
    return Math.min(MAX_CHUNK, Math.max(MIN_CHUNK, Math.floor(value ?? DEFAULT_CHUNK)));
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class FileProtocol {
    private readonly sources = new Map<string, FileSource>();
    private readonly offerHandlers = new Set<(from: string, meta: FileMeta) => void>();
    private readonly cleanups: Array<() => void> = [];
    private disposed = false;

    constructor(private readonly app: AppClient) {
        this.cleanups.push(app.streams.onRequest("file", (rq) => this.handleRequest(rq)));
        this.cleanups.push(
            app.on<FileMeta>("file", "offer", (event: AppEvent<FileMeta>) => {
                if (!event.data) return;
                for (const handler of this.offerHandlers) handler(event.from, event.data);
            }),
        );
    }

    /** 注册可被拉取的文件；返回注销函数。 */
    register(source: FileSource): () => void {
        if (this.disposed) throw new Error("file protocol disposed");
        this.sources.set(source.transferId, source);
        return () => {
            if (this.sources.get(source.transferId) !== source) return;
            this.sources.delete(source.transferId);
            source.close?.();
        };
    }

    /** 广播或单播文件元数据；字节在 pull 时再拉。 */
    async offer(target: AppTarget, meta: FileMeta): Promise<void> {
        await this.app.send(target, "file", "offer", meta);
    }

    onOffer(handler: (from: string, meta: FileMeta) => void): () => void {
        this.offerHandlers.add(handler);
        return () => this.offerHandlers.delete(handler);
    }

    /** 接收方拉取；sink 负责写盘、续传和进度。signal 可中途取消。 */
    async pull(
        target: string,
        meta: FileOpenMeta,
        sink: FileSink,
        op?: { signal?: AbortSignal },
    ): Promise<FilePullResult> {
        if (op?.signal?.aborted) throw new Error("file pull aborted");
        await this.app.ensureProtocol(target, "file");
        const incoming = await this.app.streams.request(target, {
            protocol: "file",
            kind: "file",
            meta,
            window: Math.max(clampChunk(meta.chunkSize) * 4, 1024 * 1024),
        });
        if (op?.signal?.aborted) {
            incoming.cancel("aborted");
            throw new Error("file pull aborted");
        }
        const accepted = incoming.meta as FileAcceptMeta;
        if (!accepted || typeof accepted.size !== "number") {
            incoming.cancel("bad file accept meta");
            throw new Error("bad file accept meta");
        }
        try {
            await sink.open(accepted);
        } catch (error) {
            incoming.cancel(errorText(error));
            throw error;
        }

        let received = accepted.offset;
        let settled = false;
        let onAbort: (() => void) | undefined;
        return new Promise<FilePullResult>((resolve, reject) => {
            const finish = (fn: () => void) => {
                if (settled) return;
                settled = true;
                if (onAbort) op?.signal?.removeEventListener("abort", onAbort);
                fn();
            };

            incoming.onData(async (chunk, info) => {
                const meta = info.meta as { offset?: number } | undefined;
                const fileOffset = typeof meta?.offset === "number" ? meta.offset : accepted.offset + info.offset;
                if (fileOffset !== received) {
                    throw new Error(`file offset mismatch: expected ${received}, got ${fileOffset}`);
                }
                await sink.write(fileOffset, chunk);
                received = fileOffset + chunk.byteLength;
            });
            incoming.onEnd(() => {
                void sink
                    .close(accepted)
                    .then(() => finish(() => resolve({ size: accepted.size, received })))
                    .catch((error: unknown) => {
                        sink.abort(errorText(error));
                        finish(() => reject(error instanceof Error ? error : new Error(String(error))));
                    });
            });
            incoming.onCancel((reason) => {
                sink.abort(reason ?? "cancelled");
                finish(() => reject(new Error(reason ?? "cancelled")));
            });

            if (op?.signal) {
                onAbort = () => incoming.cancel("aborted");
                op.signal.addEventListener("abort", onAbort, { once: true });
                if (op.signal.aborted) onAbort();
            }
        });
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const source of this.sources.values()) source.close?.();
        this.sources.clear();
        this.offerHandlers.clear();
    }

    private async handleRequest(rq: StreamRequest): Promise<void> {
        if (rq.kind !== "file") return rq.reject(`unsupported kind: ${rq.kind}`);
        const meta = rq.meta as FileOpenMeta | undefined;
        if (!meta || typeof meta.transferId !== "string") return rq.reject("bad file meta");

        const source = this.sources.get(meta.transferId);
        if (!source) return rq.reject("file not found");

        const offset = Math.min(Math.max(0, Math.floor(meta.offset ?? 0)), source.size);
        const chunkSize = clampChunk(meta.chunkSize);
        const accepted: FileAcceptMeta = {
            size: source.size,
            offset,
            chunkSize,
            resume: offset > 0,
        };

        const out = await rq.accept({
            meta: accepted,
            window: Math.max(chunkSize * 4, 1024 * 1024),
        });

        let position = offset;
        try {
            while (position < source.size) {
                const raw = await source.read(position, chunkSize);
                const chunk = raw.byteLength > chunkSize ? raw.subarray(0, chunkSize) : raw;
                if (chunk.byteLength === 0) break;
                await out.write(chunk, { offset: position });
                position += chunk.byteLength;
            }
            await out.end({ offset: position });
        } catch (error) {
            await out.cancel(errorText(error));
        }
    }
}
