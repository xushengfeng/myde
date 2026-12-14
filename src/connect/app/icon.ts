/**
 * 图标流式传输协议。
 *
 * 小图标可以直接用 data URL 字符串；大图标或本机文件图标用 `IconRef` 引用，
 * 字节通过 icon 流按块拉取（可靠有序、有 ack 背压），不要求一次消息传完。
 */

import type { AppClient } from "./client";
import type { StreamRequest } from "./stream";

/** 图标流引用：由属主设备解析 id 后逐块发送字节。 */
export interface IconRef {
    type: "icon";
    id: string;
}

/** 图标在互联里的传输形式：内联字符串或流引用。 */
export type IconValue = string | IconRef;

export function isIconRef(value: unknown): value is IconRef {
    if (typeof value !== "object" || value === null) return false;
    const item = value as Partial<IconRef>;
    return item.type === "icon" && typeof item.id === "string" && item.id.length > 0;
}

export interface IconSource {
    mime: string;
    /** 字节总数（可选，给接收方展示/校验用） */
    size?: number;
    /** 读取最多 length 字节；offset 是文件内位置，空数组表示 EOF */
    read(offset: number, length: number): Promise<Uint8Array>;
    close?(): void;
}

export interface IconAcceptMeta {
    mime: string;
    size?: number;
}

export interface IconPullResult {
    blob: Blob;
    mime: string;
    size: number;
}

const DEFAULT_CHUNK = 256 * 1024;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export class IconProtocol {
    private resolver?: (id: string) => IconSource | Promise<IconSource | undefined> | undefined;
    private readonly cleanups: Array<() => void> = [];
    private disposed = false;

    constructor(private readonly app: AppClient) {
        this.cleanups.push(app.streams.onRequest("icon", (rq) => this.handleRequest(rq)));
    }

    /** 属主设备设置图标源解析器；id 不透明，由调用方约定格式。 */
    setResolver(resolver: (id: string) => IconSource | Promise<IconSource | undefined> | undefined): void {
        this.resolver = resolver;
    }

    async pull(
        targetId: string,
        id: string,
        op?: { signal?: AbortSignal; maxBytes?: number; chunkSize?: number },
    ): Promise<IconPullResult> {
        if (op?.signal?.aborted) throw new Error("icon pull aborted");
        await this.app.ensureProtocol(targetId, "icon");
        const chunkSize = Math.min(1024 * 1024, Math.max(16 * 1024, Math.floor(op?.chunkSize ?? DEFAULT_CHUNK)));
        const incoming = await this.app.streams.request(targetId, {
            protocol: "icon",
            kind: "icon",
            meta: { id },
            window: Math.max(chunkSize * 4, 1024 * 1024),
        });
        if (op?.signal?.aborted) {
            incoming.cancel("aborted");
            throw new Error("icon pull aborted");
        }
        const accepted = incoming.meta as IconAcceptMeta | undefined;
        if (!accepted || typeof accepted.mime !== "string") {
            incoming.cancel("bad icon accept meta");
            throw new Error("bad icon accept meta");
        }
        const limit = Math.max(1, Math.floor(op?.maxBytes ?? DEFAULT_MAX_BYTES));

        return new Promise<IconPullResult>((resolve, reject) => {
            const parts: ArrayBuffer[] = [];
            let size = 0;
            let settled = false;
            let onAbort: (() => void) | undefined;
            const finish = (fn: () => void) => {
                if (settled) return;
                settled = true;
                if (onAbort) op?.signal?.removeEventListener("abort", onAbort);
                fn();
            };

            incoming.onData((chunk) => {
                if (size + chunk.byteLength > limit) {
                    incoming.cancel("icon too large");
                    finish(() => reject(new Error("icon too large")));
                    return;
                }
                size += chunk.byteLength;
                parts.push(chunk.slice().buffer);
            });
            incoming.onEnd(() => {
                finish(() => {
                    const blob = new Blob(parts, { type: accepted.mime });
                    resolve({ blob, mime: accepted.mime, size });
                });
            });
            incoming.onCancel((reason) => {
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
        this.resolver = undefined;
    }

    private async handleRequest(rq: StreamRequest): Promise<void> {
        if (rq.kind !== "icon") return rq.reject(`unsupported kind: ${rq.kind}`);
        const meta = rq.meta as { id?: unknown } | undefined;
        if (!meta || typeof meta.id !== "string" || !meta.id) return rq.reject("bad icon meta");
        const source = await this.resolver?.(meta.id);
        if (!source) return rq.reject("icon not found");

        const chunkSize = DEFAULT_CHUNK;
        let out: Awaited<ReturnType<StreamRequest["accept"]>>;
        try {
            out = await rq.accept({
                meta: { mime: source.mime || "application/octet-stream", size: source.size } satisfies IconAcceptMeta,
                window: Math.max(chunkSize * 4, 1024 * 1024),
            });
        } catch (error) {
            source.close?.();
            throw error;
        }

        let position = 0;
        try {
            while (true) {
                const raw = await source.read(position, chunkSize);
                const chunk = raw.byteLength > chunkSize ? raw.subarray(0, chunkSize) : raw;
                if (chunk.byteLength === 0) break;
                await out.write(chunk, { offset: position });
                position += chunk.byteLength;
                if (source.size !== undefined && position >= source.size) break;
            }
            await out.end();
        } catch (error) {
            await out.cancel(errorText(error)).catch(() => {});
        } finally {
            source.close?.();
        }
    }
}
