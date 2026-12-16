/**
 * 系统监控与进程控制的 registry 适配层。
 *
 * - 周期性通过 `MSysApi.appControl.watchSystem()` 采样 CPU/内存/进程，写入 `system.<dev>.*`；
 * - CPU 拓扑启动时读取一次，也可用 `system.<dev>.refresh` 刷新；
 * - 进程项按 `<pid>-<startTime>` 标识，进程退出后删除 item、detail、动作回调并更新列表；
 * - 进程详情按需用 `.inspect` 读取；控制动作直接调用 appControl 的 pid 接口，结果由后续采样观测。
 */

import type { DesktopApi } from "../../../src/desktop-api";
import type { CpuInfo, CpuTopology, MemoryInfo, ProcessInfo, SystemSnapshot } from "../../../src/sys_api/app_control";
import type { Registry } from "./registry";
import type { id, RegistrySchema, UserRegistrySchema } from "./registry_schema";

export type SystemRegistryOptions = {
    api: DesktopApi["MSysApi"]["appControl"];
    raw: Registry<RegistrySchema>;
    user: Registry<UserRegistrySchema>;
    deviceId: string;
    /** 采样间隔，毫秒；默认 1000 */
    interval?: number;
};

type ProcessEntry = {
    itemId: string;
    info: ProcessInfo;
};

const DEFAULT_INTERVAL = 1000;

const EMPTY_CPU: CpuInfo = { usage: null, perCpu: [], load: [0, 0, 0], breakdown: null };
const EMPTY_MEMORY: MemoryInfo = {
    total: 0,
    free: 0,
    available: 0,
    used: 0,
    buffers: 0,
    cached: 0,
    swapTotal: 0,
    swapFree: 0,
    swapUsed: 0,
};
const EMPTY_TOPOLOGY: CpuTopology = {
    model: "",
    hybrid: false,
    performance: [],
    efficiency: [],
    lowPowerEfficiency: [],
    unknown: [],
    cores: [],
};

export function processItemId(info: Pick<ProcessInfo, "pid" | "startTime">): string {
    return `${info.pid}-${info.startTime}`;
}

function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (a === undefined || b === undefined) return false;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

export function installSystemRegistry(op: SystemRegistryOptions) {
    const { api, raw, user, deviceId } = op;
    const key = <K extends keyof RegistrySchema & string>(template: K, ...ids: string[]) =>
        raw.buildVarId(template, [deviceId, ...ids]);
    const userKey = <K extends keyof UserRegistrySchema & string>(template: K, ...ids: string[]) =>
        user.buildVarId(template, [deviceId, ...ids]);

    const processes = new Map<number, ProcessEntry>();
    let processIds: id<"system[].processes[]">[] = [];
    let stopped = false;

    function setIfChanged<K extends keyof RegistrySchema & string>(id: K, value: RegistrySchema[K]) {
        if (raw.has(id) && sameValue(raw.peek(id), value)) return;
        raw.setData(id, value);
    }

    function isCurrent(pid: number, itemId: string) {
        return processes.get(pid)?.itemId === itemId;
    }

    async function refreshProcessDetail(pid: number, itemId: string) {
        if (!isCurrent(pid, itemId)) return;
        const detail = await api.getProcessDetail(pid);
        if (!isCurrent(pid, itemId)) return;
        raw.setData(key("system[].processes[].detail", itemId), detail);
    }

    function clearProcessCallbackKeys(itemId: string) {
        user.deleteSetCallback(userKey("system[].processes[].inspect", itemId));
        user.deleteSetCallback(userKey("system[].processes[].affinity", itemId));
        user.deleteSetCallback(userKey("system[].processes[].priority", itemId));
        user.deleteSetCallback(userKey("system[].processes[].suspend", itemId));
        user.deleteSetCallback(userKey("system[].processes[].resume", itemId));
        user.deleteSetCallback(userKey("system[].processes[].kill", itemId));
        user.deleteSetCallback(userKey("system[].processes[].killTree", itemId));
    }

    function installProcessActions(pid: number, itemId: string) {
        user.setSetCallback(userKey("system[].processes[].inspect", itemId), async (value) => {
            if (!value) return;
            await refreshProcessDetail(pid, itemId);
        });
        user.setSetCallback(userKey("system[].processes[].affinity", itemId), async (value) => {
            if (!Array.isArray(value) || value.length === 0) return;
            const cpus = value.filter(
                (cpu): cpu is number => typeof cpu === "number" && Number.isInteger(cpu) && cpu >= 0,
            );
            if (cpus.length !== value.length) return;
            if (!isCurrent(pid, itemId)) return;
            await api.getPid(pid).setAffinity(cpus);
            await refreshProcessDetail(pid, itemId);
        });
        user.setSetCallback(userKey("system[].processes[].priority", itemId), (value) => {
            if (typeof value !== "number" || !Number.isInteger(value) || value < -20 || value > 19) return;
            if (!isCurrent(pid, itemId)) return;
            api.getPid(pid).setPriority(value);
        });
        user.setSetCallback(userKey("system[].processes[].suspend", itemId), (value) => {
            if (!value || !isCurrent(pid, itemId)) return;
            api.getPid(pid).suspend();
        });
        user.setSetCallback(userKey("system[].processes[].resume", itemId), (value) => {
            if (!value || !isCurrent(pid, itemId)) return;
            api.getPid(pid).resume();
        });
        user.setSetCallback(userKey("system[].processes[].kill", itemId), (value) => {
            if (!value || !isCurrent(pid, itemId)) return;
            api.getPid(pid).kill();
        });
        user.setSetCallback(userKey("system[].processes[].killTree", itemId), async (value) => {
            if (!value || !isCurrent(pid, itemId)) return;
            const tree = await api.getPidTree(pid);
            if (!isCurrent(pid, itemId)) return;
            const kill = (item: { pid: number; children: typeof tree.children }) => {
                for (const child of item.children) kill(child);
                try {
                    api.getPid(item.pid).kill();
                } catch {
                    /* 已经退出 */
                }
            };
            kill(tree);
        });
    }

    function removeProcess(pid: number, entry: ProcessEntry) {
        processes.delete(pid);
        const itemId = entry.itemId;
        raw.deleteData(key("system[].processes[]", itemId));
        raw.deleteData(key("system[].processes[].detail", itemId));
        clearProcessCallbackKeys(itemId);
    }

    function publishProcesses(list: ProcessInfo[]) {
        const seen = new Set<number>();
        for (const info of list) {
            seen.add(info.pid);
            const itemId = processItemId(info);
            const existing = processes.get(info.pid);
            if (existing && existing.itemId !== itemId) removeProcess(info.pid, existing);
            const entry = processes.get(info.pid);
            if (!entry) {
                processes.set(info.pid, { itemId, info });
                raw.setData(key("system[].processes[]", itemId), info);
                raw.setData(key("system[].processes[].detail", itemId), null);
                installProcessActions(info.pid, itemId);
            } else if (!sameValue(entry.info, info)) {
                entry.info = info;
                raw.setData(key("system[].processes[]", itemId), info);
            }
        }
        for (const [pid, entry] of [...processes]) {
            if (!seen.has(pid)) removeProcess(pid, entry);
        }
        const nextIds = list.map((info) => processItemId(info) as id<"system[].processes[]">);
        if (!sameValue(processIds, nextIds)) {
            processIds = nextIds;
            raw.setData(key("system[].processes"), nextIds);
        }
    }

    function publishSnapshot(snapshot: SystemSnapshot) {
        if (stopped) return;
        setIfChanged(key("system[].time"), snapshot.time);
        setIfChanged(key("system[].uptime"), snapshot.uptime);
        setIfChanged(key("system[].cpu"), snapshot.cpu);
        setIfChanged(key("system[].memory"), snapshot.memory);
        publishProcesses(snapshot.processes);
    }

    raw.setData(key("system[].time"), 0);
    raw.setData(key("system[].uptime"), 0);
    raw.setData(key("system[].cpu"), EMPTY_CPU);
    raw.setData(key("system[].memory"), EMPTY_MEMORY);
    raw.setData(key("system[].topology"), EMPTY_TOPOLOGY);
    raw.setData(key("system[].processes"), []);

    user.setSetCallback(userKey("system[].refresh"), async (value) => {
        if (!value) return;
        const [topology, snapshot] = await Promise.all([api.getCpuTopology(), api.getSystemSnapshot()]);
        if (stopped) return;
        setIfChanged(key("system[].topology"), topology);
        publishSnapshot(snapshot);
    });

    void api
        .getCpuTopology()
        .then((topology) => {
            if (!stopped) setIfChanged(key("system[].topology"), topology);
        })
        .catch((error) => console.warn("[system] 读取 CPU 拓扑失败", error));

    const stopWatch = api.watchSystem((snapshot) => publishSnapshot(snapshot), {
        interval: op.interval ?? DEFAULT_INTERVAL,
    });

    return {
        dispose() {
            if (stopped) return;
            stopped = true;
            stopWatch();
        },
    };
}
