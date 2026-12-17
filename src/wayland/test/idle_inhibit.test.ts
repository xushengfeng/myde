import { describe, expect, it } from "vitest";
import { testRunnerApp } from "../../test_runner/test_runner";

describe("idle-inhibit-unstable-v1", () => {
    it("inhibitor 创建/销毁切换服务端 idle.inhibit 事件，客户端断开后恢复", { timeout: 30000 }, async () => {
        const { waitExit } = testRunnerApp("test/simple_app/target/debug/idle_inhibit", ({ server, runner }) => {
            const events: boolean[] = [];
            let released = false;
            server.on("idle.inhibit", (inhibited) => {
                events.push(inhibited);
                if (!released && events.length > 0 && !inhibited) {
                    released = true;
                    runner.sendData({ events: [...events] });
                    runner.kill();
                }
            });
            setTimeout(() => {
                runner.sendData({ events: [...events], timeout: true });
                runner.kill();
            }, 12000);
        });
        const result = (await waitExit()) as { events?: boolean[]; timeout?: boolean }[];
        const summary = result.find((item) => Array.isArray(item.events));
        expect(summary, `未收到 idle.inhibit 结果，实际: ${JSON.stringify(result).slice(0, 500)}`).toBeDefined();
        expect(summary?.timeout, JSON.stringify(summary)).toBeUndefined();
        expect(summary?.events).toEqual([true, false]);
    });
});
