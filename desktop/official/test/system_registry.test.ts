import { describe, expect, it } from "vitest";
import type { CpuTopology, Item, ProcessDetail, ProcessInfo, SystemSnapshot } from "../../../src/sys_api/app_control";
import { createHub } from "../src/hub";
import { Registry } from "../src/registry";
import type { RegistrySchema, UserRegistrySchema } from "../src/registry_schema";
import { installSystemRegistry, processItemId, type SystemRegistryOptions } from "../src/system_registry";

function processInfo(overrides: Partial<ProcessInfo> = {}): ProcessInfo {
    return {
        pid: 42,
        ppid: 1,
        startTime: 100,
        uid: 1000,
        name: "demo",
        state: "sleeping",
        cpu: 0,
        cpuTime: 10,
        memory: 1024,
        nice: 0,
        threads: 1,
        ...overrides,
    };
}

function snapshot(processes: ProcessInfo[], time = 1000): SystemSnapshot {
    return {
        time,
        uptime: 50,
        cpu: {
            usage: 10,
            perCpu: [10],
            load: [0.1, 0.2, 0.3],
            breakdown: { user: 5, nice: 0, system: 5, idle: 90, iowait: 0, irq: 0, softirq: 0, steal: 0 },
        },
        memory: {
            total: 1000,
            free: 400,
            available: 500,
            used: 500,
            buffers: 10,
            cached: 100,
            swapTotal: 200,
            swapFree: 150,
            swapUsed: 50,
        },
        processes,
    };
}

const topology: CpuTopology = {
    model: "Test CPU",
    hybrid: false,
    performance: [],
    efficiency: [],
    lowPowerEfficiency: [],
    unknown: [0],
    cores: [{ id: 0, packageId: 0, type: "unknown", siblings: [0], online: true }],
};

function createFixture() {
    let emit: ((value: SystemSnapshot) => void) | undefined;
    let stopCalls = 0;
    let currentSnapshot = snapshot([]);
    const calls = {
        priority: [] as Array<[number, number]>,
        affinity: [] as Array<[number, number[]]>,
        suspend: [] as number[],
        resume: [] as number[],
        kill: [] as number[],
    };
    const details = new Map<number, ProcessDetail>();
    const api = {
        watchSystem(callback: (value: SystemSnapshot) => void) {
            emit = callback;
            return () => {
                stopCalls++;
            };
        },
        getSystemSnapshot: async () => currentSnapshot,
        getCpuTopology: async () => topology,
        getProcessDetail: async (pid: number) => details.get(pid) ?? null,
        getPidTree: async (pid?: number): Promise<Item> => {
            if (pid === 7) {
                return {
                    pid: 7,
                    ppid: 1,
                    name: "demo",
                    memoryUsage: 0,
                    children: [{ pid: 8, ppid: 7, name: "child", memoryUsage: 0, children: [] }],
                };
            }
            return { pid: pid ?? 0, ppid: 0, name: "", memoryUsage: 0, children: [] };
        },
        getPid: (pid: number) => {
            const item: Item = { pid, ppid: 0, name: "", memoryUsage: 0, children: [] };
            return {
                getPidTree: async () => item,
                getAffinity: async () => [0],
                setAffinity: async (cpus: number[]) => {
                    calls.affinity.push([pid, cpus]);
                    const detail = details.get(pid);
                    if (detail) details.set(pid, { ...detail, affinity: [...cpus] });
                },
                setPriority: (priority: number) => calls.priority.push([pid, priority]),
                getPriority: () => 0,
                suspend: () => calls.suspend.push(pid),
                resume: () => calls.resume.push(pid),
                kill: () => calls.kill.push(pid),
            };
        },
    };
    const raw = new Registry<RegistrySchema>();
    const user = new Registry<UserRegistrySchema>();
    const hub = createHub({ raw, view: user, actions: user });
    const system = installSystemRegistry({
        api: api as unknown as SystemRegistryOptions["api"],
        raw,
        user,
        deviceId: "dev",
    });
    return {
        raw,
        user,
        hub,
        system,
        calls,
        details,
        emit: (value: SystemSnapshot) => {
            currentSnapshot = value;
            emit?.(value);
        },
        stopped: () => stopCalls,
    };
}

describe("system registry", () => {
    it("发布初始状态、CPU 拓扑和进程集合，并清理退出的进程", async () => {
        const f = createFixture();
        expect(f.raw.peek("system.dev.cpu")).toBeDefined();
        expect(f.raw.peek("system.dev.memory")).toBeDefined();
        expect(f.raw.peek("system.dev.topology")).toBeDefined();
        expect(f.raw.peek("system.dev.processes")).toEqual([]);

        await Promise.resolve();
        expect(f.raw.peek("system.dev.topology")).toEqual(topology);

        const proc = processInfo();
        f.emit(snapshot([proc], 2000));
        const itemId = processItemId(proc);
        expect(itemId).toBe("42-100");
        expect(f.raw.peek("system.dev.time")).toBe(2000);
        expect(f.raw.peek("system.dev.uptime")).toBe(50);
        expect(f.raw.peek("system.dev.cpu")?.usage).toBe(10);
        expect(f.raw.peek("system.dev.memory")?.used).toBe(500);
        expect(f.raw.peek("system.dev.processes")).toEqual([itemId]);
        expect((f.raw.peek as (key: string) => unknown)(`system.dev.processes.${itemId}`)).toEqual(proc);
        expect((f.raw.peek as (key: string) => unknown)(`system.dev.processes.${itemId}.detail`)).toBeNull();
        expect(f.user.peek("system.dev.processes" as "system[].processes")).toEqual([itemId]);
        expect(f.user.hasSetCallback(`system.dev.processes.${itemId}.kill`)).toBe(true);

        const updated = { ...proc, name: "renamed", cpu: 25 };
        f.emit(snapshot([updated], 3000));
        expect((f.raw.peek as (key: string) => unknown)(`system.dev.processes.${itemId}`)).toEqual(updated);
        expect(f.raw.peek("system.dev.processes")).toEqual([itemId]);

        f.emit(snapshot([], 4000));
        expect(f.raw.peek("system.dev.processes")).toEqual([]);
        expect(f.raw.has(`system.dev.processes.${itemId}`)).toBe(false);
        expect(f.raw.has(`system.dev.processes.${itemId}.detail`)).toBe(false);
        expect(f.user.hasSetCallback(`system.dev.processes.${itemId}.kill`)).toBe(false);

        f.system.dispose();
        expect(f.stopped()).toBe(1);
    });

    it("进程详情与控制动作调用 appControl，并及时清理", async () => {
        const f = createFixture();
        const proc = processInfo({ pid: 7, startTime: 5 });
        const detail: ProcessDetail = {
            pid: 7,
            cmdline: ["demo"],
            cgroup: "/demo",
            affinity: [0, 1],
            exe: "/bin/demo",
        };
        f.details.set(7, detail);
        f.emit(snapshot([proc], 2000));
        const itemId = processItemId(proc);

        const invoke = (suffix: string, value: unknown) =>
            f.user.invokeAction(`system.dev.processes.${itemId}.${suffix}` as never, value, "user");
        const detailKey = `system.dev.processes.${itemId}.detail` as "system[].processes[].detail";

        await expect(invoke("inspect", true)).resolves.toBe(true);
        expect(f.raw.peek(detailKey)).toEqual(detail);

        await invoke("priority", 5);
        expect(f.calls.priority).toEqual([[7, 5]]);
        await invoke("priority", 100);
        expect(f.calls.priority).toEqual([[7, 5]]);

        await invoke("affinity", [2, 3]);
        expect(f.calls.affinity).toEqual([[7, [2, 3]]]);
        expect(f.raw.peek(detailKey)?.affinity).toEqual([2, 3]);

        await invoke("suspend", true);
        await invoke("resume", true);
        await invoke("kill", true);
        expect(f.calls.suspend).toEqual([7]);
        expect(f.calls.resume).toEqual([7]);
        expect(f.calls.kill).toEqual([7]);

        await invoke("killTree", true);
        expect(f.calls.kill).toEqual([7, 8, 7]);

        f.emit(snapshot([], 3000));
        await invoke("suspend", true);
        expect(f.calls.suspend).toEqual([7]);
    });

    it("system.refresh 立即读取新快照与拓扑", async () => {
        const f = createFixture();
        const proc = processInfo();
        f.emit(snapshot([proc], 2000));

        await expect(f.user.invokeAction("system.dev.refresh" as never, true, "user")).resolves.toBe(true);
        expect(f.raw.peek("system.dev.processes")).toEqual([processItemId(proc)]);
    });
});
