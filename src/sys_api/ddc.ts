const { execFile } = require("node:child_process") as typeof import("node:child_process");

/** `ddcutil detect --brief` 里一个可用的显示器 */
export interface DdcDetectEntry {
    /** /dev/i2c-N 的 N */
    bus: number;
    /** 如 card0-DP-1 */
    connector?: string;
    /** DRM connector id，和 wrap 的 ScreenInfo.connector_id 对应 */
    connectorId?: number;
    /** ddcutil 的 Monitor 字段，形如 MFR:MODEL:SERIAL */
    monitor: string;
}

export type CommandResult = { code: number; stdout: string; stderr: string };

/**
 * 执行外部命令。命令不存在等启动错误 reject；非零退出码作为结果返回，
 * 因为 ddcutil 探测不到显示器时也会给有用的 stdout/stderr。
 */
export function runCommand(cmd: string, args: string[], timeout: number): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
        execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
            if (!error) {
                resolve({ code: 0, stdout, stderr });
                return;
            }
            if (error.killed) {
                reject(new Error(`${cmd} 超时（${timeout}ms）`));
                return;
            }
            if (typeof error.code === "string") {
                reject(error);
                return;
            }
            resolve({ code: typeof error.code === "number" ? error.code : 1, stdout, stderr });
        });
    });
}

/** 解析 `ddcutil detect --brief`，忽略 "Invalid display" 段 */
export function parseDdcDetectOutput(text: string): DdcDetectEntry[] {
    const entries: DdcDetectEntry[] = [];
    let current: Partial<DdcDetectEntry> | undefined;
    let valid = false;

    const flush = () => {
        if (valid && current?.bus !== undefined && current.monitor) {
            entries.push({
                bus: current.bus,
                connector: current.connector,
                connectorId: current.connectorId,
                monitor: current.monitor,
            });
        }
        current = undefined;
        valid = false;
    };

    for (const line of text.split(/\r?\n/)) {
        const header = line.match(/^\s*(Display|Invalid display)\b/i);
        if (header) {
            flush();
            current = {};
            valid = header[1].toLowerCase() === "display";
            continue;
        }
        if (!current) continue;

        const bus = line.match(/I2C bus:\s*\/dev\/i2c-(\d+)/i);
        if (bus) current.bus = Number(bus[1]);
        const connector = line.match(/DRM connector:\s*(\S+)/i);
        if (connector) current.connector = connector[1];
        const connectorId = line.match(/drm_connector_id:\s*(\d+)/i);
        if (connectorId) current.connectorId = Number(connectorId[1]);
        const monitor = line.match(/Monitor:\s*(.+)/i);
        if (monitor) current.monitor = monitor[1].trim();
    }
    flush();

    return entries;
}

/** 从 `ddcutil --brief getvcp <code>` 里取连续型特性的 current/max */
export function parseDdcVcp(text: string, code: number): { current: number; max: number } | undefined {
    const hex = code.toString(16).padStart(2, "0");
    const match = text.match(
        new RegExp(
            `VCP code\\s+0x${hex}\\b[^\\n]*?current value\\s*=\\s*(-?\\d+)\\s*,\\s*max value\\s*=\\s*(-?\\d+)`,
            "i",
        ),
    );
    if (!match) return undefined;
    const current = Number(match[1]);
    const max = Number(match[2]);
    if (!Number.isFinite(current) || !Number.isFinite(max) || max <= 0) return undefined;
    return { current, max };
}

/** ddcutil 的 Monitor 字段 MFR:MODEL:SERIAL -> 显示名 */
export function ddcMonitorName(entry: DdcDetectEntry): string {
    const [manufacturer, model] = entry.monitor.split(":");
    const base = [manufacturer, model].filter(Boolean).join(" ").trim() || entry.monitor.trim();
    const connector = entry.connector?.replace(/^card\d+-/, "");
    return connector ? `${base} (${connector})` : base;
}

/** 稳定 id：`ddc:<DRM 连接器|i2c 总线>` */
export function ddcDisplayId(entry: DdcDetectEntry): string {
    return `ddc:${entry.connector ?? `i2c-${entry.bus}`}`;
}
