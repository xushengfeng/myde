import { SConnect } from "myde-remote-connect";
import type { SignalingAdapter } from "myde-remote-connect/types";
import { EventEmitter } from "../event-emitter/event-emitter";
import { HeartbeatMonitor, type HeartbeatOptions } from "./heartbeat";
import { type ConnectStorage, MemoryConnectStorage } from "./storage";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

export type PairResult = {
    myPrivateKey: Uint8Array;
    myPublicKey: Uint8Array;
    remotePublicKey: Uint8Array;
    from: string;
    to: string;
    targetId: string;
};

export type PairRequestArg = {
    remoteDeviceId: string;
    reject: () => void;
    waitForPair: () => Promise<PairResult>;
};

export type PairRequestHandler = (a: PairRequestArg) => void;

export type PairConnectResult = Omit<PairRequestArg, "reject"> & {
    inputOtherPin: (pin: string) => void;
};

export type PairingSession = {
    pointId: string;
    pin: string;
    connect: (remoteId: string, op?: { remember?: boolean }) => Promise<PairConnectResult>;
    onPair: (handle: PairRequestHandler) => void;
    /** 取消本次配对并立即释放临时 Peer；已配对的连接不受影响 */
    cancel: () => void;
};

/** 一个连接在桌面侧可见的快照，类似 NetworkManager 的 connection/device 信息。 */
export type ConnectConnection = {
    targetId: string;
    from: string;
    to: string;
    remoteDeviceName: string;
    /** 是否写入持久化存储；false 为临时连接 */
    remembered: boolean;
    connected: boolean;
    createdAt?: number;
    lastConnected?: number;
};

/** 设备运行环境；两端交换后可在设置里对比。 */
export type ConnectEnvironment = {
    platform: string;
    userAgent: string;
    language: string;
    online: boolean;
    hardwareConcurrency?: number;
    /** Network Information API 的网络类型/有效类型；浏览器不支持时为空 */
    connectionType?: string;
    effectiveType?: string;
    downlink?: number;
    rtt?: number;
    /** 桌面注入的设备名和版本；不传时只展示浏览器/平台 */
    deviceName?: string;
    appVersion?: string;
};

export type ConnectIceCandidate = {
    candidateType?: string;
    protocol?: string;
    address?: string;
    port?: number;
    networkType?: string;
};

/** WebRTC 连接统计，来自本地 PeerConnection.getStats()。 */
export type ConnectTransportStats = {
    mode: "p2p" | "relay" | "unknown";
    rtt?: number;
    availableOutgoingBitrate?: number;
    localCandidate?: ConnectIceCandidate;
    remoteCandidate?: ConnectIceCandidate;
    transport?: {
        bytesSent?: number;
        bytesReceived?: number;
        packetsSent?: number;
        packetsReceived?: number;
        dtlsState?: string;
        iceState?: string;
    };
    dataChannel?: {
        state?: string;
        bytesSent?: number;
        bytesReceived?: number;
        messagesSent?: number;
        messagesReceived?: number;
    };
    updatedAt: number;
};

export type ConnectLatencyResult = {
    samples: number[];
    min: number;
    avg: number;
    max: number;
    jitter: number;
    at: number;
};

/** 通过加密通道实际收发字节测得的上行/下行带宽。 */
export type ConnectSpeedResult = {
    uploadBytes: number;
    uploadMs: number;
    /** 本机发送到远端的 Mbps */
    upload: number;
    downloadBytes: number;
    downloadMs: number;
    /** 远端发送到本机的 Mbps */
    download: number;
    at: number;
};

export type ConnectDetails = {
    targetId: string;
    latency?: ConnectLatencyResult;
    local: {
        environment: ConnectEnvironment;
        transport?: ConnectTransportStats;
    };
    remote?: {
        environment?: ConnectEnvironment;
        transport?: ConnectTransportStats;
        error?: string;
    };
    checkedAt: number;
};

type DiagnosticsAdapter = SignalingAdapter & {
    getPeerjsStats?: () => Promise<ConnectTransportStats | null>;
};

type PendingDiagnostic = {
    targetId: PointDeviceId;
    resolve: (value: any) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
};

type SpeedTransfer = {
    bytes: number;
    duration: number;
};

type PendingSpeed = {
    targetId: PointDeviceId;
    resolve: (value: SpeedTransfer) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
    /** 下行测速已接收的字节和起始时间 */
    bytes: number;
    startedAt?: number;
};

type IncomingSpeedUpload = {
    targetId: PointDeviceId;
    bytes: number;
    startedAt?: number;
    updatedAt?: number;
};

export type ConnectEvents = {
    "connection-added": [connection: ConnectConnection];
    "connection-removed": [targetId: string];
    "connection-changed": [connection: ConnectConnection];
    connected: [targetId: string];
    disconnected: [targetId: string];
    "id-changed": [id: string];
    error: [error: Error];
};

type PointId = string & { __label: "PointId" };
/** 可达的id */
type TargetId = string & { __label: "TargetId" };
/** 直连的id */
type PointDeviceId = TargetId & { isPoint: true };

export const AnyTarget = "anytarget";
export type AnyTargetType = typeof AnyTarget;
type MetaType = {
    targetId: TargetId[] | AnyTargetType;
    path: TargetId[];
    pathHint?: { target: TargetId; path: TargetId[] };
    sourceId?: TargetId;
    messageId?: string;
};

type Cert = {
    myPrivateKey: Uint8Array;
    myPublicKey: Uint8Array;
    remotePublicKey: Uint8Array;
    createdAt: number;
    lastConnected?: number;
};

type ConnectionConfig = {
    from: PointId;
    to: PointId;
    remoteDeviceName: string;
    credentialId: string;
    remembered: boolean;
};

type PersistedConnectState = {
    version: 1;
    id: string;
    links: {
        targetId: string;
        from: string;
        to: string;
        remoteDeviceName: string;
        credentialId: string;
        remembered: boolean;
    }[];
    credentials: {
        id: string;
        myPrivateKey: string;
        myPublicKey: string;
        remotePublicKey: string;
        createdAt: number;
        lastConnected?: number;
    }[];
};

const STORAGE_VERSION = 1;
const STORAGE_KEY = "myde-connect";
const DEVICE_ID_LENGTH = 8;
const DEVICE_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function generateDeviceId(): string {
    const limit = 256 - (256 % DEVICE_ID_ALPHABET.length);
    const bytes = new Uint8Array(DEVICE_ID_LENGTH);
    let id = "";
    while (id.length < DEVICE_ID_LENGTH) {
        crypto.getRandomValues(bytes);
        for (const byte of bytes) {
            if (byte >= limit) continue;
            id += DEVICE_ID_ALPHABET[byte % DEVICE_ID_ALPHABET.length];
            if (id.length === DEVICE_ID_LENGTH) break;
        }
    }
    return id;
}

function encodeBase64(data: Uint8Array): string {
    let text = "";
    for (const byte of data) text += String.fromCharCode(byte);
    return btoa(text);
}

function decodeBase64(value: string): Uint8Array {
    const text = atob(value);
    const data = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
    return data;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(message)), ms);
        promise.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

export type ConnectRetryOptions = {
    /** 首次重试延迟，之后按指数增长；默认 1000ms */
    baseDelayMs?: number;
    /** 单次重试最大延迟；默认 30000ms */
    maxDelayMs?: number;
};

export class Connect extends EventEmitter<ConnectEvents> {
    private adapter: () => SignalingAdapter;
    private storage: ConnectStorage;

    private connectionConfig = new Map<PointDeviceId, ConnectionConfig>();
    private connection: Map<
        PointDeviceId,
        {
            connect: SConnect;
            ready: boolean;
        }
    > = new Map();
    private cert: Map<string, Cert> = new Map();

    private globalMapHint = new ConnectMap();

    private myId: PointDeviceId = "" as PointDeviceId;
    private initialized = false;
    private runtimeActive = false;
    /** 同一目标被动端的创建/注册进行中任务；单飞，避免同一个 Peer ID 并发注册 */
    private registering = new Map<PointDeviceId, Promise<SConnect>>();
    private registerTimers = new Map<PointDeviceId, ReturnType<typeof setTimeout>>();
    private registerAttempts = new Map<PointDeviceId, number>();
    /** 需要自动维持连接的目标；注册失败、拨号失败或断开后按退避重试 */
    private autoTargets = new Set<PointDeviceId>();
    private dialTimers = new Map<PointDeviceId, ReturnType<typeof setTimeout>>();
    private dialAttempts = new Map<PointDeviceId, number>();
    private dialing = new Set<PointDeviceId>();
    /** 每次 teardownRuntime 自增；异步注册返回后用它判断是否已经过期 */
    private runtimeGeneration = 0;
    private retryOptions: Required<ConnectRetryOptions>;
    private initializedConnect = new WeakSet<SConnect>();
    private activePairings = new Set<SConnect>();
    /** SConnect 对应的底层适配器；诊断时用来读取 PeerConnection 统计 */
    private adapterByConnect = new WeakMap<SConnect, SignalingAdapter>();
    private pendingDiagnostics = new Map<string, PendingDiagnostic>();
    private pendingSpeedUploads = new Map<string, PendingSpeed>();
    private pendingSpeedDownloads = new Map<string, PendingSpeed>();
    private incomingSpeedUploads = new Map<string, IncomingSpeedUpload>();
    /** 每条已建立连接的心跳；超时后主动关闭底层连接 */
    private heartbeats = new Map<SConnect, HeartbeatMonitor>();
    private heartbeatOptions: HeartbeatOptions;
    private environmentProvider?: () => Partial<ConnectEnvironment>;
    /** 整体互联开关；关闭时销毁全部 Peer/信令，配置和凭据保留 */
    private enabled = true;

    constructor(op: {
        id?: string;
        adapter: () => SignalingAdapter;
        storage?: ConnectStorage;
        /** 桌面注入设备名/版本等额外环境信息 */
        environment?: () => Partial<ConnectEnvironment>;
        /** 心跳参数；默认空闲 2 秒发心跳、8 秒无任何数据判定断开 */
        heartbeat?: HeartbeatOptions;
        /** 注册/自动连接失败的退避参数 */
        retry?: ConnectRetryOptions;
    }) {
        super();
        this.adapter = op.adapter;
        this.storage = op.storage ?? new MemoryConnectStorage();
        this.environmentProvider = op.environment;
        this.heartbeatOptions = op.heartbeat ?? {};
        this.retryOptions = {
            baseDelayMs: op.retry?.baseDelayMs ?? 1000,
            maxDelayMs: op.retry?.maxDelayMs ?? 30000,
        };
        this.loadState(op.id);
    }

    private generateUniqueDeviceId(): PointDeviceId {
        const used = new Set<string>();
        if (this.myId) used.add(this.myId);
        for (const [targetId, config] of this.connectionConfig) {
            used.add(targetId);
            used.add(config.from);
            used.add(config.to);
        }
        for (const peer of this.globalMapHint.getNeighbors(this.myId)) used.add(peer);
        let id = generateDeviceId();
        while (used.has(id)) id = generateDeviceId();
        return id as PointDeviceId;
    }

    static pointDeviceId(id: string): PointDeviceId {
        return id as PointDeviceId;
    }
    static pointId(id: string): PointId {
        return id as PointId;
    }
    static targetId(id: string): TargetId {
        return id as TargetId;
    }

    /** 读取本机设备 id。没有时在构造阶段已经生成并保存。 */
    getId(): string {
        return this.myId;
    }

    isEnabled(): boolean {
        return this.enabled;
    }

    /** 整体互联开关：关闭时销毁全部 Peer/信令，等同关闭网络运行时；配置和凭据保留。 */
    async setEnabled(enabled: boolean): Promise<void> {
        if (this.enabled === enabled) return;
        this.enabled = enabled;
        if (!enabled) {
            this.teardownRuntime();
            return;
        }
        await this.startRuntime();
    }

    /**
     * 按已保存配置创建被动连接并注册 Peer；可重复调用，用于重新开启互联。
     * 等第一轮注册结束后返回：之后即使某条链路注册失败，也会在后台继续退避重试，
     * 互联开启期间始终尝试保持每条链路可被对方连入。
     */
    private async startRuntime(): Promise<void> {
        if (!this.initialized || !this.enabled || this.runtimeActive) return;
        this.runtimeActive = true;
        const generation = this.runtimeGeneration;
        await Promise.all(
            [...this.connectionConfig.keys()].map((targetId) =>
                this.ensureRegistered(targetId).catch((error) => {
                    // 单个连接的 ID 被占用不应阻止其它已保存连接初始化；退避重试在后台继续
                    if (generation !== this.runtimeGeneration || !this.enabled) return;
                    this.emit("error", error instanceof Error ? error : new Error(String(error)));
                }),
            ),
        );
    }

    /**
     * 创建/注册这条连接的被动端。同一个 targetId 单飞，避免并发注册同一个 Peer ID；
     * 失败时销毁这次创建的通道（库内部不会再无限重试），并在运行时已开启时安排退避重试。
     */
    private ensureRegistered(targetId: PointDeviceId): Promise<SConnect> {
        const existing = this.connection.get(targetId);
        if (existing) return Promise.resolve(existing.connect);
        const inflight = this.registering.get(targetId);
        if (inflight) return inflight;
        const generation = this.runtimeGeneration;
        const promise = this.registerOnce(targetId, generation);
        this.registering.set(targetId, promise);
        const settle = () => {
            if (this.registering.get(targetId) === promise) this.registering.delete(targetId);
        };
        void promise.then(settle, () => {
            settle();
            if (generation === this.runtimeGeneration && this.enabled) this.scheduleRegisterRetry(targetId);
        });
        return promise;
    }

    private async registerOnce(targetId: PointDeviceId, generation: number): Promise<SConnect> {
        const config = this.connectionConfig.get(targetId);
        if (!config) throw new Error(`No connection config for targetId: ${targetId}`);
        const { connect, trusted } = await this.createConnect(config.from, config.to);
        // 注册期间可能已经关闭互联、移除设备或重建运行时；过期的通道直接销毁，不能留在后台
        if (generation !== this.runtimeGeneration || !this.enabled || !this.connectionConfig.has(targetId)) {
            connect.destroy();
            throw new Error("连接注册已取消");
        }
        this.clearRegisterRetry(targetId);
        this.registerAttempts.delete(targetId);
        this.connection.set(targetId, {
            connect,
            ready: false,
        });
        this.connectInit(connect, trusted);
        return connect;
    }

    private retryDelay(attempt: number): number {
        const { baseDelayMs, maxDelayMs } = this.retryOptions;
        return Math.min(baseDelayMs * 2 ** Math.min(attempt, 10), maxDelayMs);
    }

    private clearRegisterRetry(targetId: PointDeviceId): void {
        const timer = this.registerTimers.get(targetId);
        if (timer) clearTimeout(timer);
        this.registerTimers.delete(targetId);
    }

    private scheduleRegisterRetry(targetId: PointDeviceId): void {
        if (!this.runtimeActive || !this.enabled || !this.connectionConfig.has(targetId)) return;
        // 自动连接目标由拨号循环负责重新注册，避免两套退避同时跑
        if (this.autoTargets.has(targetId)) return;
        if (this.connection.has(targetId) || this.registerTimers.has(targetId)) return;
        const attempt = this.registerAttempts.get(targetId) ?? 0;
        this.registerAttempts.set(targetId, attempt + 1);
        const timer = setTimeout(() => {
            this.registerTimers.delete(targetId);
            if (!this.enabled || !this.connectionConfig.has(targetId) || this.connection.has(targetId)) return;
            void this.ensureRegistered(targetId).catch(() => {});
        }, this.retryDelay(attempt));
        timer.unref?.();
        this.registerTimers.set(targetId, timer);
    }

    private clearDialRetry(targetId: PointDeviceId): void {
        const timer = this.dialTimers.get(targetId);
        if (timer) clearTimeout(timer);
        this.dialTimers.delete(targetId);
    }

    private scheduleDialRetry(targetId: PointDeviceId): void {
        if (!this.runtimeActive || !this.enabled || !this.autoTargets.has(targetId)) return;
        if (this.connection.get(targetId)?.ready || this.dialTimers.has(targetId)) return;
        const attempt = this.dialAttempts.get(targetId) ?? 0;
        this.dialAttempts.set(targetId, attempt + 1);
        const timer = setTimeout(() => {
            this.dialTimers.delete(targetId);
            void this.runAutoConnect(targetId);
        }, this.retryDelay(attempt));
        timer.unref?.();
        this.dialTimers.set(targetId, timer);
    }

    /**
     * 自动维持与目标的连接。启动自动连接、注册/拨号失败和断开后都会走到这里；
     * 成功后停止，手动 disconnect/removeConnection 或关闭互联时取消。
     */
    setAutoConnect(targetId: string, enabled: boolean): void {
        const id = targetId as PointDeviceId;
        if (enabled) {
            if (!this.enabled) throw new Error("Interconnect is disabled");
            if (!this.connectionConfig.has(id)) throw new Error(`No connection config for targetId: ${targetId}`);
            this.autoTargets.add(id);
            // 自动连接循环会负责重新注册，接管之前排队的被动注册重试
            this.clearRegisterRetry(id);
            this.registerAttempts.delete(id);
            this.clearDialRetry(id);
            this.dialAttempts.delete(id);
            void this.runAutoConnect(id);
            return;
        }
        this.autoTargets.delete(id);
        this.clearDialRetry(id);
        this.dialAttempts.delete(id);
    }

    private async runAutoConnect(targetId: PointDeviceId): Promise<void> {
        if (!this.enabled || !this.autoTargets.has(targetId) || this.dialing.has(targetId)) return;
        if (this.connection.get(targetId)?.ready) {
            this.clearDialRetry(targetId);
            this.dialAttempts.delete(targetId);
            return;
        }
        const generation = this.runtimeGeneration;
        this.dialing.add(targetId);
        try {
            await this.connect({ targetId });
            if (generation === this.runtimeGeneration) this.dialAttempts.delete(targetId);
        } catch (error) {
            if (generation !== this.runtimeGeneration || !this.enabled || !this.autoTargets.has(targetId)) return;
            this.emit("error", error instanceof Error ? error : new Error(String(error)));
            this.scheduleDialRetry(targetId);
        } finally {
            this.dialing.delete(targetId);
        }
    }

    /** 销毁所有运行时 Peer、信令、配对会话和连接图；不删除配置与凭据 */
    private teardownRuntime(): void {
        this.runtimeActive = false;
        this.runtimeGeneration += 1;
        for (const timer of this.registerTimers.values()) clearTimeout(timer);
        this.registerTimers.clear();
        this.registerAttempts.clear();
        this.registering.clear();
        for (const timer of this.dialTimers.values()) clearTimeout(timer);
        this.dialTimers.clear();
        this.dialAttempts.clear();
        this.dialing.clear();
        this.autoTargets.clear();
        this.rejectAllDiagnostics("互联已关闭");
        for (const [targetId, connection] of this.connection) {
            const wasReady = connection.ready;
            this.stopHeartbeat(connection.connect);
            connection.connect.destroy();
            if (wasReady) this.emit("disconnected", targetId);
        }
        this.connection.clear();
        for (const connect of this.activePairings) connect.destroy();
        this.activePairings.clear();
        this.initializedConnect = new WeakSet<SConnect>();
        this.globalMapHint = new ConnectMap();
    }

    /**
     * 释放单个连接的 PeerJS/信令运行时，但保留连接配置和凭据。
     * 下一次 `connect(targetId)` 会用同一个端点 ID 重新注册。
     */
    release(targetId: string): void {
        const id = targetId as PointDeviceId;
        this.autoTargets.delete(id);
        this.clearDialRetry(id);
        this.dialAttempts.delete(id);
        this.clearRegisterRetry(id);
        this.registerAttempts.delete(id);
        const entry = this.connection.get(id);
        if (!entry) return;
        this.rejectDiagnostics(id, "连接已释放");
        const wasReady = entry.ready;
        this.stopHeartbeat(entry.connect);
        entry.connect.destroy();
        this.connection.delete(id);
        void this.sendTo({
            targetId: AnyTarget,
            json: { serverName: "connect.disconnect", baseId: this.myId, connectId: id },
        }).catch(() => {});
        this.globalMapHint.destroyPair(this.myId, id);
        if (wasReady) this.emit("disconnected", id);
        const connection = this.getConnection(id);
        if (connection) this.emit("connection-changed", connection);
        this.saveState();
    }

    /**
     * 刷新本机设备 id。已连接的节点需要重新连接后才能看到新 id，
     * 因此有活动连接时拒绝刷新。
     */
    refreshId(): string {
        if (this.avalableConnections().length > 0) {
            throw new Error("Cannot refresh id while connected");
        }
        for (const peer of this.globalMapHint.getNeighbors(this.myId)) {
            this.globalMapHint.destroyPair(this.myId, peer);
        }
        this.myId = this.generateUniqueDeviceId();
        this.saveState();
        this.emit("id-changed", this.myId);
        return this.myId;
    }

    private loadState(overrideId?: string) {
        const raw = this.storage.getItem(STORAGE_KEY);
        let state: PersistedConnectState | undefined;
        if (raw) {
            try {
                state = JSON.parse(raw) as PersistedConnectState;
            } catch (error) {
                console.warn("connect: failed to parse stored state", error);
            }
        }
        if (state && state.version !== STORAGE_VERSION) {
            console.warn(`connect: unsupported storage version ${state.version}`);
            state = undefined;
        }

        if (state) {
            for (const link of state.links ?? []) {
                this.connectionConfig.set(link.targetId as PointDeviceId, {
                    from: link.from as PointId,
                    to: link.to as PointId,
                    remoteDeviceName: link.remoteDeviceName,
                    credentialId: link.credentialId,
                    remembered: link.remembered !== false,
                });
            }
            for (const credential of state.credentials ?? []) {
                this.cert.set(credential.id, {
                    myPrivateKey: decodeBase64(credential.myPrivateKey),
                    myPublicKey: decodeBase64(credential.myPublicKey),
                    remotePublicKey: decodeBase64(credential.remotePublicKey),
                    createdAt: credential.createdAt,
                    lastConnected: credential.lastConnected,
                });
            }
        }

        const id = overrideId ?? state?.id;
        this.myId = id ? (id as PointDeviceId) : this.generateUniqueDeviceId();
        if (!state || state.id !== this.myId) this.saveState();
    }

    private saveState() {
        const links: PersistedConnectState["links"] = [];
        const credentialIds = new Set<string>();
        for (const [targetId, config] of this.connectionConfig) {
            if (!config.remembered) continue;
            links.push({
                targetId,
                from: config.from,
                to: config.to,
                remoteDeviceName: config.remoteDeviceName,
                credentialId: config.credentialId,
                remembered: true,
            });
            if (config.credentialId) credentialIds.add(config.credentialId);
        }

        const credentials: PersistedConnectState["credentials"] = [];
        for (const id of credentialIds) {
            const credential = this.cert.get(id);
            if (!credential) continue;
            credentials.push({
                id,
                myPrivateKey: encodeBase64(credential.myPrivateKey),
                myPublicKey: encodeBase64(credential.myPublicKey),
                remotePublicKey: encodeBase64(credential.remotePublicKey),
                createdAt: credential.createdAt,
                lastConnected: credential.lastConnected,
            });
        }

        this.storage.setItem(
            STORAGE_KEY,
            JSON.stringify({
                version: STORAGE_VERSION,
                id: this.myId,
                links,
                credentials,
            } satisfies PersistedConnectState),
        );
    }

    setConnectionConfig(op: {
        targetId: PointDeviceId;
        from: PointId;
        to: PointId;
        remoteDeviceName: string;
        cert: string;
        remember?: boolean;
    }) {
        this.upsertConnectionConfig(op.targetId, {
            from: op.from,
            to: op.to,
            remoteDeviceName: op.remoteDeviceName,
            credentialId: op.cert,
            remembered: op.remember ?? true,
        });
    }

    private upsertConnectionConfig(targetId: PointDeviceId, config: ConnectionConfig) {
        const old = this.connectionConfig.get(targetId);
        const existed = old !== undefined;
        this.connectionConfig.set(targetId, config);
        if (
            old?.credentialId &&
            old.credentialId !== config.credentialId &&
            !this.isCredentialInUse(old.credentialId)
        ) {
            this.cert.delete(old.credentialId);
        }
        this.saveState();
        const connection = this.getConnection(targetId);
        if (!connection) return;
        if (existed) this.emit("connection-changed", connection);
        else this.emit("connection-added", connection);
    }

    getConnection(targetId: string): ConnectConnection | undefined {
        const id = targetId as PointDeviceId;
        const config = this.connectionConfig.get(id);
        if (!config) return undefined;
        const credential = config.credentialId ? this.cert.get(config.credentialId) : undefined;
        return {
            targetId: id,
            from: config.from,
            to: config.to,
            remoteDeviceName: config.remoteDeviceName,
            remembered: config.remembered,
            connected: this.connection.get(id)?.ready === true,
            createdAt: credential?.createdAt,
            lastConnected: credential?.lastConnected,
        };
    }

    /** 所有已知连接，包括临时连接。 */
    getConnections(): ConnectConnection[] {
        const result: ConnectConnection[] = [];
        for (const targetId of this.connectionConfig.keys()) {
            const connection = this.getConnection(targetId);
            if (connection) result.push(connection);
        }
        return result;
    }

    /** 已记住的连接，对应 NetworkManager 的 saved connections。 */
    getSavedConnections(): ConnectConnection[] {
        return this.getConnections().filter((connection) => connection.remembered);
    }

    /** 当前已建立的连接。 */
    getActiveConnections(): ConnectConnection[] {
        return this.getConnections().filter((connection) => connection.connected);
    }

    isConnected(targetId: string): boolean {
        return this.connection.get(targetId as PointDeviceId)?.ready === true;
    }

    /** 本机 WebRTC 连接统计；未连接或适配器不提供统计时返回 undefined。 */
    async getTransportStats(targetId: string): Promise<ConnectTransportStats | undefined> {
        const id = targetId as PointDeviceId;
        const entry = this.connection.get(id);
        if (!entry?.ready) return undefined;
        const adapter = this.adapterByConnect.get(entry.connect) as DiagnosticsAdapter | undefined;
        if (!adapter?.getPeerjsStats) return undefined;
        try {
            return (await adapter.getPeerjsStats()) ?? undefined;
        } catch {
            return undefined;
        }
    }

    /**
     * 通过已建立的加密连接测试应用层往返延迟。
     * 默认连续 5 次，返回每次采样和最小/平均/最大/抖动。
     */
    async testLatency(targetId: string, op?: { samples?: number; timeout?: number }): Promise<ConnectLatencyResult> {
        const count = Math.max(1, Math.min(20, Math.floor(op?.samples ?? 5)));
        const timeout = op?.timeout ?? 3000;
        const samples: number[] = [];
        for (let i = 0; i < count; i++) {
            const started = performance.now();
            await this.requestDiagnostics(targetId, "connect.diagPing", timeout);
            samples.push(performance.now() - started);
        }
        const min = Math.min(...samples);
        const max = Math.max(...samples);
        const avg = samples.reduce((sum, value) => sum + value, 0) / samples.length;
        let jitter = 0;
        if (samples.length > 1) {
            let total = 0;
            for (let i = 1; i < samples.length; i++) total += Math.abs(samples[i] - samples[i - 1]);
            jitter = total / (samples.length - 1);
        }
        return { samples, min, avg, max, jitter, at: Date.now() };
    }

    /**
     * 通过已建立的加密连接实际收发字节，测量上行和下行带宽。
     * 默认每个方向 2 MiB、按 256 KiB 分块；返回字节数、耗时和 Mbps。
     */
    async testSpeed(
        targetId: string,
        op?: { bytes?: number; chunkSize?: number; timeout?: number },
    ): Promise<ConnectSpeedResult> {
        const totalBytes = clampSpeedBytes(op?.bytes ?? 2 * 1024 * 1024);
        const chunkSize = clampSpeedChunk(op?.chunkSize ?? 256 * 1024);
        const timeout = op?.timeout ?? 15000;
        const upload = await this.runSpeedUpload(targetId, totalBytes, chunkSize, timeout);
        const download = await this.runSpeedDownload(targetId, totalBytes, chunkSize, timeout);
        return {
            uploadBytes: upload.bytes,
            uploadMs: upload.duration,
            upload: speedMbps(upload.bytes, upload.duration),
            downloadBytes: download.bytes,
            downloadMs: download.duration,
            download: speedMbps(download.bytes, download.duration),
            at: Date.now(),
        };
    }

    private async runSpeedUpload(
        targetId: string,
        totalBytes: number,
        chunkSize: number,
        timeout: number,
    ): Promise<SpeedTransfer> {
        const id = targetId as PointDeviceId;
        const entry = this.connection.get(id);
        if (!entry?.ready) throw new Error("连接未就绪");
        const requestId = crypto.randomUUID();
        const result = new Promise<SpeedTransfer>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingSpeedUploads.delete(requestId);
                reject(new Error("连接测速超时"));
            }, timeout);
            this.pendingSpeedUploads.set(requestId, {
                targetId: id,
                resolve,
                reject,
                timer,
                bytes: 0,
            });
        });

        try {
            await entry.connect.sendBinary(
                this.build({ serverName: "connect.diagUploadStart", requestId, bytes: totalBytes }, []),
            );
            const chunk = createSpeedPayload(chunkSize);
            let sent = 0;
            while (sent < totalBytes) {
                const length = Math.min(chunkSize, totalBytes - sent);
                const bin = length === chunkSize ? chunk : chunk.slice(0, length);
                await entry.connect.sendBinary(this.build({ serverName: "connect.diagUploadChunk", requestId }, [bin]));
                sent += length;
            }
            await entry.connect.sendBinary(this.build({ serverName: "connect.diagUploadEnd", requestId }, []));
        } catch (error) {
            const pending = this.pendingSpeedUploads.get(requestId);
            if (pending) {
                clearTimeout(pending.timer);
                this.pendingSpeedUploads.delete(requestId);
            }
            throw error instanceof Error ? error : new Error(String(error));
        }
        return result;
    }

    private async runSpeedDownload(
        targetId: string,
        totalBytes: number,
        chunkSize: number,
        timeout: number,
    ): Promise<SpeedTransfer> {
        const id = targetId as PointDeviceId;
        const entry = this.connection.get(id);
        if (!entry?.ready) throw new Error("连接未就绪");
        const requestId = crypto.randomUUID();
        const result = new Promise<SpeedTransfer>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingSpeedDownloads.delete(requestId);
                reject(new Error("连接测速超时"));
            }, timeout);
            this.pendingSpeedDownloads.set(requestId, {
                targetId: id,
                resolve,
                reject,
                timer,
                bytes: 0,
            });
        });

        try {
            await entry.connect.sendBinary(
                this.build(
                    {
                        serverName: "connect.diagDownloadRequest",
                        requestId,
                        bytes: totalBytes,
                        chunkSize,
                    },
                    [],
                ),
            );
        } catch (error) {
            const pending = this.pendingSpeedDownloads.get(requestId);
            if (pending) {
                clearTimeout(pending.timer);
                this.pendingSpeedDownloads.delete(requestId);
            }
            throw error instanceof Error ? error : new Error(String(error));
        }
        return result;
    }

    private async sendSpeedDownload(
        connect: SConnect,
        requestId: string,
        totalBytes: number,
        chunkSize: number,
    ): Promise<void> {
        const chunk = createSpeedPayload(chunkSize);
        let sent = 0;
        while (sent < totalBytes) {
            const length = Math.min(chunkSize, totalBytes - sent);
            const bin = length === chunkSize ? chunk : chunk.slice(0, length);
            await connect.sendBinary(this.build({ serverName: "connect.diagDownloadChunk", requestId }, [bin]));
            sent += length;
        }
        await connect.sendBinary(
            this.build({ serverName: "connect.diagDownloadEnd", requestId, bytes: totalBytes }, []),
        );
    }

    /** 读取两端环境、P2P/TURN 候选和 RTT；远端不支持时仍返回本地信息。 */
    async getConnectionDetails(targetId: string): Promise<ConnectDetails> {
        const localEnvironment = this.environment();
        const localTransport = await this.getTransportStats(targetId);
        const [latency, remote] = await Promise.allSettled([
            this.testLatency(targetId, { samples: 5 }),
            this.requestDiagnostics(targetId, "connect.diagDetails", 5000),
        ]);
        let remoteDetails: ConnectDetails["remote"];
        if (remote.status === "fulfilled") {
            const data = remote.value as {
                environment?: ConnectEnvironment;
                transport?: ConnectTransportStats;
            };
            remoteDetails = {
                environment: data.environment,
                transport: data.transport,
            };
        } else {
            remoteDetails = {
                error: remote.reason instanceof Error ? remote.reason.message : String(remote.reason),
            };
        }
        return {
            targetId,
            latency: latency.status === "fulfilled" ? latency.value : undefined,
            local: { environment: localEnvironment, transport: localTransport },
            remote: remoteDetails,
            checkedAt: Date.now(),
        };
    }

    /** 临时连接可以随时提升为记忆连接，反之亦然。 */
    setRemember(targetId: string, remembered: boolean) {
        const id = targetId as PointDeviceId;
        const config = this.connectionConfig.get(id);
        if (!config) throw new Error(`No connection config for targetId: ${targetId}`);
        config.remembered = remembered;
        this.saveState();
        const connection = this.getConnection(id);
        if (connection) this.emit("connection-changed", connection);
    }

    getState() {
        return {
            id: this.myId,
            connections: this.getConnections(),
            savedConnections: this.getSavedConnections(),
            activeConnections: this.getActiveConnections(),
            globalMap: this.getGlobalMap(),
        };
    }

    async init() {
        if (this.initialized) {
            await this.startRuntime();
            return;
        }
        this.initialized = true;

        this.addHandler(({ json }) => {
            if (json.serverName === "connect.connect") {
                const baseId = json.baseId;
                const connectId = json.connectId;
                this.globalMapHint.createPair(baseId, connectId);
            }
            if (json.serverName === "connect.globalMap") {
                const pairs: [string, string][] = json.pairs;
                for (const [a, b] of pairs) {
                    this.globalMapHint.createPair(a, b);
                }
            }
            if (json.serverName === "connect.disconnect") {
                const baseId = json.baseId;
                const connectId = json.connectId;
                this.globalMapHint.destroyPair(baseId, connectId);
            }
        });
        this.addCallBackHandler(async ({ json }) => {
            if (json.serverName === "connect.new") {
                const connectId = crypto.randomUUID();
                const remember = json.remember !== false;
                const { connect, trusted } = await this.createConnect(
                    Connect.pointId(connectId),
                    Connect.pointId(json.pointId),
                );
                const pin = connect.updatePIN();
                connect.on("pairRequest", (rq) => {
                    rq.waitForPairing()
                        .then((pair) => {
                            const certId = crypto.randomUUID();
                            this.cert.set(certId, {
                                myPrivateKey: pair.myPrivateKey,
                                myPublicKey: pair.myPublicKey,
                                remotePublicKey: pair.remotePublicKey,
                                createdAt: pair.createdAt ?? Date.now(),
                                lastConnected: Date.now(),
                            });
                            this.upsertConnectionConfig(json.sourceId as PointDeviceId, {
                                from: Connect.pointId(connectId),
                                to: Connect.pointId(json.pointId),
                                remoteDeviceName: "unknown",
                                credentialId: certId,
                                remembered: remember,
                            });
                            this.afterConnect({ targetId: json.sourceId, connect });
                        })
                        .catch((error) => {
                            this.emit("error", error instanceof Error ? error : new Error(String(error)));
                        });
                });
                this.connectInit(connect, trusted);
                return { json: { connectId, pin }, bins: [] };
            }
            return undefined;
        });

        await this.startRuntime();
    }

    private async createConnect(from: PointId, to?: PointId) {
        const adapter = this.adapter();
        const connect = new SConnect(adapter);
        this.adapterByConnect.set(connect, adapter);
        try {
            await connect.init(from, to);
        } catch (error) {
            // 适配器在 init 失败后会自己在后台无限重试注册同一个 Peer ID。
            // 不销毁的话，这个已经没人持有的通道会一直抢占 ID，之后同 ID 的连接永远注册不上。
            connect.destroy();
            throw error;
        }
        return { connect, trusted: adapter.trustIdentity };
    }

    private connectInit(connect: SConnect, trusted: boolean) {
        connect.on("connectRequest", (rq) => {
            if (!this.enabled) {
                rq.reject();
                return;
            }
            const entry = Array.from(this.connectionConfig).find(([_, config]) => config.to === rq.remoteDeviceId);
            if (!entry) {
                rq.reject();
                return;
            }
            const [targetId, config] = entry;

            const markReady = (credential?: Cert) => {
                const current = this.connectionConfig.get(targetId);
                if (!current) return;
                if (credential && current.credentialId) {
                    this.updateCredential(current.credentialId, credential);
                }
                this.afterConnect({ targetId, connect });
            };

            if (config.credentialId) {
                const credential = this.cert.get(config.credentialId);
                if (!credential) {
                    rq.reject();
                    return;
                }
                rq.acceptWithCre({
                    myPrivateKey: credential.myPrivateKey,
                    myPublicKey: credential.myPublicKey,
                    remotePublicKey: credential.remotePublicKey,
                    createdAt: credential.createdAt,
                })
                    .then((result) => {
                        if (result.success) {
                            markReady({
                                myPrivateKey: result.credential.myPrivateKey,
                                myPublicKey: result.credential.myPublicKey,
                                remotePublicKey: result.credential.remotePublicKey,
                                createdAt: result.credential.createdAt,
                                lastConnected: result.credential.lastConnected,
                            });
                        }
                    })
                    .catch((error) => {
                        this.emit("error", error instanceof Error ? error : new Error(String(error)));
                    });
            } else if (trusted) {
                rq.accept();
                markReady();
            } else {
                rq.reject();
            }
        });
        connect.on("error", (error) => {
            this.emit("error", error);
        });
    }

    private updateCredential(
        credentialId: string,
        credential: {
            myPrivateKey: Uint8Array;
            myPublicKey: Uint8Array;
            remotePublicKey: Uint8Array;
            createdAt?: number;
            lastConnected?: number;
        },
    ) {
        const old = this.cert.get(credentialId);
        this.cert.set(credentialId, {
            myPrivateKey: credential.myPrivateKey,
            myPublicKey: credential.myPublicKey,
            remotePublicKey: credential.remotePublicKey,
            createdAt: credential.createdAt ?? old?.createdAt ?? Date.now(),
            lastConnected: credential.lastConnected ?? Date.now(),
        });
        this.saveState();
    }

    /** 用于不信任的渠道，如网络连接，需要PIN码配对 */
    async startPairing(op?: { remember?: boolean }): Promise<PairingSession> {
        if (!this.enabled) throw new Error("Interconnect is disabled");
        const defaultRemember = op?.remember ?? true;
        const connectId = crypto.randomUUID();
        const adapter = this.adapter();
        const connect = new SConnect(adapter);
        this.adapterByConnect.set(connect, adapter);
        this.activePairings.add(connect);
        const trusted = adapter.trustIdentity;

        // 先返回 pointId/PIN，信令连接在后台完成，避免 PeerJS 网络慢时界面一直“准备中”。
        let initError: Error | undefined;
        const ready = connect.init(Connect.pointId(connectId)).catch((error) => {
            initError = error instanceof Error ? error : new Error(String(error));
            // 配对会话的端点 ID 注册失败后不会被复用，销毁它以免适配器在后台持续重试
            connect.destroy();
            this.activePairings.delete(connect);
            this.emit("error", initError);
        });

        let h: PairRequestHandler = () => {};
        connect.on("pairRequest", (rq) => {
            h({
                remoteDeviceId: rq.remoteDeviceId,
                reject: () => rq.reject(),
                waitForPair: async () => {
                    const cert = await rq.waitForPairing();
                    const targetId = (await askMeta()).targetId;
                    const result = {
                        myPrivateKey: cert.myPrivateKey,
                        myPublicKey: cert.myPublicKey,
                        remotePublicKey: cert.remotePublicKey,
                        from: connectId,
                        to: rq.remoteDeviceId,
                        targetId,
                    };
                    afterConnect(result, defaultRemember);
                    return result;
                },
            });
        });

        const session = {
            connect: async (remoteId: string, connectOp?: { remember?: boolean }): Promise<PairConnectResult> => {
                const remember = connectOp?.remember ?? defaultRemember;
                await withTimeout(ready, 15000, "信令服务器连接超时");
                if (initError) throw initError;
                const p = await connect.pairInit({ myDeviceId: connectId, remoteDeviceId: remoteId });
                return {
                    remoteDeviceId: remoteId,
                    inputOtherPin: (pin: string) => {
                        p.inputOtherPin(pin);
                    },
                    waitForPair: async () => {
                        const cert = await p.waitForPairing();
                        const targetId = (await askMeta()).targetId;
                        const result = {
                            myPrivateKey: cert.myPrivateKey,
                            myPublicKey: cert.myPublicKey,
                            remotePublicKey: cert.remotePublicKey,
                            from: connectId,
                            to: remoteId,
                            targetId,
                        };
                        afterConnect(result, remember);
                        return result;
                    },
                };
            },
            pointId: connectId,
            pin: connect.updatePIN(),
            onPair: (handle: PairRequestHandler) => {
                h = handle;
            },
            cancel: () => {
                if (!this.activePairings.delete(connect)) return;
                connect.destroy();
            },
        } satisfies PairingSession;

        const metaRq = Promise.withResolvers<{
            targetId: string;
        }>();
        connect.on("data", (data: ArrayBuffer) => {
            const { json } = this.parse(data);
            if (json.type === "askMeta") {
                connect.sendBinary(this.build({ type: "reMeta", myId: this.myId }, []));
            }
            if (json.type === "reMeta") {
                metaRq.resolve({ targetId: json.myId });
            }
        });

        const askMeta = () => {
            connect.sendBinary(this.build({ type: "askMeta" }, []));
            return metaRq.promise;
        };
        const afterConnect = (result: PairResult, remember: boolean) => {
            const certId = crypto.randomUUID();
            this.cert.set(certId, {
                myPrivateKey: result.myPrivateKey,
                myPublicKey: result.myPublicKey,
                remotePublicKey: result.remotePublicKey,
                createdAt: Date.now(),
                lastConnected: Date.now(),
            });
            this.upsertConnectionConfig(result.targetId as PointDeviceId, {
                from: Connect.pointId(result.from),
                to: Connect.pointId(result.to),
                remoteDeviceName: "unknown",
                credentialId: certId,
                remembered: remember,
            });
            this.afterConnect({ targetId: result.targetId as PointDeviceId, connect });
        };

        this.connectInit(connect, trusted);
        return session;
    }

    async connect(op: { targetId: string } | string) {
        if (!this.enabled) throw new Error("Interconnect is disabled");
        const targetId = (typeof op === "string" ? op : op.targetId) as PointDeviceId;
        const config = this.connectionConfig.get(targetId);
        if (!config) {
            throw new Error(`No connection config for targetId: ${targetId}`);
        }

        // 断开后连接实例会保留并复用；首次连接或设备被移除后建立，注册中和后台重试共用同一份任务
        const connect = await this.ensureRegistered(targetId);

        const credential = config.credentialId ? this.cert.get(config.credentialId) : undefined;
        const result = await connect.tryConnect(
            credential
                ? {
                      myPrivateKey: credential.myPrivateKey,
                      myPublicKey: credential.myPublicKey,
                      remotePublicKey: credential.remotePublicKey,
                      createdAt: credential.createdAt,
                  }
                : undefined,
        );
        if (result.success === false) {
            const reason = "reason" in result ? result.reason : undefined;
            throw new Error(`Failed to connect to targetId: ${targetId}${reason ? ` (${reason})` : ""}`);
        }

        if (config?.credentialId && result.credential.myPrivateKey.length > 0) {
            this.updateCredential(config.credentialId, result.credential);
        }
        this.afterConnect({ targetId, connect });
    }

    private afterConnect(op: { targetId: PointDeviceId; connect: SConnect }) {
        const connect = op.connect;
        const targetId = op.targetId;
        this.activePairings.delete(connect);
        if (!this.enabled) {
            connect.destroy();
            return;
        }
        const wasReady = this.connection.get(targetId)?.ready === true;
        this.connection.set(targetId, {
            connect,
            ready: true,
        });

        const config = this.connectionConfig.get(targetId);
        if (!config) {
            throw new Error(`No connection config for targetId: ${targetId}`);
        }

        if (!this.initializedConnect.has(connect)) {
            this.initializedConnect.add(connect);
            this.initDataHandler(targetId, connect, config);
        }

        if (!wasReady) {
            void this.sendTo({
                targetId: AnyTarget,
                json: { serverName: "connect.connect", baseId: this.myId, connectId: targetId },
            }).catch(() => {});
            this.globalMapHint.createPair(this.myId, targetId);
            void this.sendTo({
                targetId: [targetId],
                json: {
                    serverName: "connect.globalMap",
                    pairs: this.globalMapHint.exportPairs(),
                },
            }).catch(() => {});
        }

        this.saveState();
        this.startHeartbeat(targetId, connect);
        if (!wasReady) {
            this.emit("connected", targetId);
            const connection = this.getConnection(targetId);
            if (connection) this.emit("connection-changed", connection);
        }
    }

    /**
     * 应用层心跳：空闲时发 `connect.heartbeat`，对端回 `connect.heartbeatAck`。
     * 任何入站数据都算存活；超时后主动 `disconnect()`，复用已有的断开清理和事件。
     */
    private startHeartbeat(targetId: PointDeviceId, connect: SConnect): void {
        this.stopHeartbeat(connect);
        const monitor = new HeartbeatMonitor({
            ...this.heartbeatOptions,
            send: () => {
                void connect
                    .sendBinary(this.build({ serverName: "connect.heartbeat", requestId: crypto.randomUUID() }, []))
                    .catch(() => {
                        // 发送失败时等超时统一判定，避免和底层断开事件重复处理
                    });
            },
            onTimeout: () => {
                this.stopHeartbeat(connect);
                console.warn(`[connect] 心跳超时，主动断开 ${targetId}`);
                connect.disconnect();
            },
        });
        this.heartbeats.set(connect, monitor);
        monitor.start();
    }

    private stopHeartbeat(connect: SConnect): void {
        const monitor = this.heartbeats.get(connect);
        if (!monitor) return;
        monitor.stop();
        this.heartbeats.delete(connect);
    }

    private initDataHandler(targetId: PointDeviceId, connect: SConnect, config: ConnectionConfig) {
        connect.on("data", (data: ArrayBuffer) => {
            this.heartbeats.get(connect)?.touch();
            const { json, bins } = this.parse(data);
            if (this.handleDiagnosticsMessage(targetId, connect, json, bins)) return;
            if ("_" in json) {
                const meta = json._ as MetaType;
                const myId = this.myId;
                if (meta.targetId === AnyTarget || meta.targetId.includes(myId)) {
                    for (const handler of this.messageHandlers) {
                        handler({ fromName: config.remoteDeviceName, json, bins });
                    }
                }
                if (meta.path.includes(myId)) return;
                meta.path.push(myId);
                const nextData = this.build(json, bins);
                let nextId: PointDeviceId | null = null;
                if (meta.pathHint) {
                    const thisIndex = meta.pathHint.path.indexOf(myId);
                    if (thisIndex >= 0) {
                        nextId = meta.pathHint.path[thisIndex + 1] as PointDeviceId;
                    }
                }
                for (const id of this.avalableConnections()) {
                    if (id !== targetId && (nextId === null || id === nextId)) {
                        this.sendMessage({ targetId: id, message: nextData });
                    }
                }
            }
        });
        connect.on("disconnect", () => {
            // 保留 SConnect 和信令连接：重连复用同一个 Peer ID，避免新建 Peer 时被服务器判定 ID 已占用
            if (this.autoTargets.has(targetId)) this.scheduleDialRetry(targetId);
            this.stopHeartbeat(connect);
            this.rejectDiagnostics(targetId, "连接已断开");
            const current = this.connection.get(targetId);
            if (current?.connect === connect) current.ready = false;
            void this.sendTo({
                targetId: AnyTarget,
                json: { serverName: "connect.disconnect", baseId: this.myId, connectId: targetId },
            }).catch(() => {});
            this.globalMapHint.destroyPair(this.myId, targetId);
            this.emit("disconnected", targetId);
            const connection = this.getConnection(targetId);
            if (connection) this.emit("connection-changed", connection);
            this.saveState();
        });
    }

    private handleDiagnosticsMessage(
        targetId: PointDeviceId,
        connect: SConnect,
        json: any,
        bins: ArrayBuffer[],
    ): boolean {
        const serverName = json?.serverName;
        if (serverName === "connect.heartbeat") {
            if (typeof json.requestId === "string") {
                void connect
                    .sendBinary(this.build({ serverName: "connect.heartbeatAck", requestId: json.requestId }, []))
                    .catch(() => {});
            }
            return true;
        }
        if (serverName === "connect.heartbeatAck") return true;
        if (serverName === "connect.diagPing") {
            if (typeof json.requestId === "string") {
                void connect
                    .sendBinary(this.build({ serverName: "connect.diagPong", requestId: json.requestId }, []))
                    .catch(() => {});
            }
            return true;
        }
        if (serverName === "connect.diagDetails") {
            if (typeof json.requestId === "string") {
                const requestId = json.requestId;
                void Promise.all([Promise.resolve(this.environment()), this.getTransportStats(targetId)])
                    .then(([environment, transport]) => {
                        return connect.sendBinary(
                            this.build(
                                {
                                    serverName: "connect.diagDetailsResult",
                                    requestId,
                                    environment,
                                    transport,
                                },
                                [],
                            ),
                        );
                    })
                    .catch(() => {});
            }
            return true;
        }
        if (serverName === "connect.diagUploadStart") {
            if (typeof json.requestId === "string") {
                this.incomingSpeedUploads.set(json.requestId, { targetId, bytes: 0 });
            }
            return true;
        }
        if (serverName === "connect.diagUploadChunk") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            const state = requestId ? this.incomingSpeedUploads.get(requestId) : undefined;
            if (state) {
                const now = performance.now();
                state.startedAt ??= now;
                state.updatedAt = now;
                state.bytes += bins[0]?.byteLength ?? 0;
            }
            return true;
        }
        if (serverName === "connect.diagUploadEnd") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            const state = requestId ? this.incomingSpeedUploads.get(requestId) : undefined;
            if (requestId && state) {
                this.incomingSpeedUploads.delete(requestId);
                const duration = Math.max(1, (state.updatedAt ?? state.startedAt ?? 0) - (state.startedAt ?? 0));
                void connect
                    .sendBinary(
                        this.build(
                            {
                                serverName: "connect.diagUploadResult",
                                requestId,
                                bytes: state.bytes,
                                duration,
                            },
                            [],
                        ),
                    )
                    .catch(() => {});
            }
            return true;
        }
        if (serverName === "connect.diagUploadResult") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            const pending = requestId ? this.pendingSpeedUploads.get(requestId) : undefined;
            if (requestId && pending) {
                clearTimeout(pending.timer);
                this.pendingSpeedUploads.delete(requestId);
                pending.resolve({ bytes: json.bytes ?? 0, duration: json.duration ?? 1 });
            }
            return true;
        }
        if (serverName === "connect.diagDownloadRequest") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            if (requestId) {
                const bytes = clampSpeedBytes(json.bytes ?? 0);
                const chunkSize = clampSpeedChunk(json.chunkSize ?? 0);
                void this.sendSpeedDownload(connect, requestId, bytes, chunkSize).catch(() => {});
            }
            return true;
        }
        if (serverName === "connect.diagDownloadChunk") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            const pending = requestId ? this.pendingSpeedDownloads.get(requestId) : undefined;
            if (pending) {
                const now = performance.now();
                pending.startedAt ??= now;
                pending.bytes += bins[0]?.byteLength ?? 0;
            }
            return true;
        }
        if (serverName === "connect.diagDownloadEnd") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            const pending = requestId ? this.pendingSpeedDownloads.get(requestId) : undefined;
            if (requestId && pending) {
                clearTimeout(pending.timer);
                this.pendingSpeedDownloads.delete(requestId);
                const duration = Math.max(1, performance.now() - (pending.startedAt ?? performance.now()));
                pending.resolve({ bytes: pending.bytes, duration });
            }
            return true;
        }
        if (serverName === "connect.diagPong" || serverName === "connect.diagDetailsResult") {
            const requestId = typeof json.requestId === "string" ? json.requestId : undefined;
            if (!requestId) return true;
            const pending = this.pendingDiagnostics.get(requestId);
            if (pending) {
                clearTimeout(pending.timer);
                this.pendingDiagnostics.delete(requestId);
                pending.resolve(json);
            }
            return true;
        }
        return false;
    }

    private requestDiagnostics(targetId: string, serverName: string, timeout: number): Promise<any> {
        const id = targetId as PointDeviceId;
        const entry = this.connection.get(id);
        if (!entry?.ready) return Promise.reject(new Error("连接未就绪"));
        const requestId = crypto.randomUUID();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingDiagnostics.delete(requestId);
                reject(new Error("连接诊断超时"));
            }, timeout);
            this.pendingDiagnostics.set(requestId, { targetId: id, resolve, reject, timer });
            void entry.connect.sendBinary(this.build({ serverName, requestId }, [])).catch((error) => {
                clearTimeout(timer);
                this.pendingDiagnostics.delete(requestId);
                reject(error instanceof Error ? error : new Error(String(error)));
            });
        });
    }

    private rejectDiagnostics(targetId: PointDeviceId, reason: string): void {
        for (const [requestId, pending] of [...this.pendingDiagnostics]) {
            if (pending.targetId !== targetId) continue;
            clearTimeout(pending.timer);
            this.pendingDiagnostics.delete(requestId);
            pending.reject(new Error(reason));
        }
        for (const map of [this.pendingSpeedUploads, this.pendingSpeedDownloads]) {
            for (const [requestId, pending] of [...map]) {
                if (pending.targetId !== targetId) continue;
                clearTimeout(pending.timer);
                map.delete(requestId);
                pending.reject(new Error(reason));
            }
        }
        for (const [requestId, state] of [...this.incomingSpeedUploads]) {
            if (state.targetId === targetId) this.incomingSpeedUploads.delete(requestId);
        }
    }

    private rejectAllDiagnostics(reason: string): void {
        for (const [requestId, pending] of [...this.pendingDiagnostics]) {
            clearTimeout(pending.timer);
            this.pendingDiagnostics.delete(requestId);
            pending.reject(new Error(reason));
        }
        for (const map of [this.pendingSpeedUploads, this.pendingSpeedDownloads]) {
            for (const [requestId, pending] of [...map]) {
                clearTimeout(pending.timer);
                map.delete(requestId);
                pending.reject(new Error(reason));
            }
        }
        this.incomingSpeedUploads.clear();
    }

    private environment(): ConnectEnvironment {
        const nav = typeof navigator === "undefined" ? undefined : navigator;
        const connection = nav
            ? (
                  nav as Navigator & {
                      connection?: {
                          type?: string;
                          effectiveType?: string;
                          downlink?: number;
                          rtt?: number;
                      };
                  }
              ).connection
            : undefined;
        return {
            platform: nav?.platform ?? "unknown",
            userAgent: nav?.userAgent ?? "unknown",
            language: nav?.language ?? "unknown",
            online: nav?.onLine ?? true,
            hardwareConcurrency: nav?.hardwareConcurrency,
            connectionType: connection?.type,
            effectiveType: connection?.effectiveType,
            downlink: connection?.downlink,
            rtt: connection?.rtt,
            ...this.environmentProvider?.(),
        };
    }

    async disconnect(op: { targetId: string } | string) {
        const targetId = (typeof op === "string" ? op : op.targetId) as PointDeviceId;
        // 用户主动断开：停止自动重连，但保留注册，之后仍可被对方连入或手动重连
        this.autoTargets.delete(targetId);
        this.clearDialRetry(targetId);
        this.dialAttempts.delete(targetId);
        this.rejectDiagnostics(targetId, "连接已断开");
        const connect = this.connection.get(targetId)?.connect;
        if (!connect) return;
        connect.disconnect();
    }

    /** 删除连接配置及配对凭证；先彻底释放 Peer/信令再删除。 */
    removeConnection(targetId: string) {
        const id = targetId as PointDeviceId;
        this.release(id);

        const config = this.connectionConfig.get(id);
        if (!config) return;
        this.connectionConfig.delete(id);
        if (config.credentialId && !this.isCredentialInUse(config.credentialId)) {
            this.cert.delete(config.credentialId);
        }
        this.globalMapHint.destroyPair(this.myId, id);
        this.saveState();
        this.emit("connection-removed", id);
    }

    private isCredentialInUse(credentialId: string): boolean {
        for (const config of this.connectionConfig.values()) {
            if (config.credentialId === credentialId) return true;
        }
        return false;
    }

    private async sendMessage(op: { targetId: PointDeviceId; message: ArrayBuffer }) {
        const conn = this.connection.get(op.targetId);
        if (!conn) {
            throw new Error(`No connection for targetId: ${op.targetId}`);
        }
        if (!conn.ready) {
            return;
        }

        await conn.connect.sendBinary(op.message);
    }
    private avalableConnections(): PointDeviceId[] {
        const ids: PointDeviceId[] = [];
        for (const [id, conn] of this.connection) {
            if (conn.ready) {
                ids.push(id);
            }
        }
        return ids;
    }
    private async sendMessageToAll(op: { message: ArrayBuffer }) {
        for (const id of this.avalableConnections()) {
            await this.sendMessage({ targetId: id, message: op.message });
        }
    }

    ///
    private build(json: any, bins: ArrayBuffer[]): ArrayBuffer {
        return buildMessage(json, bins);
    }
    private parse(message: ArrayBuffer): { json: any; bins: ArrayBuffer[] } {
        return parseMessage(message);
    }

    private messageHandlers = new Set<(args: { fromName: string; json: any; bins: ArrayBuffer[] }) => void>();

    addHandler(handler: (args: { fromName: string; json: any; bins: ArrayBuffer[] }) => void) {
        this.messageHandlers.add(handler);
        return () => {
            this.messageHandlers.delete(handler);
        };
    }
    addCallBackHandler(
        handler: (args: {
            fromName: string;
            json: any;
            bins: ArrayBuffer[];
        }) =>
            | { json: any; bins: ArrayBuffer[] }
            | undefined
            | Promise<{ json: any; bins: ArrayBuffer[] }>
            | Promise<undefined>
            | Promise<{ json: any; bins: ArrayBuffer[] } | undefined>,
    ) {
        return this.addHandler(async (args) => {
            const result = await handler(args);
            if (!result) return;
            const meta = args.json._ as MetaType;
            if (!meta.messageId) {
                console.warn("No messageId in meta, cannot send response");
                return;
            }
            if (!meta.sourceId) {
                console.warn("No sourceId in meta, cannot send response");
                return;
            }
            result.json._ = {
                messageId: meta.messageId,
            };
            void this.sendTo({ targetId: [meta.sourceId], json: result.json, bins: result.bins }).catch(() => {});
        });
    }
    async sendTo(op: {
        targetId: TargetId[] | AnyTargetType;
        json: any;
        bins?: ArrayBuffer[];
        /** 单目标找不到路径时抛错，不回退广播。应用层字节流必须为 true。 */
        strict?: boolean;
    }) {
        if (op.targetId.length === 1) {
            const targetId = op.targetId[0];
            const path = this.globalMapHint.findPath(this.myId, targetId) as TargetId[];
            const json = {
                ...op.json,
                _: {
                    ...op.json._,
                    targetId: op.targetId,
                    path: [this.myId],
                    pathHint: { target: targetId, path },
                } as MetaType,
            };
            const index = path.indexOf(this.myId);
            const nextHop = path[index + 1];
            if (index >= 0 && nextHop) {
                await this.sendMessage({
                    targetId: nextHop as PointDeviceId,
                    message: this.build(json, op.bins ?? []),
                });
            } else if (op.strict) {
                throw new Error(`No path to targetId: ${targetId}`);
            } else {
                console.warn(`No next hop found for targetId: ${targetId}`);
                await this.sendMessageToAll({ message: this.build(json, op.bins ?? []) });
            }
        } else {
            const json = {
                ...op.json,
                _: {
                    ...op.json._,
                    targetId: op.targetId,
                    path: [this.myId],
                } as MetaType,
            };
            await this.sendMessageToAll({ message: this.build(json, op.bins ?? []) });
        }
    }
    async sendToAndReceive(op: {
        targetId: TargetId;
        json: any;
        bins?: ArrayBuffer[];
    }): Promise<{ json: any; bins: ArrayBuffer[] }> {
        const messageId = crypto.randomUUID();
        void this.sendTo({
            targetId: [op.targetId],
            json: { ...op.json, _: { ...op.json._, messageId, sourceId: this.myId } },
            bins: op.bins,
        }).catch(() => {});
        const p = Promise.withResolvers<{ json: any; bins: ArrayBuffer[] }>();
        const clean = this.addHandler((args) => {
            const meta = args.json._ as MetaType;
            if (meta.messageId === messageId) {
                p.resolve({ json: args.json, bins: args.bins });
            }
        });
        return p.promise.finally(() => clean());
    }
    getGlobalMap(): [string, string][] {
        return this.globalMapHint.exportPairs();
    }
    async connect2(op: { targetId: string; remember?: boolean }) {
        if (!this.enabled) throw new Error("Interconnect is disabled");
        const targetId = op.targetId as PointDeviceId;
        if (op.targetId === this.myId) return;
        if (this.connection.has(targetId)) return;
        if (this.connectionConfig.has(targetId)) {
            await this.connect({ targetId });
            return;
        }

        const path = this.globalMapHint.findPath(this.myId, op.targetId);
        if (path.length < 2) {
            throw new Error(`No path to targetId: ${op.targetId}`);
        }
        const remember = op.remember ?? true;
        const thisConnectId = crypto.randomUUID();
        const targetConnect = await this.sendToAndReceive({
            targetId: op.targetId as TargetId,
            json: {
                serverName: "connect.new",
                pointId: thisConnectId,
                sourceId: this.myId,
                remember,
            },
        });
        const targetConnectId = targetConnect.json.connectId as PointDeviceId;
        const pin = targetConnect.json.pin as string;

        const { connect, trusted } = await this.createConnect(
            Connect.pointId(thisConnectId),
            Connect.pointId(targetConnectId),
        );
        const result = await connect.tryConnect();
        if (result.success === false) {
            const pairing = await connect.pairInit({
                myDeviceId: thisConnectId,
                remoteDeviceId: targetConnectId,
            });
            pairing.inputOtherPin(pin);
            const credential = await pairing.waitForPairing();
            const certId = crypto.randomUUID();
            this.cert.set(certId, {
                myPrivateKey: credential.myPrivateKey,
                myPublicKey: credential.myPublicKey,
                remotePublicKey: credential.remotePublicKey,
                createdAt: credential.createdAt ?? Date.now(),
                lastConnected: Date.now(),
            });
            this.upsertConnectionConfig(targetId, {
                from: Connect.pointId(thisConnectId),
                to: Connect.pointId(targetConnectId),
                remoteDeviceName: "unknown",
                credentialId: certId,
                remembered: remember,
            });
        } else {
            const certId = result.credential.myPrivateKey.length > 0 && remember ? crypto.randomUUID() : "";
            if (certId) {
                this.cert.set(certId, {
                    myPrivateKey: result.credential.myPrivateKey,
                    myPublicKey: result.credential.myPublicKey,
                    remotePublicKey: result.credential.remotePublicKey,
                    createdAt: result.credential.createdAt,
                    lastConnected: result.credential.lastConnected ?? Date.now(),
                });
            }
            this.upsertConnectionConfig(targetId, {
                from: Connect.pointId(thisConnectId),
                to: Connect.pointId(targetConnectId),
                remoteDeviceName: "unknown",
                credentialId: certId,
                remembered: remember,
            });
        }

        this.connectInit(connect, trusted);
        this.afterConnect({ targetId, connect });
    }
}

/** 路径规划 */
export class ConnectMap {
    private map: Map<string, Set<string>> = new Map();
    createPair(a: string, b: string) {
        const setA = this.map.get(a) || new Set();
        setA.add(b);
        this.map.set(a, setA);
        const setB = this.map.get(b) || new Set();
        setB.add(a);
        this.map.set(b, setB);
    }
    destroyPair(a: string, b: string) {
        const setA = this.map.get(a);
        if (setA) {
            setA.delete(b);
            if (setA.size === 0) this.map.delete(a);
        }
        const setB = this.map.get(b);
        if (setB) {
            setB.delete(a);
            if (setB.size === 0) this.map.delete(b);
        }
    }
    exportPairs(): [string, string][] {
        const pairs: [string, string][] = [];
        for (const [a, neighbors] of this.map) {
            for (const b of neighbors) {
                if (a < b) {
                    pairs.push([a, b]);
                }
            }
        }
        return pairs;
    }
    getNeighbors(id: string): string[] {
        return Array.from(this.map.get(id) || []);
    }
    findPath(from: string, to: string): string[] {
        if (from === to) return [from];
        const visited = new Set<string>([from]);
        const parent = new Map<string, string>();
        const queue: string[] = [from];
        while (queue.length > 0) {
            // biome-ignore lint/style/noNonNullAssertion: len>0
            const current = queue.shift()!;
            const neighbors = this.map.get(current) || new Set();
            for (const neighbor of neighbors) {
                if (visited.has(neighbor)) continue;
                visited.add(neighbor);
                parent.set(neighbor, current);
                if (neighbor === to) {
                    const path: string[] = [to];
                    let node = to;
                    while (parent.has(node)) {
                        // biome-ignore lint/style/noNonNullAssertion: has
                        node = parent.get(node)!;
                        path.push(node);
                    }
                    return path.reverse();
                }
                queue.push(neighbor);
            }
        }
        return [];
    }
    // todo 权重与智能规划
    // todo 多目标规划
    // todo 防止拥挤
}

function stringifyJson(json: unknown): string {
    // JSON.rawJSON 让 bigint 以 JSON 数字写出；没有该 API 时退化为字符串，至少不中断广播
    const rawJSON = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;
    return JSON.stringify(json, (_key, value) => {
        if (typeof value !== "bigint") return value;
        return rawJSON ? rawJSON(value.toString()) : value.toString();
    });
}

export function buildMessage(json: any, bins?: ArrayBuffer[]): ArrayBuffer {
    const jsonStr = stringifyJson(json);
    const jsonBytes = textEncoder.encode(jsonStr);
    const bin = [jsonBytes, ...(bins ?? [])];
    const totalLength = bin.reduce((sum, b) => sum + b.byteLength + 4, 0);
    const buffer = new ArrayBuffer(totalLength + 4);
    const view = new DataView(buffer);
    let offset = 0;
    view.setUint32(offset, bin.length, true);
    offset += 4;
    for (const b of bin) {
        view.setUint32(offset, b.byteLength, true);
        offset += 4;
        new Uint8Array(buffer, offset, b.byteLength).set(new Uint8Array(b));
        offset += b.byteLength;
    }
    return buffer;
}
export function parseMessage(message: ArrayBuffer): { json: any; bins: ArrayBuffer[] } {
    const view = new DataView(message);
    let offset = 0;
    const binCount = view.getUint32(offset, true);
    offset += 4;
    const bins: ArrayBuffer[] = [];
    for (let i = 0; i < binCount; i++) {
        const length = view.getUint32(offset, true);
        offset += 4;
        const buffer = message.slice(offset, offset + length);
        bins.push(buffer);
        offset += length;
    }
    const json = JSON.parse(textDecoder.decode(bins[0]));
    return { json, bins: bins.slice(1) };
}

const SPEED_MIN_BYTES = 64 * 1024;
const SPEED_MAX_BYTES = 8 * 1024 * 1024;
const SPEED_MIN_CHUNK = 16 * 1024;
const SPEED_MAX_CHUNK = 512 * 1024;

function clampSpeedBytes(value: number): number {
    if (!Number.isFinite(value)) return SPEED_MIN_BYTES;
    return Math.max(SPEED_MIN_BYTES, Math.min(SPEED_MAX_BYTES, Math.floor(value)));
}

function clampSpeedChunk(value: number): number {
    if (!Number.isFinite(value)) return SPEED_MIN_CHUNK;
    return Math.max(SPEED_MIN_CHUNK, Math.min(SPEED_MAX_CHUNK, Math.floor(value)));
}

/** 生成不易被底层压缩的测速载荷；按字节变化，避免全零数据虚高。 */
function createSpeedPayload(size: number): ArrayBuffer {
    const buffer = new Uint8Array(size);
    for (let i = 0; i < size; i++) buffer[i] = i & 0xff;
    return buffer.buffer;
}

function speedMbps(bytes: number, durationMs: number): number {
    if (!Number.isFinite(bytes) || !Number.isFinite(durationMs) || bytes <= 0 || durationMs <= 0) return 0;
    return (bytes * 8) / (durationMs * 1000);
}
