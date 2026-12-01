import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ScreenCastProducer } from "../src/index";

const hasPipeWire = (() => {
    try {
        return spawnSync("pw-dump", { timeout: 5000 }).status === 0;
    } catch {
        return false;
    }
})();
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const hasNative = existsSync(join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "index.node"));

describe.skipIf(!hasPipeWire || !hasNative)("ScreenCastProducer", () => {
    let producer: ScreenCastProducer | undefined;

    afterEach(() => {
        producer?.destroy();
        producer = undefined;
    });

    it("创建节点并接收帧", () => {
        producer = new ScreenCastProducer();
        const stream = producer.createStream({
            width: 320,
            height: 240,
            format: "rgba",
            maxFps: 5,
            name: "myde-screencast-test",
        });
        expect(stream.nodeId).toBeGreaterThan(0);
        expect(stream.streamId).toBeGreaterThan(0);

        const frame = Buffer.alloc(320 * 240 * 4, 0x40);
        expect(producer.pushFrame(stream.streamId, { data: frame, stride: 320 * 4 })).toBe(true);
        expect(producer.pushFrame(stream.streamId, { data: frame.subarray(0, 16), stride: 320 * 4 })).toBe(false);
        expect(producer.isActive(stream.streamId)).toBe(false);

        producer.closeStream(stream.streamId);
    });

    it("拒绝未知格式", () => {
        producer = new ScreenCastProducer();
        expect(() =>
            producer?.createStream({
                width: 1,
                height: 1,
                // @ts-expect-error 测试运行时校验
                format: "rgb",
            }),
        ).toThrow();
    });
});
