import { hashBytes } from "./cache";
import { ComputeError } from "./errors";
import type {
    ResourceInfo,
    ResourceKind,
    ResourceState,
    TransferDirection,
    TransferInfo,
    TransferState,
} from "./types";

export interface ResourceClock {
    now(): number;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
}

export const systemClock: ResourceClock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface ResourceOptions {
    id: string;
    kind: ResourceKind;
    name: string;
    size: number;
    ttlMs: number;
    /** 已就绪的数据；与 pending 互斥 */
    data?: Uint8Array;
    /** 输出资源：先创建，任务完成后再 setReady */
    pending?: boolean;
    clock: ResourceClock;
    onChange: (resource: Resource) => void;
    onReleased: (resource: Resource, reason: string) => void;
}

function copyBytes(data: Uint8Array): Uint8Array {
    return new Uint8Array(data);
}

/**
 * 代码、输入、输出统一的资源。
 *
 * TTL 从创建开始计时（输出从 ready 开始）；被任务 pin 住时暂停。
 * 对象本身不接触 D-Bus，释放/过期通过 onReleased 交给会话。
 */
export class Resource {
    readonly id: string;
    readonly kind: ResourceKind;
    readonly name: string;
    readonly size: number;

    state: ResourceState;
    hash = "";
    transferred = 0;
    errorCode = "";
    error = "";
    transfer?: TransferInfo;

    private data?: Uint8Array;
    private ttlMs: number;
    private expiresAt = 0;
    private refs = 0;
    private timer: unknown;
    private readonly clock: ResourceClock;
    private readonly onChange: (resource: Resource) => void;
    private readonly onReleased: (resource: Resource, reason: string) => void;

    constructor(op: ResourceOptions) {
        if (!Number.isSafeInteger(op.size) || op.size < 0) {
            throw new ComputeError("InvalidArgument", "size 必须是非负整数");
        }
        if (!Number.isFinite(op.ttlMs) || op.ttlMs <= 0) {
            throw new ComputeError("InvalidArgument", "ttlMs 必须大于 0");
        }
        this.id = op.id;
        this.kind = op.kind;
        this.name = op.name;
        this.size = op.size;
        this.ttlMs = op.ttlMs;
        this.clock = op.clock;
        this.onChange = op.onChange;
        this.onReleased = op.onReleased;

        if (op.pending) {
            if (op.data) throw new ComputeError("InvalidArgument", "pending 资源不能同时带数据");
            this.state = "pending";
            this.expiresAt = 0;
            return;
        }

        if (op.data) {
            if (op.data.byteLength !== op.size) {
                throw new ComputeError("InvalidArgument", "data 长度与 size 不一致");
            }
            this.data = copyBytes(op.data);
            this.state = "ready";
            this.transferred = op.data.byteLength;
            if (this.kind !== "buffer") this.hash = hashBytes(this.data);
            this.expiresAt = this.clock.now() + this.ttlMs;
            this.schedule();
            return;
        }

        this.data = new Uint8Array(op.size);
        this.state = "building";
        this.expiresAt = this.clock.now() + this.ttlMs;
        this.schedule();
    }

    get expiresAtMs(): number {
        return this.expiresAt;
    }

    get remainingMs(): number {
        if (this.expiresAt === 0 || this.state === "released" || this.state === "expired") return 0;
        return Math.max(0, this.expiresAt - this.clock.now());
    }

    pin() {
        this.refs++;
        if (this.refs === 1) this.clearTimer();
        this.changed();
    }

    unpin() {
        if (this.refs === 0) return;
        this.refs--;
        if (this.refs === 0) this.schedule();
        this.changed();
    }

    append(offset: number, chunk: Uint8Array) {
        if (this.state !== "building") throw new ComputeError("InvalidArgument", "资源不在 building 状态");
        if (offset !== this.transferred) {
            throw new ComputeError("InvalidArgument", `Append 必须按顺序，期望 ${this.transferred}`);
        }
        if (offset + chunk.byteLength > this.size) {
            throw new ComputeError("LimitExceeded", "Append 超出资源大小");
        }
        this.data?.set(chunk, offset);
        this.transferred += chunk.byteLength;
        this.changed();
    }

    finish() {
        if (this.state !== "building") throw new ComputeError("InvalidArgument", "资源不在 building 状态");
        if (this.transferred !== this.size) {
            throw new ComputeError("InvalidArgument", `资源未写完：${this.transferred}/${this.size}`);
        }
        if (this.kind !== "buffer" && this.data) this.hash = hashBytes(this.data);
        this.state = "ready";
        this.schedule();
        this.changed();
    }

    setReady(data: Uint8Array) {
        if (this.state !== "pending") throw new ComputeError("InvalidArgument", "资源不在 pending 状态");
        if (data.byteLength !== this.size) {
            throw new ComputeError("InvalidArgument", `输出长度不匹配：${data.byteLength}/${this.size}`);
        }
        this.data = copyBytes(data);
        this.transferred = data.byteLength;
        this.state = "ready";
        this.expiresAt = this.clock.now() + this.ttlMs;
        this.schedule();
        this.changed();
    }

    setFailed(errorCode: string, error: string) {
        if (this.state === "released" || this.state === "expired") return;
        this.state = "failed";
        this.errorCode = errorCode;
        this.error = error;
        this.finishTerminal();
    }

    setCancelled(errorCode = "Cancelled", error = "cancelled") {
        if (this.state === "released" || this.state === "expired") return;
        this.state = "cancelled";
        this.errorCode = errorCode;
        this.error = error;
        this.finishTerminal();
    }

    cancelTransfer() {
        if (this.state === "building") {
            this.transfer = undefined;
            this.setCancelled("TransferCancelled", "building cancelled");
            return;
        }
        if (this.transfer && this.transfer.state !== "done" && this.transfer.state !== "cancelled") {
            this.transfer = { ...this.transfer, state: "cancelled" };
            if (this.state === "pending") this.setCancelled("TransferCancelled", "transfer cancelled");
            this.changed();
        }
    }

    startTransfer(target: string, jobId: string, direction: TransferDirection) {
        this.transfer = {
            target,
            jobId,
            direction,
            state: "queued",
            progress: 0,
            bytes: 0,
        };
        this.changed();
    }

    updateTransfer(state: TransferState, bytes: number) {
        if (!this.transfer) return;
        this.transfer = {
            ...this.transfer,
            state,
            bytes,
            progress: this.size > 0 ? Math.min(1, bytes / this.size) : 0,
        };
        this.changed();
    }

    finishTransfer() {
        if (!this.transfer) return;
        this.transfer = {
            ...this.transfer,
            state: "done",
            bytes: this.size,
            progress: 1,
        };
        this.changed();
    }

    failTransfer(errorCode: string, error: string) {
        if (this.transfer) this.transfer = { ...this.transfer, state: "failed" };
        this.setFailed(errorCode, error);
    }

    read(offset: number, length: number): Uint8Array {
        if (this.state !== "ready" || !this.data) throw new ComputeError("NotReady", "资源尚未就绪");
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) {
            throw new ComputeError("InvalidArgument", "offset/length 必须是非负整数");
        }
        const start = Math.min(offset, this.size);
        const end = Math.min(start + length, this.size);
        return this.data.slice(start, end);
    }

    renew(ttlMs: number) {
        if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new ComputeError("InvalidArgument", "ttlMs 必须大于 0");
        if (this.state === "released" || this.state === "expired") {
            throw new ComputeError("NotFound", "资源已经不存在");
        }
        this.ttlMs = ttlMs;
        this.expiresAt = this.clock.now() + ttlMs;
        this.schedule();
        this.changed();
    }

    release(force: boolean) {
        if (this.refs > 0 && !force) {
            throw new ComputeError("Busy", `资源仍被 ${this.refs} 个任务引用`);
        }
        this.releaseInternal("manual");
    }

    /** 会话关闭时使用，跳过 refs 检查。 */
    dispose(reason: string) {
        this.releaseInternal(reason);
    }

    info(): ResourceInfo {
        let progress = 0;
        if (this.state === "ready") progress = 1;
        else if (this.state === "building") progress = this.size > 0 ? this.transferred / this.size : 0;
        else if (this.transfer) progress = this.transfer.progress;
        else progress = this.size > 0 ? this.transferred / this.size : 0;

        return {
            id: this.id,
            kind: this.kind,
            name: this.name,
            state: this.state,
            size: this.size,
            transferred: this.transferred,
            progress,
            hash: this.hash,
            expiresInMs: this.remainingMs,
            refs: this.refs,
            transfer: this.transfer,
            errorCode: this.errorCode,
            error: this.error,
        };
    }

    private schedule() {
        this.clearTimer();
        if (this.refs > 0) return;
        if (this.state === "released" || this.state === "expired" || this.state === "pending") return;
        const delay = this.expiresAt - this.clock.now();
        if (delay <= 0) {
            this.expire();
            return;
        }
        this.timer = this.clock.setTimeout(() => this.expire(), delay);
    }

    private clearTimer() {
        if (this.timer !== undefined) {
            this.clock.clearTimeout(this.timer);
            this.timer = undefined;
        }
    }

    private expire() {
        if (this.refs > 0) return;
        this.releaseInternal("expired");
    }

    private finishTerminal() {
        this.transfer = undefined;
        this.clearTimer();
        if (this.state !== "ready") this.data = undefined;
        // 失败/取消后仍保留一段时间，方便客户端查看状态；TTL 到点再移除。
        this.expiresAt = this.clock.now() + this.ttlMs;
        this.schedule();
        this.changed();
    }

    private releaseInternal(reason: string) {
        if (this.state === "released" || this.state === "expired") return;
        this.clearTimer();
        this.state = reason === "expired" ? "expired" : "released";
        this.data = undefined;
        this.transfer = undefined;
        this.changed();
        this.onReleased(this, reason);
    }

    private changed() {
        this.onChange(this);
    }
}
