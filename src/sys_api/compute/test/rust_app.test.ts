import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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

describe.skipIf(!fs.existsSync(BINARY))("rust compute app", () => {
    let env: DBusTestEnv;
    let service: compute;

    beforeAll(async () => {
        env = new DBusTestEnv();
        await env.start();
        service = new compute(await env.createConnection(), { executor: new EchoExecutor() });
        await service.init();
    });

    afterAll(async () => {
        await service?.dispose();
        await env.stop();
    });

    it("runs local jobs and prints timing", { timeout: 20000 }, async () => {
        const child = spawn(BINARY, ["--device", "local", "--runs", "2", "--size", "1024"], {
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
        expect(stdout).toContain("device local:wasm");
        expect(stdout).toContain("[local]");
        expect(stdout).toContain("summary");
    });
});
