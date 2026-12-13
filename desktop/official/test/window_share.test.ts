import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { describe, expect, it } from "vitest";
import { createAppClient } from "../../../src/connect/app";
import { Connect } from "../../../src/connect/connect";
import { createConnectPair, sleep, waitFor } from "../../../src/connect/test_utils";
import type { WaylandServer, WindowInfo } from "../../../src/wayland";
import { createWindowShareHub, qualityBitrate, qualityBpp, type SourceWindowMask } from "../src/window_share";

class FakeServer {
    readonly windowsInfo = new Map<string, WindowInfo>();
    readonly notifications: Array<{ key: string; args: unknown[] }> = [];
    readonly requests: Array<{ key: string; args: unknown[] }> = [];
    readonly textInputInfo = new Map<string, unknown>();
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

    request(key: string, ...args: unknown[]) {
        this.requests.push({ key, args });
        if (key === "textInput.get") {
            return Promise.resolve(
                this.textInputInfo.get(args[0] as string) ?? { supported: false, enabled: false, cursorRect: null },
            );
        }
        return Promise.resolve(undefined);
    }

    emit(key: string, ...args: unknown[]) {
        for (const handler of this.handlers.get(key) ?? []) handler(...args);
    }
}

function windowInfo(
    handle: string,
    title: string,
    clientId = "client-1",
    appid = "app",
    parent: string | null = null,
    modal = false,
): WindowInfo {
    return {
        handle,
        clientId,
        appid,
        title,
        decorated: true,
        rect: { x: 0, y: 0, w: 800, h: 600 },
        scale: 1,
        states: { activated: false, maximized: false, minimized: false, fullscreen: false },
        parent,
        modal,
        minSize: { width: 0, height: 0 },
        maxSize: { width: 0, height: 0 },
        renderId: `render-${handle}`,
    };
}

async function createPair() {
    const { a, b } = await createConnectPair({ nameA: "设备 A", nameB: "设备 B" });

    const serverA = new FakeServer();
    const serverB = new FakeServer();
    const appA = createAppClient(a);
    const appB = createAppClient(b);
    /** hubA 下发的源窗口渲染帧率；共享开始/结束时各一次 */
    const frameRates: Array<{ handle: string; fps: number | null }> = [];
    /** 被远端驱动/释放的窗口；远端输入不允许绕过桌面的焦点管理 */
    const driven: string[] = [];
    const released: string[] = [];
    /** 源端是否接受驱动（锁屏等场景拒绝） */
    const drive = { accept: true };
    const driveWindow = (handle: string) => {
        driven.push(handle);
        return drive.accept;
    };
    const hubA = createWindowShareHub({
        app: appA,
        connect: a,
        server: serverA as unknown as WaylandServer,
        deviceName: (id) => a.getConnection(id)?.remoteDeviceName,
        setWindowFrameRate: (handle, fps) => frameRates.push({ handle, fps }),
        driveWindow,
        releaseWindow: (handle) => released.push(handle),
        // 测试里把宽限期缩短；真实值见 AUTO_PULL_GRACE_MS
        autoPullGraceMs: 800,
    });
    const hubB = createWindowShareHub({
        app: appB,
        connect: b,
        server: serverB as unknown as WaylandServer,
        deviceName: (id) => b.getConnection(id)?.remoteDeviceName,
        driveWindow,
        releaseWindow: (handle) => released.push(handle),
        autoPullGraceMs: 800,
    });
    await sleep(100);
    return { a, b, appA, appB, serverA, serverB, hubA, hubB, frameRates, driven, released, drive };
}

/** A 同时连接 B、C；用于验证两个接收方互相接管同一个源窗口 */
async function createTriple() {
    const manager = new LoopbackAdapterManager();
    const a = new Connect({ id: "A", adapter: () => manager.newAdapter() });
    const b = new Connect({ id: "B", adapter: () => manager.newAdapter() });
    const c = new Connect({ id: "C", adapter: () => manager.newAdapter() });
    a.setConnectionConfig({
        targetId: Connect.pointDeviceId("B"),
        from: Connect.pointId("A-B"),
        to: Connect.pointId("B-A"),
        remoteDeviceName: "设备 B",
        cert: "",
    });
    a.setConnectionConfig({
        targetId: Connect.pointDeviceId("C"),
        from: Connect.pointId("A-C"),
        to: Connect.pointId("C-A"),
        remoteDeviceName: "设备 C",
        cert: "",
    });
    b.setConnectionConfig({
        targetId: Connect.pointDeviceId("A"),
        from: Connect.pointId("B-A"),
        to: Connect.pointId("A-B"),
        remoteDeviceName: "设备 A",
        cert: "",
    });
    c.setConnectionConfig({
        targetId: Connect.pointDeviceId("A"),
        from: Connect.pointId("C-A"),
        to: Connect.pointId("A-C"),
        remoteDeviceName: "设备 A",
        cert: "",
    });
    await a.init();
    await b.init();
    await c.init();
    await a.connect({ targetId: "B" });
    await a.connect({ targetId: "C" });
    await sleep(50);

    const serverA = new FakeServer();
    const serverB = new FakeServer();
    const serverC = new FakeServer();
    const hubA = createWindowShareHub({
        app: createAppClient(a),
        connect: a,
        server: serverA as unknown as WaylandServer,
        deviceName: (id) => a.getConnection(id)?.remoteDeviceName,
        driveWindow: () => true,
        releaseWindow: () => {},
    });
    const hubB = createWindowShareHub({
        app: createAppClient(b),
        connect: b,
        server: serverB as unknown as WaylandServer,
        deviceName: (id) => b.getConnection(id)?.remoteDeviceName,
        driveWindow: () => true,
        releaseWindow: () => {},
    });
    const hubC = createWindowShareHub({
        app: createAppClient(c),
        connect: c,
        server: serverC as unknown as WaylandServer,
        deviceName: (id) => c.getConnection(id)?.remoteDeviceName,
        driveWindow: () => true,
        releaseWindow: () => {},
    });
    await sleep(100);
    return { serverA, hubA, hubB, hubC };
}

describe("window share", () => {
    it("质量是每像素每帧的比特数，码率按编码器目标帧率换算", () => {
        const common = { codec: "vp09.00.10.08", width: 1920, height: 1080, quality: 1, maxBitrate: 100_000_000 };
        const at30 = qualityBitrate({ ...common, fps: 30 });
        const at5 = qualityBitrate({ ...common, fps: 5 });
        const at60 = qualityBitrate({ ...common, fps: 60 });

        // 同一个质量下，每帧拿到的比特数不随帧率变化；低帧率只是总码率更低。
        expect(at30 / 30).toBeCloseTo(at5 / 5, 0);
        expect(at30 / 30).toBeCloseTo(at60 / 60, 0);
        // 20 Mbps 上限只限制总码率，不改变低帧率的每帧预算。
        const capped = qualityBitrate({ ...common, width: 2560, height: 1440, fps: 60, maxBitrate: 20_000_000 });
        expect(capped).toBe(20_000_000);
        expect(qualityBitrate({ ...common, width: 2560, height: 1440, fps: 5, maxBitrate: 20_000_000 })).toBeLessThan(
            20_000_000,
        );
    });

    it("不同 codec 的质量要求不同，质量 0 是下限", () => {
        expect(qualityBpp("vp09.00.10.08", 1)).toBeGreaterThan(qualityBpp("vp09.00.10.08", 0));
        expect(qualityBpp("vp8", 0)).toBeGreaterThan(qualityBpp("vp09.00.10.08", 0));
        expect(qualityBpp("vp09.00.10.08", 0)).toBeGreaterThan(qualityBpp("av01.0.08M.08", 0));
        expect(qualityBpp("raw", 1)).toBe(0);
        // 码率下限 1 Mbps：小窗口、低帧率也不会低于它。
        expect(
            qualityBitrate({
                codec: "vp09.00.10.08",
                width: 320,
                height: 180,
                fps: 1,
                quality: 0,
                maxBitrate: 20_000_000,
            }),
        ).toBe(1_000_000);
    });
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
        const { serverA, hubA, hubB, driven } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const remote = hubB.list()[0];
        hubB.input(remote.key, { type: "pointer", phase: "down", x: 12, y: 34, button: 0 });
        await waitFor(() => serverA.notifications.some((item) => item.key === "input.pointer"));
        const pointer = serverA.notifications.find((item) => item.key === "input.pointer");
        expect(pointer?.args[1]).toMatchObject({ type: "down", x: 12, y: 34, button: 0 });
        // 点击抢驱动权（互联全局抢占），聚焦由桌面的驱动入口负责，不再自己下发 window.focus
        await waitFor(() => driven.includes("w1"));
        expect(serverA.notifications.some((item) => item.key === "window.focus")).toBe(false);

        hubB.input(remote.key, { type: "key", code: 30, state: "pressed" });
        await waitFor(() => serverA.notifications.some((item) => item.key === "input.key"));
        expect(serverA.notifications.find((item) => item.key === "input.key")?.args[1]).toBe(30);

        hubB.closeRemote(remote.key);
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.close"));
        expect(serverA.notifications.find((item) => item.key === "window.close")?.args[0]).toBe("w1");

        hubA.dispose();
        hubB.dispose();
    });

    it("镜像聚焦/失焦回传源端抢占与释放", async () => {
        const { serverA, hubA, hubB, driven, released } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);
        const remote = hubB.list()[0];

        hubB.input(remote.key, { type: "focus" });
        await waitFor(() => driven.includes("w1"));
        hubB.input(remote.key, { type: "blur" });
        await waitFor(() => released.includes("w1"));

        hubA.dispose();
        hubB.dispose();
    });

    it("源端拒绝驱动时丢弃这次输入", async () => {
        const { serverA, hubA, hubB, driven, drive } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);
        const remote = hubB.list()[0];

        drive.accept = false;
        hubB.input(remote.key, { type: "key", code: 30, state: "pressed" });
        await waitFor(() => driven.includes("w1"));
        await sleep(100);
        expect(serverA.notifications.some((item) => item.key === "input.key")).toBe(false);

        hubA.dispose();
        hubB.dispose();
    });

    it("查询远端文本焦点并把输入法上屏/预编辑送到源窗口", async () => {
        const { serverA, hubA, hubB } = await createPair();
        const info = windowInfo("w1", "远端窗口");
        info.rect = { x: 20, y: 10, w: 800, h: 600 };
        serverA.windowsInfo.set("w1", info);
        serverA.textInputInfo.set("w1", {
            supported: true,
            protocol: "v3",
            enabled: true,
            cursorRect: { x: 32, y: 26, w: 4, h: 18 },
        });
        serverA.emit("window.created", info);
        await waitFor(() => hubB.list().length === 1);

        const remote = hubB.list()[0];
        const state = await hubB.textInput(remote.key);
        expect(state).toEqual({
            supported: true,
            protocol: "v3",
            enabled: true,
            // 光标矩形是 surface 坐标，接收方拿到的是窗口内容坐标
            cursorRect: { x: 12, y: 16, w: 4, h: 18 },
        });
        expect(serverA.requests.find((item) => item.key === "textInput.get")?.args[0]).toBe("w1");

        hubB.input(remote.key, { type: "text", text: "ni", preedit: true });
        await waitFor(() => serverA.notifications.some((item) => item.key === "input.text"));
        expect(serverA.notifications.find((item) => item.key === "input.text")?.args).toEqual(["w1", "ni", true]);

        hubB.input(remote.key, { type: "text", text: "你", preedit: false });
        await waitFor(() => serverA.notifications.filter((item) => item.key === "input.text").length === 2);
        expect(serverA.notifications.filter((item) => item.key === "input.text")[1]?.args).toEqual(["w1", "你", false]);

        hubA.dispose();
        hubB.dispose();
    });

    it("把新显示器尺寸同步到源窗口，取消订阅后恢复", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const masks: SourceWindowMask[] = [];
        hubA.onMask((state) => masks.push(state));

        const remote = hubB.list()[0];
        hubB.pull(remote.key, { width: 1000, height: 700, scale: 1.5, maximized: false, fullscreen: false });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.setSize"));
        expect(serverA.notifications.find((item) => item.key === "window.setSize")?.args[1]).toEqual({
            width: 1000,
            height: 700,
        });
        expect(masks[0]).toMatchObject({ windowId: "w1", active: true });
        await waitFor(() => masks.some((mask) => mask.video !== undefined));
        expect(masks.find((mask) => mask.video)?.video).toMatchObject({
            codec: "raw",
            width: 800,
            height: 600,
        });

        // 源窗口在远端时，客户端换光标要转给接收方（图像光标回退默认箭头）
        const cursors: Array<{ key: string; cursor: unknown }> = [];
        hubB.onCursor((key, cursor) => cursors.push({ key, cursor }));
        serverA.emit("cursor.changed", "client-1", { kind: "shape", shape: "text", hotspot: { x: 0, y: 0 } });
        await waitFor(() => cursors.length === 1);
        expect(cursors[0]).toEqual({ key: remote.key, cursor: { kind: "shape", shape: "text" } });
        serverA.emit("cursor.changed", "client-1", {
            kind: "image",
            surfaceId: "s1",
            hotspot: { x: 0, y: 0 },
            size: { width: 16, height: 16 },
        });
        await waitFor(() => cursors.length === 2);
        expect(cursors[1]?.cursor).toEqual({ kind: "shape", shape: "default" });

        // 同一客户端的另一个窗口换光标：不能串到这个远端窗口
        serverA.emit("cursor.changed", "client-1", { kind: "shape", shape: "pointer", hotspot: { x: 0, y: 0 } }, "w2");
        await sleep(80);
        expect(cursors.length, "别的窗口的光标不该转发给远端窗口").toBe(2);
        serverA.emit("cursor.changed", "client-1", { kind: "shape", shape: "pointer", hotspot: { x: 0, y: 0 } }, "w1");
        await waitFor(() => cursors.length === 3);
        expect(cursors[2]).toEqual({ key: remote.key, cursor: { kind: "shape", shape: "pointer" } });

        // 接收方最大化时，源窗口也进入最大化状态，应用自己的界面才能适配
        hubB.move(remote.key, { width: 1200, height: 800, scale: 1.5, maximized: true, fullscreen: false });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.maximize"));
        expect(serverA.notifications.find((item) => item.key === "window.maximize")?.args[1]).toEqual({
            width: 1200,
            height: 800,
        });

        hubB.move(remote.key, { width: 1280, height: 900, scale: 1.5, maximized: false, fullscreen: true });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.fullscreen"));
        expect(serverA.notifications.find((item) => item.key === "window.fullscreen")?.args[1]).toEqual({
            width: 1280,
            height: 900,
        });

        // 远端全屏过，恢复本地普通窗口要先退出全屏/最大化
        hubB.release(remote.key);
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.unfullscreen"));
        await waitFor(() =>
            serverA.notifications.some(
                (item) => item.key === "window.unmaximize" && (item.args[1] as { width?: number }).width === 800,
            ),
        );
        expect(masks.at(-1)).toMatchObject({ windowId: "w1", active: false });

        hubA.dispose();
        hubB.dispose();
    });

    it("共享期间限制源窗口渲染帧率，取消订阅后恢复", async () => {
        const { serverA, hubA, hubB, frameRates } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const remote = hubB.list()[0];
        hubB.pull(remote.key, { width: 800, height: 600, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() => frameRates.some((item) => item.fps !== null));
        // 测试环境没有 preview，视频回退 raw；raw 的渲染上限是 15fps
        expect(frameRates.find((item) => item.fps !== null)).toEqual({ handle: "w1", fps: 15 });

        hubB.release(remote.key);
        await waitFor(() => frameRates.some((item) => item.fps === null));
        expect(frameRates.at(-1)).toEqual({ handle: "w1", fps: null });

        hubA.dispose();
        hubB.dispose();
    });

    it("另一个设备拉取时接管窗口，原设备迟到的 move/leave 不再生效", async () => {
        const { serverA, hubA, hubB, hubC } = await createTriple();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1 && hubC.list().length === 1);

        const remoteB = hubB.list()[0];
        const remoteC = hubC.list()[0];
        hubB.pull(remoteB.key, { width: 1000, height: 700, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() =>
            serverA.notifications.some(
                (item) => item.key === "window.setSize" && (item.args[1] as { width?: number }).width === 1000,
            ),
        );

        const takebacks: string[] = [];
        hubB.onTakeback((key) => takebacks.push(key));
        // C 拉取：首条 move 带 takeover，源端把 B 退回待拉取
        hubC.pull(remoteC.key, { width: 1200, height: 800, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() => takebacks.length === 1);
        await waitFor(() =>
            serverA.notifications.some(
                (item) => item.key === "window.setSize" && (item.args[1] as { width?: number }).width === 1200,
            ),
        );

        // B 接管后迟到的 resize 和 leave 都不能再收回源窗口
        hubB.move(remoteB.key, { width: 999, height: 999, scale: 1, maximized: false, fullscreen: false });
        hubB.release(remoteB.key);
        await sleep(150);
        const lastSize = serverA.notifications.filter((item) => item.key === "window.setSize").at(-1);
        expect(lastSize?.args[1]).toEqual({ width: 1200, height: 800 });
        expect(serverA.notifications.some((item) => item.key === "window.unmaximize")).toBe(false);

        hubA.dispose();
        hubB.dispose();
        hubC.dispose();
    });

    it("源端断开后接收方关闭本地镜像", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const takebacks: string[] = [];
        hubB.onTakeback((key) => takebacks.push(key));

        const remote = hubB.list()[0];
        hubB.pull(remote.key, { width: 1000, height: 700, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.setSize"));

        hubA.takeBackSource("w1");
        await waitFor(() => takebacks.length === 1);
        expect(takebacks[0]).toBe("A/w1");
        const restored = serverA.notifications.filter((item) => item.key === "window.unmaximize").at(-1);
        expect(restored?.args[1]).toEqual({ width: 800, height: 600 });
        const resetScale = serverA.notifications.filter((item) => item.key === "window.setScale").at(-1);
        expect(resetScale?.args[1]).toBeNull();

        hubA.dispose();
        hubB.dispose();
    });

    it("客户端自绘标题栏拖动时通知接收方移动镜像", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const moves: string[] = [];
        hubB.onRemoteMove((key) => moves.push(key));

        const remote = hubB.list()[0];
        hubB.pull(remote.key, { width: 800, height: 600, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.setSize"));

        serverA.emit("window.startMove", "w1");
        await waitFor(() => moves.length === 1);
        expect(moves[0]).toBe("A/w1");

        hubA.dispose();
        hubB.dispose();
    });

    it("源窗口自己最大化时把状态转给接收方", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const states: { key: string; maximized: boolean; fullscreen: boolean }[] = [];
        hubB.onRemoteState((key, state) => states.push({ key, ...state }));

        const remote = hubB.list()[0];
        hubB.pull(remote.key, { width: 800, height: 600, scale: 1, maximized: false, fullscreen: false });
        await waitFor(() => serverA.notifications.some((item) => item.key === "window.setSize"));

        const maximized = windowInfo("w1", "远端窗口");
        maximized.states.maximized = true;
        serverA.emit("window.changed", maximized);
        await waitFor(() => states.length === 1);
        expect(states[0]).toEqual({ key: "A/w1", maximized: true, fullscreen: false });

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

    it("手动拉取后同一客户端的新窗口自动拉取，最后一个拉取释放后标记失效", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const autoPulled: string[] = [];
        hubB.onAutoPull((key) => autoPulled.push(key));
        hubB.pull("A/w1");

        // 同一客户端的新窗口直接拉取
        serverA.windowsInfo.set("w2", windowInfo("w2", "新窗口"));
        serverA.emit("window.created", windowInfo("w2", "新窗口"));
        await waitFor(() => autoPulled.includes("A/w2"));

        // appid 命中也算同一范围（xwayland 一个连接承载多个应用时按 app_id 归组）
        serverA.windowsInfo.set("w3", windowInfo("w3", "同应用", "client-9", "app"));
        serverA.emit("window.created", windowInfo("w3", "同应用", "client-9", "app"));
        await waitFor(() => autoPulled.includes("A/w3"));

        // 别的客户端、别的 app 不跟
        serverA.windowsInfo.set("w4", windowInfo("w4", "别的应用", "client-2", "other"));
        serverA.emit("window.created", windowInfo("w4", "别的应用", "client-2", "other"));
        await waitFor(() => hubB.list().some((remote) => remote.key === "A/w4"));
        expect(autoPulled).toEqual(["A/w2", "A/w3"]);

        // 没有已拉取窗口后标记失效
        hubB.release("A/w1");
        serverA.windowsInfo.set("w5", windowInfo("w5", "再来一个"));
        serverA.emit("window.created", windowInfo("w5", "再来一个"));
        await waitFor(() => hubB.list().some((remote) => remote.key === "A/w5"));
        await sleep(50);
        expect(autoPulled).toEqual(["A/w2", "A/w3"]);

        hubA.dispose();
        hubB.dispose();
    });

    it("镜像关闭后应用自己重开窗口：宽限期内仍自动拉取", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const autoPulled: string[] = [];
        hubB.onAutoPull((key) => autoPulled.push(key));
        hubB.pull("A/w1");

        // 应用自己关掉旧窗口（不是本机取消订阅）
        serverA.windowsInfo.delete("w1");
        serverA.emit("window.closed", "w1");
        await waitFor(() => hubB.list().length === 0);

        // 宽限期内同一应用自己开出新窗口：直接自动拉取，不掉回待拉取
        serverA.windowsInfo.set("w2", windowInfo("w2", "重开的窗口"));
        serverA.emit("window.created", windowInfo("w2", "重开的窗口"));
        await waitFor(() => autoPulled.includes("A/w2"));

        hubA.dispose();
        hubB.dispose();
    });

    it("宽限期过后应用再开窗口回到待拉取", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "远端窗口"));
        serverA.emit("window.created", windowInfo("w1", "远端窗口"));
        await waitFor(() => hubB.list().length === 1);

        const autoPulled: string[] = [];
        hubB.onAutoPull((key) => autoPulled.push(key));
        hubB.pull("A/w1");

        serverA.windowsInfo.delete("w1");
        serverA.emit("window.closed", "w1");
        await waitFor(() => hubB.list().length === 0);
        // 等测试用宽限期（800ms）过去
        await sleep(1200);

        serverA.windowsInfo.set("w2", windowInfo("w2", "迟到的窗口"));
        serverA.emit("window.created", windowInfo("w2", "迟到的窗口"));
        await waitFor(() => hubB.list().some((remote) => remote.key === "A/w2"));
        await sleep(50);
        expect(autoPulled).toEqual([]);

        hubA.dispose();
        hubB.dispose();
    });

    it("markAutoPull 图标启动器入口：按 app_id 打标记，取消后不再自动拉取", async () => {
        const { serverA, hubA, hubB } = await createPair();
        const autoPulled: string[] = [];
        hubB.onAutoPull((key) => autoPulled.push(key));

        // 图标启动器在启动时打标记：该应用的新窗口走同一套自动拉取
        const unmark = hubB.markAutoPull({ deviceId: "A", appId: "launcher-app", source: "launch" });
        serverA.windowsInfo.set("w1", windowInfo("w1", "启动的窗口", "client-7", "launcher-app"));
        serverA.emit("window.created", windowInfo("w1", "启动的窗口", "client-7", "launcher-app"));
        await waitFor(() => autoPulled.includes("A/w1"));

        unmark();
        serverA.windowsInfo.set("w2", windowInfo("w2", "第二个窗口", "client-7", "launcher-app"));
        serverA.emit("window.created", windowInfo("w2", "第二个窗口", "client-7", "launcher-app"));
        await waitFor(() => hubB.list().some((remote) => remote.key === "A/w2"));
        await sleep(50);
        expect(autoPulled).toEqual(["A/w1"]);

        hubA.dispose();
        hubB.dispose();
    });

    it("launch 标记按 desktopFile 归一化匹配，命中标记带着起飞点", async () => {
        const { serverA, hubA, hubB } = await createPair();
        const marks: { source: string; origin?: unknown }[] = [];
        hubB.onAutoPull((_key, mark) => marks.push({ source: mark.source, origin: mark.origin }));

        const origin = { left: 10, top: 20, width: 48, height: 48 };
        hubB.markAutoPull({ deviceId: "A", appId: "org.example.app.desktop", source: "launch", origin });

        // 窗口 app_id 不带 .desktop 后缀：照样命中，起飞点原样交给拉取方
        serverA.windowsInfo.set("w1", windowInfo("w1", "启动的窗口", "client-3", "org.example.app"));
        serverA.emit("window.created", windowInfo("w1", "启动的窗口", "client-3", "org.example.app"));
        await waitFor(() => marks.length === 1);
        expect(marks[0].source).toBe("launch");
        expect(marks[0].origin).toEqual(origin);

        hubA.dispose();
        hubB.dispose();
    });

    it("子窗口进列表带 parent/modal，顶层窗口 parent 为空", async () => {
        const { serverA, hubA, hubB } = await createPair();
        serverA.windowsInfo.set("w1", windowInfo("w1", "主窗口"));
        serverA.emit("window.created", windowInfo("w1", "主窗口"));
        await waitFor(() => hubB.list().length === 1);

        // 对话框（子窗口）不再被顶层过滤掉：parent 指向父窗口，modal 一并同步
        serverA.windowsInfo.set("w2", windowInfo("w2", "另存为", "client-1", "app", "w1", true));
        serverA.emit("window.created", windowInfo("w2", "另存为", "client-1", "app", "w1", true));
        await waitFor(() => hubB.list().length === 2);

        const parent = hubB.list().find((remote) => remote.key === "A/w1");
        const child = hubB.list().find((remote) => remote.key === "A/w2");
        expect(parent?.window.parent).toBe("");
        expect(parent?.window.modal).toBe(false);
        expect(child?.window.parent).toBe("w1");
        expect(child?.window.modal).toBe(true);

        hubA.dispose();
        hubB.dispose();
    });
});
