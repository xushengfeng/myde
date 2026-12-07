import { describe, expect, it, vi } from "vitest";
import { ComputeError } from "../errors";
import { Session } from "../session";
import { type ComputeDevice, type ComputeExecutor, DEFAULT_LIMITS, type RunJob } from "../types";
import { ManualClock } from "./clock";

class FakeExecutor implements ComputeExecutor {
    readonly jobs: RunJob[] = [];
    gate?: { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };

    devices(): ComputeDevice[] {
        return [
            {
                id: "local:wasm",
                peerId: "",
                kind: "cpu",
                name: "Wasm",
                backends: ["wasm"],
                memoryBytes: 0,
                maxJobBytes: DEFAULT_LIMITS.maxJobBytes,
                state: "available",
                queueDepth: 0,
                etaMs: 0,
                thermalC: -1,
                power: "unknown",
                batteryPercent: 255,
                cachedCode: [],
                freshnessMs: 0,
            },
            {
                id: "local:gpu0",
                peerId: "",
                kind: "gpu",
                name: "WebGPU",
                backends: ["webgpu"],
                memoryBytes: 0,
                maxJobBytes: DEFAULT_LIMITS.maxJobBytes,
                state: "available",
                queueDepth: 0,
                etaMs: 0,
                thermalC: -1,
                power: "unknown",
                batteryPercent: 255,
                cachedCode: [],
                freshnessMs: 0,
            },
        ];
    }

    execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>> {
        this.jobs.push(job);
        if (this.gate) {
            return new Promise((resolve, reject) => {
                const onAbort = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
                signal.addEventListener("abort", onAbort, { once: true });
                this.gate?.promise.then(() => {
                    signal.removeEventListener("abort", onAbort);
                    const outputs = new Map<string, Uint8Array>();
                    for (const output of job.outputs) {
                        outputs.set(
                            output.name,
                            Uint8Array.from({ length: output.byteLength }, (_, i) => i + 1),
                        );
                    }
                    resolve(outputs);
                });
            });
        }
        const outputs = new Map<string, Uint8Array>();
        for (const output of job.outputs) {
            outputs.set(
                output.name,
                Uint8Array.from({ length: output.byteLength }, (_, i) => i + 1),
            );
        }
        return Promise.resolve(outputs);
    }

    async close() {}
}

function createSession(
    clock: ManualClock,
    executor: FakeExecutor,
    granted: ("wasm" | "webgpu")[] = ["wasm", "webgpu"],
) {
    return new Session({
        id: "/session/1",
        path: "/session/1",
        sender: ":1.1",
        grantedBackends: granted,
        executor,
        limits: DEFAULT_LIMITS,
        clock,
        idleTtlMs: 1000,
        device: "auto",
        allowRemote: false,
        remotePeers: [],
        selectDevice: (kind) => (kind === "wasm" ? "local:wasm" : "local:gpu0"),
    });
}

function addCode(session: Session) {
    return session.createResource({
        kind: "wasm",
        name: "code",
        size: 3,
        ttlMs: 1000,
        data: new Uint8Array([0, 97, 115]),
    });
}

function addInput(session: Session) {
    return session.createResource({
        kind: "buffer",
        name: "input",
        size: 3,
        ttlMs: 1000,
        data: new Uint8Array([1, 2, 3]),
    });
}

describe("compute session", () => {
    it("runs a wasm job and returns output resources", async () => {
        const clock = new ManualClock();
        const executor = new FakeExecutor();
        const session = createSession(clock, executor);
        const code = addCode(session);
        const input = addInput(session);
        const { job, outputs } = session.submit({
            kind: "wasm",
            code: code.id,
            inputs: [{ resource: input.id, name: "in", wasmOffset: 0 }],
            outputs: [{ name: "out", byteLength: 3, wasmOffset: 16, ttlMs: 1000 }],
            options: {
                deadlineMs: 1000,
                queueTimeoutMs: 1000,
                device: "auto",
                retry: "none",
            },
        });

        await vi.waitFor(() => expect(job.info().state).toBe("succeeded"));
        expect(job.info().outputs).toEqual([outputs[0].id]);
        expect([...outputs[0].read(0, 3)]).toEqual([1, 2, 3]);
        expect(executor.jobs[0]?.kind).toBe("wasm");
        expect(executor.jobs[0]?.device).toBe("local:wasm");

        clock.advance(1000);
        expect(session.resourceAlive(outputs[0].id)).toBe(false);
    });

    it("rejects an ungranted backend", () => {
        const clock = new ManualClock();
        const session = createSession(clock, new FakeExecutor(), ["wasm"]);
        const code = session.createResource({
            kind: "wgsl",
            name: "shader",
            size: 1,
            ttlMs: 1000,
            data: new Uint8Array([0]),
        });
        const input = addInput(session);
        expect(() =>
            session.submit({
                kind: "webgpu",
                code: code.id,
                inputs: [{ resource: input.id, name: "in", binding: 0, access: "storage" }],
                outputs: [{ name: "out", byteLength: 4, binding: 1, ttlMs: 1000 }],
                options: { deadlineMs: 1000, queueTimeoutMs: 1000, device: "auto", retry: "none" },
            }),
        ).toThrow(ComputeError);
    });

    it("keeps pinned resources alive and releases them after cancel", async () => {
        const clock = new ManualClock();
        const executor = new FakeExecutor();
        let resolveGate: () => void = () => {};
        let rejectGate: (error: Error) => void = () => {};
        const promise = new Promise<void>((resolve, reject) => {
            resolveGate = resolve;
            rejectGate = reject;
        });
        executor.gate = { promise, resolve: resolveGate, reject: rejectGate };
        const session = createSession(clock, executor);
        const code = addCode(session);
        const input = addInput(session);
        const { job } = session.submit({
            kind: "wasm",
            code: code.id,
            inputs: [{ resource: input.id, name: "in", wasmOffset: 0 }],
            outputs: [{ name: "out", byteLength: 3, wasmOffset: 16, ttlMs: 1000 }],
            options: { deadlineMs: 5000, queueTimeoutMs: 1000, device: "auto", retry: "none" },
        });
        await vi.waitFor(() => expect(job.info().state).toBe("running"));
        expect(input.info().refs).toBe(1);
        clock.advance(1500);
        expect(input.state).toBe("ready");
        expect(() => input.release(false)).toThrow(ComputeError);
        session.cancelJob(job.id);
        expect(job.info().state).toBe("cancelled");
        expect(input.info().refs).toBe(0);
        input.release(false);
    });

    it("closes an idle session", () => {
        const clock = new ManualClock();
        const session = createSession(clock, new FakeExecutor());
        let reason = "";
        session.on("closed", (value) => {
            reason = value;
        });
        clock.advance(1000);
        expect(reason).toBe("idle");
    });
});
