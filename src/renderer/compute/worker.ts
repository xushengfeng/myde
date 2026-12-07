import { compileWasm, runWasm } from "./wasm";
import { runWebgpu } from "./webgpu";

interface RunInput {
    name: string;
    data: ArrayBuffer;
    wasmOffset?: number;
    binding?: number;
    access?: "storage" | "read-only-storage" | "uniform";
}

interface RunOutput {
    name: string;
    byteLength: number;
    wasmOffset?: number;
    binding?: number;
}

interface RunRequest {
    type: "run";
    id: string;
    kind: "wasm" | "webgpu";
    code: ArrayBuffer;
    codeHash?: string;
    entrypoint: string;
    workgroups?: [number, number, number];
    inputs: RunInput[];
    outputs: RunOutput[];
}

interface ResultResponse {
    type: "result";
    id: string;
    outputs: Array<{ name: string; data: ArrayBuffer }>;
}

interface ErrorResponse {
    type: "error";
    id: string;
    code: string;
    message: string;
}

type Response = ResultResponse | ErrorResponse;

const scope = self as unknown as {
    onmessage: ((event: MessageEvent<RunRequest>) => void) | null;
    postMessage(message: Response, transfer?: Transferable[]): void;
};

scope.onmessage = (event) => {
    const request = event.data;
    if (request.type !== "run") return;
    void run(request);
};

async function run(request: RunRequest) {
    try {
        const code = new Uint8Array(request.code);
        const inputs = request.inputs.map((input) => ({
            name: input.name,
            data: new Uint8Array(input.data),
            wasmOffset: input.wasmOffset,
            binding: input.binding,
            access: input.access,
        }));
        // wasm 和 webgpu 的输入字段不同，分开调用，避免把 undefined 传进对方。
        const result =
            request.kind === "wasm"
                ? runWasm(
                      compileWasm(request.codeHash, code),
                      request.entrypoint,
                      inputs.map((input) => ({
                          name: input.name,
                          data: input.data,
                          wasmOffset: input.wasmOffset,
                      })),
                      request.outputs.map((output) => ({
                          name: output.name,
                          byteLength: output.byteLength,
                          wasmOffset: output.wasmOffset,
                      })),
                  )
                : await runWebgpu(
                      code,
                      request.entrypoint,
                      request.workgroups ?? [1, 1, 1],
                      inputs.map((input) => ({
                          name: input.name,
                          data: input.data,
                          binding: input.binding ?? -1,
                          access: input.access ?? "storage",
                      })),
                      request.outputs.map((output) => ({
                          name: output.name,
                          byteLength: output.byteLength,
                          binding: output.binding ?? -1,
                      })),
                      undefined,
                      request.codeHash,
                  );

        const outputs: Array<{ name: string; data: ArrayBuffer }> = [];
        const transfer: Transferable[] = [];
        for (const output of request.outputs) {
            const data = result.get(output.name) ?? new Uint8Array(0);
            const buffer =
                data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
                    ? (data.buffer as ArrayBuffer)
                    : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
            outputs.push({ name: output.name, data: buffer });
            transfer.push(buffer);
        }
        scope.postMessage({ type: "result", id: request.id, outputs }, transfer);
    } catch (error) {
        const record = error as { code?: string; message?: string; name?: string };
        const name = record.name ?? "";
        const prefix = "org.myde.Compute.Error.";
        const code = record.code
            ? record.code
            : name.startsWith(prefix)
              ? name.slice(prefix.length)
              : name === "CompileError" || name === "LinkError"
                ? "InvalidArgument"
                : "ExecutorLost";
        scope.postMessage({
            type: "error",
            id: request.id,
            code,
            message: record.message ?? String(error),
        });
    }
}
