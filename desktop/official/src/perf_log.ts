import type { NativeFsNamespace, SystemSnapshot } from "../../../src/desktop-api";
import type { WaylandServer } from "../../../src/wayland";
import { type Registry, buildLocalKey } from "./registry";
import type { RegistrySchema } from "./registry_schema";

const PERF_DIR = "perf";
const RETENTION_MS = 72 * 60 * 60 * 1000;
const SAMPLE_MS = 5 * 60 * 1000;
const FULL_PERCENT = 99.5;
/** 放电/充电预测最多回看多久，避免很久以前的速度主导结果 */
const PREDICT_WINDOW_MS = 12 * 60 * 60 * 1000;
/** 使用时长只统计连续记录；超过这个空档说明桌面没在跑或系统睡过了 */
const MAX_USAGE_GAP_MS = 10 * 60 * 1000;

export type PerfBattery = {
    percent: number;
    charging: boolean;
};

export type PerfScreen = {
    /** 物理选择的刷新率，Hz */
    refresh: number;
    /** 屏幕是否点亮 */
    on: boolean;
};

export type PerfForeground = {
    handle: string;
    appid: string;
    title: string;
} | null;

export type PerfState = {
    battery: PerfBattery | null;
    lid: boolean;
    wifi: { ssid: string } | null;
    bt: { address: string; name: string }[];
    screen: PerfScreen;
    /** power-profiles-daemon 的当前模式；不可用时为 null */
    profile: string | null;
    /** 聚焦屏的当前窗口；只记录创建/关闭，同屏焦点切换靠 5min checkpoint 修正 */
    fg: PerfForeground;
};

export type PerfSampleRecord = {
    kind: "sample";
    t: number;
    cpu: { all: number; cores: number[] } | null;
    mem: number | null;
    st: PerfState;
};

export type PerfCheckpointRecord = {
    kind: "checkpoint";
    t: number;
    st: PerfState;
};

export type PerfEventRecord = {
    [K in keyof PerfState]: {
        kind: "event";
        t: number;
        field: K;
        value: PerfState[K];
    };
}[keyof PerfState];

export type PerfRecord = PerfSampleRecord | PerfCheckpointRecord | PerfEventRecord;

export type BatteryPoint = {
    t: number;
    percent: number;
    charging: boolean;
};

export type BatteryPrediction =
    | { kind: "discharging"; remainingMs: number }
    | { kind: "charging"; remainingMs: number }
    | { kind: "full"; remainingMs: 0 };

export type BatteryReport = {
    now: number;
    current: PerfBattery | null;
    lastFullAt: number | null;
    /** 上次充满后累计处于放电状态的时间；没有充满记录时为 null */
    usedSinceFullMs: number | null;
    prediction: BatteryPrediction | null;
    points: BatteryPoint[];
};

type BatteryHistory = {
    lastFullAt: number | null;
    usedSinceFullMs: number;
    lastT: number | null;
    lastPercent: number | null;
    lastCharging: boolean | null;
};

function emptyBatteryHistory(): BatteryHistory {
    return {
        lastFullAt: null,
        usedSinceFullMs: 0,
        lastT: null,
        lastPercent: null,
        lastCharging: null,
    };
}

export type WatchSystem = (
    callback: (snapshot: SystemSnapshot) => void,
    options?: { interval?: number; signal?: AbortSignal },
) => () => void;

export type PerfLogOptions = {
    namespace: NativeFsNamespace;
    watchSystem: WatchSystem;
    registry: Registry<RegistrySchema>;
    deviceId: string;
    server: WaylandServer;
    getScreen: () => PerfScreen;
    getForeground: () => PerfForeground;
    isCurrentWindow: (handle: string) => boolean;
    now?: () => number;
};

function emptyState(): PerfState {
    return {
        battery: null,
        lid: false,
        wifi: null,
        bt: [],
        screen: { refresh: 0, on: true },
        profile: null,
        fg: null,
    };
}

function cloneState(state: PerfState): PerfState {
    return {
        battery: state.battery ? { ...state.battery } : null,
        lid: state.lid,
        wifi: state.wifi ? { ...state.wifi } : null,
        bt: state.bt.map((item) => ({ ...item })),
        screen: { ...state.screen },
        profile: state.profile,
        fg: state.fg ? { ...state.fg } : null,
    };
}

function sameValue(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
    try {
        return JSON.stringify(a) === JSON.stringify(b);
    } catch {
        return false;
    }
}

function dayKey(t: number): string {
    const date = new Date(t);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function perfPath(name: string): string {
    return `${PERF_DIR}/${name}`;
}

function roundPercent(value: number): number {
    return Math.round(value * 10) / 10;
}

function applyEvent(state: PerfState, event: PerfEventRecord): void {
    switch (event.field) {
        case "battery":
            state.battery = event.value ? { ...event.value } : null;
            break;
        case "lid":
            state.lid = event.value;
            break;
        case "wifi":
            state.wifi = event.value ? { ...event.value } : null;
            break;
        case "bt":
            state.bt = event.value.map((item) => ({ ...item }));
            break;
        case "screen":
            state.screen = { ...event.value };
            break;
        case "profile":
            state.profile = event.value;
            break;
        case "fg":
            state.fg = event.value ? { ...event.value } : null;
            break;
    }
}

/** 找到 `t` 时刻的状态：最近一个 checkpoint/sample 加上之后的事件 */
export function stateAt(records: PerfRecord[], t: number): PerfState | null {
    let baseIndex = -1;
    for (let index = 0; index < records.length; index++) {
        const record = records[index];
        if ((record.kind === "sample" || record.kind === "checkpoint") && record.t <= t) baseIndex = index;
    }
    if (baseIndex < 0) return null;
    const base = records[baseIndex] as PerfSampleRecord | PerfCheckpointRecord;
    const state = cloneState(base.st);
    for (let index = baseIndex + 1; index < records.length; index++) {
        const record = records[index];
        if (record.kind === "event" && record.t <= t) applyEvent(state, record);
    }
    return state;
}

function pushBatteryPoint(points: BatteryPoint[], battery: PerfBattery | null, t: number): void {
    if (!battery) return;
    const previous = points[points.length - 1];
    if (previous && previous.t === t) {
        previous.percent = battery.percent;
        previous.charging = battery.charging;
        return;
    }
    points.push({ t, percent: battery.percent, charging: battery.charging });
}

function batteryPoints(records: PerfRecord[], since: number): BatteryPoint[] {
    const points: BatteryPoint[] = [];
    for (const record of records) {
        if (record.t < since) continue;
        if (record.kind === "event") {
            if (record.field === "battery") pushBatteryPoint(points, record.value, record.t);
        } else {
            pushBatteryPoint(points, record.st.battery, record.t);
        }
    }
    return points;
}

function dedupePoints(points: BatteryPoint[]): BatteryPoint[] {
    const result: BatteryPoint[] = [];
    for (const point of points) {
        const previous = result[result.length - 1];
        if (previous && previous.percent === point.percent && previous.charging === point.charging) continue;
        result.push(point);
    }
    return result;
}

function slopePerHour(points: BatteryPoint[]): number | null {
    if (points.length < 2) return null;
    const start = points[0].t;
    let sumX = 0;
    let sumY = 0;
    let sumXX = 0;
    let sumXY = 0;
    for (const point of points) {
        const x = (point.t - start) / 3_600_000;
        sumX += x;
        sumY += point.percent;
        sumXX += x * x;
        sumXY += x * point.percent;
    }
    const count = points.length;
    const denominator = count * sumXX - sumX * sumX;
    if (denominator <= 0) return null;
    return (count * sumXY - sumX * sumY) / denominator;
}

function predictBattery(points: BatteryPoint[], current: PerfBattery, now: number): BatteryPrediction | null {
    if (current.percent >= FULL_PERCENT && !current.charging) {
        return { kind: "full", remainingMs: 0 };
    }

    const segment: BatteryPoint[] = [];
    for (let index = points.length - 1; index >= 0; index--) {
        const point = points[index];
        if (now - point.t > PREDICT_WINDOW_MS) break;
        if (current.charging) {
            if (!point.charging || point.percent >= FULL_PERCENT) break;
        } else if (point.charging || point.percent >= FULL_PERCENT) {
            break;
        }
        segment.unshift(point);
    }
    if (segment.length < 2) return null;
    const span = segment[segment.length - 1].t - segment[0].t;
    if (span < 10 * 60 * 1000) return null;

    const slope = slopePerHour(segment);
    if (slope === null || !Number.isFinite(slope)) return null;
    if (current.charging) {
        if (slope <= 0.05) return null;
        const remainingHours = (100 - current.percent) / slope;
        if (!Number.isFinite(remainingHours)) return null;
        return { kind: "charging", remainingMs: Math.max(0, remainingHours * 3_600_000) };
    }
    const dropRate = -slope;
    if (dropRate <= 0.05) return null;
    const remainingHours = current.percent / dropRate;
    if (!Number.isFinite(remainingHours)) return null;
    return { kind: "discharging", remainingMs: Math.max(0, remainingHours * 3_600_000) };
}

function usedSinceFull(points: BatteryPoint[], lastFullAt: number | null, now: number): number | null {
    if (lastFullAt === null) return null;
    let used = 0;
    for (let index = 0; index < points.length; index++) {
        const point = points[index];
        const start = Math.max(point.t, lastFullAt);
        const end = points[index + 1]?.t ?? now;
        if (end <= start) continue;
        if (end - start > MAX_USAGE_GAP_MS) continue;
        if (!point.charging && point.percent < FULL_PERCENT) used += end - start;
    }
    return used;
}

/** 从 72h 记录中算电池摘要；纯函数，设置页和测试共用 */
export function computeBatteryReport(records: PerfRecord[], now: number): BatteryReport {
    const since = now - RETENTION_MS;
    const points = batteryPoints(records, since);
    const currentState = stateAt(records, now);
    const current = currentState?.battery ?? points[points.length - 1] ?? null;

    let lastFullAt: number | null = null;
    for (const point of points) {
        if (point.percent >= FULL_PERCENT && !point.charging) lastFullAt = point.t;
    }

    const prediction = current ? predictBattery(points, current, now) : null;
    return {
        now,
        current,
        lastFullAt,
        usedSinceFullMs: usedSinceFull(points, lastFullAt, now),
        prediction,
        points: dedupePoints(points),
    };
}

/**
 * 72h 滚动性能日志。
 *
 * 每 5min 写 sample（同时是状态 checkpoint），状态变化时写 field/value 事件。
 * 查询任意时刻先找 `<= t` 的 checkpoint，再回放之后的事件，所以老的记录可以按窗口裁掉。
 */
export class PerfLog {
    private records: PerfRecord[] = [];
    private state: PerfState = emptyState();
    private batteryHistory: BatteryHistory = emptyBatteryHistory();
    private readonly listeners = new Set<() => void>();
    private readonly trackedForeground = new Set<string>();
    private readonly unsubs: (() => void)[] = [];
    private queue: Promise<void> = Promise.resolve();
    private stopWatch: (() => void) | undefined;
    private syncTimer: ReturnType<typeof setTimeout> | undefined;
    private screenRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;
    private ready = false;

    constructor(private readonly op: PerfLogOptions) {}

    private now(): number {
        return this.op.now?.() ?? Date.now();
    }

    async init(): Promise<void> {
        if (this.ready || this.disposed) return;
        this.state = emptyState();
        this.state.screen = this.op.getScreen();
        this.state.fg = this.op.getForeground();
        if (this.state.fg) this.trackedForeground.add(this.state.fg.handle);

        await this.load();
        this.prune();
        // state.json 丢失时，用 72h 日志里的充满记录恢复摘要
        if (this.batteryHistory.lastFullAt === null) {
            const restored = computeBatteryReport(this.records, this.now());
            if (restored.lastFullAt !== null) {
                this.batteryHistory.lastFullAt = restored.lastFullAt;
                this.batteryHistory.usedSinceFullMs = restored.usedSinceFullMs ?? 0;
            }
        }
        await this.append({ kind: "checkpoint", t: this.now(), st: cloneState(this.state) });
        this.subscribeSources();
        this.syncFromRegistry();
        this.startSampling();
        // 屏幕初始化是异步的，首屏刷新率可能在 init 之后才就绪
        this.screenRefreshTimer = setTimeout(() => {
            this.screenRefreshTimer = undefined;
            if (!this.disposed) this.refreshScreen();
        }, 3000);
        this.ready = true;
    }

    dispose(): void {
        this.disposed = true;
        this.stopWatch?.();
        this.stopWatch = undefined;
        if (this.syncTimer) clearTimeout(this.syncTimer);
        this.syncTimer = undefined;
        if (this.screenRefreshTimer) clearTimeout(this.screenRefreshTimer);
        this.screenRefreshTimer = undefined;
        for (const unsub of this.unsubs.splice(0)) unsub();
        this.listeners.clear();
    }

    subscribe(callback: () => void): () => void {
        this.listeners.add(callback);
        return () => this.listeners.delete(callback);
    }

    batteryReport(): BatteryReport {
        const report = computeBatteryReport(this.records, this.now());
        // 充满时间可能早于 72h 日志窗口，持久化的摘要优先；日志里更晚的充满则用日志
        const historyFull = this.batteryHistory.lastFullAt;
        if (historyFull !== null && (report.lastFullAt === null || historyFull >= report.lastFullAt)) {
            report.lastFullAt = historyFull;
            report.usedSinceFullMs = this.batteryHistory.usedSinceFullMs;
        }
        return report;
    }

    /** 当前状态；设置页或其他地方需要读取日志时也可以用 */
    getState(): PerfState {
        return cloneState(this.state);
    }

    /** 读取 72h 内的全部记录（按时间顺序） */
    getRecords(): PerfRecord[] {
        return this.records.map((record): PerfRecord => {
            if (record.kind === "event") return record;
            if (record.kind === "sample") {
                return { kind: "sample", t: record.t, cpu: record.cpu, mem: record.mem, st: cloneState(record.st) };
            }
            return { kind: "checkpoint", t: record.t, st: cloneState(record.st) };
        });
    }

    /** 屏幕开关/刷新率变化时由桌面调用 */
    refreshScreen(): void {
        if (this.disposed) return;
        this.setField("screen", this.op.getScreen());
    }

    private startSampling(): void {
        this.stopWatch = this.op.watchSystem(
            (snapshot) => {
                if (this.disposed) return;
                // 第一次采样的 CPU 是 null，启动 checkpoint 已经写过状态，跳过
                if (snapshot.cpu.usage === null) return;
                this.syncFromRegistry();
                this.trackBattery(this.state.battery, snapshot.time);
                this.state.fg = this.op.getForeground();
                if (this.state.fg) this.trackedForeground.add(this.state.fg.handle);
                this.append({
                    kind: "sample",
                    t: snapshot.time,
                    cpu: {
                        all: roundPercent(snapshot.cpu.usage),
                        cores: snapshot.cpu.perCpu.map((value) => (value === null ? 0 : roundPercent(value))),
                    },
                    mem: snapshot.memory.used,
                    st: cloneState(this.state),
                });
            },
            { interval: SAMPLE_MS },
        );
    }

    private subscribeSources(): void {
        this.unsubs.push(
            this.op.registry.onAny((id) => {
                if (!this.isRelevantKey(id)) return;
                this.scheduleSync();
            }),
        );
        this.unsubs.push(
            this.op.server.on("window.created", (info) => {
                if (!this.op.isCurrentWindow(info.handle)) return;
                this.trackedForeground.add(info.handle);
                this.setField("fg", this.op.getForeground());
            }),
        );
        this.unsubs.push(
            this.op.server.on("window.closed", (handle) => {
                if (!this.trackedForeground.delete(handle)) return;
                this.setField("fg", this.op.getForeground());
            }),
        );
    }

    private isRelevantKey(id: string): boolean {
        const deviceId = this.op.deviceId;
        const wifiList = buildLocalKey(deviceId, "wifi[].accessPoints");
        const blueList = buildLocalKey(deviceId, "blue[].devices");
        return (
            id === buildLocalKey(deviceId, "power.battery[]") ||
            id === buildLocalKey(deviceId, "power.battery.charging[]") ||
            id === buildLocalKey(deviceId, "power.battery.present[]") ||
            id === buildLocalKey(deviceId, "power[].lidClosed") ||
            id === buildLocalKey(deviceId, "power.profile[]") ||
            id === wifiList ||
            id.startsWith(`${wifiList}.`) ||
            id === blueList ||
            id.startsWith(`${blueList}.`)
        );
    }

    private scheduleSync(): void {
        if (this.disposed || this.syncTimer) return;
        this.syncTimer = setTimeout(() => {
            this.syncTimer = undefined;
            if (this.disposed) return;
            this.syncFromRegistry();
        }, 200);
    }

    private syncFromRegistry(): void {
        const registry = this.op.registry;
        const deviceId = this.op.deviceId;

        const present = registry.peek(buildLocalKey(deviceId, "power.battery.present[]"));
        if (present === false) {
            this.setField("battery", null);
        } else {
            const percentage = registry.peek(buildLocalKey(deviceId, "power.battery[]"));
            if (typeof percentage === "number") {
                this.setField("battery", {
                    percent: percentage,
                    charging: registry.peek(buildLocalKey(deviceId, "power.battery.charging[]")) === true,
                });
            }
        }

        const lid = registry.peek(buildLocalKey(deviceId, "power[].lidClosed"));
        if (typeof lid === "boolean") this.setField("lid", lid);

        const profile = registry.peek(buildLocalKey(deviceId, "power.profile[]"));
        if (typeof profile === "string") this.setField("profile", profile || null);

        const accessPoints = registry.peek(buildLocalKey(deviceId, "wifi[].accessPoints"));
        if (accessPoints) {
            let connected: { ssid: string } | null = null;
            for (const id of accessPoints) {
                const ap = registry.peek(buildLocalKey(deviceId, "wifi[].accessPoints[]", id));
                if (ap?.connected) {
                    connected = { ssid: ap.ssid };
                    break;
                }
            }
            this.setField("wifi", connected);
        }

        const devices = registry.peek(buildLocalKey(deviceId, "blue[].devices"));
        if (devices) {
            const connected: { address: string; name: string }[] = [];
            for (const id of devices) {
                const device = registry.peek(buildLocalKey(deviceId, "blue[].devices[]", id));
                if (device?.connected) connected.push({ address: device.address, name: device.name });
            }
            connected.sort((a, b) => a.address.localeCompare(b.address));
            this.setField("bt", connected);
        }
    }

    private trackBattery(battery: PerfBattery | null, t: number): void {
        const history = this.batteryHistory;
        if (!battery) {
            history.lastT = t;
            history.lastPercent = null;
            history.lastCharging = null;
            return;
        }
        if (history.lastT !== null) {
            const delta = t - history.lastT;
            if (
                delta > 0 &&
                delta <= MAX_USAGE_GAP_MS &&
                history.lastCharging === false &&
                history.lastFullAt !== null &&
                (history.lastPercent ?? 100) < FULL_PERCENT
            ) {
                history.usedSinceFullMs += delta;
            }
        }
        const full = battery.percent >= FULL_PERCENT && !battery.charging;
        if (
            full &&
            (history.lastFullAt === null ||
                history.lastT === null ||
                (history.lastPercent ?? 0) < FULL_PERCENT ||
                history.lastCharging === true)
        ) {
            history.lastFullAt = t;
            history.usedSinceFullMs = 0;
        }
        history.lastT = t;
        history.lastPercent = battery.percent;
        history.lastCharging = battery.charging;
    }

    private setField<K extends keyof PerfState>(field: K, value: PerfState[K]): void {
        if (this.disposed) return;
        const t = this.now();
        if (field === "battery") this.trackBattery(value as PerfBattery | null, t);
        if (sameValue(this.state[field], value)) return;
        this.state[field] = value;
        const event = { kind: "event", t, field, value } as PerfEventRecord;
        this.append(event);
    }

    private append(record: PerfRecord): void {
        if (this.disposed) return;
        this.records.push(record);
        this.records.sort((a, b) => a.t - b.t);
        if (record.kind === "sample" || record.kind === "checkpoint") {
            this.state = cloneState(record.st);
        } else {
            applyEvent(this.state, record);
        }
        this.notify();
        this.queue = this.queue.then(
            () => this.writeRecord(record),
            () => this.writeRecord(record),
        );
    }

    private async writeRecord(record: PerfRecord): Promise<void> {
        try {
            const line = `${JSON.stringify(record)}\n`;
            await this.op.namespace.appendText(perfPath(`${dayKey(record.t)}.jsonl`), line);
            await this.op.namespace.writeText(
                perfPath("state.json"),
                JSON.stringify({
                    schema: 1,
                    t: record.t,
                    st: cloneState(this.state),
                    batteryHistory: this.batteryHistory,
                }),
            );
        } catch (error) {
            console.warn("[perf] 写入日志失败", error);
        }
    }

    private notify(): void {
        for (const listener of this.listeners) {
            try {
                listener();
            } catch (error) {
                console.error("[perf] 订阅回调失败", error);
            }
        }
    }

    private async load(): Promise<void> {
        const namespace = this.op.namespace;
        const now = this.now();
        const since = now - RETENTION_MS;

        try {
            const text = await namespace.readText(perfPath("state.json"));
            if (text) {
                const parsed = JSON.parse(text) as { batteryHistory?: Partial<BatteryHistory> };
                const history = parsed.batteryHistory;
                if (history && typeof history === "object") {
                    this.batteryHistory = {
                        lastFullAt: typeof history.lastFullAt === "number" ? history.lastFullAt : null,
                        usedSinceFullMs: typeof history.usedSinceFullMs === "number" ? history.usedSinceFullMs : 0,
                        lastT: typeof history.lastT === "number" ? history.lastT : null,
                        lastPercent: typeof history.lastPercent === "number" ? history.lastPercent : null,
                        lastCharging: typeof history.lastCharging === "boolean" ? history.lastCharging : null,
                    };
                }
            }
        } catch (error) {
            console.warn("[perf] 读取状态失败", error);
        }

        let entries: Awaited<ReturnType<NativeFsNamespace["list"]>>["entries"] = [];
        try {
            entries = (await namespace.list(PERF_DIR)).entries;
        } catch (error) {
            // 第一次运行还没有 perf 目录
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                console.warn("[perf] 读取日志目录失败", error);
            }
            return;
        }

        const keepFrom = dayKey(now - RETENTION_MS - 24 * 60 * 60 * 1000);
        const logs = entries.filter((entry) => entry.kind === "file" && /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(entry.name));
        for (const entry of logs) {
            if (entry.name.slice(0, 10) >= keepFrom) continue;
            void namespace.remove(perfPath(entry.name)).catch((error) => {
                console.warn(`[perf] 删除旧日志 ${entry.name} 失败`, error);
            });
        }
        const files = logs
            .filter((entry) => entry.name.slice(0, 10) >= keepFrom)
            .sort((a, b) => a.name.localeCompare(b.name));
        const fileLastT = new Map<string, number>();

        for (const file of files) {
            let text: string | null = null;
            try {
                text = await namespace.readText(perfPath(file.name));
            } catch (error) {
                console.warn(`[perf] 读取 ${file.name} 失败`, error);
                continue;
            }
            if (!text) continue;
            let last = 0;
            for (const line of text.split("\n")) {
                const trimmed = line.trim();
                if (!trimmed) continue;
                try {
                    const record = JSON.parse(trimmed) as PerfRecord;
                    if (record && typeof record === "object" && typeof record.t === "number") {
                        this.records.push(record);
                        if (record.t > last) last = record.t;
                    }
                } catch {
                    // 崩溃时可能留下半行，忽略
                }
            }
            fileLastT.set(file.name, last);
        }

        this.records.sort((a, b) => a.t - b.t);
        this.prune();
        const keepT = this.records[0]?.t ?? since;
        this.pruneFiles(fileLastT, keepT);
    }

    private prune(): void {
        const now = this.now();
        const cutoff = now - RETENTION_MS;
        let anchorT: number | undefined;
        for (let index = this.records.length - 1; index >= 0; index--) {
            const record = this.records[index];
            if ((record.kind === "sample" || record.kind === "checkpoint") && record.t <= cutoff) {
                anchorT = record.t;
                break;
            }
        }
        if (anchorT === undefined) return;
        this.records = this.records.filter((record) => record.t >= anchorT);
    }

    private pruneFiles(fileLastT: Map<string, number>, since: number): void {
        for (const [name, lastT] of fileLastT) {
            if (lastT >= since) continue;
            void this.op.namespace.remove(perfPath(name)).catch((error) => {
                console.warn(`[perf] 删除旧日志 ${name} 失败`, error);
            });
        }
    }
}

export function createPerfLog(options: PerfLogOptions): PerfLog {
    return new PerfLog(options);
}
