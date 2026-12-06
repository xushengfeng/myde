export { AppClient, type AppTarget } from "./client";
export {
    type FileAcceptMeta,
    type FileMeta,
    type FileOpenMeta,
    FileProtocol,
    type FilePullResult,
    type FileSink,
    type FileSource,
} from "./file";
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

/** 在 Connect 上创建应用层客户端；同一 Connect 建议只建一个。 */
export function createAppClient(connect: Connect, op?: { capabilities?: AppCapabilities }): AppClient {
    return new AppClient(connect, op);
}
