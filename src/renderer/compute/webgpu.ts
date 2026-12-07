export interface WebgpuInput {
    name: string;
    data: Uint8Array;
    binding: number;
    access: "storage" | "read-only-storage" | "uniform";
}

export interface WebgpuOutput {
    name: string;
    byteLength: number;
    binding: number;
}

const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_SHADER_BYTES = 1024 * 1024;

const BUFFER_USAGE = {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    UNIFORM: 64,
    STORAGE: 128,
} as const;
const MAP_READ = 1;
const PIPELINE_CACHE_LIMIT = 8;

const pipelineCache = new Map<string, GPUComputePipeline>();

let devicePromise: Promise<GPUDevice> | undefined;

async function getDevice(): Promise<GPUDevice> {
    if (!navigator.gpu) throw new Error("当前环境没有 WebGPU");
    if (!devicePromise) {
        const pending = (async () => {
            const adapter = await navigator.gpu.requestAdapter();
            if (!adapter) throw new Error("没有可用的 WebGPU adapter");
            const device = await adapter.requestDevice();
            device.lost.then(() => {
                pipelineCache.clear();
                if (devicePromise === pending) devicePromise = undefined;
            });
            return device;
        })();
        devicePromise = pending;
    }
    return devicePromise;
}

function align(value: number, alignment: number): number {
    return Math.max(alignment, Math.ceil(value / alignment) * alignment);
}

function pipelineKey(codeHash: string, entrypoint: string, inputs: WebgpuInput[], outputs: WebgpuOutput[]): string {
    // auto layout 由 binding 和 access 决定，换 entrypoint 也可能换布局，一并计入。
    const bindings = [
        ...inputs.map((input) => `i:${input.binding}:${input.access}`),
        ...outputs.map((output) => `o:${output.binding}`),
    ].sort();
    return `${codeHash}|${entrypoint}|${bindings.join(",")}`;
}

function cachedPipeline(key: string): GPUComputePipeline | undefined {
    const pipeline = pipelineCache.get(key);
    if (!pipeline) return undefined;
    pipelineCache.delete(key);
    pipelineCache.set(key, pipeline);
    return pipeline;
}

function rememberPipeline(key: string, pipeline: GPUComputePipeline) {
    pipelineCache.set(key, pipeline);
    while (pipelineCache.size > PIPELINE_CACHE_LIMIT) {
        const oldest = pipelineCache.keys().next().value;
        if (oldest === undefined) break;
        pipelineCache.delete(oldest);
    }
}

/**
 * 纯计算 WebGPU 执行：WGSL compute pipeline，输入 storage/uniform buffer，
 * 输出 storage buffer + readback；不涉及 canvas、render pipeline 或外部纹理。
 */
export async function runWebgpu(
    code: Uint8Array,
    entrypoint: string,
    workgroups: [number, number, number],
    inputs: WebgpuInput[],
    outputs: WebgpuOutput[],
    maxTotalBytes = MAX_TOTAL_BYTES,
    codeHash?: string,
): Promise<Map<string, Uint8Array>> {
    if (code.byteLength > MAX_SHADER_BYTES) throw new Error("WGSL 超过大小上限");
    const device = await getDevice();
    const limits = device.limits;

    let total = code.byteLength;
    for (const input of inputs) {
        total += input.data.byteLength;
        if (input.binding < 0) throw new Error(`输入 ${input.name} 的 binding 无效`);
        if (input.access === "uniform") {
            if (input.data.byteLength > limits.maxUniformBufferBindingSize) {
                throw new Error(`uniform buffer ${input.name} 超过设备上限`);
            }
        } else if (input.data.byteLength > limits.maxStorageBufferBindingSize) {
            throw new Error(`storage buffer ${input.name} 超过设备上限`);
        }
    }
    for (const output of outputs) {
        total += output.byteLength;
        if (output.binding < 0 || output.byteLength < 0) throw new Error(`输出 ${output.name} 参数无效`);
        if (output.byteLength > limits.maxStorageBufferBindingSize) {
            throw new Error(`输出 buffer ${output.name} 超过设备上限`);
        }
    }
    if (total > maxTotalBytes) throw new Error(`任务 buffer 总量超过 ${maxTotalBytes} 字节`);
    for (const value of workgroups) {
        if (!Number.isSafeInteger(value) || value <= 0 || value > limits.maxComputeWorkgroupsPerDimension) {
            throw new Error("workgroups 超过设备上限");
        }
    }

    const key = codeHash ? pipelineKey(codeHash, entrypoint, inputs, outputs) : "";
    let pipeline = key ? cachedPipeline(key) : undefined;
    if (!pipeline) {
        const shader = device.createShaderModule({ code: new TextDecoder().decode(code) });
        pipeline = device.createComputePipeline({
            layout: "auto",
            compute: { module: shader, entryPoint: entrypoint },
        });
        if (key) rememberPipeline(key, pipeline);
    }

    const created: GPUBuffer[] = [];
    const entries: GPUBindGroupEntry[] = [];
    try {
        for (const input of inputs) {
            const alignment = input.access === "uniform" ? 16 : 4;
            const size = align(input.data.byteLength, alignment);
            const usage =
                input.access === "uniform"
                    ? BUFFER_USAGE.UNIFORM | BUFFER_USAGE.COPY_DST
                    : BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_DST;
            const buffer = device.createBuffer({ size, usage });
            created.push(buffer);
            if (input.data.byteLength > 0) device.queue.writeBuffer(buffer, 0, input.data);
            entries.push({ binding: input.binding, resource: { buffer } });
        }

        const outputBuffers = new Map<string, GPUBuffer>();
        for (const output of outputs) {
            const size = align(output.byteLength, 4);
            const buffer = device.createBuffer({
                size,
                usage: BUFFER_USAGE.STORAGE | BUFFER_USAGE.COPY_SRC,
            });
            created.push(buffer);
            outputBuffers.set(output.name, buffer);
            entries.push({ binding: output.binding, resource: { buffer } });
        }

        const bindGroup = device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries,
        });

        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(workgroups[0], workgroups[1], workgroups[2]);
        pass.end();

        const stagings = new Map<string, GPUBuffer>();
        for (const output of outputs) {
            const size = align(output.byteLength, 4);
            const staging = device.createBuffer({
                size,
                usage: BUFFER_USAGE.MAP_READ | BUFFER_USAGE.COPY_DST,
            });
            created.push(staging);
            const source = outputBuffers.get(output.name);
            if (!source) throw new Error(`缺少输出 buffer ${output.name}`);
            encoder.copyBufferToBuffer(source, 0, staging, 0, size);
            stagings.set(output.name, staging);
        }
        device.queue.submit([encoder.finish()]);

        const result = new Map<string, Uint8Array>();
        for (const output of outputs) {
            const staging = stagings.get(output.name);
            if (!staging) continue;
            await staging.mapAsync(MAP_READ);
            const mapped = new Uint8Array(staging.getMappedRange(), 0, output.byteLength);
            result.set(output.name, mapped.slice());
            staging.unmap();
        }
        return result;
    } finally {
        for (const buffer of created) buffer.destroy();
    }
}
