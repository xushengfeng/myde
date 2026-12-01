import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { testRunnerApp } from "../test_runner/test_runner";

const READY_FILE = "/tmp/myde-screencast-capture-ready.json";
const STOPPED_FILE = "/tmp/myde-screencast-capture-stopped";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function hasPipeWire(): boolean {
    try {
        return spawnSync("pw-dump", { timeout: 5000 }).status === 0;
    } catch {
        return false;
    }
}

function findNode(nodeId: number): boolean {
    const dump = execFileSync("pw-dump", { encoding: "utf8", timeout: 10000 });
    return dump.includes(`"object.id": ${nodeId}`) && dump.includes('"node.name": "myde-monitor"');
}

const hasNative = fs.existsSync(
    join(
        process.cwd(),
        "packages",
        "myde-screencast",
        "prebuilds",
        `${process.platform}-${process.arch}`,
        "index.node",
    ),
);

describe.skipIf(!hasPipeWire() || !hasNative)("screencast capture", () => {
    afterAll(() => {
        fs.rmSync(READY_FILE, { force: true });
        fs.rmSync(STOPPED_FILE, { force: true });
    });

    it("monitor 源创建并销毁 PipeWire 节点", { timeout: 60000 }, async () => {
        fs.rmSync(READY_FILE, { force: true });
        fs.rmSync(STOPPED_FILE, { force: true });
        const runner = testRunnerApp("/bin/true", ({ runner }) => {
            const fs = require("node:fs") as typeof import("node:fs");
            const readyFile = "/tmp/myde-screencast-capture-ready.json";
            const stoppedFile = "/tmp/myde-screencast-capture-stopped";
            void (async () => {
                try {
                    const session = await myde.MSysApi.screencast.start([{ type: "monitor" }], { frameRate: 10 });
                    fs.writeFileSync(readyFile, JSON.stringify(session.streams));
                    setTimeout(async () => {
                        await session.stop();
                        fs.writeFileSync(stoppedFile, "ok");
                    }, 5000);
                } catch (e) {
                    fs.writeFileSync(readyFile, JSON.stringify({ error: String(e) }));
                    runner.sendData({ type: "error", error: String(e) });
                }
            })();
        });

        try {
            let ready = "";
            for (let i = 0; i < 200; i += 1) {
                if (fs.existsSync(READY_FILE)) {
                    ready = fs.readFileSync(READY_FILE, "utf8");
                    if (ready) break;
                }
                await sleep(100);
            }
            expect(ready, "没有开始录屏").not.toBe("");
            const streams = JSON.parse(ready) as { nodeId?: number; error?: string }[];
            expect(streams[0]?.error).toBeUndefined();
            const nodeId = streams[0]?.nodeId;
            expect(nodeId).toBeGreaterThan(0);
            expect(findNode(nodeId as number), `pw-dump 里没有节点 ${nodeId}`).toBe(true);

            for (let i = 0; i < 100; i += 1) {
                if (fs.existsSync(STOPPED_FILE)) break;
                await sleep(100);
            }
            expect(fs.existsSync(STOPPED_FILE), "没有停止录屏").toBe(true);
            await sleep(500);
            expect(findNode(nodeId as number), `停止后 pw-dump 里还有节点 ${nodeId}`).toBe(false);
        } finally {
            runner.kill();
        }
        await runner.waitExit();
    });
});
