/**
 * 假远端设备：和桌面 mock 同进程，但对端走真实 Connect / AppClient / WindowShareHub。
 *
 * 桌面拿到的仍然是普通的 `myde.MConnect()` 连接；这里只把传输换成 loopback，
 * 源窗口来自一个 mock Wayland server。远端窗口列表、输入、拉取、遮罩、视频订阅
 * 都走真实 window-share 协议，不需要第二台机器或 WebRTC。
 */
import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { createAppClient } from "../../../../src/connect/app";
import { Connect } from "../../../../src/connect/connect";
import type { WaylandServer } from "../../../../src/wayland";
import {
    createMockClient,
    createMockServer,
    createMockWindow,
    type MockWaylandClient,
    type MockWaylandServer,
} from "../../../../test/mock";
import { createWindowShareHub, type WindowShareHub } from "../../src/window_share";

export type MockRemoteWindowOptions = {
    /** 源窗口 id；不传自动生成 */
    id?: string;
    /** 源端 Wayland client id；同一个客户端可以放多个窗口 */
    clientId?: string;
    appid?: string;
    title?: string;
    width?: number;
    height?: number;
    decorated?: boolean;
    color?: string;
    label?: string;
};

export type MockRemoteInput = {
    key: string;
    args: unknown[];
    at: number;
};

export type MockRemoteDevice = {
    /** 交给桌面 `MConnect` 的一端 */
    readonly connect: Connect;
    /** 对端在连接配置里的 targetId */
    readonly targetId: string;
    /** 造一个源窗口；返回源端 handle */
    addWindow(options?: MockRemoteWindowOptions): string;
    updateWindow(handle: string, patch: Partial<MockRemoteWindowOptions>): void;
    removeWindow(handle: string): void;
    listWindows(): Array<{
        handle: string;
        clientId: string;
        appid: string;
        title: string;
        width: number;
        height: number;
    }>;
    /** 桌面发过来的输入（pointer/scroll/key/text/close） */
    readonly inputs: MockRemoteInput[];
    clearInputs(): void;
    /** 桌面 main 调用过 connect.init() 后建立 loopback 连接 */
    start(): Promise<void>;
    dispose(): void;
};

type SourceWindow = {
    handle: string;
    winId: string;
    clientId: string;
    appid: string;
    title: string;
    decorated: boolean;
    color: string;
    label: string;
    frame: number;
};

const LOCAL_ID = "local";
const REMOTE_ID = "remote";
const FRAME_INTERVAL_MS = 100;

let windowSeq = 0;

function sourceColor(index: number): string {
    return ["#3b6ea5", "#1e2a24", "#6b4f8a", "#8a4f4f"][index % 4];
}

/**
 * 建立一对 loopback 设备并启动假远端桌面。
 *
 * 返回的 `connect` 已经配好到 `remote` 的连接配置，但不会提前 init：
 * 桌面 main 会按自己的节奏 `connect.init()`，这里只把 init 变幂等，
 * 然后等桌面启动后再主动 connect。
 */
export async function createMockRemoteDevice(
    options: { deviceName?: string; localName?: string } = {},
): Promise<MockRemoteDevice> {
    const remoteName = options.deviceName ?? "模拟远程设备";
    const localName = options.localName ?? "本机";
    const manager = new LoopbackAdapterManager();
    const local = new Connect({ id: LOCAL_ID, adapter: () => manager.newAdapter() });
    const remote = new Connect({ id: REMOTE_ID, adapter: () => manager.newAdapter() });

    local.setConnectionConfig({
        targetId: Connect.pointDeviceId(REMOTE_ID),
        from: Connect.pointId(`${LOCAL_ID}-${REMOTE_ID}`),
        to: Connect.pointId(`${REMOTE_ID}-${LOCAL_ID}`),
        remoteDeviceName: remoteName,
        cert: "",
    });
    remote.setConnectionConfig({
        targetId: Connect.pointDeviceId(LOCAL_ID),
        from: Connect.pointId(`${REMOTE_ID}-${LOCAL_ID}`),
        to: Connect.pointId(`${LOCAL_ID}-${REMOTE_ID}`),
        remoteDeviceName: localName,
        cert: "",
    });

    // 桌面 main 会调 connect.init()；和我们后面的 start() 共用同一次初始化
    let localInit: Promise<void> | undefined;
    const rawLocalInit = local.init.bind(local);
    local.init = () => (localInit ??= rawLocalInit().then(() => {}));

    // 远端先就绪，等桌面连上来；此时还没有建立连接
    await remote.init();

    const server: MockWaylandServer = createMockServer();
    const sourceWindows = new Map<string, SourceWindow>();
    const clients = new Map<string, MockWaylandClient>();
    const inputs: MockRemoteInput[] = [];

    const rawNotify = server.notify.bind(server);
    server.notify = (key, ...args) => {
        if (key.startsWith("input.") || key === "window.close") {
            inputs.push({ key, args, at: Date.now() });
        }
        rawNotify(key, ...args);
    };
    const rawRequest = server.request.bind(server);
    server.request = async (event, ...args) => {
        // 源端没有真实输入法；返回空状态，避免 WindowShareHub 拿到 mock 的数组返回
        if (event === "textInput.get") return { supported: false, enabled: false, cursorRect: null };
        return rawRequest(event, ...args);
    };
    server.on("window.closed", (handle: string) => {
        sourceWindows.delete(handle);
    });

    const clientFor = (clientId: string): MockWaylandClient => {
        const existing = clients.get(clientId);
        if (existing) return existing;
        const client = createMockClient({ id: clientId, server });
        server.clients.set(clientId, client);
        server.emit("client.opened", clientId);
        clients.set(clientId, client);
        return client;
    };

    const drawWindow = (handle: string) => {
        const source = sourceWindows.get(handle);
        const info = server.windows.get(handle);
        if (!source || !info) return;
        const width = Math.max(1, Math.round(info.rect.w));
        const height = Math.max(1, Math.round(info.rect.h));
        const preview = server.windows.preview(handle);
        if (!preview) return;
        if (preview.width !== width || preview.height !== height) {
            preview.width = width;
            preview.height = height;
        }
        const ctx = preview.getContext("2d");
        if (!ctx) return;
        ctx.fillStyle = source.color;
        ctx.fillRect(0, 0, width, height);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "rgba(255,255,255,0.92)";
        ctx.font = `${Math.max(14, Math.round(width / 28))}px system-ui, sans-serif`;
        ctx.fillText(source.label, width / 2, height / 2);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.font = `${Math.max(10, Math.round(width / 60))}px monospace`;
        ctx.fillText(`${source.appid} · ${width}×${height}`, width / 2, height / 2 + Math.round(width / 22));
        const x = (source.frame++ * 4) % Math.max(1, width);
        ctx.fillStyle = "rgba(255,255,255,0.35)";
        ctx.fillRect(x, height - 8, 14, 8);
        server.emit("window.frame", handle);
    };

    const addWindow = (opts: MockRemoteWindowOptions = {}): string => {
        const winId = opts.id ?? `win-${++windowSeq}`;
        const clientId = opts.clientId ?? "remote-client";
        const width = Math.max(1, opts.width ?? 800);
        const height = Math.max(1, opts.height ?? 600);
        const client = clientFor(clientId);
        const window = createMockWindow(winId, {
            onAppidChanged: (appid) => client.emit("windowAppid", winId, appid),
            onTitleChanged: (title) => client.emit("windowTitle", winId, title),
        });
        const appid = opts.appid ?? "mock.remote.app";
        const title = opts.title ?? "Remote Window";
        window.setAppid(appid);
        window.setTitle(title);
        window.setWinBoxData({ width, height });
        client.getWindows().set(winId, window);
        client.emit("windowCreated", winId, `render-${winId}`);
        const handle = server.handleOf(clientId, winId);
        if (!handle) throw new Error(`创建 mock 远端窗口失败: ${winId}`);
        const info = server.windows.get(handle);
        if (info) {
            info.decorated = opts.decorated === true;
            server.emit("window.changed", info);
        }
        sourceWindows.set(handle, {
            handle,
            winId,
            clientId,
            appid,
            title,
            decorated: opts.decorated === true,
            color: opts.color ?? sourceColor(sourceWindows.size),
            label: opts.label ?? title,
            frame: 0,
        });
        drawWindow(handle);
        return handle;
    };

    const updateWindow = (handle: string, patch: Partial<MockRemoteWindowOptions>) => {
        const source = sourceWindows.get(handle);
        const info = server.windows.get(handle);
        if (!source || !info) return;
        const client = clients.get(source.clientId);
        const window = client?.getWindows().get(source.winId);
        if (patch.appid !== undefined) {
            source.appid = patch.appid;
            window?.setAppid(patch.appid);
        }
        if (patch.title !== undefined) {
            source.title = patch.title;
            window?.setTitle(patch.title);
        }
        if (patch.label !== undefined) source.label = patch.label;
        if (patch.color !== undefined) source.color = patch.color;
        if (patch.decorated !== undefined) {
            source.decorated = patch.decorated;
            info.decorated = patch.decorated;
            server.emit("window.changed", info);
        }
        if (patch.width !== undefined || patch.height !== undefined) {
            const width = Math.max(1, Math.round(patch.width ?? info.rect.w));
            const height = Math.max(1, Math.round(patch.height ?? info.rect.h));
            window?.setSize(width, height);
            server.notify("window.setSize", handle, { width, height });
        }
        drawWindow(handle);
    };

    const removeWindow = (handle: string) => {
        const source = sourceWindows.get(handle);
        if (!source) return;
        clients.get(source.clientId)?.emit("windowClosed", source.winId);
        sourceWindows.delete(handle);
    };

    const app = createAppClient(remote);
    const hub: WindowShareHub = createWindowShareHub({
        app,
        connect: remote,
        server: server as unknown as WaylandServer,
        deviceName: (deviceId) => remote.getConnection(deviceId)?.remoteDeviceName ?? deviceId,
        setWindowFrameRate: () => {},
        driveWindow: () => true,
        releaseWindow: () => {},
    });

    // 默认放两个源窗口：一个服务端装饰、一个自绘；不同 clientId 便于验证 appid/clientId 分离
    addWindow({
        id: "editor",
        clientId: "remote-editor",
        appid: "mock.remote.editor",
        title: "Remote Editor",
        width: 900,
        height: 600,
        decorated: true,
        color: sourceColor(0),
        label: "Remote Editor",
    });
    addWindow({
        id: "terminal",
        clientId: "remote-terminal",
        appid: "mock.remote.terminal",
        title: "Remote Terminal",
        width: 720,
        height: 460,
        decorated: false,
        color: sourceColor(1),
        label: "Remote Terminal",
    });

    const timer = setInterval(() => {
        for (const handle of sourceWindows.keys()) drawWindow(handle);
    }, FRAME_INTERVAL_MS);

    let started = false;
    const start = async () => {
        if (started) return;
        started = true;
        const connected = new Promise<void>((resolve) => {
            const off = local.on("connected", (targetId: string) => {
                if (targetId !== REMOTE_ID) return;
                off();
                resolve();
            });
            setTimeout(() => {
                off();
                resolve();
            }, 3000);
        });
        try {
            await local.init();
            await local.connect({ targetId: REMOTE_ID });
            await connected;
        } catch (error) {
            console.warn("[mock-remote] loopback 连接失败", error);
        }
    };

    return {
        connect: local,
        targetId: REMOTE_ID,
        addWindow,
        updateWindow,
        removeWindow,
        listWindows: () =>
            [...sourceWindows.values()].map((window) => {
                const info = server.windows.get(window.handle);
                return {
                    handle: window.handle,
                    clientId: window.clientId,
                    appid: info?.appid ?? window.appid,
                    title: info?.title ?? window.title,
                    width: info?.rect.w ?? 0,
                    height: info?.rect.h ?? 0,
                };
            }),
        inputs,
        clearInputs: () => {
            inputs.length = 0;
        },
        start,
        dispose: () => {
            clearInterval(timer);
            for (const handle of [...sourceWindows.keys()]) removeWindow(handle);
            hub.dispose();
        },
    };
}
