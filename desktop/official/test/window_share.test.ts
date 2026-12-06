import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { describe, expect, it } from "vitest";
import { createAppClient } from "../../../src/connect/app";
import { Connect } from "../../../src/connect/connect";
import type { WaylandServer, WindowInfo } from "../../../src/wayland";
import { createWindowShareHub } from "../src/window_share";

async function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeout = 3000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeout) throw new Error("waitFor timeout");
        await sleep(10);
    }
}

class FakeServer {
    readonly windowsInfo = new Map<string, WindowInfo>();
    readonly notifications: Array<{ key: string; args: unknown[] }> = [];
    private readonly handlers = new Map<string, Set<(...args: unknown[]) => void>>();

    readonly windows = {
        list: () => [...this.windowsInfo.values()],
        get: (handle: string) => this.windowsInfo.get(handle),
        preview: () => undefined,
    };

    on(key: string, handler: (...args: unknown[]) => void) {
        let set = this.handlers.get(key);
        if (!set) {
            set = new Set();
            this.handlers.set(key, set);
        }
        set.add(handler);
        return () => set?.delete(handler);
    }

    notify(key: string, ...args: unknown[]) {
        this.notifications.push({ key, args });
    }

    emit(key: string, ...args: unknown[]) {
        for (const handler of this.handlers.get(key) ?? []) handler(...args);
    }
}

function windowInfo(handle: string, title: string): WindowInfo {
    return {
        handle,
        clientId: "client-1",
        appid: "app",
        title,
        decorated: true,
        rect: { x: 0, y: 0, w: 800, h: 600 },
        scale: 1,
        states: { activated: false, maximized: false, minimized: false, fullscreen: false },
        parent: null,
        modal: false,
        minSize: { width: 0, height: 0 },
        maxSize: { width: 0, height: 0 },
        renderId: `render-${handle}`,
    };
}

async function createPair() {
    const manager = new LoopbackAdapterManager();
    const a = new Connect({ id: "A", adapter: () => manager.newAdapter() });
    const b = new Connect({ id: "B", adapter: () => manager.newAdapter() });
    a.setConnectionConfig({
        targetId: Connect.pointDeviceId("B"),
        from: Connect.pointId("A-B"),
        to: Connect.pointId("B-A"),
        remoteDeviceName: "设备 B",
        cert: "",
    });
    b.setConnectionConfig({
        targetId: Connect.pointDeviceId("A"),
        from: Connect.pointId("B-A"),
        to: Connect.pointId("A-B"),
        remoteDeviceName: "设备 A",
        cert: "",
    });
    await a.init();
    await b.init();
    await a.connect({ targetId: "B" });
    await sleep(50);

    const serverA = new FakeServer();
    const serverB = new FakeServer();
    const appA = createAppClient(a);
    const appB = createAppClient(b);
    const hubA = createWindowShareHub({
        app: appA,
        connect: a,
        server: serverA as unknown as WaylandServer,
        deviceName: (id) => a.getConnection(id)?.remoteDeviceName,
    });
    const hubB = createWindowShareHub({
        app: appB,
        connect: b,
        server: serverB as unknown as WaylandServer,
        deviceName: (id) => b.getConnection(id)?.remoteDeviceName,
    });
    await sleep(100);
    return { a, b, appA, appB, serverA, serverB, hubA, hubB };
}

describe("window share", () => {
    it("同步远端窗口标题和装饰状态", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));

        await waitFor(() => hubB.list().length === 1);
        expect(hubB.list()[0]).toMatchObject({
            deviceId: "A",
            deviceName: "设备 A",
            window: { id: "w1", title: "远端窗口", decorated: true, width: 800, height: 600 },
        });
        hubA.dispose();
        hubB.dispose();
    });

    it("把输入转发到源窗口", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const remote = hubB.list()[0];
        hubB.input(remote.key, { type: "pointer", phase: "down", x: 12, y: 34, button: 0 });
        await waitFor(() => serverA.notifications.some((item) => item.key === "input.pointer"));
        const pointer = serverA.notifications.find((item) => item.key === "input.pointer");
        expect(pointer?.args[1]).toMatchObject({ type: "down", x: 12, y: 34, button: 0 });

        hubB.input(remote.key, { type: "key", code: 30, state: "pressed" });
        await waitFor(() => serverA.notifications.some((item) => item.key === "input.key"));
        expect(serverA.notifications.find((item) => item.key === "input.key")?.args[1]).toBe(30);

        hubB.closeRemote(remote.key);
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.close"));
        expect(serverA.notifications.find((item) => item.key === "window.close")?.args[0]).toBe("w1");

        hubA.dispose();
        hubB.dispose();
    });

    it("窗口关闭后从远端列表移除", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        serverA.windowsInfo.delete("w1");
        serverA.emit("window.closed", "w1");
        await waitFor(() => hubB.list().length === 0);
        hubA.dispose();
        hubB.dispose();
    });
});
