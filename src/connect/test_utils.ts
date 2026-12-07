import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { Connect } from "./connect";
import type { HeartbeatOptions } from "./heartbeat";

export async function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(check: () => boolean, timeout = 3000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeout) throw new Error("waitFor timeout");
        await sleep(10);
    }
}

/**
 * 两条 loopback 连接组成的已连接设备对。
 * `nameA`/`nameB` 是对端看到的名字：A 的配置里写 `nameB`，B 的配置里写 `nameA`。
 */
export async function createConnectPair(
    op: { nameA?: string; nameB?: string; heartbeatA?: HeartbeatOptions; heartbeatB?: HeartbeatOptions } = {},
): Promise<{ a: Connect; b: Connect }> {
    const { nameA = "A", nameB = "B" } = op;
    const manager = new LoopbackAdapterManager();
    const a = new Connect({ id: "A", adapter: () => manager.newAdapter(), heartbeat: op.heartbeatA });
    const b = new Connect({ id: "B", adapter: () => manager.newAdapter(), heartbeat: op.heartbeatB });
    a.setConnectionConfig({
        targetId: Connect.pointDeviceId("B"),
        from: Connect.pointId("A-B"),
        to: Connect.pointId("B-A"),
        remoteDeviceName: nameB,
        cert: "",
    });
    b.setConnectionConfig({
        targetId: Connect.pointDeviceId("A"),
        from: Connect.pointId("B-A"),
        to: Connect.pointId("A-B"),
        remoteDeviceName: nameA,
        cert: "",
    });
    await a.init();
    await b.init();
    await a.connect({ targetId: "B" });
    await sleep(50);
    return { a, b };
}
