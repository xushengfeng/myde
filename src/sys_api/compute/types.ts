/** 算力后端。v1 只支持 Wasm 和 WebGPU。 */
export type ComputeBackend = "wasm" | "webgpu";

/** 资源种类：代码（wasm/wgsl）或普通 buffer。 */
export type ResourceKind = "wasm" | "wgsl" | "buffer";

export type ResourceState = "building" | "pending" | "ready" | "failed" | "cancelled" | "released" | "expired";

export type JobState =
    | "waiting-approval"
    | "queued"
    | "transferring"
    | "running"
    | "succeeded"
    | "failed"
    | "cancelled"
    | "expired";

export type TransferDirection = "upload" | "download";

export type TransferState = "queued" | "uploading" | "downloading" | "done" | "failed" | "cancelled";

export interface TransferInfo {
    target: string;
    jobId: string;
    direction: TransferDirection;
    state: TransferState;
    progress: number;
    bytes: number;
}

export interface ResourceInfo {
    id: string;
    kind: ResourceKind;
    name: string;
    state: ResourceState;
    size: number;
    transferred: number;
    progress: number;
    hash: string;
    expiresInMs: number;
    refs: number;
    transfer?: TransferInfo;
    errorCode: string;
    error: string;
}

export interface ComputeDevice {
    id: string;
    peerId: string;
    kind: "cpu" | "gpu";
    name: string;
    backends: ComputeBackend[];
    memoryBytes: number;
    maxJobBytes: number;
    state: "available" | "busy" | "paused" | "offline";
    queueDepth: number;
    etaMs: number;
    thermalC: number;
    power: "ac" | "battery" | "unknown";
    batteryPercent: number;
    cachedCode: string[];
    freshnessMs: number;
}

export interface JobInfo {
    state: JobState;
    device: string;
    queuePosition: number;
    etaMs: number;
    startedAtMs: number;
    errorCode: string;
    error: string;
    outputs: string[];
}

export interface ComputeLimits {
    /** 单个资源的上限 */
    maxResourceBytes: number;
    /** 单任务代码 + 输入 + 输出的上限 */
    maxJobBytes: number;
    /** 单次 Read 的上限 */
    maxReadBytes: number;
    /** 资源 TTL 上限，7 天 */
    maxResourceTtlMs: number;
    maxJobMs: number;
    maxQueueMs: number;
}

export interface ComputeInfo {
    version: number;
    enabled: boolean;
    capabilities: ComputeBackend[];
    devices: number;
    jobs: number;
    limits: ComputeLimits;
}

export const DEFAULT_LIMITS: ComputeLimits = {
    maxResourceBytes: 4 * 1024 * 1024,
    maxJobBytes: 4 * 1024 * 1024,
    maxReadBytes: 1024 * 1024,
    maxResourceTtlMs: 7 * 24 * 60 * 60 * 1000,
    maxJobMs: 5 * 60 * 1000,
    maxQueueMs: 2 * 60 * 1000,
};

export interface JobOptions {
    deadlineMs: number;
    queueTimeoutMs: number;
    device: string;
    retry: "none" | "another-device";
    entrypoint?: string;
    workgroups?: [number, number, number];
}

export interface JobInput {
    resource: string;
    name: string;
    wasmOffset?: number;
    binding?: number;
    access?: "storage" | "read-only-storage" | "uniform";
}

export interface JobOutput {
    name: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
    ttlMs: number;
}

export interface RunInput {
    name: string;
    resourceId: string;
    data: Uint8Array;
    wasmOffset?: number;
    binding?: number;
    access?: string;
}

export interface RunOutput {
    name: string;
    resourceId: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
}

export interface RunJob {
    id: string;
    kind: ComputeBackend;
    codeId: string;
    /** 执行器可能 transfer 这个 buffer；需要复用的调用方必须先复制。 */
    code: Uint8Array;
    codeHash: string;
    inputs: RunInput[];
    outputs: RunOutput[];
    entrypoint?: string;
    workgroups?: [number, number, number];
    device: string;
    /** 从任务开始到截止的剩余毫秒；远程用它做 offer */
    deadlineMs: number;
    onPhase?: (phase: "transferring" | "running") => void;
    onTransfer?: (
        resourceId: string,
        target: string,
        direction: "upload" | "download",
        bytes: number,
        total: number,
    ) => void;
}

/** 执行器只负责跑任务，不接触 D-Bus。 */
export interface ComputeExecutor {
    devices(): ComputeDevice[];
    execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>>;
    close(): Promise<void>;
}

export type ComputePermission = "allow" | "ask" | "deny";

export interface PermissionRecord {
    wasm: ComputePermission;
    webgpu: ComputePermission;
}
