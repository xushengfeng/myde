export type ComputeErrorCode =
    | "Disabled"
    | "Unauthorized"
    | "InvalidArgument"
    | "NotFound"
    | "Busy"
    | "QueueFull"
    | "Unsupported"
    | "LimitExceeded"
    | "NotReady"
    | "DeadlineExceeded"
    | "ExecutorLost"
    | "HashMismatch"
    | "TransferCancelled"
    | "PeerOffline"
    | "PeerRejected";

/**
 * 抛给 dbusServer 的错误。name 必须是合法的 D-Bus 错误名，
 * 否则服务端会按 org.freedesktop.DBus.Error.Failed 处理或断开连接。
 */
export class ComputeError extends Error {
    readonly code: ComputeErrorCode;

    constructor(code: ComputeErrorCode, message?: string) {
        super(message ?? code);
        this.code = code;
        this.name = `org.myde.Compute.Error.${code}`;
    }
}
