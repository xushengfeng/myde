import type { Context as VmContext, Script as VmScript } from "node:vm";

const nodeVm = require("node:vm") as typeof import("node:vm");

const DEFAULT_LOAD_TIMEOUT_MS = 200;
const DEFAULT_SYNC_TIMEOUT_MS = 200;
const DEFAULT_CALL_TIMEOUT_MS = 5000;
const MAX_SCRIPT_BYTES = 256 * 1024;

/** 编译后的 CommonJS 脚本模块；只保存元信息和内部 vm.Script，不暴露宿主对象 */
export interface ScriptModule {
    readonly filename: string;
    /** 模块导出的所有 key */
    readonly exports: readonly string[];
    /** 模块导出的函数名 */
    readonly functions: readonly string[];
    hasExport(name: string): boolean;
    hasFunction(name: string): boolean;
}

export interface LoadScriptOptions {
    filename?: string;
    /** 模块顶层代码加载超时，默认 200ms */
    loadTimeoutMs?: number;
}

/**
 * 脚本函数调用参数。
 *
 * `helpers` 会作为属性合并进脚本函数的输入对象，支持嵌套对象，例如
 * `helpers: { api: { exec } }` 在脚本里就是 `async function search({ query, api })`。
 * 参数和返回值通过 JSON 字符串交换，
 * 脚本拿不到宿主对象的引用。
 */
export type ScriptHelper = (args: unknown[]) => unknown;
export type ScriptHelpers = { [name: string]: ScriptHelper | ScriptHelpers };

export interface CallScriptOptions {
    /** 注入脚本输入顶层的能力对象；函数会包成沙箱内可调用 helper，对象可继续嵌套 */
    helpers?: ScriptHelpers;
    /** 本次调用的总超时（含异步），默认 5000ms */
    timeoutMs?: number;
    /** 脚本同步执行部分超时，默认 200ms */
    syncTimeoutMs?: number;
    signal?: AbortSignal;
}

type ScriptState = {
    script: VmScript;
    filename: string;
    exports: string[];
    functions: string[];
};

const states = new WeakMap<ScriptModule, ScriptState>();

function errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (error && typeof error === "object" && "message" in error)
        return String((error as { message: unknown }).message);
    return String(error);
}

function normalizeTimeout(value: number | undefined, fallback: number, field: string): number {
    if (value === undefined) return fallback;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new TypeError(`${field} 必须是正数`);
    }
    return value;
}

function abortError(): Error {
    const error = new Error("脚本执行已取消");
    error.name = "AbortError";
    return error;
}

function makeSandbox(): { context: VmContext; sandbox: Record<string, unknown>; moduleObject: { exports: unknown } } {
    const moduleObject = { exports: {} as unknown };
    const sandbox: Record<string, unknown> = {
        module: moduleObject,
        exports: moduleObject.exports,
    };
    const context = nodeVm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false },
    });
    return { context, sandbox, moduleObject };
}

function readExports(moduleObject: { exports: unknown }): Record<string, unknown> {
    const exported = moduleObject.exports;
    if (!exported || (typeof exported !== "object" && typeof exported !== "function")) {
        throw new Error("module.exports 必须是对象");
    }
    return exported as Record<string, unknown>;
}

function exportInfo(exported: Record<string, unknown>): { exports: string[]; functions: string[] } {
    const names = new Set(Object.keys(exported));
    const functions = new Set<string>();
    for (const key of names) {
        if (typeof exported[key] === "function") functions.add(key);
    }
    const def = exported.default;
    if (def && (typeof def === "object" || typeof def === "function") && !Array.isArray(def)) {
        if (typeof def === "function") {
            // ESM `export default function search() {}` 等价于默认 search
            if (!functions.has("search")) {
                names.add("search");
                functions.add("search");
            }
        } else {
            for (const key of Object.keys(def)) {
                names.add(key);
                if (typeof (def as Record<string, unknown>)[key] === "function") functions.add(key);
            }
        }
    }
    return { exports: [...names], functions: [...functions] };
}

function resolveExportedFunction(exported: Record<string, unknown>, name: string): unknown {
    if (typeof exported[name] === "function") return exported[name];
    const def = exported.default;
    if (def && typeof def === "object" && !Array.isArray(def)) {
        const fn = (def as Record<string, unknown>)[name];
        if (typeof fn === "function") return fn;
    }
    const defaultName = name === "search" ? def : undefined;
    if (typeof defaultName === "function") return defaultName;
    return undefined;
}

function isIdentStart(char: string): boolean {
    return /[A-Za-z_$]/.test(char);
}

function isIdentPart(char: string): boolean {
    return /[A-Za-z0-9_$]/.test(char);
}

function skipSpaceAndComments(code: string, index: number): number {
    let i = index;
    while (i < code.length) {
        if (/\s/.test(code[i])) {
            i++;
            continue;
        }
        if (code[i] === "/" && code[i + 1] === "/") {
            const newline = code.indexOf("\n", i + 2);
            i = newline < 0 ? code.length : newline + 1;
            continue;
        }
        if (code[i] === "/" && code[i + 1] === "*") {
            const end = code.indexOf("*/", i + 2);
            i = end < 0 ? code.length : end + 2;
            continue;
        }
        break;
    }
    return i;
}

function skipString(code: string, index: number, quote: string): number {
    let i = index + 1;
    while (i < code.length) {
        if (code[i] === "\\") {
            i += 2;
            continue;
        }
        if (code[i] === quote) return i + 1;
        i++;
    }
    return code.length;
}

function skipTemplate(code: string, index: number): number {
    let i = index + 1;
    while (i < code.length) {
        if (code[i] === "\\") {
            i += 2;
            continue;
        }
        if (code[i] === "`") return i + 1;
        if (code[i] === "$" && code[i + 1] === "{") {
            i = skipBalancedBraces(code, i + 1);
            continue;
        }
        i++;
    }
    return code.length;
}

/** 从 `{` 开始跳过一段 `${...}` 表达式 */
function skipBalancedBraces(code: string, index: number): number {
    let i = index + 1;
    let depth = 1;
    while (i < code.length && depth > 0) {
        const ch = code[i];
        if (ch === "'" || ch === '"') {
            i = skipString(code, i, ch);
            continue;
        }
        if (ch === "`") {
            i = skipTemplate(code, i);
            continue;
        }
        if (ch === "/" && code[i + 1] === "/") {
            const newline = code.indexOf("\n", i + 2);
            i = newline < 0 ? code.length : newline + 1;
            continue;
        }
        if (ch === "/" && code[i + 1] === "*") {
            const end = code.indexOf("*/", i + 2);
            i = end < 0 ? code.length : end + 2;
            continue;
        }
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
        i++;
    }
    return i;
}

function readIdentifier(code: string, index: number): { text: string; end: number } {
    let i = index;
    if (i >= code.length || !isIdentStart(code[i])) return { text: "", end: index };
    while (i < code.length && isIdentPart(code[i])) i++;
    return { text: code.slice(index, i), end: i };
}

/**
 * 支持 CommonJS 和简单 ESM 导出写法。
 *
 * ESM 只转换顶层 export（默认/具名函数、class、变量和导出列表），不支持 import/re-export，
 * 沙箱内需要命令统一通过注入的 exec 调用。
 */
function transformModuleSource(code: string): { source: string; esm: boolean } {
    const edits: Array<{ start: number; end: number; text: string }> = [];
    const appends: string[] = [];
    let esm = false;
    let i = 0;
    let depth = 0;
    while (i < code.length) {
        const ch = code[i];
        if (ch === "/" && code[i + 1] === "/") {
            const newline = code.indexOf("\n", i + 2);
            i = newline < 0 ? code.length : newline + 1;
            continue;
        }
        if (ch === "/" && code[i + 1] === "*") {
            const end = code.indexOf("*/", i + 2);
            i = end < 0 ? code.length : end + 2;
            continue;
        }
        if (ch === "'" || ch === '"') {
            i = skipString(code, i, ch);
            continue;
        }
        if (ch === "`") {
            i = skipTemplate(code, i);
            continue;
        }
        if (ch === "{" || ch === "(" || ch === "[") {
            depth++;
            i++;
            continue;
        }
        if (ch === "}" || ch === ")" || ch === "]") {
            depth = Math.max(0, depth - 1);
            i++;
            continue;
        }
        if (depth !== 0 || !isIdentStart(ch)) {
            i++;
            continue;
        }
        const tokenStart = i;
        const word = readIdentifier(code, i);
        i = word.end;
        if (word.text === "import") {
            const next = code[skipSpaceAndComments(code, i)];
            if (next === "." || next === "(") throw new Error("脚本不支持 import，需要命令请使用注入的 exec");
            throw new Error("脚本不支持 import，需要命令请使用注入的 exec");
        }
        if (word.text !== "export") continue;
        esm = true;
        const afterExport = skipSpaceAndComments(code, i);
        const next = readIdentifier(code, afterExport);
        if (next.text === "default") {
            // export default <expr> / function / class -> exports.default = ...
            edits.push({ start: tokenStart, end: next.end, text: "exports.default =" });
            i = next.end;
            continue;
        }
        if (code[afterExport] === "{") {
            let j = afterExport + 1;
            let endBrace = -1;
            while (j < code.length) {
                if (code[j] === "'" || code[j] === '"') {
                    j = skipString(code, j, code[j]);
                    continue;
                }
                if (code[j] === "`") {
                    j = skipTemplate(code, j);
                    continue;
                }
                if (code[j] === "/" && code[j + 1] === "/") {
                    const newline = code.indexOf("\n", j + 2);
                    j = newline < 0 ? code.length : newline + 1;
                    continue;
                }
                if (code[j] === "/" && code[j + 1] === "*") {
                    const close = code.indexOf("*/", j + 2);
                    j = close < 0 ? code.length : close + 2;
                    continue;
                }
                if (code[j] === "}") {
                    endBrace = j;
                    break;
                }
                j++;
            }
            if (endBrace < 0) throw new Error("export { ... } 语法错误：缺少 }");
            const list = code
                .slice(afterExport + 1, endBrace)
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean);
            let end = skipSpaceAndComments(code, endBrace + 1);
            const from = readIdentifier(code, end);
            if (from.text === "from") throw new Error("脚本不支持 re-export/import");
            if (code[end] === ";") end++;
            for (const item of list) {
                const match = /^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/.exec(item);
                if (!match) throw new Error(`不支持的导出项：${item}`);
                const local = match[1];
                const exported = match[2] ?? local;
                appends.push(`exports.${exported} = ${local};`);
            }
            edits.push({ start: tokenStart, end, text: "" });
            i = end;
            continue;
        }
        let keyword = next.text;
        let keywordEnd = next.end;
        if (keyword === "async") {
            const afterAsync = skipSpaceAndComments(code, keywordEnd);
            const func = readIdentifier(code, afterAsync);
            if (func.text !== "function") throw new Error("export async 后面必须是 function");
            keyword = "function";
            keywordEnd = func.end;
        }
        if (keyword === "function" || keyword === "class") {
            const nameStart = skipSpaceAndComments(code, keywordEnd);
            const name = readIdentifier(code, nameStart);
            if (!name.text) throw new Error(`export ${keyword} 缺少名称`);
            edits.push({ start: tokenStart, end: afterExport, text: "" });
            appends.push(`exports.${name.text} = ${name.text};`);
            i = afterExport;
            continue;
        }
        if (keyword === "const" || keyword === "let" || keyword === "var") {
            const nameStart = skipSpaceAndComments(code, keywordEnd);
            if (code[nameStart] === "{" || code[nameStart] === "[") {
                throw new Error("不支持 export 解构声明，请使用具名导出或 module.exports");
            }
            const name = readIdentifier(code, nameStart);
            if (!name.text) throw new Error(`export ${keyword} 缺少名称`);
            edits.push({ start: tokenStart, end: afterExport, text: "" });
            appends.push(`exports.${name.text} = ${name.text};`);
            i = afterExport;
            continue;
        }
        throw new Error(`不支持的 export 写法：${next.text || code[afterExport] || ""}`);
    }
    if (!esm) return { source: code, esm: false };
    let source = code;
    for (const edit of edits.sort((a, b) => b.start - a.start)) {
        source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    }
    if (appends.length > 0) source = `${source}\n;${appends.join("\n")}\n;`;
    return { source, esm: true };
}

function createHelperWrapper(
    context: VmContext,
    helperName: string,
    helper: ScriptHelper,
    syncTimeoutMs: number,
): unknown {
    // 沙箱内的 wrapper 只通过闭包持有宿主函数，不把宿主函数直接挂到全局对象上
    const hostHelper = async (argsText: unknown): Promise<string> => {
        let args: unknown[];
        try {
            const parsed = JSON.parse(String(argsText));
            if (!Array.isArray(parsed)) throw new Error("参数不是数组");
            args = parsed;
        } catch (error) {
            throw new Error(`${helperName} 参数解析失败：${errorMessage(error)}`);
        }
        const result = await helper(args);
        const resultText = JSON.stringify(result ?? null);
        if (typeof resultText !== "string") throw new Error(`${helperName} 返回值不能序列化`);
        return resultText;
    };
    let factory: unknown;
    try {
        factory = helperFactoryScript.runInContext(context, { timeout: syncTimeoutMs });
    } catch (error) {
        throw new Error(`脚本 helper 初始化失败：${errorMessage(error)}`);
    }
    if (typeof factory !== "function") throw new Error("脚本 helper 初始化失败");
    return (factory as (fn: typeof hostHelper) => unknown)(hostHelper);
}

function buildSandboxHelpers(
    context: VmContext,
    helpers: ScriptHelpers,
    prefix: string,
    syncTimeoutMs: number,
): Record<string, unknown> {
    let container: unknown;
    try {
        container = helperContainerScript.runInContext(context, { timeout: syncTimeoutMs });
    } catch (error) {
        throw new Error(`脚本 helper 初始化失败：${errorMessage(error)}`);
    }
    if (!container || typeof container !== "object") throw new Error("脚本 helper 初始化失败");
    const out = container as Record<string, unknown>;
    for (const [name, helper] of Object.entries(helpers)) {
        const qualified = prefix ? `${prefix}.${name}` : name;
        if (typeof helper === "function") {
            out[name] = createHelperWrapper(context, qualified, helper, syncTimeoutMs);
        } else if (helper && typeof helper === "object" && !Array.isArray(helper)) {
            out[name] = buildSandboxHelpers(context, helper as ScriptHelpers, qualified, syncTimeoutMs);
        } else {
            throw new TypeError(`helper ${qualified} 必须是函数或对象`);
        }
    }
    return out;
}

function compileScript(code: string, filename: string): VmScript {
    if (typeof code !== "string" || !code.trim()) throw new Error("脚本 code 不能为空");
    if (Buffer.byteLength(code, "utf8") > MAX_SCRIPT_BYTES) {
        throw new Error(`脚本 code 超过大小限制 ${MAX_SCRIPT_BYTES} 字节`);
    }
    const { source } = transformModuleSource(code);
    try {
        return new nodeVm.Script(`"use strict";\n${source}\n;`, { filename });
    } catch (error) {
        throw new Error(`脚本编译失败：${errorMessage(error)}`);
    }
}

function instantiate(
    state: ScriptState,
    timeoutMs: number,
): { context: VmContext; sandbox: Record<string, unknown>; exported: Record<string, unknown> } {
    const { context, sandbox, moduleObject } = makeSandbox();
    try {
        state.script.runInContext(context, { timeout: timeoutMs });
    } catch (error) {
        throw new Error(`脚本加载失败：${errorMessage(error)}`);
    }
    const exported = readExports(moduleObject);
    return { context, sandbox, exported };
}

/**
 * 编译并加载 CommonJS 脚本，检查语法和 module.exports 形态。
 *
 * 脚本导出函数在每次调用时使用全新的 vm 上下文重新加载模块，彼此不共享状态。
 */
export function loadScriptModule(code: string, options: LoadScriptOptions = {}): ScriptModule {
    const filename = options.filename || "script.js";
    const loadTimeoutMs = normalizeTimeout(options.loadTimeoutMs, DEFAULT_LOAD_TIMEOUT_MS, "loadTimeoutMs");
    const script = compileScript(code, filename);
    const state: ScriptState = { script, filename, exports: [], functions: [] };
    const { exported } = instantiate(state, loadTimeoutMs);
    const info = exportInfo(exported);
    const keys = info.exports;
    const functions = info.functions;
    state.exports = keys;
    state.functions = functions;
    const module: ScriptModule = {
        filename,
        exports: [...keys],
        functions: [...functions],
        hasExport(name: string) {
            return state.exports.includes(name);
        },
        hasFunction(name: string) {
            return state.functions.includes(name);
        },
    };
    states.set(module, state);
    return module;
}

/** 执行脚本导出的函数；每次调用使用独立上下文，输入和输出通过 JSON 交换 */
export async function callScriptModule(
    module: ScriptModule,
    name: string,
    input: unknown,
    options: CallScriptOptions = {},
): Promise<unknown> {
    const state = states.get(module);
    if (!state) throw new TypeError("无效的脚本模块");
    if (typeof name !== "string" || !name) throw new TypeError("脚本函数名不能为空");
    const timeoutMs = normalizeTimeout(options.timeoutMs, DEFAULT_CALL_TIMEOUT_MS, "timeoutMs");
    const syncTimeoutMs = normalizeTimeout(options.syncTimeoutMs, DEFAULT_SYNC_TIMEOUT_MS, "syncTimeoutMs");
    const signal = options.signal;
    if (signal) {
        if (typeof signal.addEventListener !== "function") throw new TypeError("signal 必须是 AbortSignal");
        if (signal.aborted) throw abortError();
    }

    let inputText: string;
    try {
        const text = JSON.stringify(input ?? null);
        if (typeof text !== "string") throw new Error("输入必须是 JSON 可序列化数据");
        inputText = text;
    } catch (error) {
        throw new Error(`脚本输入无法序列化：${errorMessage(error)}`);
    }

    const { context, sandbox, exported } = instantiate(state, syncTimeoutMs);
    const fn = resolveExportedFunction(exported, name);
    if (typeof fn !== "function") throw new Error(`脚本未导出函数 ${name}`);

    const helperObject = buildSandboxHelpers(context, options.helpers ?? {}, "", syncTimeoutMs);

    sandbox.__myde_input__ = inputText;
    sandbox.__myde_fn__ = fn;
    sandbox.__myde_helpers__ = helperObject;

    let output: unknown;
    try {
        output = invokeScript.runInContext(context, { timeout: syncTimeoutMs });
    } catch (error) {
        throw new Error(`脚本执行失败：${errorMessage(error)}`);
    }
    if (!output || typeof (output as { then?: unknown }).then !== "function") {
        throw new Error("脚本执行结果异常");
    }

    return await new Promise<unknown>((resolve, reject) => {
        let settled = false;
        const finish = (callback: () => void) => {
            if (settled) return;
            settled = true;
            if (timer !== undefined) clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
            callback();
        };
        const onAbort = () => finish(() => reject(abortError()));
        const timer =
            timeoutMs > 0
                ? setTimeout(() => finish(() => reject(new Error(`脚本执行超时（${timeoutMs}ms）`))), timeoutMs)
                : undefined;
        if (signal) signal.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) {
            onAbort();
            return;
        }
        Promise.resolve(output).then(
            (text) => {
                if (settled) return;
                try {
                    if (typeof text !== "string") throw new Error("脚本返回结果异常");
                    const parsed = JSON.parse(text) as unknown;
                    finish(() => resolve(parsed));
                } catch (error) {
                    finish(() => reject(new Error(`脚本返回结果异常：${errorMessage(error)}`)));
                }
            },
            (error: unknown) => {
                finish(() => reject(new Error(`脚本执行失败：${errorMessage(error)}`)));
            },
        );
    });
}

const helperContainerScript = new nodeVm.Script("({})", { filename: "myde-script-helper-container.js" });

const helperFactoryScript = new nodeVm.Script(
    `(function(hostHelper) {
        "use strict";
        const stringify = JSON.stringify;
        const parse = JSON.parse;
        return async function(...args) {
            const argsText = stringify(args);
            let resultText;
            try {
                resultText = await hostHelper(argsText);
            } catch (error) {
                throw new Error(error && error.message ? String(error.message) : "helper 执行失败");
            }
            return parse(resultText);
        };
    })`,
    { filename: "myde-script-helper.js" },
);

const invokeScript = new nodeVm.Script(
    `(async () => {
        "use strict";
        const stringify = JSON.stringify;
        const parse = JSON.parse;
        const input = parse(__myde_input__);
        const helpers = __myde_helpers__;
        for (const name of Object.keys(helpers)) input[name] = helpers[name];
        const output = await __myde_fn__(input);
        if (output === undefined) return "null";
        const text = stringify(output);
        if (typeof text !== "string") throw new Error("脚本返回值必须是 JSON 可序列化数据");
        return text;
    })()`,
    { filename: "myde-script-invoke.js" },
);
