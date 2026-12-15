const child_process = require("node:child_process") as typeof import("node:child_process");

import { getEnv } from "./env";

/** exec 的运行参数 */
export interface ExecOptions {
    /** 工作目录；缺省用 HOME，支持 `~` / `~/...` */
    cwd?: string;
    /** 追加/覆盖的环境变量；值为 undefined 表示删除该变量 */
    env?: Record<string, string | undefined>;
    /** 写入子进程 stdin 后关闭；省略时 stdin 直接是 /dev/null */
    input?: string | Uint8Array;
    /** 超时毫秒，0 表示不限时；默认 10000 */
    timeoutMs?: number;
    /** 每个输出流最多保留的字节数，超出部分继续读取但丢弃；默认 1 MiB */
    maxOutputBytes?: number;
    /** 取消信号；已取消或运行中被取消时终止进程 */
    signal?: AbortSignal;
}

/** exec 的执行结果；超时/取消不抛错，在结果里标记 */
export interface ExecResult {
    /** 退出码；被信号终止或未正常退出时为 null */
    code: number | null;
    /** 终止进程的信号；正常退出时为 null */
    signal: string | null;
    stdout: string;
    stderr: string;
    stdoutTruncated: boolean;
    stderrTruncated: boolean;
    timedOut: boolean;
    aborted: boolean;
    /** code === 0 且没有超时/取消/信号终止 */
    ok: boolean;
    durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;
const KILL_GRACE_MS = 250;

function normalizeTimeout(value: number | undefined): number {
    if (value === undefined) return DEFAULT_TIMEOUT_MS;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new TypeError("timeoutMs 必须是非负有限数字");
    }
    return value;
}

function normalizeMaxOutputBytes(value: number | undefined): number {
    if (value === undefined) return DEFAULT_MAX_OUTPUT_BYTES;
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
        throw new TypeError("maxOutputBytes 必须是正整数");
    }
    return value;
}

function resolveCwd(input: string | undefined): string | undefined {
    const home = getEnv().HOME;
    if (input === undefined || input === "") return home || undefined;
    if (input.includes("\0")) throw new Error("cwd 不能包含 NUL");
    if (input === "~") return home || input;
    if (input.startsWith("~/")) return home ? `${home}/${input.slice(2)}` : input;
    return input;
}

function buildEnv(overrides: Record<string, string | undefined> | undefined): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(getEnv())) {
        if (value !== undefined) result[key] = value;
    }
    if (!overrides) return result;
    for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) {
            delete result[key];
        } else if (typeof value !== "string") {
            throw new TypeError(`env.${key} 必须是字符串或 undefined`);
        } else {
            result[key] = value;
        }
    }
    return result;
}

function normalizeInput(input: string | Uint8Array | undefined): Uint8Array | undefined {
    if (input === undefined) return undefined;
    if (typeof input === "string") return new TextEncoder().encode(input);
    if (input instanceof Uint8Array) return input;
    throw new TypeError("input 必须是字符串或 Uint8Array");
}

class OutputCapture {
    private readonly chunks: Uint8Array[] = [];
    private size = 0;
    truncated = false;

    constructor(private readonly limit: number) {}

    push(chunk: Uint8Array) {
        if (chunk.length === 0) return;
        if (this.size >= this.limit) {
            this.truncated = true;
            return;
        }
        const remain = this.limit - this.size;
        if (chunk.length > remain) {
            this.chunks.push(chunk.slice(0, remain));
            this.size += remain;
            this.truncated = true;
            return;
        }
        this.chunks.push(chunk);
        this.size += chunk.length;
    }

    text(): string {
        if (this.chunks.length === 0) return "";
        const merged = new Uint8Array(this.size);
        let offset = 0;
        for (const chunk of this.chunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
        }
        return new TextDecoder().decode(merged);
    }
}

/** 结束子进程；POSIX 下同时结束它所在的进程组，避免脚本派生的子进程残留 */
function killProcess(child: import("node:child_process").ChildProcess, signal: NodeJS.Signals, group: boolean) {
    const pid = child.pid;
    if (group && pid) {
        try {
            process.kill(-pid, signal);
            return;
        } catch {
            // 进程组不存在或没有权限时退回只结束直接子进程
        }
    }
    try {
        child.kill(signal);
    } catch {}
}

/**
 * 运行一个命令并收集输出。
 *
 * 直接以参数数组启动，不经过 shell；需要管道/重定向时显式启动 `/bin/sh -c`。
 * 非零退出码、超时、取消都通过 ExecResult 返回；只有参数非法或进程无法启动时 reject。
 */
export async function exec(
    program: string,
    args: readonly string[] = [],
    options: ExecOptions = {},
): Promise<ExecResult> {
    if (typeof program !== "string" || !program.trim()) throw new TypeError("program 不能为空");
    if (program.includes("\0")) throw new TypeError("program 不能包含 NUL");
    if (!Array.isArray(args)) throw new TypeError("args 必须是字符串数组");
    for (const arg of args) {
        if (typeof arg !== "string") throw new TypeError("args 必须是字符串数组");
        if (arg.includes("\0")) throw new TypeError("args 不能包含 NUL");
    }
    if (options === null || typeof options !== "object") throw new TypeError("options 必须是对象");
    if (options.env !== undefined && (options.env === null || typeof options.env !== "object")) {
        throw new TypeError("env 必须是对象");
    }
    if (options.signal !== undefined && typeof options.signal.addEventListener !== "function") {
        throw new TypeError("signal 必须是 AbortSignal");
    }

    const timeoutMs = normalizeTimeout(options.timeoutMs);
    const maxOutputBytes = normalizeMaxOutputBytes(options.maxOutputBytes);
    const cwd = resolveCwd(options.cwd);
    const env = buildEnv(options.env);
    const input = normalizeInput(options.input);
    const startedAt = Date.now();

    const emptyResult = (aborted: boolean): ExecResult => ({
        code: null,
        signal: null,
        stdout: "",
        stderr: "",
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        aborted,
        ok: false,
        durationMs: Date.now() - startedAt,
    });

    if (options.signal?.aborted) return emptyResult(true);

    const detached = process.platform !== "win32";
    return await new Promise<ExecResult>((resolve, reject) => {
        let child: import("node:child_process").ChildProcess;
        try {
            child = child_process.spawn(program, [...args], {
                cwd,
                env,
                stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
                detached,
                windowsHide: true,
            });
        } catch (error) {
            reject(error);
            return;
        }

        const stdout = new OutputCapture(maxOutputBytes);
        const stderr = new OutputCapture(maxOutputBytes);
        let settled = false;
        let timedOut = false;
        let aborted = false;
        let stopping = false;
        let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
        let killTimer: ReturnType<typeof setTimeout> | undefined;

        const onAbort = () => {
            if (settled || aborted || stopping) return;
            aborted = true;
            terminate();
        };

        const cleanup = () => {
            if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
            if (killTimer !== undefined) clearTimeout(killTimer);
            timeoutTimer = undefined;
            killTimer = undefined;
            options.signal?.removeEventListener("abort", onAbort);
        };

        const terminate = () => {
            if (settled || stopping) return;
            stopping = true;
            killProcess(child, "SIGTERM", detached);
            killTimer = setTimeout(() => {
                if (!settled) killProcess(child, "SIGKILL", detached);
            }, KILL_GRACE_MS);
        };

        child.stdout?.on("data", (chunk: Uint8Array) => stdout.push(chunk));
        child.stderr?.on("data", (chunk: Uint8Array) => stderr.push(chunk));

        if (input !== undefined && child.stdin) {
            // 子进程提前退出时写 stdin 会触发 EPIPE，这里只需要避免未处理错误
            child.stdin.on("error", () => {});
            child.stdin.end(input);
        }

        child.once("error", (error) => {
            if (settled) return;
            settled = true;
            cleanup();
            const code = (error as NodeJS.ErrnoException).code;
            const wrapped = new Error(`启动 ${program} 失败: ${error.message}`);
            if (code) (wrapped as NodeJS.ErrnoException).code = code;
            reject(wrapped);
        });

        child.once("close", (code, signal) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve({
                code,
                signal,
                stdout: stdout.text(),
                stderr: stderr.text(),
                stdoutTruncated: stdout.truncated,
                stderrTruncated: stderr.truncated,
                timedOut,
                aborted,
                ok: code === 0 && signal === null && !timedOut && !aborted,
                durationMs: Date.now() - startedAt,
            });
        });

        if (timeoutMs > 0) {
            timeoutTimer = setTimeout(() => {
                if (settled || timedOut || stopping) return;
                timedOut = true;
                terminate();
            }, timeoutMs);
        }

        options.signal?.addEventListener("abort", onAbort, { once: true });
    });
}
