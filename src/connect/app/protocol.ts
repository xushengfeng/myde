/**
 * 应用层协议的基础形状。
 *
 * connect 只负责路由和字节；这里定义应用层消息、协议版本和错误。
 * reg / file / video 各自独立版本，连接建立时只做版本对齐，具体参数在订阅时协商。
 */

export const APP_SERVER_NAME = "myde.app";

/** hello 这个信封本身的版本，不随 reg/file/video 的版本变化。 */
export const APP_PROTOCOL_VERSION = 1;

/** 当前固定的协议版本。版本不一致时该协议直接不可用。 */
export const PROTOCOL_VERSIONS = {
    reg: 1,
    file: 1,
    video: 1,
    clipboard: 1,
    msg: 1,
    window: 2,
    compute: 1,
    fs: 1,
    icon: 1,
} as const;

export type AppProtocolName = keyof typeof PROTOCOL_VERSIONS;

/** 应用层信封可用的 protocol："app" 只用于 hello。 */
export type AppProtocol = AppProtocolName | "app";

export type ProtocolVersions = { [K in AppProtocolName]: number };

export interface VideoCodecCapability {
    codec: string;
    profiles?: string[];
    hardware?: boolean;
    maxWidth?: number;
    maxHeight?: number;
    /** 本机编码探测结果：配置该 codec 时使用的 latencyMode；解码列表不填 */
    latencyMode?: "realtime" | "quality";
    /** H.264/HEVC 输出格式；avc/hevc 需要随帧发送 decoder description */
    bitstream?: "annexb" | "avc" | "hevc";
}

export interface ComputeCapabilityDevice {
    id: string;
    kind: "cpu" | "gpu";
    name: string;
    backends: string[];
    memoryBytes?: number;
    maxJobBytes?: number;
}

/** 算力共享的静态能力；动态队列和缓存通过 offer/stats 交换。 */
export interface ComputeCapability {
    devices: ComputeCapabilityDevice[];
    maxJobBytes: number;
    acceptsRemote: boolean;
    cachedCode?: string[];
}

/** 连接建立时交换的静态能力；不包含每次订阅的具体参数。 */
export interface AppCapabilities {
    videoCodecs?: VideoCodecCapability[];
    compute?: ComputeCapability;
}

export interface AppHello {
    versions: ProtocolVersions;
    capabilities?: AppCapabilities;
}

export interface AppPeer {
    versions: ProtocolVersions;
    capabilities?: AppCapabilities;
}

export interface AppError {
    code: string;
    message?: string;
}

export interface AppResult<T = unknown> {
    ok: boolean;
    data?: T;
    error?: AppError;
}

/** 由 connect 的 `_` 带下来的路由信息。 */
export interface AppMeta {
    targetId?: string[] | string;
    path?: string[];
    sourceId?: string;
    messageId?: string;
    pathHint?: unknown;
}

export interface AppMessage<T = unknown> {
    serverName: typeof APP_SERVER_NAME;
    protocol: AppProtocol;
    v: number;
    type: string;
    data?: T;
    stream?: unknown;
    _?: AppMeta;
}

export interface AppEvent<T = unknown> {
    from: string;
    protocol: AppProtocolName;
    type: string;
    data?: T;
    bins: ArrayBuffer[];
}

export class AppProtocolError extends Error {
    readonly code: string;

    constructor(code: string, message?: string) {
        super(message ?? code);
        this.name = "AppProtocolError";
        this.code = code;
    }
}

export function ok<T>(data?: T): AppResult<T> {
    return { ok: true, data };
}

export function fail(code: string, message?: string): AppResult<never> {
    return { ok: false, error: { code, message } };
}

export function isProtocolName(value: unknown): value is AppProtocolName {
    return (
        value === "reg" ||
        value === "file" ||
        value === "video" ||
        value === "clipboard" ||
        value === "msg" ||
        value === "window" ||
        value === "compute" ||
        value === "fs" ||
        value === "icon"
    );
}

export function isAppResult(value: unknown): value is AppResult {
    return typeof value === "object" && value !== null && typeof (value as AppResult).ok === "boolean";
}
