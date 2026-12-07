export interface WasmInput {
    name: string;
    data: Uint8Array;
    wasmOffset?: number;
}

export interface WasmOutput {
    name: string;
    byteLength: number;
    wasmOffset?: number;
}

const PAGE_SIZE = 64 * 1024;
const DEFAULT_MAX_MEMORY = 256 * 1024 * 1024;
const MODULE_CACHE_LIMIT = 8;

const moduleCache = new Map<string, WebAssembly.Module>();

/**
 * 按代码 hash 复用编译结果；每个任务仍然新建 Instance 和 linear memory。
 * 缓存只在当前 Worker 内有效，Wasm 池的不同 Worker 各有一份。
 */
export function compileWasm(hash: string | undefined, code: Uint8Array): WebAssembly.Module {
    if (!hash) return new WebAssembly.Module(code as Uint8Array<ArrayBuffer>);
    const cached = moduleCache.get(hash);
    if (cached) {
        // 命中后移到队尾，淘汰最久未使用的模块。
        moduleCache.delete(hash);
        moduleCache.set(hash, cached);
        return cached;
    }
    const module = new WebAssembly.Module(code as Uint8Array<ArrayBuffer>);
    moduleCache.set(hash, module);
    while (moduleCache.size > MODULE_CACHE_LIMIT) {
        const oldest = moduleCache.keys().next().value;
        if (oldest === undefined) break;
        moduleCache.delete(oldest);
    }
    return module;
}

/**
 * 纯计算 Wasm 执行。
 *
 * 模块必须导出 memory 和入口函数；入口无参数、返回 i32，0 表示成功。
 * 只允许 env.abort 一个导入；输入输出按调用方给的 wasmOffset 读写。
 */
export function runWasm(
    code: Uint8Array | WebAssembly.Module,
    entrypoint: string,
    inputs: WasmInput[],
    outputs: WasmOutput[],
    maxMemoryBytes = DEFAULT_MAX_MEMORY,
): Map<string, Uint8Array> {
    const module = code instanceof WebAssembly.Module ? code : new WebAssembly.Module(code as Uint8Array<ArrayBuffer>);
    const instance = new WebAssembly.Instance(module, {
        env: {
            abort: () => {
                throw new Error("wasm abort");
            },
        },
    });
    const memory = instance.exports.memory;
    if (!(memory instanceof WebAssembly.Memory)) {
        throw new Error("wasm 模块必须导出 memory");
    }
    const run = instance.exports[entrypoint];
    if (typeof run !== "function") {
        throw new Error(`wasm 模块缺少入口 ${entrypoint}`);
    }

    let needed = memory.buffer.byteLength;
    for (const input of inputs) {
        if (input.wasmOffset === undefined) throw new Error(`输入 ${input.name} 缺少 wasmOffset`);
        needed = Math.max(needed, input.wasmOffset + input.data.byteLength);
    }
    for (const output of outputs) {
        if (output.wasmOffset === undefined) throw new Error(`输出 ${output.name} 缺少 wasmOffset`);
        needed = Math.max(needed, output.wasmOffset + output.byteLength);
    }
    if (needed > maxMemoryBytes) {
        throw new Error(`wasm memory 需要 ${needed} 字节，超过上限 ${maxMemoryBytes}`);
    }
    if (needed > memory.buffer.byteLength) {
        const pages = Math.ceil((needed - memory.buffer.byteLength) / PAGE_SIZE);
        const grown = memory.grow(pages);
        if (grown === -1) throw new Error("wasm memory 无法扩容");
    }

    const view = new Uint8Array(memory.buffer);
    for (const input of inputs) {
        if (input.wasmOffset === undefined) continue;
        view.set(input.data, input.wasmOffset);
    }

    const result = run();
    if (typeof result !== "number") throw new Error("wasm 入口必须返回 i32");
    if (result !== 0) throw new Error(`wasm 入口返回 ${result}`);

    const out = new Map<string, Uint8Array>();
    for (const output of outputs) {
        if (output.wasmOffset === undefined) continue;
        const start = output.wasmOffset;
        const end = start + output.byteLength;
        out.set(output.name, view.slice(start, end));
    }
    return out;
}
