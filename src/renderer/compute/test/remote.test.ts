import { describe, expect, it } from "vitest";
import { createConnectPair, waitFor } from "../../../connect/test_utils";
import { hashBytes } from "../../../sys_api/compute/cache";
import { type ComputeDevice, type ComputeExecutor, DEFAULT_LIMITS, type RunJob } from "../../../sys_api/compute/types";
import { RemoteCompute } from "../remote";

class EchoExecutor implements ComputeExecutor {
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
        ];
    }

    execute(job: RunJob): Promise<Map<string, Uint8Array>> {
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

/** 模拟 LocalWorkerExecutor：把 code 的 ArrayBuffer transfer 给 Worker。 */
class TransferCodeExecutor extends EchoExecutor {
    override async execute(job: RunJob): Promise<Map<string, Uint8Array>> {
        if (job.code.byteLength === 0) throw new Error("code buffer already detached");
        structuredClone(job.code, { transfer: [job.code.buffer as ArrayBuffer] });
        return super.execute(job);
    }
}

describe("remote compute", () => {
    it("lists peer devices and runs a job end to end", { timeout: 15000 }, async () => {
        const { a, b } = await createConnectPair();
        const remoteA = new RemoteCompute({ connect: a, local: new EchoExecutor(), provide: false });
        const remoteB = new RemoteCompute({ connect: b, local: new EchoExecutor(), provide: true });
        try {
            await waitFor(() => remoteA.devices().some((device) => device.peerId === "B"));
            const devices = remoteA.devices();
            expect(devices.some((device) => device.id === "peer:B/local:wasm")).toBe(true);

            const code = Uint8Array.from([0, 97, 115, 109, 1, 2, 3]);
            const job: RunJob = {
                id: "remote-job-1",
                kind: "wasm",
                codeId: "code-1",
                code,
                codeHash: hashBytes(code),
                inputs: [
                    {
                        name: "in",
                        resourceId: "input-1",
                        data: Uint8Array.from([9, 8, 7, 6]),
                        wasmOffset: 0,
                    },
                ],
                outputs: [{ name: "out", resourceId: "output-1", byteLength: 4, wasmOffset: 16 }],
                device: "peer:B/local:wasm",
                deadlineMs: 5000,
            };
            const transfers: string[] = [];
            job.onTransfer = (_resourceId, _target, direction, bytes, total) => {
                transfers.push(`${direction}:${bytes}/${total}`);
            };
            const outputs = await remoteA.execute(job, new AbortController().signal);
            expect([...(outputs.get("out") ?? [])]).toEqual([1, 2, 3, 4]);
            expect(transfers.some((value) => value.startsWith("upload:"))).toBe(true);
            expect(transfers.some((value) => value.startsWith("download:"))).toBe(true);

            // provider 缓存代码后，hello 能力里能看到这个 hash。
            await waitFor(() =>
                remoteA
                    .devices()
                    .some((device) => device.peerId === "B" && device.cachedCode.includes(hashBytes(code))),
            );

            const secondUploads: number[] = [];
            const second: RunJob = { ...job, id: "remote-job-1b" };
            second.onTransfer = (_resourceId, _target, direction, _bytes, total) => {
                if (direction === "upload") secondUploads.push(total);
            };
            const secondOutputs = await remoteA.execute(second, new AbortController().signal);
            expect([...(secondOutputs.get("out") ?? [])]).toEqual([1, 2, 3, 4]);
            // 代码命中 provider 缓存，只上传新的输入。
            expect(secondUploads).not.toContain(code.byteLength);
        } finally {
            await remoteA.close();
            await remoteB.close();
        }
    });

    it("keeps the provider code cache when a worker transfers code", { timeout: 15000 }, async () => {
        const { a, b } = await createConnectPair();
        const remoteA = new RemoteCompute({ connect: a, local: new EchoExecutor(), provide: false });
        const remoteB = new RemoteCompute({ connect: b, local: new TransferCodeExecutor(), provide: true });
        try {
            await waitFor(() => remoteA.devices().some((device) => device.peerId === "B"));
            const code = Uint8Array.from([0, 97, 115, 109, 9, 9, 9]);
            const base: RunJob = {
                id: "cache-transfer",
                kind: "wasm",
                codeId: "code-transfer",
                code,
                codeHash: hashBytes(code),
                inputs: [],
                outputs: [{ name: "out", resourceId: "output-transfer", byteLength: 4 }],
                device: "peer:B/local:wasm",
                deadlineMs: 5000,
            };
            let codeUploads = 0;
            const run = async (id: string) => {
                const job: RunJob = { ...base, id };
                job.onTransfer = (_resourceId, _target, direction, _bytes, total) => {
                    if (direction === "upload" && total === code.byteLength) codeUploads++;
                };
                const outputs = await remoteA.execute(job, new AbortController().signal);
                expect([...(outputs.get("out") ?? [])]).toEqual([1, 2, 3, 4]);
            };
            await run("warm");
            await run("cached-1");
            await run("cached-2");
            // 三次任务只应上传一次代码；后续命中 provider 的 codeCache。
            expect(codeUploads).toBe(1);
        } finally {
            await remoteA.close();
            await remoteB.close();
        }
    });

    it("rejects a peer that does not accept remote jobs", { timeout: 15000 }, async () => {
        const { a, b } = await createConnectPair();
        const remoteA = new RemoteCompute({ connect: a, local: new EchoExecutor(), provide: true });
        const remoteB = new RemoteCompute({ connect: b, local: new EchoExecutor(), provide: false });
        try {
            await waitFor(() => remoteA.devices().some((device) => device.peerId === "B") === false);
            const code = Uint8Array.from([1, 2, 3]);
            const job: RunJob = {
                id: "remote-job-2",
                kind: "wasm",
                codeId: "code-2",
                code,
                codeHash: hashBytes(code),
                inputs: [],
                outputs: [{ name: "out", resourceId: "output-2", byteLength: 1 }],
                device: "peer:B/local:wasm",
                deadlineMs: 1000,
            };
            await expect(remoteA.execute(job, new AbortController().signal)).rejects.toThrow();
        } finally {
            await remoteA.close();
            await remoteB.close();
        }
    });
});
