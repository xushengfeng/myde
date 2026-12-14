/**
 * 应用层可靠有序流。
 *
 * 文件、视频都走这一层：open -> accept/reject -> data -> ack -> end/cancel。
 * 只有可靠模式；编码后的视频帧不能丢，文件也不能丢。背压靠接收端 ack 窗口。
 */

import type { AppMeta } from "./protocol";

export type StreamProtocol = "file" | "video" | "clipboard" | "compute" | "icon";

export type StreamFrame =
    | { op: "open"; id: string; kind: string; meta?: unknown; window?: number }
    | { op: "accept"; id: string; meta?: unknown; window?: number }
    | { op: "reject"; id: string; reason?: string }
    | { op: "data"; id: string; seq: number; offset: number; meta?: unknown }
    | { op: "ack"; id: string; offset: number }
    | { op: "end"; id: string; meta?: unknown }
    | { op: "cancel"; id: string; reason?: string };

export interface StreamOptions {
    protocol: StreamProtocol;
    kind: string;
    meta?: unknown;
    /** 未确认字节上限；缺省 1 MiB */
    window?: number;
}

export interface ChunkInfo {
    seq: number;
    offset: number;
    meta?: unknown;
}

export interface OutgoingStream {
    readonly id: string;
    readonly kind: string;
    readonly targetId: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;
    readonly window: number;
    readonly inFlight: number;
    readonly sent: number;
    readonly acked: number;
    readonly writable: boolean;

    write(chunk: Uint8Array, meta?: unknown): Promise<void>;
    end(meta?: unknown): Promise<void>;
    cancel(reason?: string): Promise<void>;

    onAck(fn: (offset: number) => void): () => void;
    onDrain(fn: () => void): () => void;
    onCancel(fn: (reason?: string) => void): () => void;
}

export interface IncomingStream {
    readonly id: string;
    readonly kind: string;
    readonly origin: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;
    readonly received: number;

    onData(fn: (chunk: Uint8Array, info: ChunkInfo) => void | Promise<void>): () => void;
    onEnd(fn: (meta?: unknown) => void): () => void;
    onCancel(fn: (reason?: string) => void): () => void;

    cancel(reason?: string): void;
}

export interface StreamRequest {
    readonly id: string;
    readonly kind: string;
    readonly origin: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;

    accept(op?: { meta?: unknown; window?: number }): Promise<OutgoingStream>;
    reject(reason?: string): void;
}

type StreamSend = (
    targetId: string,
    protocol: StreamProtocol,
    frame: StreamFrame,
    bins?: ArrayBuffer[],
    strict?: boolean,
) => Promise<void>;

const DEFAULT_WINDOW = 1024 * 1024;
const REQUEST_TIMEOUT = 15000;

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
    if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength && data.buffer instanceof ArrayBuffer) {
        return data.buffer;
    }
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** 发送端流。`write` 在窗口满时等待 ack；不会被传输层静默丢弃。 */
class OutgoingStreamImpl implements OutgoingStream {
    readonly id: string;
    readonly kind: string;
    readonly targetId: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;
    readonly window: number;

    sent = 0;
    acked = 0;
    private seq = 0;
    private closed = false;
    private cancelReason?: string;

    private readonly ackHandlers = new Set<(offset: number) => void>();
    private readonly drainHandlers = new Set<() => void>();
    private readonly cancelHandlers = new Set<(reason?: string) => void>();
    private readonly waiters: Array<() => void> = [];
    private readonly hub: StreamHub;

    constructor(op: {
        id: string;
        kind: string;
        targetId: string;
        protocol: StreamProtocol;
        meta: unknown;
        window: number;
        hub: StreamHub;
    }) {
        this.id = op.id;
        this.kind = op.kind;
        this.targetId = op.targetId;
        this.protocol = op.protocol;
        this.meta = op.meta;
        this.window = Math.max(1, op.window);
        this.hub = op.hub;
    }

    get inFlight(): number {
        return this.sent - this.acked;
    }

    get writable(): boolean {
        return !this.closed && this.inFlight < this.window;
    }

    async write(chunk: Uint8Array, meta?: unknown): Promise<void> {
        if (this.closed) throw new Error(this.cancelReason ?? "stream closed");
        const length = chunk.byteLength;
        if (length === 0) return;

        // 窗口满时等待；一帧比窗口还大时，至少等空出来再发，避免死锁。
        while (this.inFlight > 0 && this.inFlight + length > this.window) {
            await new Promise<void>((resolve) => this.waiters.push(resolve));
            if (this.closed) throw new Error(this.cancelReason ?? "stream closed");
        }

        const offset = this.sent;
        this.sent += length;
        try {
            await this.hub.sendFrame(
                this.targetId,
                this.protocol,
                {
                    op: "data",
                    id: this.id,
                    seq: this.seq++,
                    offset,
                    meta,
                },
                [toArrayBuffer(chunk)],
                true,
            );
        } catch (error) {
            this.sent -= length;
            throw error;
        }
    }

    async end(meta?: unknown): Promise<void> {
        if (this.closed) return;
        this.closed = true;
        this.hub.removeOutgoing(this.id);
        this.wakeWaiters();
        try {
            await this.hub.sendFrame(this.targetId, this.protocol, { op: "end", id: this.id, meta }, undefined, true);
        } catch {
            // 对端可能已经断开；end 不需要重试
        }
    }

    async cancel(reason?: string): Promise<void> {
        if (this.closed) return;
        this.closed = true;
        this.cancelReason = reason ?? "cancelled";
        this.hub.removeOutgoing(this.id);
        this.wakeWaiters();
        for (const fn of this.cancelHandlers) fn(reason);
        try {
            await this.hub.sendFrame(
                this.targetId,
                this.protocol,
                { op: "cancel", id: this.id, reason },
                undefined,
                true,
            );
        } catch {
            // 连接已经断了
        }
    }

    onAck(fn: (offset: number) => void): () => void {
        this.ackHandlers.add(fn);
        return () => this.ackHandlers.delete(fn);
    }

    onDrain(fn: () => void): () => void {
        this.drainHandlers.add(fn);
        return () => this.drainHandlers.delete(fn);
    }

    onCancel(fn: (reason?: string) => void): () => void {
        this.cancelHandlers.add(fn);
        return () => this.cancelHandlers.delete(fn);
    }

    handleAck(offset: number): void {
        if (!Number.isFinite(offset) || offset <= this.acked) return;
        this.acked = Math.min(offset, this.sent);
        for (const fn of this.ackHandlers) fn(this.acked);
        this.wakeWaiters();
    }

    handleCancel(reason?: string): void {
        if (this.closed) return;
        this.closed = true;
        this.cancelReason = reason ?? "cancelled";
        this.hub.removeOutgoing(this.id);
        this.wakeWaiters();
        for (const fn of this.cancelHandlers) fn(reason);
    }

    private wakeWaiters(): void {
        const waiters = this.waiters.splice(0);
        for (const fn of waiters) fn();
        for (const fn of this.drainHandlers) fn();
    }
}

/** 接收端流。数据按 offset 严格有序；handler 完成后才 ack。 */
class IncomingStreamImpl implements IncomingStream {
    readonly id: string;
    readonly kind: string;
    readonly origin: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;

    received = 0;

    private readonly dataHandlers = new Set<(chunk: Uint8Array, info: ChunkInfo) => void | Promise<void>>();
    private readonly endHandlers = new Set<(meta?: unknown) => void>();
    private readonly cancelHandlers = new Set<(reason?: string) => void>();
    private readonly queue: Array<{ chunk: Uint8Array; info: ChunkInfo }> = [];
    private readonly hub: StreamHub;

    private processing = false;
    private ended = false;
    private endMeta: unknown;
    private cancelled = false;
    private nextOffset = 0;

    constructor(op: {
        id: string;
        kind: string;
        origin: string;
        protocol: StreamProtocol;
        meta: unknown;
        window: number;
        hub: StreamHub;
    }) {
        this.id = op.id;
        this.kind = op.kind;
        this.origin = op.origin;
        this.protocol = op.protocol;
        this.meta = op.meta;
        this.hub = op.hub;
    }

    onData(fn: (chunk: Uint8Array, info: ChunkInfo) => void | Promise<void>): () => void {
        this.dataHandlers.add(fn);
        void this.drain();
        return () => this.dataHandlers.delete(fn);
    }

    onEnd(fn: (meta?: unknown) => void): () => void {
        this.endHandlers.add(fn);
        if (this.ended && this.queue.length === 0) fn(this.endMeta);
        return () => this.endHandlers.delete(fn);
    }

    onCancel(fn: (reason?: string) => void): () => void {
        this.cancelHandlers.add(fn);
        return () => this.cancelHandlers.delete(fn);
    }

    push(chunk: Uint8Array, info: ChunkInfo): void {
        if (this.cancelled) return;
        if (info.offset !== this.nextOffset) {
            this.cancel(`offset gap: expected ${this.nextOffset}, got ${info.offset}`);
            return;
        }
        this.nextOffset = info.offset + chunk.byteLength;
        this.queue.push({ chunk, info });
        void this.drain();
    }

    end(meta?: unknown): void {
        if (this.cancelled) return;
        this.ended = true;
        this.endMeta = meta;
        if (this.queue.length === 0 && !this.processing) this.finishEnd();
    }

    cancel(reason?: string): void {
        if (this.cancelled) return;
        this.cancelled = true;
        this.hub.removeIncoming(this.id);
        void this.hub
            .sendFrame(this.origin, this.protocol, { op: "cancel", id: this.id, reason }, undefined, true)
            .catch(() => {});
        for (const fn of this.cancelHandlers) fn(reason);
    }

    handleCancel(reason?: string): void {
        if (this.cancelled) return;
        this.cancelled = true;
        this.hub.removeIncoming(this.id);
        for (const fn of this.cancelHandlers) fn(reason);
    }

    private async drain(): Promise<void> {
        if (this.processing || this.cancelled) return;
        this.processing = true;
        try {
            while (this.queue.length > 0 && this.dataHandlers.size > 0) {
                const item = this.queue.shift();
                if (!item) break;
                for (const handler of this.dataHandlers) {
                    await handler(item.chunk, item.info);
                }
                this.received = item.info.offset + item.chunk.byteLength;
                await this.hub.sendFrame(
                    this.origin,
                    this.protocol,
                    { op: "ack", id: this.id, offset: this.received },
                    undefined,
                    true,
                );
            }
        } catch (error) {
            this.cancel(errorText(error));
        } finally {
            this.processing = false;
        }
        if (this.ended && this.queue.length === 0 && !this.cancelled) this.finishEnd();
    }

    private finishEnd(): void {
        if (this.cancelled) return;
        this.hub.removeIncoming(this.id);
        for (const fn of this.endHandlers) fn(this.endMeta);
    }
}

/** 发起方在 accept 之前拿到的请求对象。 */
class StreamRequestImpl implements StreamRequest {
    readonly id: string;
    readonly kind: string;
    readonly origin: string;
    readonly protocol: StreamProtocol;
    readonly meta: unknown;
    private readonly hub: StreamHub;
    private readonly window: number;
    private closed = false;

    constructor(op: {
        id: string;
        kind: string;
        origin: string;
        protocol: StreamProtocol;
        meta: unknown;
        window: number;
        hub: StreamHub;
    }) {
        this.id = op.id;
        this.kind = op.kind;
        this.origin = op.origin;
        this.protocol = op.protocol;
        this.meta = op.meta;
        this.window = op.window;
        this.hub = op.hub;
    }

    async accept(op?: { meta?: unknown; window?: number }): Promise<OutgoingStream> {
        if (this.closed) throw new Error("stream request cancelled");
        const stream = this.hub.createOutgoing({
            id: this.id,
            kind: this.kind,
            targetId: this.origin,
            protocol: this.protocol,
            meta: op?.meta ?? this.meta,
            window: op?.window ?? this.window,
        });
        this.closed = true;
        this.hub.clearPendingOpen(this.id);
        try {
            await this.hub.sendFrame(
                this.origin,
                this.protocol,
                { op: "accept", id: this.id, meta: op?.meta, window: stream.window },
                undefined,
                true,
            );
        } catch (error) {
            this.hub.removeOutgoing(this.id);
            throw error;
        }
        return stream;
    }

    reject(reason?: string): void {
        if (this.closed) return;
        this.closed = true;
        this.hub.clearPendingOpen(this.id);
        void this.hub
            .sendFrame(this.origin, this.protocol, { op: "reject", id: this.id, reason }, undefined, true)
            .catch(() => {});
    }

    handleCancel(_reason?: string): void {
        this.closed = true;
        this.hub.clearPendingOpen(this.id);
    }
}

export class StreamHub {
    private readonly outgoing = new Map<string, OutgoingStreamImpl>();
    private readonly incoming = new Map<string, IncomingStreamImpl>();
    private readonly requestHandlers = new Map<string, (rq: StreamRequest) => void | Promise<void>>();
    private readonly pendingRequests = new Map<
        string,
        {
            kind: string;
            resolve: (stream: IncomingStream) => void;
            reject: (error: Error) => void;
            timer: ReturnType<typeof setTimeout>;
        }
    >();
    private readonly pendingOpens = new Map<string, StreamRequestImpl>();

    constructor(
        private readonly op: {
            myId: string;
            send: StreamSend;
        },
    ) {}

    get size(): number {
        return this.outgoing.size + this.incoming.size;
    }

    onRequest(kind: string, handler: (rq: StreamRequest) => void | Promise<void>): () => void {
        if (this.requestHandlers.has(kind)) {
            throw new Error(`stream request handler already registered: ${kind}`);
        }
        this.requestHandlers.set(kind, handler);
        return () => {
            if (this.requestHandlers.get(kind) === handler) this.requestHandlers.delete(kind);
        };
    }

    async request(targetId: string, op: StreamOptions): Promise<IncomingStream> {
        const id = `${this.op.myId}:${crypto.randomUUID()}`;
        const window = Math.max(1, op.window ?? DEFAULT_WINDOW);

        const result = Promise.withResolvers<IncomingStream>();
        const timer = setTimeout(() => {
            this.pendingRequests.delete(id);
            result.reject(new Error(`stream request timeout: ${op.kind}`));
            void this.sendFrame(targetId, op.protocol, { op: "cancel", id, reason: "timeout" }, undefined, true).catch(
                () => {},
            );
        }, REQUEST_TIMEOUT);
        this.pendingRequests.set(id, {
            kind: op.kind,
            resolve: result.resolve,
            reject: result.reject,
            timer,
        });

        try {
            await this.sendFrame(
                targetId,
                op.protocol,
                { op: "open", id, kind: op.kind, meta: op.meta, window },
                undefined,
                true,
            );
        } catch (error) {
            clearTimeout(timer);
            this.pendingRequests.delete(id);
            throw error;
        }

        return result.promise;
    }

    createOutgoing(op: {
        id: string;
        kind: string;
        targetId: string;
        protocol: StreamProtocol;
        meta: unknown;
        window: number;
    }): OutgoingStreamImpl {
        const stream = new OutgoingStreamImpl({ ...op, hub: this });
        this.outgoing.set(stream.id, stream);
        return stream;
    }

    removeOutgoing(id: string): void {
        this.outgoing.delete(id);
    }

    removeIncoming(id: string): void {
        this.incoming.delete(id);
    }

    clearPendingOpen(id: string): void {
        this.pendingOpens.delete(id);
    }

    async sendFrame(
        targetId: string,
        protocol: StreamProtocol,
        frame: StreamFrame,
        bins?: ArrayBuffer[],
        strict = true,
    ): Promise<void> {
        await this.op.send(targetId, protocol, frame, bins, strict);
    }

    handle(protocol: StreamProtocol, frame: StreamFrame, bins: ArrayBuffer[], meta: AppMeta): void {
        const origin = meta.path?.[0] ?? meta.sourceId ?? "";
        switch (frame.op) {
            case "open": {
                const handler = this.requestHandlers.get(frame.kind);
                if (!handler) {
                    void this.sendFrame(
                        origin,
                        protocol,
                        { op: "reject", id: frame.id, reason: `unsupported stream: ${frame.kind}` },
                        undefined,
                        true,
                    ).catch(() => {});
                    return;
                }
                const rq = new StreamRequestImpl({
                    id: frame.id,
                    kind: frame.kind,
                    origin,
                    protocol,
                    meta: frame.meta,
                    window: frame.window ?? DEFAULT_WINDOW,
                    hub: this,
                });
                this.pendingOpens.set(frame.id, rq);
                void Promise.resolve(handler(rq)).catch((error: unknown) => {
                    if (this.pendingOpens.delete(frame.id)) rq.reject(errorText(error));
                });
                return;
            }
            case "accept": {
                const pending = this.pendingRequests.get(frame.id);
                if (!pending) return;
                clearTimeout(pending.timer);
                this.pendingRequests.delete(frame.id);
                const stream = new IncomingStreamImpl({
                    id: frame.id,
                    kind: pending.kind,
                    origin,
                    protocol,
                    meta: frame.meta,
                    window: frame.window ?? DEFAULT_WINDOW,
                    hub: this,
                });
                this.incoming.set(frame.id, stream);
                pending.resolve(stream);
                return;
            }
            case "reject": {
                const pending = this.pendingRequests.get(frame.id);
                if (!pending) return;
                clearTimeout(pending.timer);
                this.pendingRequests.delete(frame.id);
                pending.reject(new Error(frame.reason ?? "stream rejected"));
                return;
            }
            case "data": {
                const stream = this.incoming.get(frame.id);
                if (!stream) {
                    void this.sendFrame(
                        origin,
                        protocol,
                        { op: "cancel", id: frame.id, reason: "unknown stream" },
                        undefined,
                        true,
                    ).catch(() => {});
                    return;
                }
                const bin = bins[0];
                if (!bin) {
                    void this.sendFrame(
                        origin,
                        protocol,
                        { op: "cancel", id: frame.id, reason: "missing data" },
                        undefined,
                        true,
                    ).catch(() => {});
                    return;
                }
                stream.push(new Uint8Array(bin), {
                    seq: frame.seq,
                    offset: frame.offset,
                    meta: frame.meta,
                });
                return;
            }
            case "ack": {
                this.outgoing.get(frame.id)?.handleAck(frame.offset);
                return;
            }
            case "end": {
                this.incoming.get(frame.id)?.end(frame.meta);
                return;
            }
            case "cancel": {
                this.outgoing.get(frame.id)?.handleCancel(frame.reason);
                this.incoming.get(frame.id)?.handleCancel(frame.reason);
                const pending = this.pendingRequests.get(frame.id);
                if (pending) {
                    clearTimeout(pending.timer);
                    this.pendingRequests.delete(frame.id);
                    pending.reject(new Error(frame.reason ?? "stream cancelled"));
                }
                const open = this.pendingOpens.get(frame.id);
                if (open) {
                    open.handleCancel(frame.reason);
                }
                return;
            }
        }
    }

    /** 连接断开时清掉该目标的所有流。 */
    cancelTarget(targetId: string, reason = "disconnected"): void {
        for (const stream of [...this.outgoing.values()]) {
            if (stream.targetId === targetId) stream.handleCancel(reason);
        }
        for (const stream of [...this.incoming.values()]) {
            if (stream.origin === targetId) stream.handleCancel(reason);
        }
        for (const [id, pending] of [...this.pendingRequests]) {
            clearTimeout(pending.timer);
            this.pendingRequests.delete(id);
            pending.reject(new Error(reason));
        }
        for (const open of [...this.pendingOpens.values()]) {
            open.handleCancel(reason);
        }
    }

    dispose(): void {
        for (const pending of this.pendingRequests.values()) {
            clearTimeout(pending.timer);
            pending.reject(new Error("stream hub disposed"));
        }
        this.pendingRequests.clear();
        for (const open of this.pendingOpens.values()) open.handleCancel("disposed");
        this.pendingOpens.clear();
        for (const stream of this.outgoing.values()) stream.handleCancel("disposed");
        for (const stream of this.incoming.values()) stream.handleCancel("disposed");
        this.requestHandlers.clear();
        this.outgoing.clear();
        this.incoming.clear();
    }
}
