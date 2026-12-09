import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnectPair, waitFor } from "../../../connect/test_utils";
import { HybridExecutor } from "../../../renderer/compute/hybrid";
import { RemoteCompute } from "../../../renderer/compute/remote";
import { compileWasm, runWasm } from "../../../renderer/compute/wasm";
import { DBusTestEnv } from "../../test/utils/dbus_env/dbus-env";
import { compute } from "../compute";
import { type ComputeDevice, type ComputeExecutor, DEFAULT_LIMITS, type RunJob } from "../types";

const BINARY = path.resolve(__dirname, "../../../../test/webbench_app/target/debug/webbench_app");
const GUEST = path.resolve(
    __dirname,
    "../../../../test/webbench/target/wasm32-unknown-unknown/release/webbench_guest.wasm",
);

class NodeWasmExecutor implements ComputeExecutor {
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

    async execute(job: RunJob) {
        return runWasm(
            compileWasm(job.codeHash, job.code),
            job.entrypoint ?? (job.kind === "wasm" ? "run" : "main"),
            job.inputs.map((input) => ({
                name: input.name,
                data: input.data,
                wasmOffset: input.wasmOffset,
            })),
            job.outputs.map((output) => ({
                name: output.name,
                byteLength: output.byteLength,
                wasmOffset: output.wasmOffset,
            })),
        );
    }

    async close() {}
}

function runApp(bus: string, devices: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
        const child = spawn(
            BINARY,
            ["--device", devices, "--samples", "1", "--limit", "8", "--parallel", "4", "--bus", bus],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (data) => {
            stdout += data.toString();
        });
        child.stderr.on("data", (data) => {
            stderr += data.toString();
        });
        child.on("exit", (code) => resolve({ code, stdout, stderr }));
    });
}

function checksumOf(stdout: string): string {
    return /checksum=([0-9a-f]+)/.exec(stdout)?.[1] ?? "";
}

describe.skipIf(!fs.existsSync(BINARY) || !fs.existsSync(GUEST))("webbench app over a remote peer", () => {
    let env: DBusTestEnv;
    let service: compute;
    let remoteA: RemoteCompute;
    let remoteB: RemoteCompute;

    beforeAll(async () => {
        const { a, b } = await createConnectPair();
        const localA = new NodeWasmExecutor();
        const localB = new NodeWasmExecutor();
        remoteA = new RemoteCompute({ connect: a, local: localA, provide: false });
        remoteB = new RemoteCompute({ connect: b, local: localB, provide: true });
        await waitFor(() => remoteA.devices().some((device) => device.peerId === "B"));

        env = new DBusTestEnv();
        await env.start();
        service = new compute(await env.createConnection(), {
            executor: new HybridExecutor(localA, remoteA),
        });
        await service.init();
    });

    afterAll(async () => {
        await service?.dispose();
        await remoteB?.close();
        await env?.stop();
    });

    it("splits tiles across local and peer devices", { timeout: 30000 }, async () => {
        const all = await runApp(env.busAddress, "all");
        expect(all.stderr).toBe("");
        expect(all.code).toBe(0);
        expect(all.stdout).toContain("tiles=8 samples=1");
        expect(all.stdout).toContain("local:wasm jobs=4");
        expect(all.stdout).toContain("peer:B/local:wasm jobs=4");
        expect(all.stdout).toContain("score=");

        const local = await runApp(env.busAddress, "local");
        expect(local.stderr).toBe("");
        expect(local.code).toBe(0);
        expect(local.stdout).toContain("local:wasm jobs=8");
        expect(checksumOf(all.stdout)).not.toBe("");
        expect(checksumOf(all.stdout)).toBe(checksumOf(local.stdout));
    });
});
