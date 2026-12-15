import type { ExecOptions, ExecResult } from "../../../src/sys_api/exec";
import type { CallScriptOptions, ScriptModule } from "../../../src/sys_api/script_runner";
import type { SearchResult } from "./search";

/** 自定义 provider 脚本运行时，由桌面加载器经 MUtils 提供（renderer 里没有 node:vm） */
export interface ProviderScriptRuntime {
    loadScriptModule(code: string, options?: { filename?: string; loadTimeoutMs?: number }): ScriptModule;
    callScriptModule(module: ScriptModule, name: string, input: unknown, options?: CallScriptOptions): Promise<unknown>;
}

export type ProviderExec = (program: string, args?: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

export const MAX_PROVIDER_CODE_BYTES = 64 * 1024;
/** 自定义 provider 搜索总超时；到时会取消正在执行的 exec 并丢弃结果 */
export const CUSTOM_PROVIDER_SEARCH_TIMEOUT_MS = 1500;
/** 自定义 provider invoke 总超时 */
export const CUSTOM_PROVIDER_INVOKE_TIMEOUT_MS = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (error && typeof error === "object" && "message" in error)
        return String((error as { message: unknown }).message);
    return String(error);
}

export function validateProviderCode(code: unknown): string {
    if (typeof code !== "string" || !code.trim()) throw new Error("自定义 provider 的 code 不能为空");
    if (new TextEncoder().encode(code).byteLength > MAX_PROVIDER_CODE_BYTES) {
        throw new Error(`自定义 provider 的 code 超过大小限制 ${MAX_PROVIDER_CODE_BYTES} 字节`);
    }
    return code;
}

/** 编译并检查自定义 provider 脚本：必须导出 search，invoke 若存在必须是函数 */
export function loadProviderScript(
    code: unknown,
    filename: string,
    runtime: ProviderScriptRuntime | undefined,
): ScriptModule {
    const source = validateProviderCode(code);
    if (!runtime) throw new Error("当前环境未提供自定义 provider 脚本运行时");
    let module: ScriptModule;
    try {
        module = runtime.loadScriptModule(source, { filename });
    } catch (error) {
        throw new Error(`自定义 provider 脚本无效：${errorMessage(error)}`);
    }
    if (!module.hasFunction("search")) {
        throw new Error("自定义 provider 脚本必须通过 module.exports 导出 search 函数");
    }
    if (module.hasExport("invoke") && !module.hasFunction("invoke")) {
        throw new Error("自定义 provider 的 invoke 导出必须是函数");
    }
    return module;
}

function sanitizeExecOptions(value: unknown): ExecOptions {
    if (value === undefined || value === null) return {};
    if (!isRecord(value)) throw new Error("exec options 必须是对象");
    const out: ExecOptions = {};
    if (value.cwd !== undefined) {
        if (typeof value.cwd !== "string") throw new Error("exec cwd 必须是字符串");
        out.cwd = value.cwd;
    }
    if (value.env !== undefined) {
        if (!isRecord(value.env)) throw new Error("exec env 必须是对象");
        const env: Record<string, string | undefined> = {};
        for (const key of Object.keys(value.env)) {
            const entry = value.env[key];
            if (entry === undefined) {
                env[key] = undefined;
            } else if (typeof entry === "string") {
                env[key] = entry;
            } else {
                throw new Error(`exec env.${key} 必须是字符串`);
            }
        }
        out.env = env;
    }
    if (value.input !== undefined && value.input !== null) {
        if (typeof value.input !== "string") throw new Error("exec input 必须是字符串");
        out.input = value.input;
    }
    if (value.timeoutMs !== undefined && value.timeoutMs !== null) {
        if (typeof value.timeoutMs !== "number") throw new Error("exec timeoutMs 必须是数字");
        out.timeoutMs = value.timeoutMs;
    }
    if (value.maxOutputBytes !== undefined && value.maxOutputBytes !== null) {
        if (typeof value.maxOutputBytes !== "number") throw new Error("exec maxOutputBytes 必须是数字");
        out.maxOutputBytes = value.maxOutputBytes;
    }
    return out;
}

function createExecHelper(exec: ProviderExec | undefined, signal: AbortSignal | undefined) {
    return async (args: unknown[]): Promise<ExecResult> => {
        const [program, rawArgs, rawOptions] = args;
        if (typeof program !== "string" || !program.trim()) throw new Error("exec program 必须是非空字符串");
        if (rawArgs !== undefined && !Array.isArray(rawArgs)) throw new Error("exec args 必须是字符串数组");
        const execArgs: string[] = [];
        for (const arg of rawArgs ?? []) {
            if (typeof arg !== "string") throw new Error("exec args 必须是字符串数组");
            execArgs.push(arg);
        }
        const options = sanitizeExecOptions(rawOptions);
        if (!exec) throw new Error("自定义 provider 未配置 exec 能力");
        return await exec(program, execArgs, {
            ...options,
            ...(signal ? { signal } : {}),
        });
    };
}

function optionalString(item: Record<string, unknown>, key: string, label: string): string | undefined {
    const value = item[key];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new Error(`${label}.${key} 必须是字符串`);
    return value;
}

/**
 * 执行自定义 provider 的 search，并把返回值规范化为 SearchResult。
 *
 * 脚本返回的原始结果对象保存在 invoke 闭包里，只有展示/身份字段会同步到远端；
 * 额外字段留在属主设备，invoke 时原样回传给脚本。
 */
export async function searchProviderScript(options: {
    module: ScriptModule;
    runtime: ProviderScriptRuntime;
    exec?: ProviderExec;
    providerId: string;
    query: string;
    signal?: AbortSignal;
    invoke: (raw: Record<string, unknown>, query: string) => void | Promise<void>;
}): Promise<SearchResult[]> {
    const { module, runtime, providerId, query, signal } = options;
    if (signal?.aborted) return [];
    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal) signal.addEventListener("abort", forwardAbort, { once: true });
    let raw: unknown;
    try {
        raw = await runtime.callScriptModule(
            module,
            "search",
            { query },
            {
                helpers: { exec: createExecHelper(options.exec, controller.signal) },
                timeoutMs: CUSTOM_PROVIDER_SEARCH_TIMEOUT_MS,
                ...(signal ? { signal } : {}),
            },
        );
    } catch (error) {
        controller.abort();
        if (signal?.aborted) return [];
        throw new Error(`provider ${providerId} 脚本搜索失败：${errorMessage(error)}`);
    } finally {
        signal?.removeEventListener("abort", forwardAbort);
        // 正常返回后也结束脚本可能遗留的未等待 exec
        controller.abort();
    }
    if (!Array.isArray(raw)) throw new Error(`provider ${providerId} 的 search 必须返回结果数组`);
    const results: SearchResult[] = [];
    for (let index = 0; index < raw.length; index++) {
        const entry = raw[index];
        if (!isRecord(entry)) throw new Error(`provider ${providerId} 的结果 #${index} 必须是对象`);
        const title = typeof entry.title === "string" ? entry.title.trim() : "";
        if (!title) throw new Error(`provider ${providerId} 的结果 #${index} 缺少 title`);
        const localId = (() => {
            const explicit = optionalString(entry, "localId", `结果 #${index}`);
            if (explicit !== undefined) {
                if (!explicit.trim()) throw new Error(`provider ${providerId} 的结果 #${index} localId 不能为空`);
                return explicit.trim();
            }
            const fallback = optionalString(entry, "id", `结果 #${index}`);
            return fallback?.trim() || String(index);
        })();
        const subtitle = optionalString(entry, "subtitle", `结果 #${index}`);
        const badge = optionalString(entry, "badge", `结果 #${index}`);
        const icon = optionalString(entry, "icon", `结果 #${index}`);
        const variantRaw = optionalString(entry, "variant", `结果 #${index}`);
        const variant = variantRaw?.trim() || undefined;
        let score: number | undefined;
        if (entry.score !== undefined && entry.score !== null) {
            if (typeof entry.score !== "number" || !Number.isFinite(entry.score)) {
                throw new Error(`provider ${providerId} 的结果 #${index} score 必须是有限数字`);
            }
            score = entry.score;
        }
        const rawItem = entry;
        const result: SearchResult = {
            id: `custom:${providerId}:${localId}${variant !== undefined ? `:${variant}` : ""}`,
            title,
            ...(subtitle !== undefined ? { subtitle } : {}),
            ...(badge !== undefined ? { badge } : {}),
            ...(score !== undefined ? { score } : {}),
            localId,
            ...(variant !== undefined ? { variant } : {}),
            ...(icon ? { icon: async () => icon } : {}),
            run: () => options.invoke(rawItem, query),
        };
        results.push(result);
    }
    return results;
}

/** 执行自定义 provider 的 invoke；没有导出 invoke 时视为只读结果 */
export async function invokeProviderScript(options: {
    module: ScriptModule;
    runtime: ProviderScriptRuntime;
    exec?: ProviderExec;
    result: Record<string, unknown>;
    query: string;
}): Promise<void> {
    const { module, runtime } = options;
    if (!module.hasFunction("invoke")) return;
    const controller = new AbortController();
    try {
        await runtime.callScriptModule(
            module,
            "invoke",
            { result: options.result, query: options.query },
            {
                helpers: { exec: createExecHelper(options.exec, controller.signal) },
                timeoutMs: CUSTOM_PROVIDER_INVOKE_TIMEOUT_MS,
            },
        );
    } catch (error) {
        throw new Error(`自定义 provider invoke 失败：${errorMessage(error)}`);
    } finally {
        controller.abort();
    }
}
