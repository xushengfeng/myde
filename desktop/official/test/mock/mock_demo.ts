import { addStyle, initDKH, pack } from "dkh-ui";
import type { Connect } from "../../../../src/connect/connect";
import type { renderTools } from "../../../../src/wayland/render_tools";
import {
    createMockClient,
    createMockServer,
    MockAccessPoint,
    MockAudioDevice,
    MockAudioStream,
    MockBlueDevice,
    MockBlueManager,
    type MockConfig,
    MockLidManager,
    MockMprisManager,
    MockMprisPlayer,
    MockNetworkManager,
    MockNotificationManager,
    MockPowerDevice,
    MockPowerManager,
    MockPowerProfilesManager,
    MockTrayItem,
    MockTrayManager,
    MockVfsStore,
    MockVolumeManager,
    MockWifiDevice,
    setGlobalRenderTools,
    setupMydeMock,
} from "../../../../test/mock";
import {
    createMockApp,
    getMockAppIcon,
    getMockAppList,
    type MockApp,
    type MockAppConfig,
    registerCustomMockApp,
    registerMockApp,
    setMockAppFrameScheduler,
    setMockAppNow,
} from "../../../../test/mock/apps";
import { MockRenderTools } from "../../../../test/mock/render-tools";
import { now as clockNow, delay, installVirtualClock, nextFrame } from "../../src/clock";
import type { LaunchChild } from "../../src/launch_controller";
import { createLoopbackLink, type LoopbackLink } from "./loopback";
import { createMockRemoteDevice, type MockRemoteDevice } from "./remote";
import { createChildWindowApp } from "./test-child-window";
import { TestWindowApp } from "./test-window";

// 浏览器 mock 页面按测试实例跑：启用 __mydeTest 入口，并关掉需要 node 文件系统的 perf 日志
(globalThis as { __mydeTestMode?: boolean }).__mydeTestMode = true;

/**
 * 全局虚拟时钟：frame、启动编排、view 窗口管理的动画与延迟都走它。
 * mock 软件也用同一个时钟（窗口开启延迟、逐帧渲染），测试可以完全控制时间。
 */
const clock = installVirtualClock(0);
setMockAppFrameScheduler(nextFrame);
setMockAppNow(() => clock.now());

const FRAME_MS = 1000 / 120;

const searchParams = new URLSearchParams(location.search);
const queryEnv = (() => {
    try {
        return JSON.parse(searchParams.get("env") ?? "{}") as Record<string, string>;
    } catch {
        return {};
    }
})();
/** 安静模式：跳过示例通知/Mpris 和假远端自动连接，逐帧像素测试不受一次性浮层干扰 */
const quiet = queryEnv.MYDE_MOCK_QUIET === "1";
/** iframe 里的远端桌面：由父页面注入 loopback 对端，不再自己造假远端设备 */
const isPeerDesktop = searchParams.get("role") === "peer";
/** 本机页面接一整台远端桌面，而不是假远端设备 */
const useRemoteDesktop = !isPeerDesktop && searchParams.get("remote") === "peer";

/**
 * 默认跟着真实 rAF 走，页面仍然可以当普通 mock 看；测试随时 pause 后精确步进。
 * `?clock=paused` 让页面一开始就停住，等测试推进。
 */
let live = searchParams.get("clock") !== "paused";
let pumpRaf = 0;
let lastPumpAt = performance.now();

function pump() {
    if (!live) return;
    const at = performance.now();
    const dt = Math.min(FRAME_MS * 4, Math.max(0, at - lastPumpAt));
    lastPumpAt = at;
    clock.stepFrame(dt);
    peerClock()?.stepFrame(dt);
    pumpRaf = requestAnimationFrame(pump);
}

function pause() {
    live = false;
    if (pumpRaf) cancelAnimationFrame(pumpRaf);
    pumpRaf = 0;
}

function resume() {
    if (live) return;
    live = true;
    lastPumpAt = performance.now();
    pumpRaf = requestAnimationFrame(pump);
}

/** 过 ms 虚拟时间，按 120Hz 逐帧执行（内含到期的延迟和帧回调） */
function step(ms = FRAME_MS) {
    pause();
    for (let done = 0; done < ms; done += FRAME_MS) {
        const dt = Math.min(FRAME_MS, ms - done);
        clock.stepFrame(dt);
        peerClock()?.stepFrame(dt);
    }
}

function stepFrame(dt = FRAME_MS) {
    pause();
    clock.stepFrame(dt);
    peerClock()?.stepFrame(dt);
}

/** 只推进世界时间（到期的 delay），不执行帧回调 */
function advance(ms: number) {
    pause();
    clock.advance(ms);
    peerClock()?.advance(ms);
}

if (live) pumpRaf = requestAnimationFrame(pump);

type DesktopEntry = {
    name: string;
    nameLocal: string;
    comment: string;
    commentLocal: string;
    icon: string;
    exec: string;
    desktopFile: string;
};

// 外部可配置的数据
const mockData = {
    desktopEntries: [] as DesktopEntry[],
    envVars: {} as Record<string, string>,
    settingValues: {} as Record<string, unknown>,
    passwordValid: false,
    validPasswords: new Set<string>(),
    vfsStore: new MockVfsStore(),
};

// 创建设备管理器
const blueManager = new MockBlueManager(console.log);
const networkManager = new MockNetworkManager(console.log);
const powerManager = new MockPowerManager(console.log);
const powerProfilesManager = new MockPowerProfilesManager(console.log);
const lidManager = new MockLidManager(console.log);
const notificationManager = new MockNotificationManager(console.log);
const mprisManager = new MockMprisManager(console.log);
const trayManager = new MockTrayManager(console.log);
const volumeManager = new MockVolumeManager(console.log);

let clientIdCounter = 0;
let processCounter = 0;
let remoteDevice: MockRemoteDevice | undefined;

/** 本机页面里 iframe 中的远端桌面 */
let peerFrame: HTMLIFrameElement | undefined;
let peerLink: LoopbackLink | undefined;

/** 远端桌面页面暴露的 `__desktopMock`（跨 frame 直接调用） */
type PeerDesktopApi = {
    clock: {
        now(): number;
        pause(): void;
        resume(): void;
        step(ms?: number): void;
        stepFrame(dt?: number): void;
        advance(ms: number): void;
        readonly live: boolean;
    };
    launch(exec: string, options?: MockLaunchOptions): unknown;
    launchAt(exec: string, atMs: number, options?: MockLaunchOptions): unknown;
    defineApp(config: MockAppConfig): string;
    apps(): Array<{ id: string; name: string; icon: string }>;
    state(): unknown;
    setAutoLock?(enabled: boolean): void;
    lid: unknown;
};

type PeerDesktopWindow = Window & {
    __desktopMock?: PeerDesktopApi;
    __mydeTest?: DesktopTestApi;
};

function peerWindow(): PeerDesktopWindow | undefined {
    return (peerFrame?.contentWindow as PeerDesktopWindow | null | undefined) ?? undefined;
}

function peerDesktop(): PeerDesktopApi | undefined {
    return peerWindow()?.__desktopMock;
}

/** 远端桌面的时钟；本机 step/advance 时一起推进 */
function peerClock(): PeerDesktopApi["clock"] | undefined {
    return peerDesktop()?.clock;
}

function mountPeerDesktop(): void {
    const url = new URL(location.href);
    url.searchParams.set("role", "peer");
    url.searchParams.set("clock", "paused");
    url.searchParams.delete("remote");
    const frame = document.createElement("iframe");
    frame.src = url.href;
    frame.dataset.desktopMockPeer = "";
    frame.setAttribute("aria-hidden", "true");
    // 保留布局和定时器，但不要挡住本机桌面；排障时可以临时改成 opacity 1
    frame.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;border:0;opacity:0;pointer-events:none;";
    document.body.appendChild(frame);
    peerFrame = frame;
}

async function waitPeerDesktop(timeout = 30000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (peerWindow()?.document?.documentElement?.dataset.desktopMockReady === "1") return;
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("模拟远端桌面没有准备好");
}

/** 远端桌面默认放两个 mock 软件窗口，本机可以直接看到待拉取卡片 */
async function seedPeerDesktop(): Promise<void> {
    const peer = peerDesktop();
    if (!peer) return;
    peer.launch("bouncing-ball", { name: "Remote Bouncing Ball", width: 900, height: 600 });
    peer.launch("rotating-shape", { name: "Remote Rotating Shape", width: 720, height: 500 });
    // launchApp 是异步的（图标、启动面板、再 spawn）；边等真实任务边推进远端虚拟时钟
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        peer.clock.step(300);
        const state = peer.state() as { windows?: unknown[] } | undefined;
        if ((state?.windows?.length ?? 0) >= 2) break;
    }
}

/** 本机侧看到的远端桌面控制面 */
const remoteDesktop = {
    get frame() {
        return peerFrame;
    },
    get win() {
        return peerWindow();
    },
    get api() {
        return peerDesktop();
    },
    get ready() {
        return peerWindow()?.document?.documentElement?.dataset.desktopMockReady === "1";
    },
    get clock() {
        return peerClock();
    },
    get lid() {
        return peerDesktop()?.lid;
    },
    launch: (exec: string, options?: MockLaunchOptions) => peerDesktop()?.launch(exec, options),
    launchAt: (exec: string, atMs: number, options?: MockLaunchOptions) => peerDesktop()?.launchAt(exec, atMs, options),
    defineApp: (config: MockAppConfig) => peerDesktop()?.defineApp(config),
    apps: () => peerDesktop()?.apps(),
    state: () => peerDesktop()?.state(),
    setAutoLock: (enabled: boolean) => peerDesktop()?.setAutoLock?.(enabled),
    /** 远端桌面收到的输入和关窗请求（来自窗口共享） */
    inputs: () =>
        (peerWindow()?.__mydeTest?.notifyCalls?.() ?? []).filter((call: { key: string }) =>
            call.key.startsWith("input."),
        ),
    clearInputs: () => peerWindow()?.__mydeTest?.clearNotifyCalls?.(),
    /** 移除远端桌面 iframe 并断开 loopback；页面关闭时自动调用 */
    dispose: () => {
        const frame = peerFrame;
        peerFrame = undefined;
        peerLink?.dispose();
        peerLink = undefined;
        delete (globalThis as { __mydeMockPeerLink?: unknown }).__mydeMockPeerLink;
        frame?.remove();
    },
};

type MockLaunchOptions = {
    name?: string;
    /** Wayland 连接 id；不传自动生成，不能和已有客户端重复 */
    clientId?: string;
    /** 该窗口的 xdg app_id；不传用 exec（和 clientId 分开） */
    appid?: string;
    /** 启动后过多少虚拟毫秒才创建窗口，默认 0（下一虚拟帧） */
    openDelayMs?: number;
    width?: number;
    height?: number;
    /** custom mock 的内容颜色 / 标签 */
    color?: string;
    label?: string;
    env?: Record<string, string>;
    sourceRect?: { left: number; top: number; width: number; height: number };
};

type DesktopTestApi = {
    launchApp(req: {
        exec: string;
        name: string;
        appid?: string;
        env?: Record<string, string>;
        sourceRect?: MockLaunchOptions["sourceRect"];
    }): unknown;
    state?(): unknown;
    setAutoLock?(enabled: boolean): void;
    setIdleLockMs?(ms: number): void;
    setApps?(apps: unknown[]): void;
    notifyCalls?(): Array<{ key: string; args: unknown[] }>;
    clearNotifyCalls?(): void;
};

/** 走桌面真实的启动路径启动 mock 软件；窗口创建时间由 openDelayMs/虚拟时钟决定 */
function launchMockApp(exec: string, options: MockLaunchOptions = {}): unknown {
    const test = (globalThis as { __mydeTest?: DesktopTestApi }).__mydeTest;
    if (!test) throw new Error("桌面还没初始化完：__mydeTest 不存在");
    const app = getMockAppList().find((item) => item.id === exec);
    const name = options.name ?? app?.name ?? exec;
    return test.launchApp({
        exec,
        name,
        appid: options.appid ?? exec,
        sourceRect: options.sourceRect,
        env: {
            ...options.env,
            MOCK_APPID: options.appid ?? exec,
            MOCK_TITLE: name,
            MOCK_OPEN_DELAY_MS: String(options.openDelayMs ?? 0),
            ...(options.clientId === undefined ? {} : { MOCK_CLIENT_ID: options.clientId }),
            ...(options.width === undefined ? {} : { MOCK_WIDTH: String(options.width) }),
            ...(options.height === undefined ? {} : { MOCK_HEIGHT: String(options.height) }),
            ...(options.color === undefined ? {} : { MOCK_COLOR: options.color }),
            ...(options.label === undefined ? {} : { MOCK_LABEL: options.label }),
        },
    });
}

/** 注册一个可启动的自定义 mock 软件（纯色 + 标签），同时补进启动台 */
function defineMockApp(config: MockAppConfig): string {
    registerCustomMockApp(config);
    if (!mockData.desktopEntries.some((entry) => entry.exec === config.id)) {
        mockData.desktopEntries.push({
            name: config.name,
            nameLocal: config.name,
            comment: "",
            commentLocal: "",
            icon: config.icon,
            exec: config.id,
            desktopFile: `${config.id}.desktop`,
        });
    }
    (globalThis as { __mydeTest?: DesktopTestApi }).__mydeTest?.setApps?.(mockData.desktopEntries);
    return config.id;
}

(globalThis as Record<string, unknown>).__desktopMock = {
    clock: {
        now: () => clock.now(),
        pause,
        resume,
        step,
        stepFrame,
        advance,
        get live() {
            return live;
        },
    },
    /** 注册自定义 mock 软件（纯色 + 标签），返回 id，之后用 launch(id) 启动 */
    defineApp: defineMockApp,
    /** 启动 mock 软件，返回桌面 launchApp 的结果（启动动画立即开始） */
    launch: launchMockApp,
    /** 在虚拟时刻 atMs 创建窗口：从现在算起要推进的时间交给 openDelayMs */
    launchAt: (exec: string, atMs: number, options: MockLaunchOptions = {}) =>
        launchMockApp(exec, { ...options, openDelayMs: Math.max(0, atMs - clock.now()) }),
    apps: getMockAppList,
    /** 合盖/开盖：`__desktopMock.lid.setClosed(true)` */
    lid: lidManager,
    /** 假远端设备：addWindow/updateWindow/removeWindow/inputs */
    get remote() {
        return remoteDevice;
    },
    /** 整台远端桌面（`:desktop-peer`）：launch/clock/state/inputs */
    get remoteDesktop() {
        return useRemoteDesktop ? remoteDesktop : undefined;
    },
    state: () => (globalThis as { __mydeTest?: DesktopTestApi }).__mydeTest?.state?.(),
    /** 关闭自动锁屏（合盖/挂起/锁屏后自动息屏）；手动 Super+L 不受影响 */
    setAutoLock: (enabled: boolean) =>
        (globalThis as { __mydeTest?: DesktopTestApi }).__mydeTest?.setAutoLock?.(enabled),
};

// 从外部设置数据的接口
export function setMockDesktopEntries(entries: typeof mockData.desktopEntries) {
    mockData.desktopEntries = entries;
}

export function setMockEnvVars(vars: Record<string, string>) {
    mockData.envVars = vars;
}

export function setMockSettingValues(values: Record<string, unknown>) {
    mockData.settingValues = values;
}

export function setMockPasswordValid(valid: boolean) {
    mockData.passwordValid = valid;
}

export function addMockValidPassword(password: string) {
    mockData.validPasswords.add(password);
}

export function removeMockValidPassword(password: string) {
    mockData.validPasswords.delete(password);
}

export function clearMockValidPasswords() {
    mockData.validPasswords.clear();
}

export function getMockVfsStore() {
    return mockData.vfsStore;
}

// 获取设备管理器
export function getMockBlueManager() {
    return blueManager;
}

export function getMockNetworkManager() {
    return networkManager;
}

export function getMockPowerManager() {
    return powerManager;
}

export function getMockPowerProfilesManager() {
    return powerProfilesManager;
}

export function getMockNotificationManager() {
    return notificationManager;
}

export function getMockMprisManager() {
    return mprisManager;
}

export function getMockTrayManager() {
    return trayManager;
}

export function getMockVolumeManager() {
    return volumeManager;
}

// 添加蓝牙设备
export function addMockBlueDevice(path: string, name: string, address: string, connected = false, trusted = false) {
    const device = new MockBlueDevice(path, name, address, connected, trusted);
    blueManager.addDevice(device);
    return device;
}

// 添加WiFi设备
export function addMockWifiDevice(path: string, iface = "wlan0", state = 30) {
    const device = new MockWifiDevice(path, iface, state);
    networkManager.addWifiDevice(device);
    return device;
}

// 添加WiFi接入点
export function addMockAccessPoint(wifiDevice: MockWifiDevice, path: string, ssid: string, strength = 80) {
    const ap = new MockAccessPoint(path, ssid, strength);
    wifiDevice.addAccessPoint(ap);
    return ap;
}

// 添加电源设备
export function addMockPowerDevice(
    path: string,
    percentage = 100,
    state = "Charging",
    type = "Battery",
    model = "mock-battery",
    online = type === "Line Power",
) {
    const device = new MockPowerDevice(path, percentage, state, false, type, model, 0, 0, online);
    powerManager.addDevice(device);
    return device;
}

// 发送通知
export function sendMockNotification(appName: string, summary: string, body: string, appIcon = "icon") {
    return notificationManager.sendNotification({
        app_name: appName,
        replaces_id: 0,
        app_icon: appIcon,
        summary,
        body,
        actions: [],
        hints: {},
        expire_timeout: 5000,
    });
}

// 添加音乐播放器
export function addMockMprisPlayer(name: string, identity: string) {
    const player = new MockMprisPlayer(name, identity);
    mprisManager.addPlayer(player);
    return player;
}

// 添加托盘项
export function addMockTrayItem(
    path: string,
    title: string,
    iconName = "application-default-icon",
    itemIsMenu = false,
) {
    const item = new MockTrayItem(path, title, iconName, itemIsMenu);
    trayManager.addItem(item);
    return item;
}

// 添加音频设备
export function addMockAudioDevice(
    id: number,
    name: string,
    type: "sink" | "source" | "device" = "device",
    isDefault = false,
    volume = 1.0,
    isMuted = false,
) {
    const device = new MockAudioDevice(id, name, type, isDefault, volume, isMuted);
    volumeManager.addDevice(device);
    return device;
}

// 添加音频流
export function addMockAudioStream(
    id: number,
    name: string,
    type: "input" | "output" = "output",
    pid?: number,
    applicationName?: string,
    volume = 1.0,
    isMuted = false,
) {
    const stream = new MockAudioStream(id, name, type, pid, applicationName, volume, isMuted);
    volumeManager.addStream(stream);
    return stream;
}

// 初始化示例数据
function initMockData() {
    // 蓝牙设备示例
    addMockBlueDevice("/org/bluez/dev1", "WH-1000XM5", "AA:BB:CC:11:22:33", true, true);
    addMockBlueDevice("/org/bluez/dev2", "Galaxy Buds Pro", "DD:EE:FF:44:55:66", false, true);
    addMockBlueDevice("/org/bluez/dev3", "Magic Mouse", "11:22:33:AA:BB:CC", false, false);

    // WiFi设备和接入点示例
    const wifiDev = addMockWifiDevice("/org/freedesktop/NetworkManager/Devices/1", "wlan0", 100);
    const homeAp = addMockAccessPoint(wifiDev, "/org/freedesktop/AccessPoint/1", "HomeWiFi", 90);
    addMockAccessPoint(wifiDev, "/org/freedesktop/AccessPoint/2", "OfficeNetwork", 75);
    addMockAccessPoint(wifiDev, "/org/freedesktop/AccessPoint/3", "CoffeeShop_Guest", 45);

    // 设置活跃接入点和连接
    wifiDev.setActiveAccessPoint(homeAp);
    homeAp.setActive(true);
    networkManager.setState(70);
    networkManager.setActiveConnection({
        path: "/org/freedesktop/NetworkManager/Connection/1",
        id: "HomeWiFi",
        type: "802-11-wireless",
        state: 2,
        specificObject: "/org/freedesktop/AccessPoint/1",
        devicePath: "/org/freedesktop/NetworkManager/Devices/1",
    });

    // 电源设备示例
    addMockPowerDevice("/org/freedesktop/UPower/devices/battery_BAT0", 85, "Discharging", "Battery", "Laptop Battery");
    addMockPowerDevice("/org/freedesktop/UPower/devices/line_power_AC", 100, "Charging", "Line Power", "AC Adapter");

    // 托盘项示例
    const telegram = addMockTrayItem("org.kde.StatusNotifierItem/telegram", "Telegram", "telegram", false);
    telegram.setMenuLayout([
        {
            id: 1,
            type: "standard",
            label: "打开 Telegram",
            enabled: true,
            visible: true,
            click: () => console.log("打开 Telegram"),
        },
        { id: 2, type: "standard", label: "新消息", enabled: true, visible: true, click: () => console.log("新消息") },
        { id: 3, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        {
            id: 4,
            type: "standard",
            label: "状态",
            click: () => console.log("状态"),
            enabled: true,
            visible: true,
            children: [
                {
                    id: 41,
                    type: "standard",
                    label: "在线",
                    enabled: true,
                    visible: true,
                    toggleType: "radio",
                    toggleState: true,
                    click: () => console.log("在线"),
                },
                {
                    id: 42,
                    type: "standard",
                    label: "离开",
                    enabled: true,
                    visible: true,
                    toggleType: "radio",
                    toggleState: false,
                    click: () => console.log("离开"),
                },
                {
                    id: 43,
                    type: "standard",
                    label: "忙碌",
                    enabled: true,
                    visible: true,
                    toggleType: "radio",
                    toggleState: false,
                    click: () => console.log("忙碌"),
                },
                {
                    id: 44,
                    type: "standard",
                    label: "隐身",
                    enabled: true,
                    visible: true,
                    toggleType: "radio",
                    toggleState: false,
                    click: () => console.log("隐身"),
                },
            ],
        },
        { id: 5, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        {
            id: 6,
            type: "standard",
            label: "通知",
            enabled: true,
            visible: true,
            toggleType: "checkmark",
            toggleState: true,
            click: () => console.log("通知"),
        },
        {
            id: 7,
            type: "standard",
            label: "声音",
            enabled: true,
            visible: true,
            toggleType: "checkmark",
            toggleState: false,
            click: () => console.log("声音"),
        },
        { id: 8, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        { id: 9, type: "standard", label: "设置", enabled: true, visible: true, click: () => console.log("设置") },
        { id: 10, type: "standard", label: "退出", enabled: true, visible: true, click: () => console.log("退出") },
    ]);

    // Discord 没有菜单内容（边界测试）
    addMockTrayItem("org.kde.StatusNotifierItem/discord", "Discord", "discord", false);

    const obs = addMockTrayItem("org.kde.StatusNotifierItem/obs", "OBS Studio", "obs", true);
    obs.setMenuLayout([
        {
            id: 1,
            type: "standard",
            label: "开始录制",
            enabled: true,
            visible: true,
            click: () => console.log("开始录制"),
        },
        {
            id: 2,
            type: "standard",
            label: "开始直播",
            enabled: true,
            visible: true,
            click: () => console.log("开始直播"),
        },
        { id: 3, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        {
            id: 4,
            type: "standard",
            label: "场景",
            click: () => console.log("场景"),
            enabled: true,
            visible: true,
            children: [
                {
                    id: 41,
                    type: "standard",
                    label: "游戏",
                    enabled: true,
                    visible: true,
                    click: () => console.log("游戏场景"),
                },
                {
                    id: 42,
                    type: "standard",
                    label: "聊天",
                    enabled: true,
                    visible: true,
                    click: () => console.log("聊天场景"),
                },
                {
                    id: 43,
                    type: "standard",
                    label: "全屏",
                    enabled: true,
                    visible: true,
                    click: () => console.log("全屏场景"),
                },
            ],
        },
        { id: 5, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        {
            id: 6,
            type: "standard",
            label: "静音麦克风",
            toggleType: "checkmark",
            toggleState: false,
            enabled: true,
            visible: true,
            click: () => console.log("静音麦克风"),
        },
        {
            id: 7,
            type: "standard",
            label: "桌面音频",
            toggleType: "checkmark",
            toggleState: true,
            enabled: true,
            visible: true,
            click: () => console.log("桌面音频"),
        },
        { id: 8, type: "separator", label: "", enabled: true, visible: true, click: () => {} },
        { id: 9, type: "standard", label: "设置", enabled: true, visible: true, click: () => console.log("设置") },
        { id: 10, type: "standard", label: "退出", enabled: true, visible: true, click: () => console.log("退出") },
    ]);

    // 音频设备示例
    addMockAudioDevice(51, "内置音频模拟立体声", "sink", true, 0.65, false);
    addMockAudioDevice(52, "内置音频模拟立体声", "source", true, 0.8, false);
    addMockAudioDevice(53, "USB音频设备", "sink", false, 0.5, false);
    addMockAudioDevice(54, "蓝牙音频", "sink", false, 0.75, true);

    // 音频流示例（应用程序）
    addMockAudioStream(81, "Firefox", "output", 1234, "Firefox", 0.8, false);
    addMockAudioStream(82, "Spotify", "output", 5678, "Spotify", 0.9, false);
    addMockAudioStream(83, "Discord", "output", 9012, "Discord", 0.7, false);
    addMockAudioStream(84, "系统声音", "output", undefined, "system-sounds", 1.0, false);
    addMockAudioStream(85, "麦克风", "input", 3456, "speech-dispatcher", 0.6, false);

    if (quiet) return;
    // 通知示例
    delay(1000, () => {
        sendMockNotification(
            "系统更新",
            "系统更新可用",
            "有新的系统更新可用，点击查看详情。",
            "system-software-update",
        );
    });
    delay(2000, () => {
        sendMockNotification("蓝牙", "设备已连接", "WH-1000XM5 已成功连接。", "bluetooth");
    });

    delay(3000, () => {
        // 音乐播放器示例
        const spotify = addMockMprisPlayer("org.mpris.MediaPlayer2.spotify.xx", "Spotify");
        spotify.setMetadata({
            "xesam:title": "Bohemian Rhapsody",
            "xesam:artist": ["Queen"],
            "xesam:album": "A Night at the Opera",
            "mpris:artUrl": "file:///mock/cover/queen.jpg",
            "mpris:length": BigInt(354000000),
        });
        spotify.setDuration(354);
        spotify.setPlaybackStatus("Playing");

        const vlc = addMockMprisPlayer("org.mpris.MediaPlayer2.vlc", "VLC Media Player");
        vlc.setMetadata({
            "xesam:title": "Local Video File",
            "xesam:artist": [],
            "xesam:album": "",
        });
        vlc.setDuration(0);
        vlc.setPlaybackStatus("Paused");
    });
}

// 注册mock应用到桌面条目
function registerMockApps() {
    const appList = getMockAppList();
    mockData.desktopEntries.push(
        ...appList.map((app) => ({
            name: app.name,
            nameLocal: app.name,
            comment: "",
            commentLocal: "",
            icon: app.icon,
            exec: app.id,
            desktopFile: `${app.id}.desktop`,
        })),
    );
}

// 加载壁纸并启动
async function init() {
    // 注册mock应用
    registerMockApps();
    registerMockApp({ id: "test-window", name: "Test Window", icon: "▦", width: 800, height: 600 }, (config) => {
        return new TestWindowApp(config);
    });
    registerMockApp(
        { id: "test-window-blur", name: "Test Window Blur", icon: "▦", width: 700, height: 480 },
        (config) => new TestWindowApp({ ...config, style: "background-effect" }),
    );
    registerMockApp(
        { id: "test-child-window", name: "Child Window Test", icon: "▦", width: 800, height: 600 },
        (config) => createChildWindowApp(config),
    );

    // 初始化示例数据
    initMockData();

    // 通过 fetch 加载壁纸；Electron 打包页面里 file:// 可能读不到，失败不影响 mock
    try {
        const resp = await fetch(new URL("../../assets/wallpaper/1.svg", import.meta.url));
        if (resp.ok) {
            const wallpaper = await resp.arrayBuffer();
            mockData.vfsStore.addBinaryFile("/assets/wallpaper/1.svg", wallpaper);
        }
    } catch {
        /* 没有壁纸也能跑 */
    }

    // 创建renderTools（不需要container）
    const renderTools = new MockRenderTools();
    setGlobalRenderTools(renderTools);

    // 连接来源：假远端设备 / iframe 里的整台远端桌面 / iframe 自己的 loopback 对端
    let connectProvider: () => Connect;
    let startConnect: () => Promise<void> = async () => {};
    if (isPeerDesktop) {
        const host = (window.parent as { __mydeMockPeerLink?: { connect: Connect } }).__mydeMockPeerLink;
        if (!host?.connect) throw new Error("mock 远端桌面：父页面没有注入 __mydeMockPeerLink");
        connectProvider = () => host.connect;
    } else if (useRemoteDesktop) {
        const link = createLoopbackLink({ localName: "本机", remoteName: "模拟远程桌面", delay });
        peerLink = link;
        (globalThis as { __mydeMockPeerLink?: unknown }).__mydeMockPeerLink = { connect: link.remote };
        mountPeerDesktop();
        connectProvider = () => link.local;
        startConnect = link.start;
    } else {
        // 假远端设备：桌面拿到的仍是普通 Connect，只是对端在同一个页面里的 loopback
        const device = await createMockRemoteDevice({ delay, now: clockNow });
        remoteDevice = device;
        connectProvider = () => device.connect;
        startConnect = device.start;
    }

    // 创建带自定义数据的mock配置
    const mockConfig: MockConfig = {
        verbose: true,
        vfsStore: mockData.vfsStore,
        blueManager,
        networkManager,
        powerManager,
        powerProfilesManager,
        lidManager,
        notificationManager,
        mprisManager,
        trayManager,
        volumeManager,
        connect: connectProvider,
        sysApi: {
            getDesktopEntries: async () => mockData.desktopEntries as any,
            getDesktopEntry: async (id: string) => {
                return mockData.desktopEntries.find((e) => e.name === id) as any;
            },
            getDesktopIcon: async (icon: string, op?: { size?: number }) => {
                return getMockAppIcon(icon, op?.size || 48);
            },
            getEnv: () => ({
                HOME: "/home/mock",
                USER: "mock",
                XDG_RUNTIME_DIR: "/tmp/mock",
                LANG: "en_US.UTF-8",
                ...mockData.envVars,
            }),
            verifyUserPassword: async (password: string) => {
                if (mockData.validPasswords.size > 0) return mockData.validPasswords.has(password);
                return mockData.passwordValid;
            },
            server: (op: { dev?: boolean; render: renderTools }) => {
                // 使用传入的renderTools（来自op.render）
                const render = op.render || renderTools;
                const mockServer = createMockServer();

                // mock 软件的窗口帧在 renderTools 里；窗口共享的源帧直接取最近一次提交，
                // 否则预览只能是 createMockWindow 的 1×1 占位 canvas。
                const getCanvas = (render as { getCanvas?: (id: string) => OffscreenCanvas | undefined }).getCanvas;
                if (getCanvas) {
                    const rawPreview = mockServer.windows.preview;
                    mockServer.windows.preview = (handle: string) => {
                        const info = mockServer.windows.get(handle);
                        return (info && getCanvas.call(render, info.renderId)) || rawPreview(handle);
                    };
                }

                const serverHost = {
                    runApp: (exec: string, runOp?: { env?: Record<string, string> }) => {
                        const env = runOp?.env ?? {};
                        const launchWall = clockNow();
                        const parseWhen = (value: string | undefined): number | "never" | undefined => {
                            if (value === undefined || value === "") return undefined;
                            if (value.toLowerCase() === "never") return "never";
                            const at = Number(value);
                            return Number.isFinite(at) ? Math.max(0, at - launchWall) : undefined;
                        };
                        const legacyCreate = parseWhen(env.CREATE_AT);
                        const createNever = legacyCreate === "never";
                        const legacyOpenDelay =
                            env.CREATE_DELAY_MS !== undefined && Number.isFinite(Number(env.CREATE_DELAY_MS))
                                ? Math.max(0, Number(env.CREATE_DELAY_MS))
                                : typeof legacyCreate === "number"
                                  ? legacyCreate
                                  : 0;
                        const rawOpenDelay = env.MOCK_OPEN_DELAY_MS;
                        const explicitOpenDelay = rawOpenDelay === undefined ? undefined : Number(rawOpenDelay);
                        const openDelayMs =
                            explicitOpenDelay !== undefined && Number.isFinite(explicitOpenDelay)
                                ? Math.max(0, explicitOpenDelay)
                                : legacyOpenDelay;
                        const legacyBuffer = parseWhen(env.BUFFER_AT);
                        const bufferNever = legacyBuffer === "never";
                        const rawBufferDelay = env.MOCK_BUFFER_DELAY_MS;
                        const explicitBufferDelay = rawBufferDelay === undefined ? undefined : Number(rawBufferDelay);
                        const bufferDelayFromLaunch =
                            env.BUFFER_DELAY_MS !== undefined && Number.isFinite(Number(env.BUFFER_DELAY_MS))
                                ? Math.max(0, Number(env.BUFFER_DELAY_MS))
                                : undefined;
                        const bufferDelayMs = bufferNever
                            ? Infinity
                            : explicitBufferDelay !== undefined && Number.isFinite(explicitBufferDelay)
                              ? Math.max(0, explicitBufferDelay)
                              : bufferDelayFromLaunch !== undefined
                                ? Math.max(0, bufferDelayFromLaunch - openDelayMs)
                                : typeof legacyBuffer === "number"
                                  ? Math.max(0, legacyBuffer - openDelayMs)
                                  : 0;
                        const deferred = bufferNever || bufferDelayMs > 0;

                        // 为每个应用创建一个 Wayland 连接；clientId 可由测试指定
                        let clientId = env.MOCK_CLIENT_ID?.trim();
                        if (clientId) {
                            if (mockServer.clients.has(clientId)) {
                                throw new Error(`clientId 已被占用: ${clientId}（每个 mock 软件一个客户端）`);
                            }
                        } else {
                            do {
                                clientId = `c${++clientIdCounter}`;
                            } while (mockServer.clients.has(clientId));
                        }
                        const mockClient = createMockClient({ id: clientId, server: mockServer });
                        mockServer.clients.set(clientId, mockClient);

                        let alive = true;
                        let exited = false;
                        let clientClosed = false;
                        let app: MockApp | undefined;
                        let cancelOpen: (() => void) | undefined;
                        let cancelBuffer: (() => void) | undefined;
                        const exitListeners: Array<() => void> = [];

                        const emitExit = () => {
                            if (exited) return;
                            exited = true;
                            alive = false;
                            cancelOpen?.();
                            cancelBuffer?.();
                            cancelOpen = undefined;
                            cancelBuffer = undefined;
                            for (const listener of exitListeners) listener();
                            exitListeners.length = 0;
                        };

                        // 断开：与真实实现一致，先由 server 统一关闭该客户端全部窗口，再报 client.closed
                        mockClient.on("close", () => {
                            if (clientClosed) return;
                            clientClosed = true;
                            for (const info of mockServer.windows.list()) {
                                if (info.clientId === clientId) mockServer.closeWindow(info.handle);
                            }
                            mockServer.clients.delete(clientId);
                            mockServer.emit("client.closed", clientId);
                            emitExit();
                        });

                        mockServer.emit("client.opened", clientId);

                        const openWindow = () => {
                            cancelOpen = undefined;
                            if (!alive) return;
                            const width =
                                (env.MOCK_WIDTH ?? env.WIDTH) ? Number(env.MOCK_WIDTH ?? env.WIDTH) : undefined;
                            const height =
                                (env.MOCK_HEIGHT ?? env.HEIGHT) ? Number(env.MOCK_HEIGHT ?? env.HEIGHT) : undefined;
                            const alphaText = env.MOCK_ALPHA ?? env.ALPHA;
                            const alpha = alphaText === undefined ? undefined : Number(alphaText);
                            const decorated =
                                env.MOCK_DECORATED !== undefined
                                    ? env.MOCK_DECORATED === "1"
                                    : env.DECORATED !== undefined
                                      ? env.DECORATED !== "0"
                                      : undefined;
                            const style =
                                env.MOCK_STYLE ?? (exec === "test-window-blur" ? "background-effect" : undefined);
                            // 创建应用，传入render；窗口创建时机由虚拟时钟的 openDelayMs 决定
                            const result = createMockApp(exec, mockClient, render, {
                                appid:
                                    env.MOCK_APPID ??
                                    env.APP_ID ??
                                    (exec === "test-window-blur" ? "background_effect_test" : undefined),
                                title:
                                    env.MOCK_TITLE ?? (exec.startsWith("test-window") ? "Window Open Test" : undefined),
                                width: width !== undefined && Number.isFinite(width) ? width : undefined,
                                height: height !== undefined && Number.isFinite(height) ? height : undefined,
                                color: env.MOCK_COLOR,
                                label: env.MOCK_LABEL,
                                decorated,
                                deferred,
                                sizeMode:
                                    env.MOCK_SIZE_MODE === "configure" || env.SIZE_MODE === "configure"
                                        ? "configure"
                                        : env.MOCK_SIZE_MODE === "fixed" || env.SIZE_MODE === "fixed"
                                          ? "fixed"
                                          : undefined,
                                alpha: alpha !== undefined && Number.isFinite(alpha) ? alpha : undefined,
                                style,
                                childDelayMs: env.CHILD_DELAY_MS === undefined ? undefined : Number(env.CHILD_DELAY_MS),
                                maximizeParent: env.MAXIMIZE === undefined ? undefined : env.MAXIMIZE !== "0",
                                maximizeAfterChild: env.MAXIMIZE_AFTER_CHILD === "1" ? true : undefined,
                                lateParent: env.LATE_PARENT === "1" ? true : undefined,
                            });
                            if (!result) {
                                emitExit();
                                return;
                            }
                            app = result.app;
                            // 应用抛出 windowCreated → server 分配全局 handle 并发 window.created
                            mockClient.emit("windowCreated", result.app.windowId, result.renderId);
                            if (bufferNever) return;
                            if (bufferDelayMs > 0) {
                                cancelBuffer = delay(bufferDelayMs, () => {
                                    cancelBuffer = undefined;
                                    if (alive) app?.startAnimation();
                                });
                            }
                        };
                        // 0 也走 delay：窗口在下一个虚拟帧出现，和真实启动的异步性一致
                        if (!createNever) cancelOpen = delay(openDelayMs, openWindow);

                        const child: LaunchChild = {
                            pid: 100000 + ++processCounter,
                            kill: () => {
                                if (!alive) return;
                                alive = false;
                                cancelOpen?.();
                                cancelBuffer?.();
                                app?.destroy();
                                mockClient.close();
                                emitExit();
                            },
                            once: (event, listener) => {
                                if (event === "exit") exitListeners.push(listener);
                            },
                        };
                        return child;
                    },
                    startXwayland: async () => undefined,
                    stopXwayland: () => {},
                    server: mockServer,
                } as any;
                return {
                    ...serverHost,
                    runAppArgs: (program: string, _args: string[], runOp?: { env?: Record<string, string> }) =>
                        serverHost.runApp(program, runOp),
                };
            },
        },
    };

    addMockValidPassword("myde123");

    // 设置mock
    setupMydeMock(mockConfig);

    initDKH({ pureStyle: true });
    pack(document.body).style({
        width: "100vw",
        height: "100vh",
        overflow: "hidden",
        background: "black",
    });

    addStyle({
        "*": {
            cursor: "none !important",
        },
    });

    // 导入官方桌面实现
    await import("../../src/main");

    // iframe 里的远端桌面：父页面等这个标记后再建立连接
    if (isPeerDesktop) {
        document.documentElement.dataset.desktopMockReady = "1";
        return;
    }

    if (useRemoteDesktop) {
        // 等远端桌面把 WindowShareHub 建好，再放默认窗口并连接本机
        await waitPeerDesktop();
        await seedPeerDesktop();
    }

    // 桌面 main 已经调用过 connect.init()；这里把 loopback 对端接上
    if (!quiet) await startConnect();
    document.documentElement.dataset.desktopMockReady = "1";
}

// 页面关闭/重载时释放 iframe 里的远端桌面、loopback 和假远端设备的定时器
if (!isPeerDesktop) {
    window.addEventListener(
        "pagehide",
        () => {
            remoteDesktop.dispose();
            remoteDevice?.dispose();
        },
        { once: true },
    );
}

init();
