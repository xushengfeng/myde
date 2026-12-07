import { EventEmitter } from "../../event-emitter/event-emitter";
import { ComputeError } from "./errors";
import { Resource, type ResourceClock } from "./resource";
import type {
    ComputeBackend,
    ComputeExecutor,
    ComputeLimits,
    JobInfo,
    JobInput,
    JobOptions,
    JobOutput,
    JobState,
    ResourceKind,
    RunJob,
} from "./types";

export type SessionEvents = {
    resource: [Resource];
    resourceChanged: [Resource];
    resourceRemoved: [Resource, string];
    job: [Job];
    jobChanged: [Job];
    jobRemoved: [Job];
    closed: [string];
};

export interface SessionOptions {
    id: string;
    path: string;
    sender: string;
    grantedBackends: ComputeBackend[];
    executor: ComputeExecutor;
    limits: ComputeLimits;
    clock: ResourceClock;
    idleTtlMs: number;
    device: string;
    allowRemote: boolean;
    remotePeers: string[];
    selectDevice: (kind: ComputeBackend, requested: string) => string;
}

export interface CreateResourceRequest {
    kind: ResourceKind;
    name: string;
    size: number;
    ttlMs: number;
    data?: Uint8Array;
    pending?: boolean;
}

export interface SubmitRequest {
    kind: ComputeBackend;
    code: string;
    inputs: JobInput[];
    outputs: JobOutput[];
    options: JobOptions;
}

/** 任务终态后保留一段时间，方便客户端查询；之后自动移除。 */
const JOB_TTL_MS = 60_000;

function normalizeResourceKind(value: string): ResourceKind {
    if (value === "wasm" || value === "wgsl" || value === "buffer") return value;
    throw new ComputeError("InvalidArgument", `不支持的资源类型 ${value}`);
}

export class Job {
    readonly id: string;
    readonly kind: ComputeBackend;
    readonly code: Resource;
    readonly inputs: Array<{ input: JobInput; resource: Resource }>;
    readonly outputs: Array<{ output: JobOutput; resource: Resource }>;
    readonly options: JobOptions;

    state: JobState = "queued";
    device = "";
    queuePosition = 0;
    etaMs = 0;
    startedAtMs = 0;
    errorCode = "";
    error = "";

    private readonly session: Session;
    private readonly controller = new AbortController();
    private readonly deadlineAt: number;
    private queueTimer: unknown;
    private deadlineTimer: unknown;
    private releaseTimer: unknown;
    private done = false;
    private cancelReason = "";

    constructor(
        session: Session,
        id: string,
        request: SubmitRequest,
        code: Resource,
        outputs: Array<{ output: JobOutput; resource: Resource }>,
    ) {
        this.session = session;
        this.id = id;
        this.kind = request.kind;
        this.code = code;
        this.inputs = request.inputs.map((input) => {
            const resource = session.getResource(input.resource);
            if (!resource) throw new ComputeError("NotFound", `输入资源不存在：${input.resource}`);
            return { input, resource };
        });
        this.outputs = outputs;
        this.options = {
            ...request.options,
            device: request.options.device || session.defaultDevice,
        };
        this.deadlineAt = session.now() + request.options.deadlineMs;
    }

    start() {
        for (const { resource } of [{ resource: this.code }, ...this.inputs]) resource.pin();

        this.queueTimer = this.session.setTimer(() => {
            if (this.state === "queued" || this.state === "waiting-approval" || this.state === "transferring") {
                this.finish("expired", "DeadlineExceeded", "排队超时");
            }
        }, this.options.queueTimeoutMs);

        void this.run();
    }

    cancel(reason = "cancelled") {
        if (this.done) return;
        this.cancelReason = reason;
        this.controller.abort();
        this.finish("cancelled", "Cancelled", reason);
    }

    setPhase(phase: "transferring" | "running") {
        if (this.done) return;
        this.state = phase;
        this.session.emitJobChanged(this);
    }

    release() {
        if (!this.done) throw new ComputeError("Busy", "任务尚未结束");
        this.clearReleaseTimer();
        this.session.removeJob(this);
    }

    dispose() {
        this.clearQueueTimer();
        this.clearDeadlineTimer();
        this.clearReleaseTimer();
    }

    info(): JobInfo {
        return {
            state: this.state,
            device: this.device,
            queuePosition: this.queuePosition,
            etaMs: this.etaMs,
            startedAtMs: this.startedAtMs,
            errorCode: this.errorCode,
            error: this.error,
            outputs: this.outputs.map(({ resource }) => resource.id),
        };
    }

    private async run() {
        if (this.done) return;
        try {
            this.device = this.session.selectDevice(this.kind, this.options.device);
            this.etaMs = 0;
            this.queuePosition = 0;
            this.state = "running";
            this.startedAtMs = this.session.now();
            this.clearQueueTimer();
            const remaining = this.deadlineAt - this.session.now();
            if (remaining <= 0) {
                this.finish("expired", "DeadlineExceeded", "任务已超过总时限");
                return;
            }
            this.deadlineTimer = this.session.setTimer(() => {
                if (!this.done) {
                    this.cancelReason = "deadline";
                    this.controller.abort();
                    this.finish("failed", "DeadlineExceeded", "任务执行超时");
                }
            }, remaining);
            this.session.emitJobChanged(this);

            const outputs = await this.session.run(this.toRunJob(), this.controller.signal);
            if (this.done) return;
            for (const { output, resource } of this.outputs) {
                const data = outputs.get(output.name);
                if (!data) throw new ComputeError("ExecutorLost", `执行器缺少输出 ${output.name}`);
                resource.setReady(data);
            }
            this.finish("succeeded");
        } catch (error) {
            if (this.done) return;
            if (this.cancelReason === "deadline") {
                this.finish("failed", "DeadlineExceeded", "任务执行超时");
            } else if (this.cancelReason) {
                this.finish("cancelled", "Cancelled", this.cancelReason);
            } else if (error instanceof ComputeError) {
                this.finish("failed", error.code, error.message);
            } else {
                this.finish("failed", "ExecutorLost", error instanceof Error ? error.message : String(error));
            }
        }
    }

    private toRunJob(): RunJob {
        if (!this.code.hash && this.code.kind !== "buffer") {
            throw new ComputeError("HashMismatch", "代码资源没有 hash");
        }
        return {
            id: this.id,
            kind: this.kind,
            codeId: this.code.id,
            code: this.code.read(0, this.code.size),
            codeHash: this.code.hash,
            inputs: this.inputs.map(({ input, resource }) => ({
                name: input.name,
                resourceId: resource.id,
                data: resource.read(0, resource.size),
                wasmOffset: input.wasmOffset,
                binding: input.binding,
                access: input.access,
            })),
            outputs: this.outputs.map(({ output, resource }) => ({
                name: output.name,
                resourceId: resource.id,
                byteLength: output.byteLength,
                wasmOffset: output.wasmOffset,
                binding: output.binding,
            })),
            entrypoint: this.options.entrypoint,
            workgroups: this.options.workgroups,
            device: this.device,
            deadlineMs: Math.max(1, this.deadlineAt - this.session.now()),
            onPhase: (phase) => {
                if (this.done) return;
                if (phase === "running") this.startedAtMs = this.session.now();
                this.state = phase;
                this.session.emitJobChanged(this);
            },
            onTransfer: (resourceId, target, direction, bytes, total) => {
                this.session.reportTransfer(this, resourceId, target, direction, bytes, total);
            },
        };
    }

    private finish(state: JobState, errorCode = "", error = "") {
        if (this.done) return;
        this.done = true;
        this.clearQueueTimer();
        this.clearDeadlineTimer();
        this.state = state;
        this.errorCode = errorCode;
        this.error = error;
        if (state === "failed" || state === "cancelled" || state === "expired") {
            for (const { resource } of this.outputs) {
                if (state === "failed" || state === "expired") resource.setFailed(errorCode, error);
                else resource.setCancelled(errorCode, error);
            }
        }
        if (state !== "succeeded") {
            for (const { resource } of [{ resource: this.code }, ...this.inputs, ...this.outputs]) {
                if (resource.transfer && resource.transfer.state !== "done") resource.cancelTransfer();
            }
        }
        for (const { resource } of [{ resource: this.code }, ...this.inputs]) resource.unpin();
        this.session.emitJobChanged(this);
        this.releaseTimer = this.session.setTimer(() => this.session.removeJob(this), JOB_TTL_MS);
    }

    private clearQueueTimer() {
        if (this.queueTimer !== undefined) {
            this.session.clearTimer(this.queueTimer);
            this.queueTimer = undefined;
        }
    }

    private clearDeadlineTimer() {
        if (this.deadlineTimer !== undefined) {
            this.session.clearTimer(this.deadlineTimer);
            this.deadlineTimer = undefined;
        }
    }

    private clearReleaseTimer() {
        if (this.releaseTimer !== undefined) {
            this.session.clearTimer(this.releaseTimer);
            this.releaseTimer = undefined;
        }
    }
}

export class Session extends EventEmitter<SessionEvents> {
    readonly id: string;
    readonly path: string;
    readonly sender: string;
    readonly grantedBackends: ComputeBackend[];
    readonly defaultDevice: string;
    readonly allowRemote: boolean;
    readonly remotePeers: string[];

    private readonly executor: ComputeExecutor;
    private readonly limits: ComputeLimits;
    private readonly clock: ResourceClock;
    private idleTtlMs: number;
    private readonly selectDeviceFn: (kind: ComputeBackend, requested: string) => string;
    private readonly resources = new Map<string, Resource>();
    private readonly jobs = new Map<string, Job>();
    private nextResource = 1;
    private nextJob = 1;
    private idleTimer: unknown;
    private idleExpiresAt = 0;
    private closed = false;

    constructor(op: SessionOptions) {
        super();
        this.id = op.id;
        this.path = op.path;
        this.sender = op.sender;
        this.grantedBackends = op.grantedBackends;
        this.defaultDevice = op.device;
        this.allowRemote = op.allowRemote;
        this.remotePeers = op.remotePeers;
        this.executor = op.executor;
        this.limits = op.limits;
        this.clock = op.clock;
        this.idleTtlMs = op.idleTtlMs;
        this.selectDeviceFn = op.selectDevice;
        this.armIdle();
    }

    now(): number {
        return this.clock.now();
    }

    setTimer(fn: () => void, ms: number): unknown {
        return this.clock.setTimeout(fn, ms);
    }

    clearTimer(handle: unknown) {
        this.clock.clearTimeout(handle);
    }

    getResource(id: string): Resource | undefined {
        return this.resources.get(id);
    }

    getJob(id: string): Job | undefined {
        return this.jobs.get(id);
    }

    getJobs(): Job[] {
        return [...this.jobs.values()];
    }

    createResource(request: CreateResourceRequest): Resource {
        this.assertOpen();
        if (request.ttlMs > this.limits.maxResourceTtlMs) {
            throw new ComputeError("LimitExceeded", `ttlMs 不能超过 ${this.limits.maxResourceTtlMs}`);
        }
        if (request.size > this.limits.maxResourceBytes) {
            throw new ComputeError("LimitExceeded", `资源不能超过 ${this.limits.maxResourceBytes} 字节`);
        }
        if (request.pending && request.kind !== "buffer") {
            throw new ComputeError("InvalidArgument", "输出资源只能是 buffer");
        }
        const id = `${this.path}/resource/${this.nextResource++}`;
        const resource = new Resource({
            id,
            kind: normalizeResourceKind(request.kind),
            name: request.name,
            size: request.size,
            ttlMs: request.ttlMs,
            data: request.data,
            pending: request.pending,
            clock: this.clock,
            onChange: (changed) => {
                this.emit("resourceChanged", changed);
            },
            onReleased: (released, reason) => {
                this.resources.delete(released.id);
                this.emit("resourceRemoved", released, reason);
                this.armIdle();
            },
        });
        this.resources.set(id, resource);
        this.clearIdle();
        this.emit("resource", resource);
        return resource;
    }

    submit(request: SubmitRequest): { job: Job; outputs: Resource[] } {
        this.assertOpen();
        if (!this.grantedBackends.includes(request.kind)) {
            throw new ComputeError("Unauthorized", `没有 ${request.kind} 权限`);
        }
        const code = this.resources.get(request.code);
        if (!code) throw new ComputeError("NotFound", `代码资源不存在：${request.code}`);
        const expectedKind: ResourceKind = request.kind === "wasm" ? "wasm" : "wgsl";
        if (code.kind !== expectedKind) {
            throw new ComputeError("InvalidArgument", `${request.kind} 任务需要 ${expectedKind} 代码`);
        }
        if (code.state !== "ready") throw new ComputeError("NotReady", "代码资源尚未就绪");

        if (request.inputs.length === 0 && request.outputs.length === 0) {
            throw new ComputeError("InvalidArgument", "任务没有输入或输出");
        }
        let total = code.size;
        for (const input of request.inputs) {
            const resource = this.resources.get(input.resource);
            if (!resource) throw new ComputeError("NotFound", `输入资源不存在：${input.resource}`);
            if (resource.kind !== "buffer") throw new ComputeError("InvalidArgument", "输入资源必须是 buffer");
            if (resource.state !== "ready") throw new ComputeError("NotReady", "输入资源尚未就绪");
            total += resource.size;
        }
        for (const output of request.outputs) {
            if (!Number.isSafeInteger(output.byteLength) || output.byteLength < 0) {
                throw new ComputeError("InvalidArgument", "输出 byteLength 必须是非负整数");
            }
            if (output.ttlMs > this.limits.maxResourceTtlMs) {
                throw new ComputeError("LimitExceeded", "输出 TTL 超过上限");
            }
            total += output.byteLength;
        }
        if (total > this.limits.maxJobBytes) {
            throw new ComputeError("LimitExceeded", `任务总数据不能超过 ${this.limits.maxJobBytes} 字节`);
        }

        const created: Resource[] = [];
        try {
            for (const output of request.outputs) {
                created.push(
                    this.createResource({
                        kind: "buffer",
                        name: output.name,
                        size: output.byteLength,
                        ttlMs: output.ttlMs,
                        pending: true,
                    }),
                );
            }
            const job = new Job(
                this,
                `${this.path}/job/${this.nextJob++}`,
                request,
                code,
                request.outputs.map((output, index) => ({ output, resource: created[index] })),
            );
            this.jobs.set(job.id, job);
            this.clearIdle();
            this.emit("job", job);
            job.start();
            return { job, outputs: created };
        } catch (error) {
            for (const resource of created) resource.dispose("submit-failed");
            throw error;
        }
    }

    cancelJob(id: string, reason = "cancelled") {
        const job = this.jobs.get(id);
        if (!job) throw new ComputeError("NotFound", `任务不存在：${id}`);
        job.cancel(reason);
    }

    cancelJobsUsing(resourceId: string) {
        for (const job of this.jobs.values()) {
            if (
                job.code.id === resourceId ||
                job.inputs.some(({ resource }) => resource.id === resourceId) ||
                job.outputs.some(({ resource }) => resource.id === resourceId)
            ) {
                job.cancel("resource-released");
            }
        }
    }

    removeJob(job: Job) {
        if (this.jobs.delete(job.id)) {
            job.dispose();
            this.emit("jobRemoved", job);
            this.armIdle();
        }
    }

    resourceAlive(id: string): boolean {
        const resource = this.resources.get(id);
        return !!resource && resource.state !== "released" && resource.state !== "expired";
    }

    renew(idleTtlMs?: number): number {
        this.assertOpen();
        if (idleTtlMs !== undefined) {
            if (!Number.isFinite(idleTtlMs) || idleTtlMs <= 0) {
                throw new ComputeError("InvalidArgument", "idleTtlMs 必须大于 0");
            }
            this.idleTtlMs = idleTtlMs;
        }
        this.clearIdle();
        this.armIdle();
        return this.idleRemaining();
    }

    info() {
        return {
            grantedBackends: [...this.grantedBackends],
            expiresInMs: this.idleRemaining(),
            jobs: this.jobs.size,
            resources: this.resources.size,
        };
    }

    close(reason = "closed") {
        if (this.closed) return;
        this.closed = true;
        this.clearIdle();
        for (const job of [...this.jobs.values()]) {
            job.cancel(reason);
            job.dispose();
            this.emit("jobRemoved", job);
        }
        this.jobs.clear();
        for (const resource of [...this.resources.values()]) {
            resource.dispose(reason);
        }
        this.resources.clear();
        this.emit("closed", reason);
    }

    emitJobChanged(job: Job) {
        this.emit("jobChanged", job);
    }

    reportTransfer(
        job: Job,
        resourceId: string,
        target: string,
        direction: "upload" | "download",
        bytes: number,
        total: number,
    ) {
        const resource = this.resources.get(resourceId);
        if (!resource) return;
        if (
            !resource.transfer ||
            resource.transfer.jobId !== job.id ||
            resource.transfer.target !== target ||
            resource.transfer.direction !== direction
        ) {
            resource.startTransfer(target, job.id, direction);
        }
        resource.updateTransfer(direction === "upload" ? "uploading" : "downloading", bytes);
        if (total > 0 && bytes >= total) resource.finishTransfer();
    }

    selectDevice(kind: ComputeBackend, requested: string): string {
        const device = this.selectDeviceFn(kind, requested);
        if (device.startsWith("peer:")) {
            if (!this.allowRemote) throw new ComputeError("Unauthorized", "会话没有开启 allowRemote");
            const peerId = device.slice("peer:".length).split("/")[0];
            if (this.remotePeers.length > 0 && !this.remotePeers.includes(peerId)) {
                throw new ComputeError("Unauthorized", `peer ${peerId} 不在允许列表`);
            }
        }
        return device;
    }

    run(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>> {
        return this.executor.execute(job, signal);
    }

    private assertOpen() {
        if (this.closed) throw new ComputeError("NotFound", "会话已关闭");
    }

    private clearIdle() {
        if (this.idleTimer !== undefined) {
            this.clock.clearTimeout(this.idleTimer);
            this.idleTimer = undefined;
        }
        this.idleExpiresAt = 0;
    }

    private armIdle() {
        this.clearIdle();
        if (this.closed || this.jobs.size > 0 || this.resources.size > 0) return;
        this.idleExpiresAt = this.clock.now() + this.idleTtlMs;
        this.idleTimer = this.clock.setTimeout(() => {
            if (this.jobs.size === 0 && this.resources.size === 0) this.close("idle");
        }, this.idleTtlMs);
    }

    private idleRemaining(): number {
        return this.idleExpiresAt === 0 ? 0 : Math.max(0, this.idleExpiresAt - this.clock.now());
    }
}
