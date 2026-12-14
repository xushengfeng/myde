export { AppClient, type AppTarget } from "./client";
export {
    COMPUTE_STREAM_ARTIFACT,
    COMPUTE_STREAM_INPUT,
    COMPUTE_STREAM_OUTPUT,
    type RemoteArtifact,
    type RemoteCancel,
    type RemoteComputeKind,
    type RemoteInputMeta,
    type RemoteJobState,
    type RemoteJobStateName,
    type RemoteOffer,
    type RemoteOfferResult,
    type RemoteOutputMeta,
    type RemoteStats,
    type RemoteStreamMeta,
    type RemoteSubmit,
    type RemoteSubmitResult,
} from "./compute";
export {
    type FileAcceptMeta,
    type FileMeta,
    type FileOpenMeta,
    FileProtocol,
    type FilePullResult,
    type FileSink,
    type FileSource,
} from "./file";
export {
    type FsEntry,
    FsError,
    type FsKind,
    FsProtocol,
    type FsProvider,
    type FsSetAttr,
    type FsStat,
    type FsStatfs,
    fsCodeOf,
    normalizeFsPath,
} from "./fs";
export {
    type IconAcceptMeta,
    IconProtocol,
    type IconPullResult,
    type IconRef,
    type IconSource,
    type IconValue,
    isIconRef,
} from "./icon";
export { type AppTextMessage, type IncomingTextMessage, MsgProtocol } from "./msg";
export {
    APP_PROTOCOL_VERSION,
    APP_SERVER_NAME,
    type AppCapabilities,
    type AppError,
    type AppEvent,
    type AppHello,
    type AppMessage,
    type AppMeta,
    type AppPeer,
    type AppProtocol,
    AppProtocolError,
    type AppProtocolName,
    type AppResult,
    type ComputeCapability,
    type ComputeCapabilityDevice,
    fail,
    isAppResult,
    isProtocolName,
    ok,
    PROTOCOL_VERSIONS,
    type ProtocolVersions,
    type VideoCodecCapability,
} from "./protocol";
export {
    type ChunkInfo,
    type IncomingStream,
    type OutgoingStream,
    StreamHub,
    type StreamOptions,
    type StreamProtocol,
    type StreamRequest,
} from "./stream";
export {
    type EncodedFrame,
    type VideoAcceptMeta,
    type VideoControl,
    type VideoFeedback,
    type VideoFrameMeta,
    type VideoOptions,
    VideoProtocol,
    type VideoQuality,
    type VideoSink,
    type VideoSource,
    type VideoSourceSink,
    type VideoSubscription,
} from "./video";
export {
    clearVideoCodecCache,
    decoderCodecsFor,
    encoderCodecExtras,
    encoderCodecsFor,
    selectVideoCodec,
    type VideoCodecQuery,
} from "./video_codecs";

import type { Connect } from "../connect";
import { AppClient } from "./client";
import type { AppCapabilities } from "./protocol";

// 桌面包会单独打包，和 renderer 里的 sys_api 是两份模块实例；共享表必须挂在
// globalThis 上，否则桌面互联和算力会各自创建 AppClient，同时处理同一批消息。
const globalHolder = globalThis as typeof globalThis & {
    __mydeConnectAppClients?: WeakMap<Connect, AppClient>;
};
const existingClients = globalHolder.__mydeConnectAppClients;
const clients = existingClients ?? new WeakMap<Connect, AppClient>();
if (!existingClients) globalHolder.__mydeConnectAppClients = clients;

/**
 * 在 Connect 上创建应用层客户端。
 *
 * 同一个 Connect 只保留一个共享实例：桌面互联、算力等模块各自 createAppClient 时
 * 拿到的都是同一个对象，避免两个 AppClient 同时处理同一批消息。
 * 每个调用者持有一次引用，dispose 只减少引用；最后一个持有者才真正清理。
 */
export function createAppClient(connect: Connect, op?: { capabilities?: AppCapabilities }): AppClient {
    const existing = clients.get(connect);
    if (existing && !existing.isDisposed()) {
        existing.retain();
        existing.mergeCapabilities(op?.capabilities);
        return existing;
    }
    const app = new AppClient(connect, op);
    clients.set(connect, app);
    return app;
}
