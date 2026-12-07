import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createConnectPair, waitFor } from "../../../connect/test_utils";
import { HybridExecutor } from "../../../renderer/compute/hybrid";
import { RemoteCompute } from "../../../renderer/compute/remote";
import { DBusTestEnv } from "../../test/utils/dbus_env/dbus-env";
import { compute } from "../compute";
import { type ComputeDevice, type ComputeExecutor, DEFAULT_LIMITS, type RunJob } from "../types";

const BINARY = path.resolve(__dirname, "../../../../test/compute_app/target/debug/compute_app");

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

    async execute(job: RunJob) {
        const outputs = new Map<string, Uint8Array>();
        for (const output of job.outputs) {
            const input = job.inputs[0]?.data ?? new Uint8Array(output.byteLength);
            const data = new Uint8Array(output.byteLength);
            data.set(input.subarray(0, output.byteLength));
            outputs.set(output.name, data);
        }
        return outputs;
    }

    async close() {}
}

describe.skipIf(!fs.existsSync(BINARY))("rust compute app over remote peer", () => {
    let env: DBusTestEnv;
    let service: compute;
    let remoteA: RemoteCompute;
    let remoteB: RemoteCompute;

    beforeAll(async () => {
        const { a, b } = await createConnectPair();
        const localA = new EchoExecutor();
        const localB = new EchoExecutor();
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
        await env.stop();
    });

    it("runs a peer job from the Rust app", { timeout: 20000 }, async () => {
        const child = spawn(BINARY, ["--device", "peer", "--runs", "1", "--size", "1024"], {
            env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: env.busAddress },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (data) => {
            stdout += data.toString();
        });
        child.stderr.on("data", (data) => {
            stderr += data.toString();
        });
        const code = await new Promise<number | null>((resolve) => child.on("exit", resolve));
        expect(stderr).toBe("");
        expect(code).toBe(0);
        expect(stdout).toContain("peer:B/local:wasm");
        expect(stdout).toContain("[remote]");
        expect(stdout).toContain("summary");
    });
});
