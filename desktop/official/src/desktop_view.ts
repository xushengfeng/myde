import type { Registry } from "./registry";
import { makeUserId, sharedCollectionKey, sharedItemKey, userIdOwner } from "./user_registry_keys";

export type DesktopScreenKind = "workspace" | "empty" | "launchpad" | "pinned";
export type DesktopWindowKind = "wayland" | "internal" | "remote" | "pending-remote";

/** user registry 里的虚拟屏；id 和 windowIds 都是全局 id `<deviceId>/<localId>` */
export interface DesktopScreen {
    id: string;
    /** 当前空间顺序，0 在最左 */
    index: number;
    kind: DesktopScreenKind;
    /** 顶层窗口，底 → 顶 */
    windowIds: string[];
}

/** user registry 里的窗口 */
export interface DesktopWindow {
    id: string;
    title: string;
    appId: string;
    kind: DesktopWindowKind;
    /** 本机进程 pid；远端/待拉取窗口没有，内部窗口是桌面自身进程 */
    pid?: number;
    /** 窗口帧率上限 Hz；null 跟随输出刷新率，内部/远端窗口没有 */
    frameRate?: number | null;
}

/** 一台桌面的当前虚拟屏、聚焦窗口和锁屏状态；一起更新 */
export interface DesktopState {
    currentScreen: string;
    focusedWindow: string | null;
    /** 锁屏界面是否显示（含息屏和密码输入） */
    locked: boolean;
}

/** 桌面包给发布器的本地快照；id 仍是本机自己的 */
export interface LocalDesktopView {
    screens: { id: string; kind: DesktopScreenKind; windowIds: string[] }[];
    windows: {
        id: string;
        title: string;
        appId: string;
        kind: DesktopWindowKind;
        pid?: number;
        frameRate?: number | null;
    }[];
    currentScreen: string;
    focusedWindow: string | null;
    locked: boolean;
}

export interface DesktopViewPublisherOptions {
    deviceId: string;
    raw: Registry<any>;
    capture: () => LocalDesktopView;
    /** 新窗口出现时注册本地聚焦动作，必须早于窗口项和列表写入 */
    registerFocusAction: (globalWindowId: string) => void;
    /** 本机导航状态变化，用于同步给其他设备 */
    onState: (state: DesktopState) => void;
}

export interface DesktopViewPublisher {
    schedule(): void;
    /** 最近一次发布的导航状态；初始同步用 */
    state(): DesktopState | undefined;
    dispose(): void;
}

function sameValue(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** 只接受属于该设备、id 带设备前缀的远程导航状态 */
export function parseDesktopState(deviceId: string, value: unknown): DesktopState | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const data = value as Partial<DesktopState>;
    if (typeof data.currentScreen !== "string" || userIdOwner(data.currentScreen) !== deviceId) return undefined;
    if (data.focusedWindow !== null && data.focusedWindow !== undefined) {
        if (typeof data.focusedWindow !== "string" || userIdOwner(data.focusedWindow) !== deviceId) return undefined;
    }
    return {
        currentScreen: data.currentScreen,
        focusedWindow: data.focusedWindow ?? null,
        // 兼容还没带 locked 字段的旧对端
        locked: data.locked === true,
    };
}

/**
 * 把 ViewData 快照发布成 raw 观测（由 hub 镜像到统一视图，互联桥同步到其他设备并转发动作），
 * 导航状态也作为本机 raw 观测写入，由互联层单独广播给其他设备。
 */
export function createDesktopViewPublisher(options: DesktopViewPublisherOptions): DesktopViewPublisher {
    const { deviceId, raw } = options;
    const globalId = (localId: string) => makeUserId(deviceId, localId);
    const rawList = (key: string, value: unknown) => (raw.setData as (id: string, value: unknown) => void)(key, value);
    const rawItem = (key: string, value: unknown) => (raw.setData as (id: string, value: unknown) => void)(key, value);
    const deleteRaw = (key: string) => raw.deleteData(key as never);
    const screenListKey = sharedCollectionKey("desktop.virtualScreens", deviceId);
    const windowListKey = sharedCollectionKey("desktop.windows", deviceId);
    const screenItemKey = (globalScreenId: string) => sharedItemKey("desktop.virtualScreens", deviceId, globalScreenId);
    const windowItemKey = (globalWindowId: string) => sharedItemKey("desktop.windows", deviceId, globalWindowId);

    let screenValues = new Map<string, { value: DesktopScreen; json: string }>();
    let windowValues = new Map<string, { value: DesktopWindow; json: string }>();
    let screenList: string[] = [];
    let windowList: string[] = [];
    let stateJson: string | undefined;
    let lastState: DesktopState | undefined;
    let registered = new Set<string>();

    let disposed = false;
    let scheduled = false;

    function publish(): void {
        if (disposed) return;
        const snapshot = options.capture();

        const screens = snapshot.screens.map((screen, index) => {
            const value: DesktopScreen = {
                id: globalId(screen.id),
                index,
                kind: screen.kind,
                windowIds: screen.windowIds.map(globalId),
            };
            return { localId: screen.id, value, json: JSON.stringify(value) };
        });
        const windows = snapshot.windows.map((window) => {
            const value: DesktopWindow = {
                id: globalId(window.id),
                title: window.title,
                appId: window.appId,
                kind: window.kind,
                ...(window.pid !== undefined ? { pid: window.pid } : {}),
                ...(window.frameRate !== undefined ? { frameRate: window.frameRate } : {}),
            };
            return { localId: window.id, value, json: JSON.stringify(value) };
        });

        const nextScreenValues = new Map(screens.map((screen) => [screen.localId, screen]));
        const nextWindowValues = new Map(windows.map((window) => [window.localId, window]));
        const nextScreenList = screens.map((screen) => globalId(screen.localId));
        // 窗口集合只表示成员，顺序无意义；稳定排序避免切屏时产生无意义的列表更新
        const nextWindowList = windows.map((window) => globalId(window.localId)).sort();
        const nextGlobalWindows = new Set(windows.map((window) => globalId(window.localId)));

        for (const window of windows) {
            const id = globalId(window.localId);
            if (!registered.has(id)) {
                registered.add(id);
                options.registerFocusAction(id);
            }
        }
        for (const screen of screens) {
            const key = screenItemKey(globalId(screen.localId));
            if (screenValues.get(screen.localId)?.json !== screen.json) rawItem(key, screen.value);
        }
        for (const window of windows) {
            const key = windowItemKey(globalId(window.localId));
            if (windowValues.get(window.localId)?.json !== window.json) rawItem(key, window.value);
        }
        if (!sameValue(screenList, nextScreenList)) rawList(screenListKey, nextScreenList);
        if (!sameValue(windowList, nextWindowList)) rawList(windowListKey, nextWindowList);

        // 先更新列表再删项；列表和项删除都会作为独立状态 key 转发到远端
        for (const id of screenValues.keys()) {
            if (!nextScreenValues.has(id)) deleteRaw(screenItemKey(globalId(id)));
        }
        for (const id of windowValues.keys()) {
            if (!nextWindowValues.has(id)) deleteRaw(windowItemKey(globalId(id)));
        }
        screenValues = new Map(screens.map((screen) => [screen.localId, screen]));
        windowValues = new Map(windows.map((window) => [window.localId, window]));
        screenList = nextScreenList;
        windowList = nextWindowList;
        registered = nextGlobalWindows;

        const state: DesktopState = {
            currentScreen: globalId(snapshot.currentScreen),
            focusedWindow: snapshot.focusedWindow === null ? null : globalId(snapshot.focusedWindow),
            locked: snapshot.locked === true,
        };
        const nextStateJson = JSON.stringify(state);
        if (stateJson !== nextStateJson) {
            stateJson = nextStateJson;
            lastState = state;
            (raw.setData as (id: string, value: unknown) => void)(`desktop.${deviceId}.state`, state);
            options.onState(state);
        }
    }

    function schedule(): void {
        if (disposed || scheduled) return;
        scheduled = true;
        queueMicrotask(() => {
            scheduled = false;
            if (disposed) return;
            try {
                publish();
            } catch (error) {
                console.error("[desktop-view] publish failed", error);
            }
        });
    }

    // 初始快照在模块初始化完成后发布；桌面包里部分状态常量在 ViewData 之后才创建
    schedule();

    return {
        schedule,
        state: () => lastState,
        dispose() {
            disposed = true;
            registered.clear();
        },
    };
}
