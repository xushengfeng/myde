import { ComputeError, type ComputeErrorCode } from "../../sys_api/compute/errors";
import type { ComputeDevice, ComputeExecutor, RunJob } from "../../sys_api/compute/types";

interface RunInput {
    name: string;
    data: ArrayBuffer;
    wasmOffset?: number;
    binding?: number;
    access?: string;
}

interface RunOutput {
    name: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
}

interface RunRequest {
    type: "run";
    id: string;
    kind: "wasm" | "webgpu";
    code: ArrayBuffer;
    codeHash: string;
    entrypoint: string;
    workgroups: [number, number, number];
    inputs: RunInput[];
    outputs: RunOutput[];
}

interface WorkerResult {
    type: "result";
    id: string;
    outputs: Array<{ name: string; data: ArrayBuffer }>;
}

interface WorkerError {
    type: "error";
    id: string;
    code: string;
    message: string;
}

type WorkerResponse = WorkerResult | WorkerError;

interface Waiter {
    kind: "wasm" | "webgpu";
    resolve: (slot: WorkerSlot) => void;
    reject: (error: Error) => void;
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
    if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
        return data.buffer as ArrayBuffer;
    }
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function abortError(): Error {
    const error = new Error("aborted");
    error.name = "AbortError";
    return error;
}

class WorkerSlot {
    readonly kind: "wasm" | "webgpu";
    worker: Worker;
    busy = true;

    constructor(kind: "wasm" | "webgpu") {
        this.kind = kind;
        this.worker = this.create();
    }

    replace() {
        this.worker.terminate();
        this.worker = this.create();
    }

    private create(): Worker {
        return new Worker(new URL("./worker.ts", import.meta.url), {
            type: "module",
            name: `myde-compute-${this.kind}`,
        });
    }
}

/**
 * 本地 Worker 执行器。
 *
 * Wasm 默认用 2 个 Worker 的池，可由调用方配置；WebGPU 用 1 个 Worker 串行。
 * 每个 Worker 同时只跑一个任务；取消/超时直接 terminate 并换一个新的。
 */
export class LocalWorkerExecutor implements ComputeExecutor {
    private readonly wasmSlots: WorkerSlot[] = [];
    private readonly gpuSlots: WorkerSlot[] = [];
    private readonly waiters: Waiter[] = [];
    private readonly active = new Set<(error: Error) => void>();
    private readonly wasmWorkers: number;
    private nextRequest = 1;
    private closed = false;

    constructor(options?: { wasmWorkers?: number }) {
        const requested = options?.wasmWorkers ?? 2;
        this.wasmWorkers = Math.min(64, Math.max(1, Math.floor(requested)));
    }

    devices(): ComputeDevice[] {
        const wasmBusy = this.wasmSlots.filter((slot) => slot.busy).length;
        const devices: ComputeDevice[] = [
            {
                id: "local:wasm",
                peerId: "",
                kind: "cpu",
                name: "Wasm",
                backends: ["wasm"],
                memoryBytes: 0,
                maxJobBytes: 4 * 1024 * 1024,
                state: "available",
                queueDepth: wasmBusy,
                etaMs: 0,
                thermalC: -1,
                power: "unknown",
                batteryPercent: 255,
                cachedCode: [],
                freshnessMs: 0,
            },
        ];
        if (typeof navigator !== "undefined" && navigator.gpu) {
            devices.push({
                id: "local:gpu0",
                peerId: "",
                kind: "gpu",
                name: "WebGPU",
                backends: ["webgpu"],
                memoryBytes: 0,
                maxJobBytes: 4 * 1024 * 1024,
                state: "available",
                queueDepth: this.gpuSlots.filter((slot) => slot.busy).length,
                etaMs: 0,
                thermalC: -1,
                power: "unknown",
                batteryPercent: 255,
                cachedCode: [],
                freshnessMs: 0,
            });
        }
        return devices;
    }

    async execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>> {
        if (this.closed) throw new ComputeError("ExecutorLost", "执行器已关闭");
        if (signal.aborted) throw abortError();
        const slot = await this.acquire(job.kind);
        if (signal.aborted) {
            this.release(slot);
            throw abortError();
        }

        const id = `${job.id}:${this.nextRequest++}`;
        return new Promise<Map<string, Uint8Array>>((resolve, reject) => {
            let settled = false;

            let cancelActive: (error: Error) => void = () => {};

            const cleanup = () => {
                slot.worker.removeEventListener("message", onMessage);
                slot.worker.removeEventListener("error", onError);
                signal.removeEventListener("abort", onAbort);
                this.active.delete(cancelActive);
            };

            cancelActive = (error: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            };
            this.active.add(cancelActive);

            const finish = (error: Error | undefined, outputs?: Map<string, Uint8Array>) => {
                if (settled) return;
                settled = true;
                cleanup();
                this.release(slot);
                if (error) reject(error);
                else resolve(outputs ?? new Map());
            };

            const failWorker = (error: Error) => {
                if (settled) return;
                settled = true;
                cleanup();
                slot.replace();
                this.release(slot);
                reject(error);
            };

            const onMessage = (event: MessageEvent<WorkerResponse>) => {
                const message = event.data;
                if (!message || message.id !== id) return;
                if (message.type === "error") {
                    finish(
                        new ComputeError(
                            (message.code || "ExecutorLost") as ComputeErrorCode,
                            message.message || message.code,
                        ),
                    );
                    return;
                }
                const outputs = new Map<string, Uint8Array>();
                for (const output of message.outputs) {
                    outputs.set(output.name, new Uint8Array(output.data));
                }
                finish(undefined, outputs);
            };

            const onError = (event: ErrorEvent) => {
                failWorker(new ComputeError("ExecutorLost", event.message || "Worker 崩溃"));
            };

            const onAbort = () => {
                if (settled) return;
                settled = true;
                cleanup();
                slot.replace();
                this.release(slot);
                reject(abortError());
            };

            slot.worker.addEventListener("message", onMessage);
            slot.worker.addEventListener("error", onError);
            signal.addEventListener("abort", onAbort, { once: true });

            const request: RunRequest = {
                type: "run",
                id,
                kind: job.kind,
                code: toArrayBuffer(job.code),
                codeHash: job.codeHash,
                entrypoint: job.entrypoint ?? (job.kind === "wasm" ? "run" : "main"),
                workgroups: job.workgroups ?? [1, 1, 1],
                inputs: job.inputs.map((input) => ({
                    name: input.name,
                    data: toArrayBuffer(input.data),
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
            };
            const transfer: Transferable[] = [request.code, ...request.inputs.map((input) => input.data)];
            try {
                slot.worker.postMessage(request, transfer);
            } catch (error) {
                failWorker(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    async close() {
        this.closed = true;
        for (const slot of [...this.wasmSlots, ...this.gpuSlots]) slot.worker.terminate();
        for (const waiter of this.waiters.splice(0)) {
            waiter.reject(new ComputeError("ExecutorLost", "执行器已关闭"));
        }
        for (const cancel of [...this.active]) {
            cancel(new ComputeError("ExecutorLost", "执行器已关闭"));
        }
        this.active.clear();
    }

    private acquire(kind: "wasm" | "webgpu"): Promise<WorkerSlot> {
        const pool = kind === "wasm" ? this.wasmSlots : this.gpuSlots;
        const limit = kind === "wasm" ? this.wasmWorkers : 1;
        const idle = pool.find((slot) => !slot.busy);
        if (idle) {
            idle.busy = true;
            return Promise.resolve(idle);
        }
        if (pool.length < limit) {
            const slot = new WorkerSlot(kind);
            pool.push(slot);
            return Promise.resolve(slot);
        }
        return new Promise<WorkerSlot>((resolve, reject) => {
            this.waiters.push({ kind, resolve, reject });
        });
    }

    private release(slot: WorkerSlot) {
        const index = this.waiters.findIndex((waiter) => waiter.kind === slot.kind);
        if (index >= 0) {
            const [waiter] = this.waiters.splice(index, 1);
            waiter.resolve(slot);
            return;
        }
        slot.busy = false;
    }
}
