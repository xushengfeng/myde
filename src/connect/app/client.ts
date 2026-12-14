/**
 * connect 的应用层封装。
 *
 * 负责：
 * - hello / 协议版本统一
 * - send / request 的协议分发与应答
 * - 可靠流（文件、视频）
 *
 * 状态转发（类似 reg 的 set/remove/batch）还没接入，等 registry 方案确定后再加。
 */

import { AnyTarget, Connect } from "../connect";
import { FileProtocol } from "./file";
import { FsProtocol } from "./fs";
import { IconProtocol } from "./icon";
import { MsgProtocol } from "./msg";
import {
    APP_PROTOCOL_VERSION,
    APP_SERVER_NAME,
    type AppCapabilities,
    type AppEvent,
    type AppHello,
    type AppMessage,
    type AppMeta,
    type AppPeer,
    type AppProtocol,
    AppProtocolError,
    type AppProtocolName,
    type AppResult,
    fail,
    isAppResult,
    isProtocolName,
    ok,
    PROTOCOL_VERSIONS,
    type ProtocolVersions,
} from "./protocol";
import { type StreamFrame, StreamHub, type StreamProtocol } from "./stream";
import { VideoProtocol } from "./video";

export type AppTarget = string | typeof AnyTarget;

type PendingRequest = {
    targetId: string;
    resolve: (result: AppResult, bins: ArrayBuffer[]) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    cleanup: () => void;
};

/** 请求处理函数可以直接返回结果，也可以顺带返回二进制。 */
export type RequestReply = AppResult | { result: AppResult; bins?: ArrayBuffer[] };

type HelloWaiter = {
    promise: Promise<ProtocolVersions>;
    resolve: (versions: ProtocolVersions) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    settled: boolean;
};

type EventHandler<T = unknown> = (event: AppEvent<T>) => void;
type RequestHandler<T = unknown> = (request: {
    from: string;
    protocol: AppProtocolName;
    type: string;
    data?: T;
    bins: ArrayBuffer[];
}) => RequestReply | Promise<RequestReply>;

const DEFAULT_REQUEST_TIMEOUT = 15000;
const DEFAULT_HELLO_TIMEOUT = 10000;

export class AppClient {
    readonly file: FileProtocol;
    readonly fs: FsProtocol;
    readonly icon: IconProtocol;
    readonly video: VideoProtocol;
    readonly msg: MsgProtocol;
    readonly streams: StreamHub;

    private readonly myId: string;
    private readonly handlers = new Map<string, Set<EventHandler>>();
    private readonly requestHandlers = new Map<string, RequestHandler>();
    private readonly peers = new Map<string, AppPeer>();
    private readonly pending = new Map<string, PendingRequest>();
    private readonly peerHandlers = new Set<(targetId: string) => void>();
    private readonly helloWaiters = new Map<string, HelloWaiter>();
    private readonly helloRequests = new Set<string>();
    private readonly cleanups: Array<() => void> = [];
    private capabilities: AppCapabilities;
    private refs = 1;
    private disposed = false;

    constructor(
        private readonly connect: Connect,
        op?: { capabilities?: AppCapabilities },
    ) {
        this.myId = connect.getId();
        this.capabilities = op?.capabilities ?? {};
        this.streams = new StreamHub({
            myId: this.myId,
            send: async (targetId, protocol, frame, bins, strict) => {
                await this.connect.sendTo({
                    targetId: [Connect.targetId(targetId)],
                    json: this.buildEnvelope(protocol, PROTOCOL_VERSIONS[protocol], undefined, frame),
                    bins,
                    strict,
                });
            },
        });
        this.file = new FileProtocol(this);
        this.fs = new FsProtocol(this);
        this.icon = new IconProtocol(this);
        this.video = new VideoProtocol(this);
        this.msg = new MsgProtocol(this);

        this.cleanups.push(
            connect.addHandler((args) => {
                this.handleMessage(args.json, args.bins);
            }),
        );
        this.cleanups.push(
            connect.on("connected", (targetId) => {
                void this.ensurePeer(targetId).catch(() => {});
            }),
        );
        this.cleanups.push(
            connect.on("disconnected", (targetId) => {
                this.dropPeer(targetId);
            }),
        );

        for (const connection of connect.getActiveConnections()) {
            void this.ensurePeer(connection.targetId).catch(() => {});
        }
    }

    /** 连接建立后统一协议版本；file/video 的具体参数在订阅时协商。 */
    async ensurePeer(targetId: string): Promise<ProtocolVersions> {
        const peer = this.peers.get(targetId);
        if (peer) return peer.versions;

        const existing = this.helloWaiters.get(targetId);
        if (existing) return existing.promise;

        const result = Promise.withResolvers<ProtocolVersions>();
        const waiter: HelloWaiter = {
            promise: result.promise,
            resolve: result.resolve,
            reject: result.reject,
            timer: 0 as unknown as ReturnType<typeof setTimeout>,
            settled: false,
        };
        waiter.timer = setTimeout(() => {
            if (this.helloWaiters.get(targetId) !== waiter || waiter.settled) return;
            waiter.settled = true;
            this.helloWaiters.delete(targetId);
            this.helloRequests.delete(targetId);
            waiter.reject(new AppProtocolError("HELLO_TIMEOUT", `hello timeout: ${targetId}`));
        }, DEFAULT_HELLO_TIMEOUT);
        this.helloWaiters.set(targetId, waiter);

        if (!this.helloRequests.has(targetId)) {
            this.helloRequests.add(targetId);
            void this.requestWire(targetId, "app", APP_PROTOCOL_VERSION, "hello", {
                versions: PROTOCOL_VERSIONS,
                capabilities: this.capabilities,
            })
                .then((response) => {
                    if (!response.ok) {
                        throw new AppProtocolError(
                            response.error?.code ?? "HELLO_FAILED",
                            response.error?.message ?? "hello failed",
                        );
                    }
                    this.storePeer(targetId, response.data as AppHello);
                })
                .catch((error: unknown) => {
                    const current = this.helloWaiters.get(targetId);
                    if (!current || current.settled) return;
                    current.settled = true;
                    clearTimeout(current.timer);
                    this.helloWaiters.delete(targetId);
                    current.reject(
                        error instanceof Error ? error : new AppProtocolError("HELLO_FAILED", String(error)),
                    );
                })
                .finally(() => {
                    this.helloRequests.delete(targetId);
                });
        }

        return waiter.promise;
    }

    getPeer(targetId: string): AppPeer | undefined {
        return this.peers.get(targetId);
    }

    /** 第一次完成 hello 时通知；用于在新节点就绪后补发快照。 */
    onPeer(handler: (targetId: string) => void): () => void {
        this.peerHandlers.add(handler);
        return () => this.peerHandlers.delete(handler);
    }

    /** 订阅、拉流前统一检查目标是否支持该协议版本。 */
    async ensureProtocol(targetId: string, protocol: AppProtocolName): Promise<void> {
        await this.ensurePeer(targetId);
        this.assertProtocol(targetId, protocol);
    }

    supports(targetId: string, protocol: AppProtocolName): boolean {
        const peer = this.peers.get(targetId);
        if (!peer) return false;
        return peer.versions[protocol] === PROTOCOL_VERSIONS[protocol];
    }

    async send(target: AppTarget, protocol: AppProtocolName, type: string, data?: unknown): Promise<void> {
        const version = PROTOCOL_VERSIONS[protocol];
        if (target === AnyTarget) {
            await this.connect.sendTo({
                targetId: AnyTarget,
                json: this.buildEnvelope(protocol, version, type, undefined, data),
            });
            return;
        }

        await this.ensurePeer(target);
        this.assertProtocol(target, protocol);
        await this.connect.sendTo({
            targetId: [Connect.targetId(target)],
            json: this.buildEnvelope(protocol, version, type, undefined, data),
            strict: true,
        });
    }

    async request<T = unknown>(
        target: string,
        protocol: AppProtocolName,
        type: string,
        data?: unknown,
        op?: { timeout?: number; signal?: AbortSignal },
    ): Promise<AppResult<T>> {
        await this.ensurePeer(target);
        this.assertProtocol(target, protocol);
        return this.requestWire(target, protocol, PROTOCOL_VERSIONS[protocol], type, data, op) as Promise<AppResult<T>>;
    }

    /** 和 `request` 一样，但请求和应答都可以带二进制。 */
    async requestWithBins<T = unknown>(
        target: string,
        protocol: AppProtocolName,
        type: string,
        data?: unknown,
        op?: { timeout?: number; signal?: AbortSignal; bins?: ArrayBuffer[] },
    ): Promise<{ result: AppResult<T>; bins: ArrayBuffer[] }> {
        await this.ensurePeer(target);
        this.assertProtocol(target, protocol);
        return (await this.requestWireBins(
            target,
            protocol,
            PROTOCOL_VERSIONS[protocol],
            type,
            data,
            op,
            op?.bins,
        )) as { result: AppResult<T>; bins: ArrayBuffer[] };
    }

    on<T = unknown>(protocol: AppProtocolName, type: string, handler: EventHandler<T>): () => void {
        const key = `${protocol}:${type}`;
        let set = this.handlers.get(key);
        if (!set) {
            set = new Set();
            this.handlers.set(key, set);
        }
        set.add(handler as EventHandler);
        return () => {
            set?.delete(handler as EventHandler);
            if (set?.size === 0) this.handlers.delete(key);
        };
    }

    onRequest<T = unknown>(protocol: AppProtocolName, type: string, handler: RequestHandler<T>): () => void {
        const key = `${protocol}:${type}`;
        if (this.requestHandlers.has(key)) {
            throw new Error(`request handler already registered: ${key}`);
        }
        this.requestHandlers.set(key, handler as RequestHandler);
        return () => {
            if (this.requestHandlers.get(key) === handler) this.requestHandlers.delete(key);
        };
    }

    /** 共享 AppClient 的引用计数；最后一个持有者 dispose 时才真正清理。 */
    retain(): void {
        if (this.disposed) throw new AppProtocolError("DISPOSED", "app client disposed");
        this.refs++;
    }

    isDisposed(): boolean {
        return this.disposed;
    }

    /** 合并连接建立后新增的能力；已连接的 peer 会重新交换 hello。 */
    mergeCapabilities(capabilities?: AppCapabilities): void {
        if (!capabilities) return;
        this.capabilities = {
            ...this.capabilities,
            ...capabilities,
            videoCodecs: capabilities.videoCodecs ?? this.capabilities.videoCodecs,
            compute: capabilities.compute ?? this.capabilities.compute,
        };
        for (const targetId of this.peers.keys()) this.refreshHello(targetId);
    }

    dispose(): void {
        if (this.disposed) return;
        this.refs--;
        if (this.refs > 0) return;
        this.disposed = true;
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const pending of this.pending.values()) {
            clearTimeout(pending.timer);
            pending.cleanup();
            pending.reject(new AppProtocolError("DISPOSED", "app client disposed"));
        }
        this.pending.clear();
        for (const waiter of this.helloWaiters.values()) {
            waiter.settled = true;
            clearTimeout(waiter.timer);
            waiter.reject(new AppProtocolError("DISPOSED", "app client disposed"));
        }
        this.helloWaiters.clear();
        this.helloRequests.clear();
        this.file.dispose();
        this.fs.dispose();
        this.icon.dispose();
        this.video.dispose();
        this.streams.dispose();
    }

    private refreshHello(targetId: string): void {
        void this.requestWire(targetId, "app", APP_PROTOCOL_VERSION, "hello", {
            versions: PROTOCOL_VERSIONS,
            capabilities: this.capabilities,
        })
            .then((response) => {
                if (response.ok) this.storePeer(targetId, response.data as AppHello);
            })
            .catch(() => {});
    }

    private assertProtocol(targetId: string, protocol: AppProtocolName): void {
        const peer = this.peers.get(targetId);
        if (!peer) throw new AppProtocolError("NOT_READY", `no hello for ${targetId}`);
        const expected = PROTOCOL_VERSIONS[protocol];
        const actual = peer.versions[protocol];
        if (actual !== expected) {
            throw new AppProtocolError(
                "UNSUPPORTED_VERSION",
                `${protocol} version mismatch: peer ${actual}, local ${expected}`,
            );
        }
    }

    private storePeer(targetId: string, hello: AppHello): void {
        if (!hello?.versions) return;
        const versions: ProtocolVersions = {
            reg: Number(hello.versions.reg),
            file: Number(hello.versions.file),
            video: Number(hello.versions.video),
            clipboard: Number(hello.versions.clipboard),
            msg: Number(hello.versions.msg),
            window: Number(hello.versions.window),
            compute: Number(hello.versions.compute),
            fs: Number(hello.versions.fs),
            icon: Number(hello.versions.icon),
        };
        const existed = this.peers.has(targetId);
        this.peers.set(targetId, { versions, capabilities: hello.capabilities });
        if (!existed) {
            for (const handler of this.peerHandlers) handler(targetId);
        }
        const waiter = this.helloWaiters.get(targetId);
        if (waiter && !waiter.settled) {
            waiter.settled = true;
            this.helloWaiters.delete(targetId);
            clearTimeout(waiter.timer);
            waiter.resolve(versions);
        }
    }

    private dropPeer(targetId: string): void {
        this.peers.delete(targetId);
        this.helloRequests.delete(targetId);
        const waiter = this.helloWaiters.get(targetId);
        if (waiter && !waiter.settled) {
            waiter.settled = true;
            this.helloWaiters.delete(targetId);
            clearTimeout(waiter.timer);
            waiter.reject(new AppProtocolError("DISCONNECTED", `disconnected: ${targetId}`));
        }
        for (const [id, pending] of [...this.pending]) {
            if (pending.targetId !== targetId) continue;
            this.pending.delete(id);
            clearTimeout(pending.timer);
            pending.cleanup();
            pending.reject(new AppProtocolError("DISCONNECTED", `disconnected: ${targetId}`));
        }
        this.streams.cancelTarget(targetId, "disconnected");
    }

    private buildEnvelope(
        protocol: AppProtocol,
        version: number,
        type?: string,
        stream?: StreamFrame,
        data?: unknown,
    ): AppMessage {
        return {
            serverName: APP_SERVER_NAME,
            protocol,
            v: version,
            type: type ?? (stream ? "stream" : ""),
            data,
            stream,
        } as AppMessage;
    }

    private handleMessage(input: unknown, bins: ArrayBuffer[]): void {
        if (this.disposed) return;
        if (typeof input !== "object" || input === null) return;
        const json = input as Partial<AppMessage> & Record<string, unknown>;
        if (json.serverName !== APP_SERVER_NAME) return;

        const protocol = json.protocol as AppProtocol;
        const version = Number(json.v);
        const meta = (json._ ?? {}) as AppMeta;
        const origin = meta.path?.[0] ?? meta.sourceId ?? "";
        const type = typeof json.type === "string" ? json.type : "";

        if (protocol === "app") {
            if (type === "hello") {
                this.storePeer(origin, json.data as AppHello);
                if (meta.messageId && meta.sourceId) {
                    void this.reply(
                        meta.sourceId,
                        "app",
                        APP_PROTOCOL_VERSION,
                        "hello",
                        meta.messageId,
                        ok({ versions: PROTOCOL_VERSIONS, capabilities: this.capabilities }),
                    );
                }
                return;
            }
            if (type === "hello.reply" && meta.messageId) {
                this.resolvePending(meta.messageId, json.data as AppResult);
                return;
            }
            return;
        }

        if (!isProtocolName(protocol)) return;
        if (version !== PROTOCOL_VERSIONS[protocol]) {
            if (meta.messageId && meta.sourceId) {
                void this.reply(
                    meta.sourceId,
                    protocol,
                    version,
                    type,
                    meta.messageId,
                    fail(
                        "UNSUPPORTED_VERSION",
                        `${protocol} version mismatch: peer ${version}, local ${PROTOCOL_VERSIONS[protocol]}`,
                    ),
                );
            }
            return;
        }

        if (json.stream) {
            if (
                protocol === "file" ||
                protocol === "video" ||
                protocol === "clipboard" ||
                protocol === "compute" ||
                protocol === "icon"
            ) {
                this.streams.handle(protocol as StreamProtocol, json.stream as StreamFrame, bins, meta);
            }
            return;
        }

        if (meta.messageId) {
            if (type.endsWith(".reply")) {
                this.resolvePending(meta.messageId, json.data as AppResult, bins);
                return;
            }
            void this.handleRequest(protocol, version, json as AppMessage, meta, bins);
            return;
        }

        this.dispatch({
            from: origin,
            protocol,
            type,
            data: json.data,
            bins,
        });
    }

    private dispatch(event: AppEvent): void {
        const set = this.handlers.get(`${event.protocol}:${event.type}`);
        if (!set) return;
        for (const handler of set) {
            try {
                handler(event);
            } catch (error) {
                console.warn("[app] message handler failed", error);
            }
        }
    }

    private async handleRequest(
        protocol: AppProtocolName,
        version: number,
        json: AppMessage,
        meta: AppMeta,
        bins: ArrayBuffer[],
    ): Promise<void> {
        const key = `${protocol}:${json.type}`;
        const handler = this.requestHandlers.get(key);
        let result: AppResult;
        let replyBins: ArrayBuffer[] = [];
        if (!handler) {
            result = fail("UNSUPPORTED", `no request handler: ${key}`);
        } else {
            try {
                const handled = await handler({
                    from: meta.path?.[0] ?? meta.sourceId ?? "",
                    protocol,
                    type: json.type,
                    data: json.data,
                    bins,
                });
                if (isAppResult(handled)) {
                    result = handled;
                } else {
                    result = handled.result;
                    replyBins = handled.bins ?? [];
                }
            } catch (error) {
                result = fail("HANDLER_ERROR", error instanceof Error ? error.message : String(error));
            }
        }
        if (meta.sourceId && meta.messageId) {
            await this.reply(meta.sourceId, protocol, version, json.type, meta.messageId, result, replyBins);
        }
    }

    private async reply(
        targetId: string,
        protocol: AppProtocol,
        version: number,
        type: string,
        messageId: string,
        result: AppResult,
        bins: ArrayBuffer[] = [],
    ): Promise<void> {
        const declared = version;
        await this.connect.sendTo({
            targetId: [Connect.targetId(targetId)],
            json: {
                serverName: APP_SERVER_NAME,
                protocol,
                v: declared,
                type: `${type}.reply`,
                data: result,
                _: { messageId, sourceId: this.myId },
            },
            bins,
            strict: true,
        });
    }

    private async requestWire(
        targetId: string,
        protocol: AppProtocol,
        version: number,
        type: string,
        data?: unknown,
        op?: { timeout?: number; signal?: AbortSignal },
    ): Promise<AppResult> {
        const reply = await this.requestWireBins(targetId, protocol, version, type, data, op);
        return reply.result;
    }

    private requestWireBins(
        targetId: string,
        protocol: AppProtocol,
        version: number,
        type: string,
        data?: unknown,
        op?: { timeout?: number; signal?: AbortSignal },
        bins?: ArrayBuffer[],
    ): Promise<{ result: AppResult; bins: ArrayBuffer[] }> {
        if (op?.signal?.aborted) {
            return Promise.reject(new AppProtocolError("ABORTED", "request aborted"));
        }
        const messageId = crypto.randomUUID();
        const result = Promise.withResolvers<{ result: AppResult; bins: ArrayBuffer[] }>();
        const timer = setTimeout(() => {
            this.pending.delete(messageId);
            cleanup();
            result.reject(new AppProtocolError("TIMEOUT", `request timeout: ${type}`));
        }, op?.timeout ?? DEFAULT_REQUEST_TIMEOUT);
        const onAbort = () => {
            this.pending.delete(messageId);
            clearTimeout(timer);
            cleanup();
            result.reject(new AppProtocolError("ABORTED", "request aborted"));
        };
        const cleanup = () => {
            op?.signal?.removeEventListener("abort", onAbort);
        };
        op?.signal?.addEventListener("abort", onAbort, { once: true });
        this.pending.set(messageId, {
            targetId,
            resolve: (value, responseBins) => {
                clearTimeout(timer);
                cleanup();
                result.resolve({ result: value, bins: responseBins });
            },
            reject: (error) => {
                clearTimeout(timer);
                cleanup();
                result.reject(error);
            },
            timer,
            cleanup: () => {
                op?.signal?.removeEventListener("abort", onAbort);
            },
        });

        void this.connect
            .sendTo({
                targetId: [Connect.targetId(targetId)],
                json: {
                    serverName: APP_SERVER_NAME,
                    protocol,
                    v: version,
                    type,
                    data,
                    _: { messageId, sourceId: this.myId },
                },
                bins,
                strict: true,
            })
            .catch((error: unknown) => {
                const pending = this.pending.get(messageId);
                if (!pending) return;
                this.pending.delete(messageId);
                pending.reject(error instanceof Error ? error : new Error(String(error)));
            });

        return result.promise;
    }

    private resolvePending(messageId: string, value: AppResult, bins: ArrayBuffer[] = []): void {
        const pending = this.pending.get(messageId);
        if (!pending) return;
        this.pending.delete(messageId);
        if (!isAppResult(value)) {
            pending.reject(new AppProtocolError("BAD_RESPONSE", "invalid app response"));
            return;
        }
        pending.resolve(value, bins);
    }
}
