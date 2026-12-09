import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileWasm, runWasm } from "../../../renderer/compute/wasm";

const GUEST = path.resolve(
    __dirname,
    "../../../../test/webbench/target/wasm32-unknown-unknown/release/webbench_guest.wasm",
);

function checksum(bytes: Uint8Array): string {
    let hash = 0xcbf2_9ce4_8422_2325n;
    for (const byte of bytes) {
        hash ^= BigInt(byte);
        hash = BigInt.asUintN(64, hash * 0x100_0000_01b3n);
    }
    return hash.toString(16).padStart(16, "0");
}

describe.skipIf(!fs.existsSync(GUEST))("webbench guest", () => {
    it("renders the reference tile through the compute ABI", () => {
        const code = fs.readFileSync(GUEST);
        const params = new Uint8Array(20);
        const view = new DataView(params.buffer);
        [1, 0, 0, 32, 24].forEach((value, index) => {
            view.setUint32(index * 4, value, true);
        });

        const outputs = runWasm(
            compileWasm("webbench-reference", code),
            "run",
            [{ name: "params", data: params, wasmOffset: 2 * 1024 * 1024 }],
            [{ name: "tile", byteLength: 4 + 32 * 24 * 3, wasmOffset: 2 * 1024 * 1024 + 64 }],
        );
        const tile = outputs.get("tile");
        expect(tile).toBeDefined();
        const bytes = tile as Uint8Array;
        const count = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
        expect(count).toBe(26383);
        expect(checksum(bytes.subarray(4))).toBe("189b04e87582ea64");
    });
});
