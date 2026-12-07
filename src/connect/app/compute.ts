/**
 * 远程算力协议的消息形状。
 *
 * 所有字段只描述元数据；代码、输入、输出通过 compute 流传输。
 */

export type RemoteComputeKind = "wasm" | "webgpu";

export interface RemoteArtifact {
    hash: string;
    format: "wasm" | "wgsl";
    size: number;
}

export interface RemoteInputMeta {
    name: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
    access?: string;
}

export interface RemoteOutputMeta {
    name: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
}

export interface RemoteOffer {
    kind: RemoteComputeKind;
    artifact: RemoteArtifact;
    inputBytes: number;
    outputBytes: number;
    deadlineMs: number;
}

export interface RemoteOfferResult {
    accept: boolean;
    cached: boolean;
    device: string;
    queueEtaMs: number;
    maxJobBytes: number;
}

export interface RemoteSubmit {
    jobId: string;
    kind: RemoteComputeKind;
    artifact: RemoteArtifact;
    inputs: RemoteInputMeta[];
    outputs: RemoteOutputMeta[];
    entrypoint?: string;
    workgroups?: [number, number, number];
    deadlineMs: number;
}

export interface RemoteSubmitResult {
    accepted: boolean;
    jobId: string;
}

export type RemoteJobStateName = "transferring" | "running" | "succeeded" | "failed" | "cancelled" | "expired";

export interface RemoteJobState {
    jobId: string;
    state: RemoteJobStateName;
    device?: string;
    errorCode?: string;
    error?: string;
}

export interface RemoteStreamMeta {
    jobId: string;
    hash?: string;
    format?: "wasm" | "wgsl";
    index?: number;
    name?: string;
    byteLength?: number;
    size?: number;
}

export interface RemoteCancel {
    jobId: string;
    reason?: string;
}

export interface RemoteStats {
    jobId?: string;
    queueDepth: number;
    etaMs: number;
    device?: string;
    thermalC?: number;
    batteryPercent?: number;
}

export const COMPUTE_STREAM_ARTIFACT = "artifact";
export const COMPUTE_STREAM_INPUT = "input";
export const COMPUTE_STREAM_OUTPUT = "output";
