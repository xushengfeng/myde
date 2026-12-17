import type { InputManager } from "myde-input";
import { Connect } from "../../src/connect/connect";
import { MemoryConnectStorage } from "../../src/connect/storage";
import type { DesktopApi, NativeFsNamespace } from "../../src/desktop-api";
import { EventEmitter } from "../../src/event-emitter/event-emitter";
import { absPosMapping, absRange, absRatio } from "../../src/input_map/abs";
import type {
    CpuTopology,
    Item,
    ProcessDetail,
    SystemSnapshot,
    WatchSystemOptions,
} from "../../src/sys_api/app_control";
import type { TrayEvents, TrayItemEvents, tray } from "../../src/sys_api/appIndicator";
import type { BlueDeviceEvents, BlueEvents, blue } from "../../src/sys_api/blue";
import type { display, Rect, ScreenColor, Transform } from "../../src/sys_api/display";
import type { ExecOptions, ExecResult } from "../../src/sys_api/exec";
import { fingerprintVerifySession } from "../../src/sys_api/fingerprint";
import { inputSim } from "../../src/sys_api/input_sim";
import type { LidEvents, lid } from "../../src/sys_api/lid";
import type { MenuItem } from "../../src/sys_api/menu";
import type { MprisEvents, mpris } from "../../src/sys_api/mpris";
import type { AccessPointEvents, NetworkEvents, network, WifiDeviceEvents } from "../../src/sys_api/network";
import type {
    NotificationData,
    NotificationEvents,
    NotificationInput,
    notification,
} from "../../src/sys_api/notification";
import type {
    PowerDeviceEvents,
    PowerEvents,
    PowerProfile,
    PowerProfilesEvents,
    power,
    powerProfiles,
} from "../../src/sys_api/power";
import type { TemperatureEvents, TemperatureSensor, temperature } from "../../src/sys_api/temperature";
import { throttle } from "../../src/utils/throttle";
import type { renderTools, renderToolsOn } from "../../src/wayland/render_tools";
import type { MockBrightnessManager } from "./brightness-mock";
import { createMockBrightness } from "./brightness-mock";
import type { MockRenderTools } from "./render-tools";
import type { MockVolumeManager } from "./volume-mock";
import { createMockVolume } from "./volume-mock";

/**
 * 提取类的公共成员（排除构造函数和private成员）
 * TypeScript的keyof自动排除private成员，所以Omit<T, 'constructor'>即可
 */
type MockType<T> = Omit<T, "constructor">;

let globalRenderTools: MockRenderTools | null = null;

export function setGlobalRenderTools(renderTools: MockRenderTools): void {
    globalRenderTools = renderTools;
}

export function getGlobalRenderTools(): MockRenderTools | null {
    return globalRenderTools;
}

export interface MockWaylandWindow {
    focus(): boolean;
    blur(): void;
    setWinBoxData(data: { width: number; height: number }): void;
    getSize(): { width: number; height: number };
    setSize(w: number, h: number): void;
    maximize(width: number, height: number): void;
    unmaximize(width: number, height: number): void;
    minimize(): void;
    close(): void;
    /** 该 toplevel 的 xdg app_id（和连接级 clientId 分开） */
    getAppid(): string;
    setAppid(appid: string): void;
    getTitle(): string;
    setTitle(title: string): void;
    getDecorated(): boolean;
    setDecorated(decorated: boolean): void;
    point: {
        renderId(): string;
        inWin(p: { x: number; y: number }): boolean;
        updatePointerFocus(p: { x: number; y: number }): { x: number; y: number } | undefined;
        sendPointerEvent(type: "move" | "down" | "up", p: { x: number; y: number; button: number }): void;
        sendScrollEvent(op: { p: { deltaX: number; deltaY: number; deltaZ: number } }): void;
        sendKeyEvent(code: number, state: "pressed" | "released"): void;
    };
    getPreview(): OffscreenCanvas;
}

/** 与 `src/wayland/api.ts` 的 WindowInfo 同形 */
export interface MockWindowInfo {
    handle: string;
    clientId: string;
    appid: string;
    decorated: boolean;
    title: string;
    rect: { x: number; y: number; w: number; h: number };
    /** 输出缩放：桌面显示尺寸 = rect × scale */
    scale: number;
    states: { activated: boolean; maximized: boolean; minimized: boolean; fullscreen: boolean };
    /** 父窗口 handle；顶层窗口为 null */
    parent: string | null;
    /** 模态提示（xdg-dialog-v1） */
    modal: boolean;
    /** 客户端 set_min_size / set_max_size（逻辑尺寸，0 = 不限制） */
    minSize: { width: number; height: number };
    maxSize: { width: number; height: number };
    renderId: string;
}

/**
 * 应用侧（被模拟的 wayland client）。桌面拿不到它 —— 桌面只通过
 * `server.on/notify/windows.*` 与之交互，client 只负责把语义事实抛给 server。
 */
export interface MockWaylandClient {
    id: string;
    getWindows(): Map<string, MockWaylandWindow>;
    getAppid(): string;
    setAppid(appid: string): void;
    setLogConfig(config: { receive: boolean | string[]; send: boolean | string[] }): void;
    on(event: string, cb: (...args: any[]) => void): MockWaylandClient;
    emit(event: string, ...args: any[]): void;
    close(): void;
}

/** 与 `src/wayland/api.ts` 的 ServerEvents / 查询 / notify 同形的 mock 服务端 */
export interface MockWaylandServer {
    socketDir: string;
    socketName: string;
    clients: Map<string, MockWaylandClient>;
    startXwayland(): Promise<number | undefined>;
    windows: {
        list(): MockWindowInfo[];
        get(handle: string): MockWindowInfo | undefined;
        preview(handle: string): OffscreenCanvas | undefined;
        hitTest(handle: string, p: { x: number; y: number }): boolean;
        /** xdg-foreign 导出句柄 → 窗口；mock 永远解析不到 */
        lookupExport(exported: string): string | undefined;
    };
    cursor: { get(clientId: string): unknown };
    /** 当前 client 指针 grab 的窗口；mock 不模拟 grab，永远没有 */
    pointerGrab(seat?: string): string | null;
    /** 输出配置（单屏 mock） */
    outputs: {
        get(): {
            name: string;
            description: string;
            mode: { width: number; height: number; refresh: number };
            scale: number;
            transform: "normal";
        };
        set(output: { scale: number }): void;
    };
    /** 造窗口：分配全局 handle 并发出 `window.created` */
    openWindow(op: {
        clientId: string;
        winId?: string;
        renderId: string;
        width?: number;
        height?: number;
        /** 是否绘制服务端装饰，默认 false */
        decorated?: boolean;
        /** 该 toplevel 的 xdg app_id；不传用连接级默认值 */
        appid?: string;
        title?: string;
        /** 父窗口 handle：子窗口叠在父窗口所在屏上 */
        parent?: string;
        /** 模态（配合 parent） */
        modal?: boolean;
        /** 客户端尺寸限制（逻辑尺寸，0 = 不限制） */
        minSize?: { width: number; height: number };
        maxSize?: { width: number; height: number };
    }): string;
    /** 改父子关系并发出 `window.changed`；`null` 取消父窗口 */
    setWindowParent(handle: string, parent: string | null): void;
    closeWindow(handle: string): void;
    closeWindowOf(clientId: string, winId: string): void;
    handleOf(clientId: string, winId: string): string | undefined;
    /** client 的 appid 变化后调用，给该客户端每个窗口发 `window.changed` */
    touchAppid(clientId: string): void;
    /** 改单个窗口的 xdg app_id 并发 `window.changed` */
    setWindowAppid(handle: string, appid: string): void;
    setWindowTitle(handle: string, title: string): void;
    on(event: string, cb: (...args: any[]) => void): MockWaylandServer;
    off(event: string, cb: (...args: any[]) => void): MockWaylandServer;
    emit(event: string, ...args: any[]): void;
    respond(event: string, cb: (...args: any[]) => any): () => void;
    request(event: string, ...args: any[]): Promise<any>;
    notify(event: string, ...args: any[]): void;
    destroy(): void;
}

export interface MockConfig {
    /** 是否启用详细日志，默认false */
    verbose?: boolean;
    /** 自定义MSysApi实现（部分覆盖） */
    sysApi?: Partial<DesktopApi["MSysApi"]>;
    /** 自定义MInputMap实现（部分覆盖） */
    inputMap?: Partial<DesktopApi["MInputMap"]>;
    /** 自定义MSetting实现 */
    setting?: DesktopApi["MSetting"];
    /** 自定义MConnect实现 */
    connect?: DesktopApi["MConnect"];
    /** 自定义vfs文件存储 */
    vfsStore?: MockVfsStore;
    /** 蓝牙管理器 */
    blueManager?: MockBlueManager;
    /** 网络管理器 */
    networkManager?: MockNetworkManager;
    /** 电源管理器 */
    powerManager?: MockPowerManager;
    /** 电源性能模式管理器 */
    powerProfilesManager?: MockPowerProfilesManager;
    /** 合盖状态管理器 */
    lidManager?: MockLidManager;
    /** 通知管理器 */
    notificationManager?: MockNotificationManager;
    /** MPRIS管理器 */
    mprisManager?: MockMprisManager;
    /** 托盘管理器 */
    trayManager?: MockTrayManager;
    /** 音量管理器 */
    volumeManager?: MockVolumeManager;
    /** 屏幕亮度管理器 */
    brightnessManager?: MockBrightnessManager;
}

type SettingInitReturn = ReturnType<DesktopApi["MSetting"]["init"]>;

function createMockRenderTools(): renderTools {
    if (globalRenderTools) {
        return globalRenderTools;
    }
    return {
        on(_op?: renderToolsOn): void {},
        idScope(): (id: unknown) => string {
            return (id: unknown) => String(id);
        },
        bindCanvas(_id: string): void {},
        renderCanvas(_canvas: OffscreenCanvas, _id: string): void {},
        destroyCanvas(_id: string): void {},
        setCanvasAnchor(_id: string, _parentId: string): void {},
        setCanvasOffset(_id: string, _x: number, _y: number): void {},
        setBufferOffset(_id: string, _x: number, _y: number): void {},
        setBlurRegion(_id: string, _region: unknown): void {},
        createXdgSurfaceEle(_id: string, _canvasId: string): void {},
        getXdgSurfaceEle(_id: string): unknown {
            return undefined;
        },
        destroyXdgSurfaceEle(_id: string, _type: "toplevel" | "popup"): void {},
        setXdgSurfaceGeo(_id: string, _width: number, _height: number, _offsetX: number, _offsetY: number): void {},
        asToplevel(_id: string): void {},
        addPopupToXdgSurface(_popupSurfaceId: string, _parentSurfaceId: string): void {},
        setPopupPosi(_popupSurfaceId: string, _x: number, _y: number): void {},
        setCursor(_canvas: OffscreenCanvas | string | undefined, _hotspotX: number, _hotspotY: number): void {},
    };
}

export function createMockClient(op?: string | { id?: string; server?: MockWaylandServer }): MockWaylandClient {
    const id = typeof op === "string" ? op : (op?.id ?? "mock-client");
    const server = typeof op === "string" ? undefined : op?.server;
    const windows = new Map<string, MockWaylandWindow>();
    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    let appid = "";

    const dispatch = (event: string, ...args: any[]) => {
        // biome-ignore  lint/suspicious/useIterableCallbackReturn:''
        listeners.get(event)?.forEach((cb) => cb(...args));
    };

    const client: MockWaylandClient = {
        id,
        getWindows: () => windows,
        getAppid: () => appid,
        setAppid: (next: string) => {
            appid = next;
            dispatch("appid", next);
            server?.touchAppid(id);
        },
        setLogConfig: (_config) => {},
        on(event: string, cb: (...args: any[]) => void) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)?.add(cb);
            return client;
        },
        /**
         * 应用侧抛出的语义事实：先派发给本 client 的监听者，再 fan-in 到 server
         * （server 转成 `window.*` 域事件，与真实实现一致）。
         */
        emit(event: string, ...args: any[]) {
            dispatch(event, ...args);
            if (!server) return;
            const winId = args[0] as string | undefined;
            const handle = winId === undefined ? undefined : server.handleOf(id, winId);
            switch (event) {
                case "windowCreated": {
                    const win = winId === undefined ? undefined : windows.get(winId);
                    const size = win?.getSize();
                    server.openWindow({
                        clientId: id,
                        winId,
                        renderId: args[1] as string,
                        width: size?.width,
                        height: size?.height,
                        decorated: win?.getDecorated() ?? false,
                        // 窗口没有自己的 appid/标题时回退到连接级默认值
                        appid: win?.getAppid() || undefined,
                        title: win?.getTitle() || undefined,
                    });
                    break;
                }
                case "windowClosed":
                    if (winId) server.closeWindowOf(id, winId);
                    break;
                case "windowResized": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    const width = args[1] as number;
                    const height = args[2] as number;
                    if (!info || width <= 0 || height <= 0) break;
                    if (info.rect.w === width && info.rect.h === height) break;
                    info.rect = { ...info.rect, w: width, h: height };
                    server.emit("window.changed", info);
                    break;
                }
                case "windowDecorated": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    const decorated = Boolean(args[1]);
                    if (!info || info.decorated === decorated) break;
                    info.decorated = decorated;
                    server.emit("window.changed", info);
                    break;
                }
                case "windowAppid":
                    if (handle) server.setWindowAppid(handle, args[1] as string);
                    break;
                case "windowTitle":
                    if (handle) server.setWindowTitle(handle, args[1] as string);
                    break;
                case "windowFrame":
                    if (handle) server.emit("window.frame", handle);
                    break;
                case "windowStartMove":
                    if (handle) server.emit("window.startMove", handle);
                    break;
                case "windowMaximized": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    if (!info) break;
                    info.states.maximized = true;
                    info.states.fullscreen = false;
                    info.states.minimized = false;
                    server.emit("window.changed", info);
                    break;
                }
                case "windowUnMaximized": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    if (!info) break;
                    info.states.maximized = false;
                    server.emit("window.changed", info);
                    break;
                }
                case "windowFullscreen": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    if (!info) break;
                    info.states.fullscreen = true;
                    info.states.maximized = false;
                    server.emit("window.changed", info);
                    break;
                }
                case "windowUnFullscreen": {
                    if (!handle) break;
                    const info = server.windows.get(handle);
                    if (!info) break;
                    info.states.fullscreen = false;
                    server.emit("window.changed", info);
                    break;
                }
                case "windowParent": {
                    if (!handle) break;
                    const parentWinId = args[1] as string | undefined;
                    const parentHandle = parentWinId === undefined ? null : (server.handleOf(id, parentWinId) ?? null);
                    server.setWindowParent(handle, parentHandle);
                    break;
                }
            }
        },
        close() {
            dispatch("close");
            windows.clear();
            listeners.clear();
        },
    };
    return client;
}

/**
 * 与 `src/wayland/host/server.ts` 同形状的 mock 服务端：
 * 全局 handle 表、域事件 fan-in、`windows.*` 查询、`notify`/`respond`。
 * 桌面开发者拿它跑界面，无需真实 dbus/wayland。
 */
export function createMockServer(): MockWaylandServer {
    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    const responders = new Map<string, (...args: any[]) => any>();
    const clients = new Map<string, MockWaylandClient>();
    const infos = new Map<string, MockWindowInfo>();
    const handleByWin = new Map<string, string>();
    const winByHandle = new Map<string, string>();
    const fullscreenRestoreMaximized = new Map<string, boolean>();
    let nextHandle = 1;

    const dispatch = (event: string, ...args: any[]) => {
        // biome-ignore  lint/suspicious/useIterableCallbackReturn:''
        listeners.get(event)?.forEach((cb) => cb(...args));
    };
    const key = (clientId: string, winId: string) => `${clientId}|${winId}`;
    const changed = (info: MockWindowInfo) => dispatch("window.changed", info);
    /** 该窗口对应的客户端窗口对象；输入事件直接落到它上面 */
    const winOf = (info: MockWindowInfo) => {
        const winId = winByHandle.get(info.handle);
        return winId === undefined ? undefined : clients.get(info.clientId)?.getWindows().get(winId);
    };
    /** 桌面发来的 configure 通知到应用侧（状态/尺寸变化），由应用决定是否重绘提交 */
    const notifyConfigure = (info: MockWindowInfo, size?: { width?: number; height?: number }) => {
        const winId = winByHandle.get(info.handle);
        if (winId === undefined) return;
        clients.get(info.clientId)?.emit("windowConfigure", winId, {
            width: size?.width && size.width > 0 ? size.width : info.rect.w,
            height: size?.height && size.height > 0 ? size.height : info.rect.h,
            states: { ...info.states },
        });
    };
    let output = {
        name: "output0",
        description: "Output 0",
        mode: { width: 1920, height: 1080, refresh: 60000 },
        scale: 1,
        transform: "normal" as const,
    };

    const server: MockWaylandServer = {
        socketDir: "/tmp/mock",
        socketName: "mock-socket",
        clients,
        startXwayland: async () => undefined,
        windows: {
            list: () => Array.from(infos.values()),
            get: (handle) => infos.get(handle),
            preview: (handle) => {
                const info = infos.get(handle);
                const winId = winByHandle.get(handle);
                if (!info || winId === undefined) return undefined;
                return clients.get(info.clientId)?.getWindows().get(winId)?.getPreview();
            },
            // mock 不模拟 popup，按窗口几何判断
            hitTest: (handle, p) => {
                const info = infos.get(handle);
                if (!info) return false;
                return p.x >= 0 && p.x < info.rect.w && p.y >= 0 && p.y < info.rect.h;
            },
            lookupExport: () => undefined,
        },
        cursor: { get: (clientId) => (clients.has(clientId) ? "default" : undefined) },
        pointerGrab: () => null,
        outputs: {
            get: () => output,
            set(next) {
                output = { ...output, ...next };
                for (const info of infos.values()) {
                    info.scale = output.scale;
                    changed(info);
                }
            },
        },
        openWindow(op) {
            const handle = `w${nextHandle++}`;
            const info: MockWindowInfo = {
                handle,
                clientId: op.clientId,
                appid: op.appid ?? clients.get(op.clientId)?.getAppid() ?? "",
                decorated: op.decorated ?? false,
                title: op.title ?? "",
                rect: { x: 0, y: 0, w: op.width ?? 0, h: op.height ?? 0 },
                scale: output.scale,
                states: { activated: false, maximized: false, minimized: false, fullscreen: false },
                parent: op.parent ?? null,
                modal: op.modal ?? false,
                minSize: op.minSize ?? { width: 0, height: 0 },
                maxSize: op.maxSize ?? { width: 0, height: 0 },
                renderId: op.renderId,
            };
            infos.set(handle, info);
            if (op.winId !== undefined) {
                handleByWin.set(key(op.clientId, op.winId), handle);
                winByHandle.set(handle, op.winId);
            }
            dispatch("window.created", info);
            return handle;
        },
        setWindowParent(handle, parent) {
            const info = infos.get(handle);
            if (!info || info.parent === parent) return;
            info.parent = parent;
            changed(info);
        },
        closeWindow(handle) {
            const info = infos.get(handle);
            if (!info) return;
            const winId = winByHandle.get(handle);
            infos.delete(handle);
            winByHandle.delete(handle);
            fullscreenRestoreMaximized.delete(handle);
            for (const [k, v] of handleByWin) if (v === handle) handleByWin.delete(k);
            // 桌面或远端关闭窗口时，客户端应用也要停下来（surface/帧循环）
            if (winId !== undefined) clients.get(info.clientId)?.emit("windowClosed", winId);
            dispatch("window.closed", handle);
        },
        closeWindowOf(clientId, winId) {
            const handle = handleByWin.get(key(clientId, winId));
            if (handle !== undefined) server.closeWindow(handle);
        },
        handleOf: (clientId, winId) => handleByWin.get(key(clientId, winId)),
        touchAppid(clientId) {
            const appid = clients.get(clientId)?.getAppid() ?? "";
            for (const info of infos.values()) {
                if (info.clientId !== clientId) continue;
                info.appid = appid;
                changed(info);
            }
        },
        setWindowAppid(handle, appid) {
            const info = infos.get(handle);
            if (!info || info.appid === appid) return;
            info.appid = appid;
            changed(info);
        },
        setWindowTitle(handle, title) {
            const info = infos.get(handle);
            if (!info || info.title === title) return;
            info.title = title;
            changed(info);
        },
        on(event, cb) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)?.add(cb);
            return server;
        },
        off(event, cb) {
            listeners.get(event)?.delete(cb);
            return server;
        },
        emit: dispatch,
        respond(event, cb) {
            responders.set(event, cb);
            return () => {
                if (responders.get(event) === cb) responders.delete(event);
            };
        },
        async request(event, ...args) {
            const handler = responders.get(event);
            return handler ? [handler(...args)] : [];
        },
        notify(event, ...args) {
            if (event === "clipboard.paste") return;
            const handle = args[0] as string;
            const info = infos.get(handle);
            if (!info) return;
            switch (event) {
                case "window.focus":
                    info.states.activated = true;
                    info.states.minimized = false;
                    notifyConfigure(info);
                    break;
                case "window.blur":
                    info.states.activated = false;
                    notifyConfigure(info);
                    break;
                case "window.maximize": {
                    const size = args[1] as { width?: number; height?: number } | undefined;
                    info.states.activated = true;
                    info.states.maximized = true;
                    info.states.fullscreen = false;
                    info.states.minimized = false;
                    fullscreenRestoreMaximized.delete(handle);
                    notifyConfigure(info, size);
                    break;
                }
                case "window.unmaximize": {
                    const size = args[1] as { width?: number; height?: number } | undefined;
                    info.states.maximized = false;
                    fullscreenRestoreMaximized.delete(handle);
                    notifyConfigure(info, size);
                    break;
                }
                case "window.fullscreen": {
                    const size = args[1] as { width?: number; height?: number } | undefined;
                    if (!info.states.fullscreen) fullscreenRestoreMaximized.set(handle, info.states.maximized);
                    info.states.activated = true;
                    info.states.fullscreen = true;
                    info.states.maximized = false;
                    info.states.minimized = false;
                    notifyConfigure(info, size);
                    break;
                }
                case "window.unfullscreen": {
                    const size = args[1] as { width?: number; height?: number } | undefined;
                    info.states.fullscreen = false;
                    if (fullscreenRestoreMaximized.get(handle)) info.states.maximized = true;
                    fullscreenRestoreMaximized.delete(handle);
                    notifyConfigure(info, size);
                    break;
                }
                case "window.minimize":
                    info.states.activated = false;
                    info.states.minimized = true;
                    notifyConfigure(info);
                    break;
                case "window.setSize": {
                    const size = args[1] as { width?: number; height?: number } | undefined;
                    notifyConfigure(info, size);
                    break;
                }
                case "window.close":
                    server.closeWindow(handle);
                    break;
                case "input.pointer": {
                    const payload = args[1] as
                        | { type?: "move" | "down" | "up"; x?: number; y?: number; button?: number }
                        | undefined;
                    if (!payload?.type) break;
                    winOf(info)?.point.sendPointerEvent(payload.type, {
                        x: payload.x ?? 0,
                        y: payload.y ?? 0,
                        button: payload.button ?? 0,
                    });
                    break;
                }
                case "input.scroll": {
                    const payload = args[1] as { deltaX?: number; deltaY?: number; deltaZ?: number } | undefined;
                    if (!payload) break;
                    winOf(info)?.point.sendScrollEvent({
                        p: {
                            deltaX: payload.deltaX ?? 0,
                            deltaY: payload.deltaY ?? 0,
                            deltaZ: payload.deltaZ ?? 0,
                        },
                    });
                    break;
                }
                case "input.key": {
                    const code = args[1] as number | undefined;
                    const state = args[2] as "pressed" | "released" | undefined;
                    if (code === undefined || !state) break;
                    winOf(info)?.point.sendKeyEvent(code, state);
                    break;
                }
                default:
                    // input.* / clipboard.* / setBox：mock 不模拟客户端
                    break;
            }
        },
        destroy() {
            clients.clear();
            infos.clear();
            handleByWin.clear();
            winByHandle.clear();
            listeners.clear();
            responders.clear();
        },
    };

    // server 自己应答的查询（形状同真实实现）
    server.respond("window.get", (handle: string) => infos.get(handle));
    server.respond("window.getBounds", (handle: string) => infos.get(handle)?.rect);
    return server;
}

/** 窗口属性变化：mock 应用用它 fan-in 成 client 事件，再由 server 发 `window.changed` */
export type MockWindowHooks = {
    onAppidChanged?(appid: string): void;
    onTitleChanged?(title: string): void;
};

export function createMockWindow(id: string, hooks?: MockWindowHooks): MockWaylandWindow {
    let title = "";
    let appid = "";
    let decorated = false;
    let width = 0;
    let height = 0;
    let actived = false;
    let renderId = `render-${id}`;
    const canvas = new OffscreenCanvas(1, 1);

    const window: MockWaylandWindow = {
        focus() {
            if (actived) return false;
            actived = true;
            return true;
        },
        blur() {
            actived = false;
        },
        setWinBoxData(data) {
            width = data.width;
            height = data.height;
        },
        getSize() {
            return { width, height };
        },
        setSize(w, h) {
            width = w;
            height = h;
        },
        maximize(w, h) {
            width = w;
            height = h;
            actived = true;
        },
        unmaximize(w, h) {
            width = w;
            height = h;
        },
        minimize() {
            actived = false;
        },
        close() {},
        getAppid() {
            return appid;
        },
        setAppid(next) {
            if (appid === next) return;
            appid = next;
            hooks?.onAppidChanged?.(next);
        },
        setTitle(next) {
            if (title === next) return;
            title = next;
            hooks?.onTitleChanged?.(next);
        },
        getDecorated() {
            return decorated;
        },
        setDecorated(next) {
            decorated = next;
        },
        point: {
            renderId() {
                return renderId;
            },
            inWin(p) {
                return p.x >= 0 && p.x < width && p.y >= 0 && p.y < height;
            },
            updatePointerFocus(p) {
                if (p.x >= 0 && p.x < width && p.y >= 0 && p.y < height) {
                    return { x: p.x, y: p.y };
                }
                return undefined;
            },
            sendPointerEvent(_type, _p) {},
            sendScrollEvent(_op) {},
            sendKeyEvent(_code, _state) {},
        },
        getPreview() {
            return canvas;
        },
        getTitle() {
            return title;
        },
    };

    // 添加设置renderId的方法
    (window as any).setRenderId = (id: string) => {
        renderId = id;
    };

    return window;
}

function createMockSettingInstance(op?: {
    nameSpace?: string;
    defaultSetting?: Record<string, unknown>;
    defaultNsSetting?: Record<string, unknown>;
}): SettingInitReturn {
    const store = new Map<string, unknown>();
    const nsStores = new Map<string, Map<string, unknown>>();
    const namespace = op?.nameSpace ?? "default";
    const defaults = op?.defaultNsSetting ?? {};
    const mainDefaults = op?.defaultSetting ?? {};

    return {
        get<K extends string>(key: K): any {
            if (store.has(key)) return store.get(key);
            return mainDefaults[key];
        },
        set<K extends string>(key: K, value: any): void {
            store.set(key, value);
        },
        nget<K extends string>(key: K): any {
            const ns = nsStores.get(namespace);
            if (ns?.has(key)) return ns.get(key);
            return defaults[key];
        },
        nset<K extends string>(key: K, value: any): void {
            let ns = nsStores.get(namespace);
            if (!ns) {
                ns = new Map();
                nsStores.set(namespace, ns);
            }
            ns.set(key, value);
        },
    } as SettingInitReturn;
}

function createMockEventEmitter<T extends Record<string, any[]>>(): EventEmitter<T> {
    return new EventEmitter<T>();
}

export class MockTrayItem {
    private name: string;
    private titleValue: string;
    private itemIsMenuValue: boolean;
    private iconName: string;
    private menuLayout: MenuItem[];
    ev = new EventEmitter<TrayItemEvents>();

    constructor(name: string, title: string, iconName = "application-default-icon", itemIsMenu = false) {
        this.name = name;
        this.titleValue = title;
        this.iconName = iconName;
        this.itemIsMenuValue = itemIsMenu;
        this.menuLayout = [];
    }

    async init() {}
    async title() {
        return this.titleValue;
    }
    async itemIsMenu() {
        return this.itemIsMenuValue;
    }
    async getIcon(_op?: { size?: number; scale?: number; theme?: string }) {
        return this.iconName;
    }
    async getMenu() {
        return this.menuLayout;
    }
    getPath() {
        return this.name;
    }

    setTitle(title: string) {
        this.titleValue = title;
        this.ev.emit("changed");
    }
    setItemIsMenu(itemIsMenu: boolean) {
        this.itemIsMenuValue = itemIsMenu;
        this.ev.emit("changed");
    }
    setIconName(iconName: string) {
        this.iconName = iconName;
        this.ev.emit("changed");
    }
    setMenuLayout(layout: MenuItem[]) {
        this.menuLayout = layout;
        this.ev.emit("menuUpdate");
    }
}

export class MockMprisPlayer {
    private name: string;
    private identity: string;
    private playbackStatus: "Playing" | "Paused" | "Stopped" = "Stopped";
    private currentMetadata: Record<string, any> = {};
    private currentTime = 0;
    private trackDuration = 0;
    private metaChangeCallbacks: Array<() => unknown> = [];
    private statusChangeCallbacks: Array<() => unknown> = [];

    constructor(name: string, identity: string) {
        this.name = name;
        this.identity = identity;
    }

    async init(_name: string) {}
    async identityFn() {
        return this.identity;
    }
    getServerName() {
        return this.name;
    }

    play() {
        this.playbackStatus = "Playing";
        this.notifyStatusChange();
    }

    pause() {
        this.playbackStatus = "Paused";
        this.notifyStatusChange();
    }

    stop() {
        this.playbackStatus = "Stopped";
        this.notifyStatusChange();
    }

    next() {
        this.notifyMetaChange();
    }

    previous() {
        this.notifyMetaChange();
    }

    async getCurrentTime() {
        return this.currentTime;
    }
    setCurrentTime(s: number) {
        this.currentTime = s;
    }

    async metadata() {
        return this.currentMetadata;
    }
    async duration() {
        return this.trackDuration;
    }
    async paused() {
        return this.playbackStatus === "Paused" || this.playbackStatus === "Stopped";
    }
    async title() {
        return this.currentMetadata["xesam:title"] || "";
    }
    async artist() {
        return this.currentMetadata["xesam:artist"] || [];
    }
    async artCover() {
        return this.currentMetadata["mpris:artUrl"] || "";
    }

    onMetaChange(callback: () => unknown) {
        this.metaChangeCallbacks.push(callback);
    }

    onStatusChange(callback: () => unknown) {
        this.statusChangeCallbacks.push(callback);
    }

    setIdentity(identity: string) {
        this.identity = identity;
    }
    setPlaybackStatus(status: "Playing" | "Paused" | "Stopped") {
        this.playbackStatus = status;
        this.notifyStatusChange();
    }

    setMetadata(metadata: Record<string, any>) {
        this.currentMetadata = metadata;
        this.notifyMetaChange();
    }

    setDuration(duration: number) {
        this.trackDuration = duration;
    }

    private notifyMetaChange() {
        for (const cb of this.metaChangeCallbacks) {
            cb();
        }
    }

    private notifyStatusChange() {
        for (const cb of this.statusChangeCallbacks) {
            cb();
        }
    }
}

export class MockMprisManager {
    private players = new Map<string, MockMprisPlayer>();
    private emitter = createMockEventEmitter<MprisEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    addPlayer(player: MockMprisPlayer) {
        this.players.set(player.getServerName(), player);
        this.emitter.emit("new-player", player as any);
    }

    removePlayer(name: string) {
        if (!this.players.delete(name)) return;
        this.emitter.emit("remove-player", name);
    }

    getPlayer(name: string) {
        return this.players.get(name);
    }

    getPlayers() {
        return Array.from(this.players.values());
    }

    createMock(): MockType<mpris> {
        const manager = this;
        return {
            async init() {
                manager.log("media.init");
            },
            getPlayers() {
                return manager.getPlayers() as any;
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockMedia(log: (...args: any[]) => void): MockType<mpris> {
    const manager = new MockMprisManager(log);
    return manager.createMock();
}

export class MockNotificationManager {
    private notifications = new Map<number, NotificationData>();
    private nextId = 1;
    private emitter = createMockEventEmitter<NotificationEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    sendNotification(data: Omit<NotificationData, "id">): number {
        const id = data.replaces_id === 0 ? this.nextId++ : data.replaces_id;
        if (data.replaces_id === 0) this.nextId++;
        const notification: NotificationData = { ...data, id };
        this.notifications.set(id, notification);
        this.emitter.emit("new", notification);
        return id;
    }

    notify(input: NotificationInput): number {
        return this.sendNotification({
            app_name: input.app_name ?? "",
            replaces_id: input.replaces_id ?? 0,
            app_icon: input.app_icon ?? "",
            summary: input.summary,
            body: input.body ?? "",
            actions: input.actions ?? [],
            hints: input.hints ?? {},
            expire_timeout: input.expire_timeout ?? -1,
        });
    }

    async close(id: number, reason = 3) {
        if (!this.notifications.delete(id)) return false;
        this.emitter.emit("closed", id, reason);
        return true;
    }

    async invokeAction(id: number, actionKey: string) {
        if (!this.notifications.has(id)) return false;
        this.emitter.emit("action", id, actionKey);
        return true;
    }

    removeNotification(id: number) {
        void this.close(id, 2);
    }

    clearNotifications() {
        for (const id of this.notifications.keys()) void this.close(id, 2);
        this.notifications.clear();
    }

    getNotifications() {
        return Array.from(this.notifications.values());
    }

    getNotification(id: number) {
        return this.notifications.get(id);
    }

    setDefaultTimeout(ms: number) {
        this.log("notification.setDefaultTimeout", ms);
    }

    createMock(): MockType<notification> {
        const manager = this;
        return {
            async init() {
                manager.log("notification.init");
            },
            notify(input: NotificationInput) {
                return manager.notify(input);
            },
            async close(id: number, reason = 3) {
                return await manager.close(id, reason);
            },
            async invokeAction(id: number, actionKey: string) {
                return await manager.invokeAction(id, actionKey);
            },
            setDefaultTimeout(ms: number) {
                manager.setDefaultTimeout(ms);
            },
            getNotification(id: number) {
                return manager.getNotification(id);
            },
            getNotifications() {
                return manager.getNotifications();
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockNotification(log: (...args: any[]) => void): MockType<notification> {
    const manager = new MockNotificationManager(log);
    return manager.createMock();
}

export class MockTrayManager {
    private items = new Map<string, MockTrayItem>();
    private emitter = createMockEventEmitter<TrayEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    addItem(item: MockTrayItem) {
        this.items.set(item.getPath(), item);
        item.ev.on("menuUpdate", () => this.emitter.emit("menuUpdate"));
        item.ev.on("changed", () => this.emitter.emit("changed", item.getPath()));
        this.emitter.emit("new", item.getPath());
    }

    removeItem(path: string) {
        if (!this.items.delete(path)) return;
        this.emitter.emit("remove", path);
    }

    getItem(path: string) {
        return this.items.get(path);
    }

    getItems() {
        return Array.from(this.items.values());
    }

    createMock(): MockType<tray> {
        const manager = this;
        return {
            async init() {
                manager.log("tray.init");
            },
            ev: manager.emitter,
            tarysService: manager.items as any,
        };
    }
}

function createMockTray(log: (...args: any[]) => void): MockType<tray> {
    const manager = new MockTrayManager(log);
    return manager.createMock();
}

export class MockPowerDevice extends EventEmitter<PowerDeviceEvents> {
    private path: string;
    private percentage: number;
    private state: string;
    private powerSupply: boolean;
    private type: string;
    private model: string;
    private energyRate: number;
    private energy: number;
    private online: boolean;

    constructor(
        path: string,
        percentage = 100,
        state = "Charging",
        powerSupply = true,
        type = "Battery",
        model = "mock-battery",
        energyRate = 0,
        energy = 0,
        online = false,
    ) {
        super();
        this.path = path;
        this.percentage = percentage;
        this.state = state;
        this.powerSupply = powerSupply;
        this.type = type;
        this.model = model;
        this.energyRate = energyRate;
        this.energy = energy;
        this.online = online;
    }

    async init() {}
    async getEnergyRate() {
        return this.energyRate;
    }
    async getEnergy() {
        return this.energy;
    }
    async getPercentage() {
        return this.percentage;
    }
    async getState() {
        return this.state;
    }
    async getOnline() {
        return this.online;
    }
    async getPowerSupply() {
        return this.powerSupply;
    }
    async getType() {
        return this.type;
    }
    async getModel() {
        return this.model;
    }
    getPath() {
        return this.path;
    }

    setEnergyRate(energyRate: number) {
        this.energyRate = energyRate;
        this.emit("changed", { EnergyRate: energyRate });
        this.emit("energy-rate-changed", energyRate);
    }
    setEnergy(energy: number) {
        this.energy = energy;
        this.emit("changed", { Energy: energy });
    }
    setPercentage(percentage: number) {
        this.percentage = percentage;
        this.emit("changed", { Percentage: percentage });
    }
    setState(state: string) {
        this.state = state;
        this.emit("changed", { State: state });
    }
    setOnline(online: boolean) {
        this.online = online;
        this.emit("changed", { Online: online });
    }
    setType(type: string) {
        this.type = type;
        this.emit("changed", { Type: type });
    }
    setModel(model: string) {
        this.model = model;
        this.emit("changed", { Model: model });
    }
}

export class MockPowerManager {
    private devices = new Map<string, MockPowerDevice>();
    private emitter = createMockEventEmitter<PowerEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    addDevice(device: MockPowerDevice) {
        this.devices.set(device.getPath(), device);
        this.emitter.emit("device-added", device as any);
    }

    removeDevice(path: string) {
        this.devices.delete(path);
        this.emitter.emit("device-removed", path);
    }

    getDevice(path: string) {
        return this.devices.get(path);
    }

    createMock(): MockType<power> {
        const manager = this;
        return {
            async init() {
                manager.log("power.init");
            },
            getDevices() {
                return Array.from(manager.devices.values()) as any;
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockPower(log: (...args: any[]) => void): MockType<power> {
    const manager = new MockPowerManager(log);
    return manager.createMock();
}

function createMockTemperature(log: (...args: any[]) => void): MockType<temperature> {
    const emitter = createMockEventEmitter<TemperatureEvents>();
    const sensors: TemperatureSensor[] = [
        { id: "mock:cpu", kind: "cpu", name: "mock CPU", value: 45, source: "hwmon" },
        { id: "mock:gpu", kind: "gpu", name: "mock GPU", value: 42, source: "hwmon" },
    ];
    return Object.assign(emitter, {
        async init() {
            log("temperature.init");
        },
        async refresh() {
            log("temperature.refresh");
            return sensors.slice();
        },
        getSensors() {
            return sensors.slice();
        },
        start(interval?: number) {
            log("temperature.start", interval);
        },
        stop() {
            log("temperature.stop");
        },
        destroy() {
            log("temperature.destroy");
        },
    }) as MockType<temperature>;
}

export class MockPowerProfilesManager {
    private profiles: PowerProfile[];
    private active: string;
    private emitter = createMockEventEmitter<PowerProfilesEvents>();
    private log: (...args: any[]) => void;

    constructor(
        log: (...args: any[]) => void,
        profiles: PowerProfile[] = [
            { name: "power-saver", driver: "multiple" },
            { name: "balanced", driver: "multiple" },
            { name: "performance", driver: "multiple" },
        ],
        active = "balanced",
    ) {
        this.log = log;
        this.profiles = profiles;
        this.active = active;
    }

    setProfiles(profiles: PowerProfile[]) {
        this.profiles = profiles;
        this.log("powerProfiles.setProfiles", profiles);
    }

    setActiveProfile(profile: string) {
        if (this.active === profile) return;
        this.active = profile;
        this.log("powerProfiles.setActiveProfile", profile);
        this.emitter.emit("changed", profile);
    }

    getActiveProfileName() {
        return this.active;
    }

    createMock(): MockType<powerProfiles> {
        const manager = this;
        return {
            async init() {
                manager.log("powerProfiles.init");
                return true;
            },
            async getProfiles() {
                return manager.profiles;
            },
            async getActiveProfile() {
                return manager.active;
            },
            async setActiveProfile(profile: string) {
                manager.setActiveProfile(profile);
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockPowerProfiles(log: (...args: any[]) => void): MockType<powerProfiles> {
    const manager = new MockPowerProfilesManager(log);
    return manager.createMock();
}

export class MockLidManager {
    private closed = false;
    private emitter = createMockEventEmitter<LidEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    /** 模拟合盖/开盖 */
    setClosed(closed: boolean) {
        if (this.closed === closed) return;
        this.closed = closed;
        this.log("lid.setClosed", closed);
        this.emitter.emit("changed", closed);
    }

    createMock(): MockType<lid> {
        const manager = this;
        return {
            async init() {
                manager.log("lid.init");
            },
            isClosed() {
                return manager.closed;
            },
            isReady() {
                return true;
            },
            destroy() {},
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockLid(log: (...args: any[]) => void): MockType<lid> {
    const manager = new MockLidManager(log);
    return manager.createMock();
}

export class MockBlueDevice extends EventEmitter<BlueDeviceEvents> {
    private path: string;
    private name: string;
    private address: string;
    private connected: boolean;
    private trusted: boolean;

    constructor(path: string, name: string, address: string, connected = false, trusted = false) {
        super();
        this.path = path;
        this.name = name;
        this.address = address;
        this.connected = connected;
        this.trusted = trusted;
    }

    async init() {}
    async getName() {
        return this.name;
    }
    async getAddress() {
        return this.address;
    }
    async isConnected() {
        return this.connected;
    }
    async isTrusted() {
        return this.trusted;
    }
    async isPaired() {
        return this.trusted;
    }
    async isBonded() {
        return this.trusted;
    }
    async connect() {
        this.setConnected(true);
    }
    async disconnect() {
        this.setConnected(false);
    }
    async pair() {
        this.setTrusted(true);
    }
    async remove() {}
    getPath() {
        return this.path;
    }

    setName(name: string) {
        this.name = name;
        this.emit("changed", { Name: name });
    }
    setConnected(connected: boolean) {
        this.connected = connected;
        this.emit("changed", { Connected: connected });
    }
    setTrusted(trusted: boolean) {
        this.trusted = trusted;
        this.emit("changed", { Trusted: trusted });
    }
}

export class MockBlueManager {
    private devices = new Map<string, MockBlueDevice>();
    private powered = false;
    private adapterName = "mock-adapter";
    private emitter = createMockEventEmitter<BlueEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    addDevice(device: MockBlueDevice) {
        this.devices.set(device.getPath(), device);
        this.emitter.emit("device-added", device as any);
    }

    removeDevice(path: string) {
        if (!this.devices.delete(path)) return;
        this.emitter.emit("device-removed", path);
    }

    getDevice(path: string) {
        return this.devices.get(path);
    }

    setPowered(powered: boolean) {
        this.powered = powered;
        this.emitter.emit("adapter-changed", { Powered: powered });
    }
    setAdapterName(name: string) {
        this.adapterName = name;
    }

    createMock(): MockType<blue> {
        const manager = this;
        return {
            async init() {
                manager.log("blue.init");
            },
            async refresh() {
                manager.log("blue.refresh");
            },
            async isPowered() {
                return manager.powered;
            },
            async getAdapterName() {
                return manager.adapterName;
            },
            async setPowered(powered: boolean) {
                manager.log("blue.setPowered", powered);
                manager.setPowered(powered);
            },
            async startDiscovery() {
                manager.log("blue.startDiscovery");
            },
            async stopDiscovery() {
                manager.log("blue.stopDiscovery");
            },
            getDevices() {
                return Array.from(manager.devices.values()) as any;
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockBlue(log: (...args: any[]) => void): MockType<blue> {
    const manager = new MockBlueManager(log);
    return manager.createMock();
}

export class MockAccessPoint extends EventEmitter<AccessPointEvents> {
    private path: string;
    private ssid: string;
    private strength: number;
    private frequency: number;
    private hwAddress: string;
    private maxBitrate: number;
    private active: boolean;

    constructor(
        path: string,
        ssid: string,
        strength = 80,
        frequency = 2437,
        hwAddress = "00:11:22:33:44:55",
        maxBitrate = 54000,
    ) {
        super();
        this.path = path;
        this.ssid = ssid;
        this.strength = strength;
        this.frequency = frequency;
        this.hwAddress = hwAddress;
        this.maxBitrate = maxBitrate;
        this.active = false;
    }

    async init() {}
    async getSsid() {
        return this.ssid;
    }
    async getStrength() {
        return this.strength;
    }
    async getFrequency() {
        return this.frequency;
    }
    async getHwAddress() {
        return this.hwAddress;
    }
    async getMaxBitrate() {
        return this.maxBitrate;
    }
    async isActive() {
        return this.active;
    }
    getPath() {
        return this.path;
    }

    setSsid(ssid: string) {
        this.ssid = ssid;
        this.emit("changed", { Ssid: ssid });
    }
    setStrength(strength: number) {
        this.strength = strength;
        this.emit("changed", { Strength: strength });
    }
    setActive(active: boolean) {
        this.active = active;
        this.emit("changed", { Active: active });
    }
}

export class MockWifiDevice extends EventEmitter<WifiDeviceEvents> {
    private path: string;
    private iface: string;
    private state: number;
    private deviceType: number;
    private accessPoints: Map<string, MockAccessPoint> = new Map();
    private activeAp: MockAccessPoint | null = null;

    constructor(path: string, iface = "wlan0", state = 30, deviceType = 2) {
        super();
        this.path = path;
        this.iface = iface;
        this.state = state;
        this.deviceType = deviceType;
    }

    async init() {}
    async getInterface() {
        return this.iface;
    }
    async getState() {
        return this.state;
    }
    async getDeviceType() {
        return this.deviceType;
    }
    async getAccessPoints() {
        return Array.from(this.accessPoints.values()) as any;
    }
    async requestScan() {}
    async getActiveAccessPoint() {
        return this.activeAp as any;
    }
    async getSavedConnections() {
        return [];
    }
    async connect(_ssid: string) {}
    async disconnect() {}
    getPath() {
        return this.path;
    }

    addAccessPoint(ap: MockAccessPoint) {
        this.accessPoints.set(ap.getPath(), ap);
        ap.on("changed", () => this.emit("access-point-changed", ap as any));
        this.emit("access-point-added", ap as any);
    }

    removeAccessPoint(path: string) {
        if (!this.accessPoints.delete(path)) return;
        this.emit("access-point-removed", path);
        if (this.activeAp?.getPath() === path) {
            this.activeAp = null;
        }
    }

    setActiveAccessPoint(ap: MockAccessPoint | null) {
        this.activeAp = ap;
        this.emit("changed", { ActiveAccessPoint: ap?.getPath() ?? "/" });
    }

    setState(state: number) {
        this.state = state;
        this.emit("changed", { State: state });
    }
    setInterface(iface: string) {
        this.iface = iface;
        this.emit("changed", { Interface: iface });
    }
}

export class MockNetworkManager {
    private wifiDevices = new Map<string, MockWifiDevice>();
    private networkingEnabled = true;
    private wirelessEnabled = true;
    private state = 70;
    private activeConnection: {
        path: string;
        id: string;
        type: string;
        state: number;
        specificObject: string;
        devicePath: string;
    } | null = null;
    private emitter = createMockEventEmitter<NetworkEvents>();
    private log: (...args: any[]) => void;

    constructor(log: (...args: any[]) => void) {
        this.log = log;
    }

    addWifiDevice(device: MockWifiDevice) {
        this.wifiDevices.set(device.getPath(), device);
        this.emitter.emit("device-added", device as any);
    }

    removeWifiDevice(path: string) {
        if (!this.wifiDevices.delete(path)) return;
        this.emitter.emit("device-removed", path);
    }

    getWifiDevice(path: string) {
        return this.wifiDevices.get(path);
    }

    setNetworkingEnabled(enabled: boolean) {
        this.networkingEnabled = enabled;
        this.emitter.emit("changed", { NetworkingEnabled: enabled });
    }
    setWirelessEnabled(enabled: boolean) {
        this.wirelessEnabled = enabled;
        this.emitter.emit("changed", { WirelessEnabled: enabled });
    }
    setState(state: number) {
        this.state = state;
        this.emitter.emit("changed", { State: state });
    }
    setActiveConnection(conn: typeof this.activeConnection) {
        this.activeConnection = conn;
        this.emitter.emit("changed", { ActiveConnections: conn ? [conn.path] : [] });
    }

    createMock(): MockType<network> {
        const manager = this;
        return {
            async init() {
                manager.log("network.init");
            },
            async getActiveWifiConnection() {
                return manager.activeConnection as any;
            },
            async getState() {
                return manager.state;
            },
            async isNetworkingEnabled() {
                return manager.networkingEnabled;
            },
            async isWirelessEnabled() {
                return manager.wirelessEnabled;
            },
            async setWirelessEnabled(enabled: boolean) {
                manager.log("network.setWirelessEnabled", enabled);
                manager.setWirelessEnabled(enabled);
            },
            getWifiDevices() {
                return Array.from(manager.wifiDevices.values()) as any;
            },
            on: manager.emitter.on.bind(manager.emitter),
            off: manager.emitter.off.bind(manager.emitter),
            once: manager.emitter.once.bind(manager.emitter),
            emit: manager.emitter.emit.bind(manager.emitter),
            waitFor: manager.emitter.waitFor.bind(manager.emitter),
            removeAllListeners: manager.emitter.removeAllListeners.bind(manager.emitter),
            listenerCount: manager.emitter.listenerCount.bind(manager.emitter),
            hasListeners: manager.emitter.hasListeners.bind(manager.emitter),
            respond: manager.emitter.respond.bind(manager.emitter),
            request: manager.emitter.request.bind(manager.emitter),
        };
    }
}

function createMockNetwork(log: (...args: any[]) => void): MockType<network> {
    const manager = new MockNetworkManager(log);
    return manager.createMock();
}

function createMockDisplay(log: (...args: any[]) => void): MockType<display> {
    const emitter = createMockEventEmitter<Record<string, [any]>>();
    return {
        setType(type: "desktop" | "window") {
            log("display.setType", type);
        },
        getType() {
            return "desktop" as const;
        },
        async connect(_op: { socketPath: string; mus: any; features?: string[] }) {
            log("display.connect", _op);
        },
        supports(feature: string) {
            return feature === "screen-power" || feature === "screen-mode";
        },
        async setWindowSize(_width: number, _height: number) {
            log("display.setWindowSize", _width, _height);
        },
        async renderToScreen(screenIndex: number, rect: Rect, transform?: Transform) {
            log("display.renderToScreen", screenIndex, rect, transform);
        },
        async getScreens() {
            return [{ name: "mock", width: 1920, height: 1080, refresh_rate: 60 }];
        },
        async setScreenMode(screenIndex: number, mode: { width: number; height: number; refresh_rate: number }) {
            log("display.setScreenMode", screenIndex, mode);
            return mode;
        },
        async setScreenRefreshRate(screenIndex: number, refreshRate: number) {
            log("display.setScreenRefreshRate", screenIndex, refreshRate);
            return { width: 0, height: 0, refresh_rate: refreshRate };
        },
        async setInputEnabled(_enabled: boolean) {
            log("display.setInputEnabled", _enabled);
            return false;
        },
        async setScreenPower(on: boolean, screenIndex?: number) {
            log("display.setScreenPower", on, screenIndex);
            return { on, screens: [screenIndex ?? 0] };
        },
        async setScreenColor(screenIndex: number, color: ScreenColor) {
            log("display.setScreenColor", screenIndex, color);
        },
        async initColor() {
            log("display.initColor");
        },
        getColorDisplays() {
            return [];
        },
        getColorDisplay(id: string) {
            log("display.getColorDisplay", id);
            return undefined;
        },
        async refreshColorDisplays() {
            log("display.refreshColorDisplays");
            return [];
        },
        async setColorTemperature(id: string, value: number) {
            log("display.setColorTemperature", id, value);
            return value;
        },
        async setRgbGain(id: string, gain: { red: number; green: number; blue: number }) {
            log("display.setRgbGain", id, gain);
            return gain;
        },
        async setColorPipeline(id: string, pipeline: unknown) {
            log("display.setColorPipeline", id, pipeline);
        },
        destroyColor() {
            log("display.destroyColor");
        },
        markReady() {
            log("display.markReady");
        },
        disconnect() {
            log("display.disconnect");
        },
        on: emitter.on.bind(emitter),
        off: emitter.off.bind(emitter),
        once: emitter.once.bind(emitter),
        emit: emitter.emit.bind(emitter),
        waitFor: emitter.waitFor.bind(emitter),
        removeAllListeners: emitter.removeAllListeners.bind(emitter),
        listenerCount: emitter.listenerCount.bind(emitter),
        hasListeners: emitter.hasListeners.bind(emitter),
        respond: emitter.respond.bind(emitter),
        request: emitter.request.bind(emitter),
    };
}

function createMockInput(log: (...args: any[]) => void): MockType<InputManager> {
    const emitter = createMockEventEmitter<any>();
    // myde-input 的 InputManager 基于 node:events EventEmitter（on 返回 this 等），
    // mock 用自己的 emitter 模拟事件行为，方法签名不完全一致，统一断言
    return {
        async init() {
            log("input.init");
            return { ok: true, value: undefined };
        },
        isInitialized() {
            return false;
        },
        on: emitter.on.bind(emitter),
        off: emitter.off.bind(emitter),
        once: emitter.once.bind(emitter),
        emit: emitter.emit.bind(emitter),
        waitFor: emitter.waitFor.bind(emitter),
        removeAllListeners: emitter.removeAllListeners.bind(emitter),
        listenerCount: emitter.listenerCount.bind(emitter),
        hasListeners: emitter.hasListeners.bind(emitter),
        respond: emitter.respond.bind(emitter),
        request: emitter.request.bind(emitter),
        getDevices() {
            return [];
        },
        getDevice(_path: string) {
            return undefined;
        },
        async destroy() {
            log("input.destroy");
        },
    } as unknown as MockType<InputManager>;
}

export class MockVfsStore {
    private files = new Map<string, ArrayBuffer>();
    private dirs = new Set<string>();

    addFile(path: string, content: string | ArrayBuffer) {
        if (typeof content === "string") {
            this.files.set(path, new TextEncoder().encode(content).buffer);
        } else {
            this.files.set(path, content);
        }
    }

    addTextFile(path: string, content: string) {
        this.addFile(path, content);
    }

    addBinaryFile(path: string, content: ArrayBuffer) {
        this.files.set(path, content);
    }

    removeFile(path: string) {
        this.files.delete(path);
    }

    addDir(path: string) {
        this.dirs.add(path);
    }

    clear() {
        this.files.clear();
        this.dirs.clear();
    }

    has(path: string) {
        return this.files.has(path) || this.dirs.has(path);
    }

    getContent(path: string) {
        return this.files.get(path);
    }

    getTextContent(path: string) {
        const buf = this.files.get(path);
        return buf ? new TextDecoder().decode(buf) : undefined;
    }
}

/** 桌面私有目录：内存实现，够 perf 日志等只写文件的功能跑通 */
function createMockNativeFs(verbose: boolean): MockType<DesktopApi["MSysApi"]["nativefs"]> {
    const log = (method: string, ...args: unknown[]) => {
        if (verbose) console.log(`[Mock:nativefs] ${method}`, ...args);
    };
    const files = new Map<string, string>();
    const namespaces = new Map<string, NativeFsNamespace>();

    const namespaceOf = (name: string): NativeFsNamespace => {
        const existing = namespaces.get(name);
        if (existing) return existing;
        const root = `/tmp/mock-nativefs/${name}`;
        const key = (file: string) => `${root}/${file}`;
        const namespace: NativeFsNamespace = {
            name,
            root,
            readText: async (file) => {
                log("namespace.readText", name, file);
                return files.get(key(file)) ?? null;
            },
            writeText: async (file, text) => {
                log("namespace.writeText", name, file, text.length);
                files.set(key(file), text);
            },
            appendText: async (file, text) => {
                log("namespace.appendText", name, file, text.length);
                files.set(key(file), (files.get(key(file)) ?? "") + text);
            },
            list: async (dir = "") => {
                log("namespace.list", name, dir);
                return { path: `${root}/${dir}`, entries: [] };
            },
            remove: async (file) => {
                log("namespace.remove", name, file);
                files.delete(key(file));
            },
        };
        namespaces.set(name, namespace);
        return namespace;
    };

    return {
        list: async () => {
            log("list");
            return { path: "/", entries: [] };
        },
        readImage: async () => {
            log("readImage");
            return "data:image/png;base64,";
        },
        root: async (dir: string) => {
            log("root", dir);
            throw new Error("mock 环境没有本机目录访问");
        },
        namespace: namespaceOf,
    };
}

function createMockFuse(log: (...args: any[]) => void): MockType<DesktopApi["MSysApi"]["fuse"]> {
    return {
        errno: {},
        error: (errno: unknown, message?: string) => {
            log("fuse.error", errno, message);
            return Object.assign(new Error(message ?? String(errno)), {
                code: typeof errno === "string" ? errno : undefined,
            });
        },
        checkEnvironment: () => ({ available: false, reason: "mock 环境没有 FUSE" }),
        mount: async () => {
            log("fuse.mount");
            throw new Error("mock 环境没有 FUSE");
        },
        unmount: async (mountpoint: string, force?: boolean) => {
            log("fuse.unmount", mountpoint, force);
        },
        list: () => [],
        destroy: async () => {
            log("fuse.destroy");
        },
    } as any;
}

function createMockVfs(verbose: boolean, store?: MockVfsStore): MockType<DesktopApi["MSysApi"]["fs"]> {
    const log = (method: string, ...args: unknown[]) => {
        if (verbose) console.log(`[Mock:fs] ${method}`, ...args);
    };

    const fileStore = store || new MockVfsStore();

    const getMime = (p: string) => {
        const ext = p.split(".").pop()?.toLowerCase() || "";
        const mimes: Record<string, string> = {
            svg: "image/svg+xml",
            png: "image/png",
            jpg: "image/jpeg",
            jpeg: "image/jpeg",
            gif: "image/gif",
            webp: "image/webp",
            ico: "image/x-icon",
            mp3: "audio/mpeg",
            wav: "audio/wav",
            ogg: "audio/ogg",
            mp4: "video/mp4",
            webm: "video/webm",
            pdf: "application/pdf",
            zip: "application/zip",
            txt: "text/plain",
            html: "text/html",
            css: "text/css",
            js: "application/javascript",
            json: "application/json",
        };
        return mimes[ext] || "application/octet-stream";
    };

    const toBase64 = (buf: ArrayBuffer) => {
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return btoa(binary);
    };

    return {
        readFile: async (p: string) => {
            log("readFile", p);
            return fileStore.getContent(p) || new ArrayBuffer(0);
        },
        readFileSync: (p: string) => {
            log("readFileSync", p);
            return fileStore.getContent(p) || new ArrayBuffer(0);
        },
        readTextFile: async (p: string) => {
            log("readTextFile", p);
            return fileStore.getTextContent(p) || "";
        },
        readTextFileSync: (p: string) => {
            log("readTextFileSync", p);
            return fileStore.getTextContent(p) || "";
        },
        readFileAsDataURL: async (p: string) => {
            log("readFileAsDataURL", p);
            const buf = fileStore.getContent(p);
            if (!buf) return `data:${getMime(p)};base64,`;
            return `data:${getMime(p)};base64,${toBase64(buf)}`;
        },
        readFileAsDataURLSync: (p: string) => {
            log("readFileAsDataURLSync", p);
            const buf = fileStore.getContent(p);
            if (!buf) return `data:${getMime(p)};base64,`;
            return `data:${getMime(p)};base64,${toBase64(buf)}`;
        },
        readFileAsBlob: async (p: string) => {
            log("readFileAsBlob", p);
            const buf = fileStore.getContent(p);
            return buf ? new Blob([buf]) : new Blob([]);
        },
        readFileAsBlobSync: (p: string) => {
            log("readFileAsBlobSync", p);
            const buf = fileStore.getContent(p);
            return buf ? new Blob([buf]) : new Blob([]);
        },
        exists: async (p: string) => {
            log("exists", p);
            return fileStore.has(p);
        },
        existsSync: (p: string) => {
            log("existsSync", p);
            return fileStore.has(p);
        },
        isFile: async (p: string) => {
            log("isFile", p);
            return fileStore.has(p) && !p.endsWith("/");
        },
        isFileSync: (p: string) => {
            log("isFileSync", p);
            return fileStore.has(p) && !p.endsWith("/");
        },
        isDirectory: async (p: string) => {
            log("isDirectory", p);
            return fileStore.has(p) && p.endsWith("/");
        },
        isDirectorySync: (p: string) => {
            log("isDirectorySync", p);
            return fileStore.has(p) && p.endsWith("/");
        },
        stat: async (p: string) => {
            log("stat", p);
            const buf = fileStore.getContent(p);
            return { size: buf?.byteLength || 0, mtime: Date.now(), isFile: !!buf, isDirectory: false };
        },
        statSync: (p: string) => {
            log("statSync", p);
            const buf = fileStore.getContent(p);
            return { size: buf?.byteLength || 0, mtime: Date.now(), isFile: !!buf, isDirectory: false };
        },
        readdir: async (_p: string) => {
            log("readdir", _p);
            return [];
        },
        readdirSync: (_p: string) => {
            log("readdirSync", _p);
            return [];
        },
        readdirWithTypes: async (_p: string) => {
            log("readdirWithTypes", _p);
            return [];
        },
    };
}

function createMockCpuTopology(): CpuTopology {
    return {
        model: "Mock CPU",
        hybrid: true,
        performance: [0, 1],
        efficiency: [2, 3],
        lowPowerEfficiency: [],
        unknown: [],
        cores: [
            {
                id: 0,
                packageId: 0,
                type: "performance",
                capacity: 1024,
                maxFreq: 4800,
                siblings: [0],
                online: true,
            },
            {
                id: 1,
                packageId: 0,
                type: "performance",
                capacity: 1024,
                maxFreq: 4800,
                siblings: [1],
                online: true,
            },
            {
                id: 2,
                packageId: 0,
                type: "efficiency",
                capacity: 700,
                maxFreq: 3600,
                siblings: [2],
                online: true,
            },
            {
                id: 3,
                packageId: 0,
                type: "efficiency",
                capacity: 700,
                maxFreq: 3600,
                siblings: [3],
                online: true,
            },
        ],
    };
}

function createMockSystemSnapshot(): SystemSnapshot {
    return {
        time: Date.now(),
        uptime: 0,
        cpu: {
            usage: 0,
            perCpu: [0],
            load: [0, 0, 0],
            breakdown: { user: 0, nice: 0, system: 0, idle: 100, iowait: 0, irq: 0, softirq: 0, steal: 0 },
        },
        memory: {
            total: 0,
            free: 0,
            available: 0,
            used: 0,
            buffers: 0,
            cached: 0,
            swapTotal: 0,
            swapFree: 0,
            swapUsed: 0,
        },
        processes: [
            {
                pid: 1,
                ppid: 0,
                startTime: 0,
                uid: 0,
                name: "mock",
                state: "sleeping",
                cpu: 0,
                cpuTime: 0,
                memory: 0,
                nice: 0,
                threads: 1,
            },
        ],
    };
}

export function createMockMyde(config: MockConfig = {}): DesktopApi {
    const {
        verbose = false,
        sysApi: sysApiOverrides = {},
        inputMap: inputMapOverrides = {},
        setting: settingOverride,
        connect: connectOverride,
        vfsStore,
        blueManager,
        networkManager,
        powerManager,
        powerProfilesManager,
        lidManager,
        notificationManager,
        mprisManager,
        trayManager,
        volumeManager,
        brightnessManager,
    } = config;

    const log = (method: string, ...args: unknown[]) => {
        if (verbose) console.log(`[Mock] ${method}`, ...args);
    };

    const mockAffinity = new Map<number, number[]>();
    const getMockAffinity = (pid: number) => mockAffinity.get(pid) ?? [0, 1, 2, 3];
    const setMockAffinity = (pid: number, cpus: number[]) => {
        mockAffinity.set(pid, [...cpus]);
        log("setAffinity", pid, cpus);
    };

    const defaultSysApi = {
        getDesktopEntry: async (id: string, lans?: string[]) => {
            log("getDesktopEntry", id, lans);
            return {
                name: id,
                nameLocal: id,
                comment: "",
                commentLocal: "",
                icon: "application-default-icon",
                exec: id,
                args: [],
                desktopFile: `${id}.desktop`,
            };
        },
        getDesktopEntries: async (lans?: string[]) => {
            log("getDesktopEntries", lans);
            return [];
        },
        getDesktopIcon: async (
            icon: string,
            _op?: { size?: number; scale?: number; theme?: string; themeBasePath?: string },
        ) => {
            log("getDesktopIcon", icon, _op);
            return icon || undefined;
        },
        refreshDesktopEntries: async (lans?: string[]) => {
            log("refreshDesktopEntries", lans);
            return [];
        },
        getEnv: () => {
            log("getEnv");
            return {
                HOME: "/home/mock",
                USER: "mock",
                XDG_RUNTIME_DIR: "/tmp/mock",
                LANG: "en_US.UTF-8",
                LANGUAGE: "en_US:en",
            };
        },
        exec: async (program: string, args: readonly string[] = [], options?: ExecOptions): Promise<ExecResult> => {
            log("exec", program, args, options);
            return {
                code: 0,
                signal: null,
                stdout: "",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
                timedOut: false,
                aborted: false,
                ok: true,
                durationMs: 0,
            };
        },
        server: (op: { dev?: boolean; render: renderTools }) => {
            log("server", op);
            const mockServer = createMockServer();

            return {
                runApp: (exec: string, op?: number | { xServerNum?: number; env?: Record<string, string> }) => {
                    log("runApp", exec, op);
                    return {} as any;
                },
                runAppArgs: (
                    program: string,
                    args: string[],
                    op?: { xServerNum?: number; env?: Record<string, string> },
                ) => {
                    log("runAppArgs", program, args, op);
                    return {} as any;
                },
                startXwayland: async () => undefined,
                stopXwayland: () => {},
                server: mockServer,
            } as any;
        },
        fs: createMockVfs(verbose, vfsStore),
        nativefs: createMockNativeFs(verbose),
        fuse: createMockFuse(log),
        login: (state: "suspend" | "hibernate" | "shutdown" | "restart") => {
            log("login", state);
        },
        lid: lidManager ? lidManager.createMock() : createMockLid(log),
        media: mprisManager ? mprisManager.createMock() : createMockMedia(log),
        notification: notificationManager ? notificationManager.createMock() : createMockNotification(log),
        verifyUserPassword: async (_password: string) => {
            log("verifyUserPassword");
            return false;
        },
        tray: trayManager ? trayManager.createMock() : createMockTray(log),
        power: powerManager ? powerManager.createMock() : createMockPower(log),
        powerProfiles: powerProfilesManager ? powerProfilesManager.createMock() : createMockPowerProfiles(log),
        blue: blueManager ? blueManager.createMock() : createMockBlue(log),
        network: networkManager ? networkManager.createMock() : createMockNetwork(log),
        volume: volumeManager ? volumeManager.createMock() : createMockVolume(log),
        brightness: brightnessManager ? brightnessManager.createMock() : createMockBrightness(log),
        temperature: createMockTemperature(log),
        display: createMockDisplay(log),
        input: createMockInput(log),
        // 统一输入事件 → 模拟 DOM 事件：真实实现无外部依赖，mock 环境直接复用
        inputSim: new inputSim(),
        appControl: {
            getPidTree: async (pid?: number): Promise<Item> => {
                log("getPidTree", pid);
                return { pid: pid || 0, ppid: 0, name: "mock", memoryUsage: 0, children: [] };
            },
            getAffinity: async (pid: number) => {
                log("getAffinity", pid);
                return getMockAffinity(pid);
            },
            setAffinity: async (pid: number, cpus: number[]) => {
                setMockAffinity(pid, cpus);
            },
            getCpuTopology: async () => {
                log("getCpuTopology");
                return createMockCpuTopology();
            },
            getPid: (pid: number) => {
                log("getPid", pid);
                return {
                    getPidTree: async () => ({ pid, ppid: 0, name: "mock", memoryUsage: 0, children: [] }),
                    setPriority: (priority: number) => log("setPriority", pid, priority),
                    getPriority: () => 0,
                    getAffinity: async () => {
                        log("getAffinity", pid);
                        return getMockAffinity(pid);
                    },
                    setAffinity: async (cpus: number[]) => {
                        setMockAffinity(pid, cpus);
                    },
                    suspend: () => log("suspend", pid),
                    resume: () => log("resume", pid),
                    kill: () => log("kill", pid),
                };
            },
            getSystemSnapshot: async () => {
                log("getSystemSnapshot");
                return createMockSystemSnapshot();
            },
            watchSystem: (callback: (snapshot: SystemSnapshot) => void, options?: WatchSystemOptions) => {
                log("watchSystem", options);
                callback(createMockSystemSnapshot());
                return () => log("watchSystem.stop");
            },
            getProcessDetail: async (pid: number): Promise<ProcessDetail> => {
                log("getProcessDetail", pid);
                return {
                    pid,
                    cmdline: ["mock"],
                    cgroup: "/mock",
                    affinity: getMockAffinity(pid),
                    exe: "/mock",
                    pss: 0,
                    io: {
                        readBytes: 0,
                        writeBytes: 0,
                        readChars: 0,
                        writeChars: 0,
                        readSyscalls: 0,
                        writeSyscalls: 0,
                    },
                };
            },
        },
    };

    const defaultInputMap: DesktopApi["MInputMap"] = {
        mapKeyCode: (code: string) => {
            log("mapKeyCode", code);
            return 0;
        },
        // abs 转换是纯函数，mock 直接复用真实实现（abs 值 → 小数）
        absRange,
        absRatio,
        absPosMapping,
    };

    const defaultSetting: DesktopApi["MSetting"] = {
        init: (_op: any) => {
            log("MSetting.init", _op);
            return createMockSettingInstance(_op);
        },
    } as DesktopApi["MSetting"];

    const mockConnect = new Connect({
        adapter: () => ({
            trustIdentity: true,
            supportNativeEncryption: false,
            init: async () => {},
            connect: async () => {},
            send: async () => {},
            close: () => {},
            onMessage: () => {},
            onClose: () => {},
            onError: () => {},
        }),
        storage: new MemoryConnectStorage(),
    });
    const defaultConnect: DesktopApi["MConnect"] = () => {
        log("MConnect");
        return mockConnect;
    };

    const fingerprintSession = new fingerprintVerifySession(
        {
            reset() {},
            refreshDevices: async () => {},
            init: async () => {},
            getDefaultDevice: async () => undefined,
            on() {},
            off() {},
        } as any,
        { testMode: true },
    );
    const mockFingerprint = {
        verifySession: () => fingerprintSession,
        isReady: () => false,
        isAvailable: () => false,
        getDevices: () => [],
        hasEnrolledFingers: async () => false,
        getDefaultDevice: async () => undefined,
        refreshDevices: async () => {},
        reset: () => {},
        destroy: () => {},
        on() {
            return mockFingerprint;
        },
        off() {
            return mockFingerprint;
        },
        emit() {
            return false;
        },
    };

    return {
        MSysApi: { fingerprint: mockFingerprint as any, ...defaultSysApi, ...sysApiOverrides },
        MInputMap: { ...defaultInputMap, ...inputMapOverrides },
        MUtils: {
            createAgentHost: (options: { deviceId: string }) => {
                const endpoint = {
                    protocolVersion: 1,
                    socketPath: `/tmp/mock/agent-${options.deviceId}.sock`,
                    token: "mock-token",
                    pid: 0,
                    deviceId: options.deviceId,
                    createdAt: Date.now(),
                };
                return {
                    start: async () => endpoint,
                    close: async () => {},
                    endpoint: () => endpoint,
                    connected: () => false,
                    sendLine: () => false,
                    onLine: () => () => {},
                    onConnect: () => () => {},
                    onDisconnect: () => () => {},
                };
            },
            loadScriptModule: () => {
                throw new Error("mock 未实现自定义脚本运行时");
            },
            callScriptModule: async () => {
                throw new Error("mock 未实现自定义脚本运行时");
            },
            renderToolsHtmlEl: class {
                constructor() {
                    if (globalRenderTools) {
                        // biome-ignore lint/correctness/noConstructorReturn:''
                        return globalRenderTools;
                    }
                    // biome-ignore lint/correctness/noConstructorReturn:''
                    return createMockRenderTools();
                }
            } as any,
            throttle,
        },
        MSetting: settingOverride || defaultSetting,
        MConnect: connectOverride || defaultConnect,
    } as unknown as DesktopApi;
}

export function setupMydeMock(config: MockConfig = {}): void {
    (globalThis as any).myde = createMockMyde(config);
}

export function clearMydeMock(): void {
    delete (globalThis as any).myde;
}

export function createObservableMock(config: MockConfig = {}): {
    myde: DesktopApi;
    calls: Array<{ method: string; args: unknown[]; timestamp: number }>;
} {
    const calls: Array<{ method: string; args: unknown[]; timestamp: number }> = [];
    const originalMock = createMockMyde(config);

    const handler: ProxyHandler<any> = {
        get(target, prop, receiver) {
            const val = Reflect.get(target, prop, receiver);
            if (typeof val === "function") {
                return (...args: unknown[]) => {
                    calls.push({ method: String(prop), args, timestamp: Date.now() });
                    return val.apply(target, args);
                };
            }
            if (typeof val === "object" && val !== null) {
                return new Proxy(val, handler);
            }
            return val;
        },
    };

    return { myde: new Proxy(originalMock, handler), calls };
}
