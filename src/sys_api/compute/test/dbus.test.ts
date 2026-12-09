import { dbusClient, type dbusInterface, type dbusIO } from "myde-dbus";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DBusTestEnv } from "../../test/utils/dbus_env/dbus-env";
import { compute } from "../compute";
import { type ComputeDevice, type ComputeExecutor, DEFAULT_LIMITS, type RunJob } from "../types";
import { dictVar, optionValue, variant, type WireDict, type WireDictLike } from "../wire";

class FakeExecutor implements ComputeExecutor {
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

const MANAGER_IFACE = "org.myde.Compute.Manager";
const SESSION_IFACE = "org.myde.Compute.Session";
const RESOURCE_IFACE = "org.myde.Compute.Resource";
const JOB_IFACE = "org.myde.Compute.Job";

function text(dict: WireDictLike, key: string): string {
    const entry = optionValue(dict, key);
    expect(entry?.signature).toBeTruthy();
    return (entry?.value as unknown[] | undefined)?.[0] as string;
}

describe("compute dbus service", () => {
    let env: DBusTestEnv;
    let service: compute;
    let client: dbusClient;
    let manager: dbusInterface;

    beforeAll(async () => {
        env = new DBusTestEnv();
        await env.start();
        const serviceIo: dbusIO = await env.createConnection();
        service = new compute(serviceIo, { executor: new FakeExecutor() });
        await service.init();

        const clientIo = await env.createConnection();
        const dbus = new dbusClient({ io: clientIo });
        client = dbus;
        const bus = await dbus.getService("org.myde.Compute");
        const object = await bus.getObject("/org/myde/Compute");
        manager = await object.getInterface(MANAGER_IFACE);
    });

    afterAll(async () => {
        await service?.dispose();
        await env.stop();
    });

    it("exposes capabilities and limits", async () => {
        const [info] = await manager.call("GetInfo").as<"a{sv}">();
        expect(optionValue(info, "capabilities")?.signature).toBe("as");
        const limits = optionValue(info, "limits");
        expect(limits?.signature).toBe("a{sv}");
        const limitDict = (limits?.value as unknown[] | undefined)?.[0] as WireDict;
        expect((optionValue(limitDict, "maxResourceTtlMs")?.value as unknown[] | undefined)?.[0]).toBe(
            7 * 24 * 3600 * 1000,
        );
    });

    it("runs a wasm job over dbus", async () => {
        const [sessionPath] = await manager
            .call("CreateSession", "a{sv}", [
                ["backends", variant("as", ["wasm"])],
                ["idleTtlMs", variant("u", 60_000)],
            ] as never)
            .as<"o">();
        const sessionObject = await (await client.getService("org.myde.Compute")).getObject(sessionPath);
        const session = await sessionObject.getInterface(SESSION_IFACE);

        const [codePath] = await session
            .call(
                "CreateResource",
                "a{sv}ay",
                [
                    ["kind", variant("s", "wasm")],
                    ["name", variant("s", "code")],
                    ["ttlMs", variant("u", 60_000)],
                ] as never,
                Array.from([0, 97, 115, 109]) as never,
            )
            .as<"o">();
        const [inputPath] = await session
            .call(
                "CreateResource",
                "a{sv}ay",
                [
                    ["kind", variant("s", "buffer")],
                    ["name", variant("s", "in")],
                    ["ttlMs", variant("u", 60_000)],
                ] as never,
                [1, 2, 3] as never,
            )
            .as<"o">();

        const request: WireDict = [
            ["kind", variant("s", "wasm")],
            ["code", variant("o", codePath)],
            [
                "inputs",
                variant("aa{sv}", [
                    [
                        ["resource", variant("o", inputPath)],
                        ["name", variant("s", "in")],
                        ["wasmOffset", variant("u", 0)],
                    ],
                ]),
            ],
            [
                "outputs",
                variant("aa{sv}", [
                    [
                        ["name", variant("s", "out")],
                        ["byteLength", variant("t", 3n)],
                        ["wasmOffset", variant("u", 16)],
                        ["ttlMs", variant("u", 60_000)],
                    ],
                ]),
            ],
            ["options", dictVar([["deadlineMs", variant("u", 10_000)]])],
        ];

        const [jobPath] = await session.call("Submit", "a{sv}", request as never).as<"o">();
        const jobObject = await (await client.getService("org.myde.Compute")).getObject(jobPath);
        const job = await jobObject.getInterface(JOB_IFACE);

        await vi.waitFor(
            async () => {
                const [state] = await job.call("GetState").as<"a{sv}">();
                expect(text(state, "state")).toBe("succeeded");
            },
            { timeout: 5000 },
        );

        const [outputs] = await job.call("GetOutputs").as<"ao">();
        expect(outputs).toHaveLength(1);
        const outputObject = await (await client.getService("org.myde.Compute")).getObject(outputs[0]);
        const output = await outputObject.getInterface(RESOURCE_IFACE);
        const [bytes] = await output.call("Read", "tt", 0n, 3n).as<"ay">();
        expect(bytes).toEqual([1, 2, 3]);

        const [alive] = await session.call("ResourceAlive", "o", outputs[0]).as<"b">();
        expect(alive).toBe(true);
        await output.call("Release", "b", false).await();
        const [aliveAfter] = await session.call("ResourceAlive", "o", outputs[0]).as<"b">();
        expect(aliveAfter).toBe(false);

        const [jobs] = await session.call("GetJobs").as<"aa{sv}">();
        expect(jobs).toHaveLength(1);
        expect(text(jobs[0], "state")).toBe("succeeded");

        await session.call("Close").await();
    });

    it("builds a resource with Append and Finish", async () => {
        const [sessionPath] = await manager
            .call("CreateSession", "a{sv}", [
                ["backends", variant("as", ["wasm"])],
                ["idleTtlMs", variant("u", 60_000)],
            ] as never)
            .as<"o">();
        const sessionObject = await (await client.getService("org.myde.Compute")).getObject(sessionPath);
        const session = await sessionObject.getInterface(SESSION_IFACE);

        const [resourcePath] = await session
            .call(
                "CreateResource",
                "a{sv}ay",
                [
                    ["kind", variant("s", "buffer")],
                    ["name", variant("s", "built")],
                    ["ttlMs", variant("u", 60_000)],
                    ["size", variant("t", 3n)],
                ] as never,
                [] as never,
            )
            .as<"o">();
        const resourceObject = await (await client.getService("org.myde.Compute")).getObject(resourcePath);
        const resource = await resourceObject.getInterface(RESOURCE_IFACE);
        await resource.call("Append", "tay", 0n, [1, 2, 3] as never).await();
        await resource.call("Finish").await();

        const [info] = await resource.call("GetInfo").as<"a{sv}">();
        expect(text(info, "state")).toBe("ready");
        const [bytes] = await resource.call("Read", "tt", 0n, 3n).as<"ay">();
        expect(bytes).toEqual([1, 2, 3]);

        await resource.call("Release", "b", false).await();
        await session.call("Close").await();
    });

    it("lists devices", async () => {
        const [devices] = await manager.call("ListDevices").as<"aa{sv}">();
        expect(devices).toHaveLength(2);
        expect(devices.map((device) => text(device, "id"))).toEqual(["local:wasm", "local:gpu0"]);
    });

    it("rejects an empty backend list", async () => {
        await expect(
            manager.call("CreateSession", "a{sv}", [["backends", variant("as", [])]] as never).as<"o">(),
        ).rejects.toThrow();
    });
});
