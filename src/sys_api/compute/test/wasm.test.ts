import { describe, expect, it } from "vitest";
import { compileWasm, runWasm } from "../../../renderer/compute/wasm";

/**
 * 最小 wasm 模块：
 * (module
 *   (memory (export "memory") 1)
 *   (func (export "run") (result i32) i32.const 0))
 */
const MINIMAL_WASM = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x05, 0x01, 0x60, 0x00, 0x01, 0x7f, 0x03, 0x02, 0x01, 0x00,
    0x05, 0x03, 0x01, 0x00, 0x01, 0x07, 0x10, 0x02, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x03, 0x72,
    0x75, 0x6e, 0x00, 0x00, 0x0a, 0x06, 0x01, 0x04, 0x00, 0x41, 0x00, 0x0b,
]);

describe("wasm executor", () => {
    it("writes inputs and reads outputs through exported memory", () => {
        const outputs = runWasm(
            MINIMAL_WASM,
            "run",
            [{ name: "in", data: new Uint8Array([1, 2, 3]), wasmOffset: 0 }],
            [{ name: "out", byteLength: 3, wasmOffset: 0 }],
        );
        expect([...(outputs.get("out") ?? [])]).toEqual([1, 2, 3]);
    });

    it("grows memory when offsets are beyond the initial page", () => {
        const offset = 70_000;
        const outputs = runWasm(
            MINIMAL_WASM,
            "run",
            [{ name: "in", data: new Uint8Array([7, 8]), wasmOffset: offset }],
            [{ name: "out", byteLength: 2, wasmOffset: offset }],
        );
        expect([...(outputs.get("out") ?? [])]).toEqual([7, 8]);
    });

    it("runs a precompiled module", () => {
        const module = compileWasm("precompiled-test", MINIMAL_WASM);
        const outputs = runWasm(
            module,
            "run",
            [{ name: "in", data: new Uint8Array([4, 5]), wasmOffset: 0 }],
            [{ name: "out", byteLength: 2, wasmOffset: 0 }],
        );
        expect([...(outputs.get("out") ?? [])]).toEqual([4, 5]);
        expect(compileWasm("precompiled-test", MINIMAL_WASM)).toBe(module);
    });

    it("evicts the least recently used module", () => {
        const modules = Array.from({ length: 9 }, (_, index) => compileWasm(`evict-${index}`, MINIMAL_WASM));
        const first = compileWasm("evict-0", MINIMAL_WASM);
        expect(first).not.toBe(modules[0]);
    });

    it("rejects a missing entrypoint", () => {
        expect(() => runWasm(MINIMAL_WASM, "missing", [], [])).toThrow();
    });
});
