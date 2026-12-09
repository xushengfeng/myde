import type {
    AppClient,
    AppEvent,
    ComputeCapability,
    IncomingStream,
    OutgoingStream,
    StreamRequest,
} from "../../connect/app";
import {
    COMPUTE_STREAM_ARTIFACT,
    COMPUTE_STREAM_INPUT,
    COMPUTE_STREAM_OUTPUT,
    createAppClient,
    fail,
    ok,
    type RemoteArtifact,
    type RemoteCancel,
    type RemoteJobState,
    type RemoteOffer,
    type RemoteOfferResult,
    type RemoteStreamMeta,
    type RemoteSubmit,
    type RemoteSubmitResult,
} from "../../connect/app";
import type { Connect } from "../../connect/connect";
import { hashBytes } from "../../sys_api/compute/cache";
import { ComputeError, type ComputeErrorCode } from "../../sys_api/compute/errors";
import {
    type ComputeDevice,
    type ComputeExecutor,
    type ComputeLimits,
    DEFAULT_LIMITS,
    type RunJob,
} from "../../sys_api/compute/types";

const CHUNK = 256 * 1024;
const WINDOW = 1024 * 1024;
const OFFER_TIMEOUT = 10_000;
const OUTPUT_WAIT = 15_000;
const CODE_CACHE_LIMIT = 8;

interface RequesterJob {
    id: string;
    peerId: string;
    job: RunJob;
    signal: AbortSignal;
    outputBuffers: Uint8Array[];
    streams: IncomingStream[];
    statePromise: Promise<void>;
    resolveState: () => void;
    rejectState: (error: Error) => void;
    finish: (error?: Error) => void;
    settled: boolean;
}

interface ProviderJob {
    id: string;
    peerId: string;
    submit: RemoteSubmit;
    controller: AbortController;
    code?: Uint8Array;
    inputs: Uint8Array[];
    inputStreams: IncomingStream[];
    outputStreams: Array<OutgoingStream | undefined>;
    outputWaiters: Array<Array<(stream: OutgoingStream) => void>>;
    cancelled: boolean;
    deadlineHit: boolean;
}

export interface RemoteComputeOptions {
    connect: Connect;
    local: ComputeExecutor;
    provide?: boolean;
    limits?: ComputeLimits;
}

function abortError(): Error {
    const error = new Error("aborted");
    error.name = "AbortError";
    return error;
}

function isAbort(error: unknown): boolean {
    return error instanceof Error && error.name === "AbortError";
}

function errorText(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function parsePeer(device: string): { peerId: string; deviceId?: string } | undefined {
    if (!device.startsWith("peer:")) return undefined;
    const rest = device.slice("peer:".length);
    const slash = rest.indexOf("/");
    if (slash < 0) return { peerId: rest };
    return { peerId: rest.slice(0, slash), deviceId: rest.slice(slash + 1) };
}

function formatOf(kind: "wasm" | "webgpu"): "wasm" | "wgsl" {
    return kind === "wasm" ? "wasm" : "wgsl";
}

function codeError(error: unknown): ComputeError {
    if (error instanceof ComputeError) return error;
    return new ComputeError("ExecutorLost", errorText(error));
}

/**
 * 远程算力：同一个实例同时处理请求者和提供者两种角色。
 *
 * 二进制流方向固定为“接收方发起 request，发送方 accept 后写”：
 * - 代码/输入：provider 发起，requester accept 后写；
 * - 输出：requester 发起，provider accept 后写。
 */
export class RemoteCompute {
    private readonly app: AppClient;
    private readonly local: ComputeExecutor;
    private readonly limits: ComputeLimits;
    private readonly provide: boolean;
    private readonly connect: Connect;
    private readonly capability: ComputeCapability;
    private readonly requesterJobs = new Map<string, RequesterJob>();
    private readonly providerJobs = new Map<string, ProviderJob>();
    private readonly codeCache = new Map<string, Uint8Array>();
    private readonly cleanups: Array<() => void> = [];
    private closed = false;

    constructor(options: RemoteComputeOptions) {
        this.connect = options.connect;
        this.local = options.local;
        this.limits = options.limits ?? DEFAULT_LIMITS;
        this.provide = options.provide ?? true;
        this.capability = {
            devices: this.local.devices().map((device) => ({
                id: device.id,
                kind: device.kind,
                name: device.name,
                backends: device.backends,
                memoryBytes: device.memoryBytes,
                maxJobBytes: device.maxJobBytes,
            })),
            maxJobBytes: this.limits.maxJobBytes,
            acceptsRemote: this.provide,
            cachedCode: [],
        };
        this.app = createAppClient(this.connect, { capabilities: { compute: this.capability } });
        this.cleanups.push(
            this.app.onRequest<RemoteOffer>("compute", "offer", (request) =>
                this.handleOffer(request.from, request.data),
            ),
        );
        this.cleanups.push(
            this.app.onRequest<RemoteSubmit>("compute", "submit", (request) =>
                this.handleSubmit(request.from, request.data),
            ),
        );
        this.cleanups.push(this.app.on<RemoteJobState>("compute", "job-state", (event) => this.handleJobState(event)));
        this.cleanups.push(
            this.app.on<RemoteCancel>("compute", "cancel", (event) => this.handleCancel(event.from, event.data)),
        );
        this.cleanups.push(
            this.app.on<{ jobId: string }>("compute", "release", (event) =>
                this.handleRelease(event.from, event.data?.jobId),
            ),
        );
        this.cleanups.push(
            this.app.streams.onRequest(COMPUTE_STREAM_ARTIFACT, (request) => this.acceptArtifact(request)),
        );
        this.cleanups.push(this.app.streams.onRequest(COMPUTE_STREAM_INPUT, (request) => this.acceptInput(request)));
        this.cleanups.push(this.app.streams.onRequest(COMPUTE_STREAM_OUTPUT, (request) => this.acceptOutput(request)));
    }

    devices(): ComputeDevice[] {
        const result: ComputeDevice[] = [];
        for (const connection of this.connect.getActiveConnections()) {
            const peer = this.app.getPeer(connection.targetId);
            const capability = peer?.capabilities?.compute;
            if (!capability?.acceptsRemote) continue;
            for (const device of capability.devices) {
                result.push({
                    id: `peer:${connection.targetId}/${device.id}`,
                    peerId: connection.targetId,
                    kind: device.kind,
                    name: device.name,
                    backends: device.backends as ComputeDevice["backends"],
                    memoryBytes: device.memoryBytes ?? 0,
                    maxJobBytes: device.maxJobBytes ?? capability.maxJobBytes,
                    state: "available",
                    queueDepth: 0,
                    etaMs: 0,
                    thermalC: -1,
                    power: "unknown",
                    batteryPercent: 255,
                    cachedCode: capability.cachedCode ?? [],
                    freshnessMs: 0,
                });
            }
        }
        return result;
    }

    execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>> {
        if (this.closed) return Promise.reject(new ComputeError("ExecutorLost", "远程执行器已关闭"));
        const target = parsePeer(job.device);
        if (!target) return Promise.reject(new ComputeError("Unsupported", `不是远程设备：${job.device}`));
        if (signal.aborted) return Promise.reject(abortError());

        const id = `${job.id}:${crypto.randomUUID()}`;
        const state = Promise.withResolvers<void>();
        return new Promise<Map<string, Uint8Array>>((resolve, reject) => {
            const context: RequesterJob = {
                id,
                peerId: target.peerId,
                job,
                signal,
                outputBuffers: job.outputs.map((output) => new Uint8Array(output.byteLength)),
                streams: [],
                statePromise: state.promise,
                resolveState: state.resolve,
                rejectState: (error) => {
                    state.reject(error);
                    finish(error);
                },
                finish: () => {},
                settled: false,
            };
            const finish = (error?: Error) => {
                if (context.settled) return;
                context.settled = true;
                signal.removeEventListener("abort", onAbort);
                this.requesterJobs.delete(id);
                if (error) {
                    for (const stream of context.streams) {
                        try {
                            stream.cancel(errorText(error));
                        } catch {
                            // 已经结束
                        }
                    }
                    reject(error);
                } else {
                    const outputs = new Map<string, Uint8Array>();
                    job.outputs.forEach((output, index) => {
                        outputs.set(output.name, context.outputBuffers[index]);
                    });
                    resolve(outputs);
                }
            };
            context.finish = finish;
            const onAbort = () => {
                void this.app.send(target.peerId, "compute", "cancel", { jobId: id, reason: "aborted" });
                state.reject(abortError());
                finish(abortError());
            };
            void context.statePromise.catch(() => {});
            this.requesterJobs.set(id, context);
            job.onPhase?.("transferring");
            signal.addEventListener("abort", onAbort, { once: true });
            void this.runRequester(context);
        });
    }

    async close() {
        if (this.closed) return;
        this.closed = true;
        for (const context of [...this.requesterJobs.values()]) {
            context.rejectState(new ComputeError("ExecutorLost", "远程执行器已关闭"));
        }
        this.requesterJobs.clear();
        for (const job of this.providerJobs.values()) {
            job.cancelled = true;
            job.controller.abort();
            for (const stream of job.inputStreams) stream.cancel("closed");
            for (const stream of job.outputStreams) stream?.cancel("closed");
        }
        this.providerJobs.clear();
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        this.app.dispose();
    }

    private async runRequester(context: RequesterJob) {
        const job = context.job;
        try {
            await this.app.ensureProtocol(context.peerId, "compute");
            const artifact: RemoteArtifact = {
                hash: job.codeHash,
                format: formatOf(job.kind),
                size: job.code.byteLength,
            };
            const offerData: RemoteOffer = {
                kind: job.kind,
                artifact,
                inputBytes: job.inputs.reduce((sum, input) => sum + input.data.byteLength, 0),
                outputBytes: job.outputs.reduce((sum, output) => sum + output.byteLength, 0),
                deadlineMs: job.deadlineMs,
            };
            const offer = await this.app.request<RemoteOfferResult>(context.peerId, "compute", "offer", offerData, {
                timeout: OFFER_TIMEOUT,
            });
            if (!offer.ok || !offer.data?.accept) {
                throw new ComputeError("PeerRejected", offer.error?.message ?? "peer 拒绝任务");
            }

            const submit: RemoteSubmit = {
                jobId: context.id,
                kind: job.kind,
                artifact,
                inputs: job.inputs.map((input) => ({
                    name: input.name,
                    byteLength: input.data.byteLength,
                    wasmOffset: input.wasmOffset,
                    binding: input.binding,
                    access: input.access,
                })),
                outputs: job.outputs.map((output) => ({
                    name: output.name,
                    byteLength: output.byteLength,
                    wasmOffset: output.wasmOffset,
                    binding: output.binding,
                })),
                entrypoint: job.entrypoint,
                workgroups: job.workgroups,
                deadlineMs: job.deadlineMs,
            };
            const submitted = await this.app.request<RemoteSubmitResult>(context.peerId, "compute", "submit", submit, {
                timeout: OFFER_TIMEOUT,
            });
            if (!submitted.ok || !submitted.data?.accepted) {
                throw new ComputeError("PeerRejected", submitted.error?.message ?? "peer 拒绝提交");
            }

            await Promise.all(job.outputs.map((_, index) => this.openOutput(context, index)));
            await context.statePromise;
            if (!context.settled) context.finish();
        } catch (error) {
            if (!context.settled) context.finish(isAbort(error) ? abortError() : codeError(error));
        }
    }

    private async openOutput(context: RequesterJob, index: number): Promise<Uint8Array> {
        const output = context.job.outputs[index];
        const incoming = await this.app.streams.request(context.peerId, {
            protocol: "compute",
            kind: COMPUTE_STREAM_OUTPUT,
            meta: { jobId: context.id, index, name: output.name, byteLength: output.byteLength },
            window: WINDOW,
        });
        context.streams.push(incoming);
        const buffer = context.outputBuffers[index];
        let received = 0;
        return new Promise<Uint8Array>((resolve, reject) => {
            incoming.onData((chunk, info) => {
                buffer.set(chunk, info.offset);
                received += chunk.byteLength;
                context.job.onTransfer?.(output.resourceId, context.peerId, "download", received, output.byteLength);
            });
            incoming.onEnd(() => {
                if (received !== output.byteLength) {
                    reject(new ComputeError("InvalidArgument", `输出 ${output.name} 长度不匹配`));
                    return;
                }
                resolve(buffer);
            });
            incoming.onCancel((reason) => reject(new ComputeError("TransferCancelled", reason ?? "输出传输取消")));
        });
    }

    private handleJobState(event: AppEvent<RemoteJobState>) {
        const state = event.data;
        if (!state) return;
        const context = this.requesterJobs.get(state.jobId);
        if (!context) return;
        if (state.state === "transferring") context.job.onPhase?.("transferring");
        if (state.state === "running") context.job.onPhase?.("running");
        if (state.state === "succeeded") context.resolveState();
        else if (state.state === "failed" || state.state === "cancelled" || state.state === "expired") {
            const code = (state.errorCode ??
                (state.state === "expired" ? "DeadlineExceeded" : "Cancelled")) as ComputeErrorCode;
            context.rejectState(new ComputeError(code, state.error ?? state.state));
        }
    }

    private async acceptArtifact(request: StreamRequest): Promise<void> {
        const meta = request.meta as RemoteStreamMeta | undefined;
        const context = meta ? this.requesterJobs.get(meta.jobId) : undefined;
        if (!context || !meta) return request.reject("job not found");
        if (meta.hash !== context.job.codeHash) return request.reject("hash mismatch");
        const code = context.job.code;
        const out = await request.accept({ window: WINDOW });
        let sent = 0;
        try {
            while (sent < code.byteLength) {
                const chunk = code.subarray(sent, Math.min(sent + CHUNK, code.byteLength));
                await out.write(chunk);
                sent += chunk.byteLength;
                context.job.onTransfer?.(context.job.codeId, context.peerId, "upload", sent, code.byteLength);
            }
            await out.end();
        } catch (error) {
            await out.cancel(errorText(error)).catch(() => {});
            throw error;
        }
    }

    private async acceptInput(request: StreamRequest): Promise<void> {
        const meta = request.meta as RemoteStreamMeta | undefined;
        const context = meta ? this.requesterJobs.get(meta.jobId) : undefined;
        const index = meta?.index ?? -1;
        const input = context?.job.inputs[index];
        if (!context || !input || !meta) return request.reject("input not found");
        const out = await request.accept({ window: WINDOW });
        const data = input.data;
        let sent = 0;
        try {
            while (sent < data.byteLength) {
                const chunk = data.subarray(sent, Math.min(sent + CHUNK, data.byteLength));
                await out.write(chunk);
                sent += chunk.byteLength;
                context.job.onTransfer?.(input.resourceId, context.peerId, "upload", sent, data.byteLength);
            }
            await out.end();
        } catch (error) {
            await out.cancel(errorText(error)).catch(() => {});
            throw error;
        }
    }

    private async acceptOutput(request: StreamRequest): Promise<void> {
        const meta = request.meta as RemoteStreamMeta | undefined;
        const job = meta ? this.providerJobs.get(meta.jobId) : undefined;
        const index = meta?.index ?? -1;
        if (!job || !meta || index < 0 || job.outputStreams[index]) return request.reject("output not found");
        const out = await request.accept({ window: WINDOW });
        job.outputStreams[index] = out;
        for (const waiter of job.outputWaiters[index].splice(0)) waiter(out);
    }

    private handleOffer(_peerId: string, data: RemoteOffer | undefined) {
        if (!this.provide)
            return ok({
                accept: false,
                cached: false,
                device: "",
                queueEtaMs: 0,
                maxJobBytes: this.limits.maxJobBytes,
            });
        if (!data || (data.kind !== "wasm" && data.kind !== "webgpu")) return fail("INVALID", "未知任务类型");
        if (!data.artifact || data.artifact.size < 0 || data.artifact.size > this.limits.maxJobBytes) {
            return fail("LIMIT", "代码超过上限");
        }
        if (data.inputBytes + data.outputBytes + data.artifact.size > this.limits.maxJobBytes) {
            return fail("LIMIT", "任务数据超过上限");
        }
        const device = this.local
            .devices()
            .find(
                (candidate) =>
                    !candidate.peerId && candidate.backends.includes(data.kind) && candidate.state === "available",
            );
        if (!device)
            return ok({
                accept: false,
                cached: false,
                device: "",
                queueEtaMs: 0,
                maxJobBytes: this.limits.maxJobBytes,
            });
        return ok({
            accept: true,
            cached: this.codeCache.has(data.artifact.hash),
            device: device.id,
            queueEtaMs: 0,
            maxJobBytes: this.limits.maxJobBytes,
        } satisfies RemoteOfferResult);
    }

    private handleSubmit(peerId: string, data: RemoteSubmit | undefined) {
        if (!this.provide || !data?.jobId) return fail("REJECTED", "不接受远程任务");
        if (this.providerJobs.has(data.jobId)) return fail("DUPLICATE", "重复任务");
        if (data.kind !== "wasm" && data.kind !== "webgpu") return fail("INVALID", "未知任务类型");
        const total =
            (data.artifact?.size ?? 0) +
            data.inputs.reduce((sum, input) => sum + input.byteLength, 0) +
            data.outputs.reduce((sum, output) => sum + output.byteLength, 0);
        if (total > this.limits.maxJobBytes) return fail("LIMIT", "任务数据超过上限");
        const job: ProviderJob = {
            id: data.jobId,
            peerId,
            submit: data,
            controller: new AbortController(),
            inputs: data.inputs.map(() => new Uint8Array(0)),
            inputStreams: [],
            outputStreams: data.outputs.map(() => undefined),
            outputWaiters: data.outputs.map(() => []),
            cancelled: false,
            deadlineHit: false,
        };
        this.providerJobs.set(job.id, job);
        void this.runProviderJob(job);
        return ok({ accepted: true, jobId: job.id } satisfies RemoteSubmitResult);
    }

    private async runProviderJob(job: ProviderJob) {
        const timer = setTimeout(() => {
            job.deadlineHit = true;
            job.controller.abort();
        }, job.submit.deadlineMs);
        try {
            this.sendState(job, "transferring");
            const code = await this.ensureArtifact(job);
            if (job.cancelled) return;
            for (let index = 0; index < job.submit.inputs.length; index++) {
                job.inputs[index] = await this.ensureInput(job, index);
                if (job.cancelled) return;
            }
            const device = this.local
                .devices()
                .find(
                    (candidate) =>
                        !candidate.peerId &&
                        candidate.backends.includes(job.submit.kind) &&
                        candidate.state === "available",
                );
            if (!device) throw new ComputeError("Unsupported", "provider 没有可用设备");
            this.sendState(job, "running", device.id);
            const runJob: RunJob = {
                id: job.id,
                kind: job.submit.kind,
                codeId: job.submit.artifact.hash,
                // 执行器会把 code 的 ArrayBuffer transfer 给 Worker；provider 的 codeCache
                // 会被后续任务复用，所以这里必须传副本，不能把缓存本身交出去。
                code: new Uint8Array(code),
                codeHash: job.submit.artifact.hash,
                inputs: job.submit.inputs.map((input, index) => ({
                    name: input.name,
                    resourceId: "",
                    data: job.inputs[index],
                    wasmOffset: input.wasmOffset,
                    binding: input.binding,
                    access: input.access,
                })),
                outputs: job.submit.outputs.map((output) => ({
                    name: output.name,
                    resourceId: "",
                    byteLength: output.byteLength,
                    wasmOffset: output.wasmOffset,
                    binding: output.binding,
                })),
                entrypoint: job.submit.entrypoint,
                workgroups: job.submit.workgroups,
                device: device.id,
                deadlineMs: job.submit.deadlineMs,
            };
            const outputs = await this.local.execute(runJob, job.controller.signal);
            for (let index = 0; index < job.submit.outputs.length; index++) {
                const output = job.submit.outputs[index];
                const data = outputs.get(output.name);
                if (!data) throw new ComputeError("ExecutorLost", `缺少输出 ${output.name}`);
                const stream = await this.waitOutput(job, index);
                let sent = 0;
                while (sent < data.byteLength) {
                    const chunk = data.subarray(sent, Math.min(sent + CHUNK, data.byteLength));
                    await stream.write(chunk);
                    sent += chunk.byteLength;
                }
                await stream.end();
            }
            if (!job.cancelled) this.sendState(job, "succeeded", device.id);
        } catch (error) {
            if (job.cancelled) this.sendState(job, "cancelled", undefined, "Cancelled", "任务已取消");
            else if (job.deadlineHit) this.sendState(job, "expired", undefined, "DeadlineExceeded", "任务超时");
            else this.sendState(job, "failed", undefined, "ExecutorLost", errorText(error));
            for (const stream of job.outputStreams) {
                if (stream) await stream.cancel(errorText(error)).catch(() => {});
            }
        } finally {
            clearTimeout(timer);
            this.providerJobs.delete(job.id);
        }
    }

    private async ensureArtifact(job: ProviderJob): Promise<Uint8Array> {
        const cached = this.codeCache.get(job.submit.artifact.hash);
        if (cached && cached.byteLength === job.submit.artifact.size) return cached;
        const incoming = await this.app.streams.request(job.peerId, {
            protocol: "compute",
            kind: COMPUTE_STREAM_ARTIFACT,
            meta: {
                jobId: job.id,
                hash: job.submit.artifact.hash,
                format: job.submit.artifact.format,
                size: job.submit.artifact.size,
            },
            window: WINDOW,
        });
        job.inputStreams.push(incoming);
        const buffer = new Uint8Array(job.submit.artifact.size);
        let received = 0;
        incoming.onData((chunk, info) => {
            buffer.set(chunk, info.offset);
            received += chunk.byteLength;
        });
        await waitStream(incoming);
        if (received !== buffer.byteLength) throw new ComputeError("HashMismatch", "代码长度不匹配");
        if (hashBytes(buffer) !== job.submit.artifact.hash) {
            throw new ComputeError("HashMismatch", "代码 hash 不匹配");
        }
        this.codeCache.set(job.submit.artifact.hash, buffer);
        while (this.codeCache.size > CODE_CACHE_LIMIT) {
            const first = this.codeCache.keys().next().value;
            if (!first) break;
            this.codeCache.delete(first);
        }
        this.refreshCachedCode();
        return buffer;
    }

    /** 把 provider 的代码缓存同步到 hello 能力，peer 的 ListDevices 能看到。 */
    private refreshCachedCode() {
        this.capability.cachedCode = [...this.codeCache.keys()];
        this.app.mergeCapabilities({ compute: this.capability });
    }

    private async ensureInput(job: ProviderJob, index: number): Promise<Uint8Array> {
        const meta = job.submit.inputs[index];
        const incoming = await this.app.streams.request(job.peerId, {
            protocol: "compute",
            kind: COMPUTE_STREAM_INPUT,
            meta: { jobId: job.id, index, name: meta.name, byteLength: meta.byteLength },
            window: WINDOW,
        });
        job.inputStreams.push(incoming);
        const buffer = new Uint8Array(meta.byteLength);
        let received = 0;
        incoming.onData((chunk, info) => {
            buffer.set(chunk, info.offset);
            received += chunk.byteLength;
        });
        await waitStream(incoming);
        if (received !== buffer.byteLength) throw new ComputeError("InvalidArgument", "输入长度不匹配");
        return buffer;
    }

    private waitOutput(job: ProviderJob, index: number): Promise<OutgoingStream> {
        const existing = job.outputStreams[index];
        if (existing) return Promise.resolve(existing);
        return new Promise<OutgoingStream>((resolve, reject) => {
            const timer = setTimeout(
                () => reject(new ComputeError("TransferCancelled", "等待输出流超时")),
                OUTPUT_WAIT,
            );
            job.outputWaiters[index].push((stream) => {
                clearTimeout(timer);
                resolve(stream);
            });
        });
    }

    private handleCancel(peerId: string, data: RemoteCancel | undefined) {
        const job = data ? this.providerJobs.get(data.jobId) : undefined;
        if (!job || job.peerId !== peerId) return;
        job.cancelled = true;
        job.controller.abort();
        for (const stream of job.inputStreams) stream.cancel(data?.reason ?? "cancelled");
        for (const stream of job.outputStreams) stream?.cancel(data?.reason ?? "cancelled").catch(() => {});
    }

    private handleRelease(peerId: string, jobId: string | undefined) {
        if (!jobId) return;
        const job = this.providerJobs.get(jobId);
        if (!job || job.peerId !== peerId) return;
        job.cancelled = true;
        job.controller.abort();
        for (const stream of job.inputStreams) stream.cancel("released");
        for (const stream of job.outputStreams) stream?.cancel("released").catch(() => {});
        this.providerJobs.delete(jobId);
    }

    private sendState(
        job: ProviderJob,
        state: RemoteJobState["state"],
        device?: string,
        errorCode?: string,
        error?: string,
    ) {
        void this.app
            .send(job.peerId, "compute", "job-state", {
                jobId: job.id,
                state,
                device,
                errorCode,
                error,
            } satisfies RemoteJobState)
            .catch(() => {});
    }
}

function waitStream(stream: IncomingStream): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        stream.onEnd(() => resolve());
        stream.onCancel((reason) => reject(new ComputeError("TransferCancelled", reason ?? "传输取消")));
    });
}
