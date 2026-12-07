import { describe, expect, it, vi } from "vitest";
import { HeartbeatMonitor } from "./heartbeat";
import { sleep, waitFor } from "./test_utils";

describe("HeartbeatMonitor", () => {
    it("空闲时按间隔发心跳", async () => {
        const send = vi.fn();
        const onTimeout = vi.fn();
        const hb = new HeartbeatMonitor({ intervalMs: 20, timeoutMs: 1000, send, onTimeout });
        hb.start();

        await waitFor(() => send.mock.calls.length >= 2, 1000);
        expect(onTimeout).not.toHaveBeenCalled();
        hb.stop();
    });

    it("有入站数据时推迟超时，超时只触发一次", async () => {
        const send = vi.fn();
        const onTimeout = vi.fn();
        const hb = new HeartbeatMonitor({ intervalMs: 20, timeoutMs: 500, send, onTimeout });
        hb.start();

        await sleep(100);
        hb.touch();
        await sleep(100);
        expect(onTimeout).not.toHaveBeenCalled();

        await waitFor(() => onTimeout.mock.calls.length === 1, 2000);
        await sleep(100);
        expect(onTimeout).toHaveBeenCalledTimes(1);
    });

    it("stop 后不再发心跳或超时", async () => {
        const send = vi.fn();
        const onTimeout = vi.fn();
        const hb = new HeartbeatMonitor({ intervalMs: 20, timeoutMs: 60, send, onTimeout });
        hb.start();
        hb.stop();

        await sleep(150);
        expect(send).not.toHaveBeenCalled();
        expect(onTimeout).not.toHaveBeenCalled();
    });
});
