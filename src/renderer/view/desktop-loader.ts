const fs = require("node:fs") as typeof import("node:fs");
const { ipcRenderer } = require("electron") as typeof import("electron");
const { dbusIO } = require("myde-dbus") as typeof import("myde-dbus");
const mus = require("myde-unix-socket") as typeof import("myde-unix-socket");

import { addStyle, initDKH, pack } from "dkh-ui";
import { PeerjsAdapter } from "myde-remote-connect/peerjs_adapter";
import { Connect } from "../../connect/connect";
import { _myde } from "../../desktop-api";
import type { nowConfig } from "../../setting/config";
import { setting } from "../../setting/setting";
import { tray } from "../../sys_api/appIndicator";
import { blue } from "../../sys_api/blue";
import { brightness } from "../../sys_api/brightness";
import { compute } from "../../sys_api/compute/compute";
import { display } from "../../sys_api/display";
import { getEnv } from "../../sys_api/env";
import { fingerprint } from "../../sys_api/fingerprint";
import { vfs } from "../../sys_api/fs";
import { fuse } from "../../sys_api/fuse";
import { inputMethod } from "../../sys_api/input_method";
import { inputSim } from "../../sys_api/input_sim";
import { lid } from "../../sys_api/lid";
import { mpris } from "../../sys_api/mpris";
import { nativefs } from "../../sys_api/nativefs";
import { network } from "../../sys_api/network";
import { networkSecretAgent } from "../../sys_api/network_secret_agent";
import { notification } from "../../sys_api/notification";
import { power, powerProfiles } from "../../sys_api/power";
import { screencast } from "../../sys_api/screencast";
import { screenshot } from "../../sys_api/screenshot";
import { secretStorage, secretStorageSet } from "../../sys_api/secret_storage";
import { sessionRemote } from "../../sys_api/session_remote";
import { temperature } from "../../sys_api/temperature";
import { volumeControl } from "../../sys_api/volume";
import { xdgDesktopPortal } from "../../sys_api/xdg_desktop_portal/xdg_desktop_portal";
import { LocalWorkerExecutor } from "../compute/executor";
import { HybridExecutor } from "../compute/hybrid";
import { RemoteCompute } from "../compute/remote";

const {
    default: { loginService },
} = require("myde-pam-client") as typeof import("myde-pam-client");

// input 是可选能力（如打包环境缺失依赖、无权限），加载失败不应阻断桌面加载
let InputManagerCtor: typeof import("myde-input")["InputManager"] | undefined;
try {
    ({ InputManager: InputManagerCtor } = require("myde-input") as typeof import("myde-input"));
} catch (e) {
    console.warn("[input] myde-input 加载失败:", e);
}

type BusMode = "internal" | "mixed" | "external";

/** 总线模式：internal 全部走内部总线；mixed 除输入法外走内部；external 全部走宿主会话总线。 */
function parseBusMode(value: string | undefined): BusMode {
    if (value === "internal" || value === "external") return value;
    if (value !== undefined && value !== "mixed") {
        console.warn(`[bus] 未知总线模式 ${value}，使用 mixed`);
    }
    return "mixed";
}

const busMode = parseBusMode(getEnv().MYDE_BUS_MODE);

async function loadDesktop(p: string) {
    const dirPath = p.replace(/\/$/, "");
    const packagePath = `${dirPath}/package.json`;
    if (!fs.existsSync(packagePath)) {
        console.error("Desktop package.json not found:", packagePath);
        return;
    }
    myde.MSysApi.display = new display();
    myde.MSysApi.display.setType(urlParams.get("displayType") === "desktop" ? "desktop" : "window");
    if (myde.MSysApi.display.getType() === "desktop") {
        const env = getEnv();
        // socket 路径和认证 token 由主进程从 env / 继承的 fd 里取出后经 URL 参数传入，
        // 不再留在环境变量里被其他进程继承
        const socketPath = urlParams.get("wrapSocket") ?? env.MYDE_WRAP_SOCKET;
        if (socketPath) {
            await myde.MSysApi.display.connect({
                socketPath,
                token: urlParams.get("wrapToken") ?? undefined,
                mus,
                features: [
                    ...(env.MYDE_WRAP_SCREEN_POWER === "1" ? ["screen-power"] : []),
                    ...(env.MYDE_WRAP_SCREEN_MODE === "1" ? ["screen-mode"] : []),
                    ...(env.MYDE_WRAP_SCREEN_COLOR === "1" ? ["screen-color"] : []),
                ],
            });
        } else {
            console.warn("display: 桌面模式缺少 MYDE_WRAP_SOCKET，跳过 wrap 连接");
        }
    }
    myde.MSysApi.fs = new vfs(dirPath);
    myde.MSysApi.nativefs = new nativefs(getEnv());
    myde.MSysApi.fuse = new fuse(getEnv());
    window.addEventListener("beforeunload", () => {
        void myde.MSysApi.fuse.destroy();
    });
    myde.MSysApi.screenshot = new screenshot();
    myde.MSysApi.screencast = new screencast();
    myde.MSysApi.verifyUserPassword = async (password: string) => {
        return new Promise<boolean>((resolve) => {
            loginService.authenticate(getEnv().USER, password, (e) => {
                if (e) {
                    resolve(false);
                } else {
                    resolve(true);
                }
            });
        });
    };
    myde.MSetting = new setting<nowConfig>({
        version: "0.0.1",
        filePath: `${urlParams.get("userData")}/setting.json`,
        transform: (data, _versionA, _versionB) => {
            return data;
        },
        defaultSetting: { version: "0.0.1", "icon.theme": "breeze" },
    });
    let defaultConnect: Connect | undefined;
    myde.MConnect = () => {
        defaultConnect ??= new Connect({
            adapter: () => new PeerjsAdapter(),
            storage: localStorage,
            environment: () => {
                const env = getEnv();
                return { deviceName: env.HOSTNAME || env.USER };
            },
        });
        return defaultConnect;
    };
    myde.MSysApi.media = new mpris(await newDBusIO());
    myde.MSysApi.notification = new notification(await newDBusIO());
    myde.MSysApi.tray = new tray(await newDBusIO());
    myde.MSysApi.power = new power(await newDBusIO(true));
    myde.MSysApi.powerProfiles = new powerProfiles(await newDBusIO(true));
    myde.MSysApi.lid = new lid(await newDBusIO(true));
    myde.MSysApi.fingerprint = new fingerprint(await newDBusIO(true));
    myde.MSysApi.brightness = new brightness(await newDBusIO(true));
    myde.MSysApi.temperature = new temperature();
    myde.MSysApi.blue = new blue(await newDBusIO(true));
    myde.MSysApi.network = new network(await newDBusIO(true));
    if (myde.MSysApi.display.getType() === "desktop") {
        void initNetworkSecretAgent();
    }
    myde.MSysApi.volume = new volumeControl();
    // polkit 认证前端。只有桌面模式需要；窗口模式交给宿主桌面
    if (sessionRemoteAgent) {
        myde.MSysApi.polkit = sessionRemoteAgent;
        myde.MSysApi.session = sessionRemoteAgent;
    }
    // xdg-desktop-portal 后端。窗口模式下只是占一个唯一的 impl 名字，
    // 不会抢占宿主的 org.freedesktop.portal.Desktop。
    try {
        const portal = new xdgDesktopPortal(await newDBusIO());
        await portal.init();
        myde.MSysApi.portal = portal;
        // 后端已经占住 impl 名字；让主进程现在启动 portal 前端，前端启动时会读后端属性。
        void ipcRenderer.invoke("portal:backend-ready");
    } catch (e) {
        console.warn("[portal] 初始化失败:", e);
    }
    // 算力共享：D-Bus 控制面 + 本地 Worker 执行器；失败不阻断桌面加载
    const computeEnv = getEnv();
    if (computeEnv.MYDE_COMPUTE !== "0") {
        try {
            const workerSetting = computeEnv.MYDE_COMPUTE_WASM_WORKERS?.trim();
            const requestedWorkers =
                workerSetting && workerSetting !== "auto" ? Number.parseInt(workerSetting, 10) : "auto";
            const local = new LocalWorkerExecutor({
                wasmWorkers:
                    typeof requestedWorkers === "number" &&
                    Number.isSafeInteger(requestedWorkers) &&
                    requestedWorkers > 0
                        ? requestedWorkers
                        : "auto",
            });
            let executor: import("../../sys_api/compute/types").ComputeExecutor = local;
            try {
                const remote = new RemoteCompute({
                    connect: myde.MConnect(),
                    local,
                    provide: computeEnv.MYDE_COMPUTE_PROVIDE !== "never",
                });
                executor = new HybridExecutor(local, remote);
            } catch (e) {
                console.warn("[compute] 远程能力初始化失败，仅本地:", e);
            }
            const computeService = new compute(await newDBusIO(), { executor });
            await computeService.init();
            myde.MSysApi.compute = computeService;
        } catch (e) {
            console.warn("[compute] 初始化失败:", e);
        }
    }
    // 统一输入事件 → 模拟 DOM 事件（无外部依赖，始终可用）
    myde.MSysApi.inputSim = new inputSim();
    // 输入法（fcitx5），不可用时保留空实现不影响桌面加载。
    // mixed/external 用宿主的 fcitx5；internal 才用内部总线，避免内部总线激活出隔离配置的新实例。
    try {
        const im = new inputMethod(await newDBusIO(false, busMode === "internal" ? "session" : "host"));
        if (await im.init()) {
            myde.MSysApi.inputMethod = im;
        } else {
            console.warn("[input_method] fcitx5 不可用，输入法 API 未启用");
        }
    } catch (e) {
        console.warn("[input_method] 初始化失败:", e);
    }
    if (InputManagerCtor) {
        // 设备优先通过 logind 打开（不需要 input 组/root），失败回退直接读 evdev；
        // 用 script/input_access.sh 或 input 组可让 direct 回退也可用
        myde.MSysApi.input = new InputManagerCtor({ deviceAccess: "auto" });
        try {
            const inputResult = await myde.MSysApi.input.init();
            if (!inputResult.ok) {
                console.warn("[input] 初始化失败:", inputResult.error.message);
            } else {
                // 兼容没有该 API 的旧版 myde-input
                const mode = myde.MSysApi.input.getAccessMode?.() ?? "unknown";
                const accessError = myde.MSysApi.input.getAccessError?.();
                console.log(`[input] 设备访问方式: ${mode}${accessError ? `（logind: ${accessError}）` : ""}`);
                if (mode === "direct") {
                    console.warn(
                        "[input] 未使用 logind，直接读取设备需要权限：运行 ./script/input_access.sh 或把用户加入 input 组",
                    );
                }
            }
        } catch (e) {
            console.warn("[input] 初始化异常:", e);
        }
    }
    const packageData = fs.readFileSync(packagePath, "utf-8");
    const packageJson = JSON.parse(packageData);
    const mainPath = `${dirPath}/${packageJson.main || "index.js"}`;
    const indexData = fs.readFileSync(mainPath, "utf-8");
    // todo 隔离
    const script = document.createElement("script");
    script.type = "module";
    // 只有入口脚本完整执行到末尾才回应 wrap 心跳（初始化抛错/卡住时
    // 不会回 Pong，wrap 会在启动超时后退出）
    script.text = `${indexData}\n;globalThis.myde?.MSysApi.display.markReady();`;
    document.body.appendChild(script);
}

/**
 * 等桌面 Wayland server 建好稳定显示链接（`MYDE_WAYLAND_DISPLAY`）。
 *
 * 没有这个变量（例如窗口模式）或等超时都直接返回，不能让 keyring 把
 * agent 注册挡死。
 */
async function waitForWaylandDisplay(timeout = 10000) {
    const env = getEnv();
    const name = env.MYDE_WAYLAND_DISPLAY;
    if (!name) return;
    const link = `${env.XDG_RUNTIME_DIR || "/tmp"}/${name}`;
    const deadline = Date.now() + timeout;
    while (!fs.existsSync(link)) {
        if (Date.now() >= deadline) {
            console.warn(`[secret] 等 Wayland 显示链接超时: ${link}`);
            return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

/**
 * 桌面模式下注册 NetworkManager secret agent。
 *
 * agent 本身在系统总线，密码读写走会话总线的 Secret Service（宿主优先，
 * 内部总线兜底）。keyring 可能晚于桌面启动甚至是 D-Bus 按需激活，所以没有
 * 可用 keyring 时也先注册，等真正需要密码时再重试连接。
 */
async function initNetworkSecretAgent() {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    if (env?.testMode === "on" || env?.MYDE_NM_AGENT === "0") return;

    // 私有总线上的 ksecretd 由 D-Bus 按需激活，它的密码框要连桌面的
    // Wayland server。桌面脚本在本 loader 之后才创建 server，先等稳定显示
    // 链接出现，否则 ksecretd 连不上显示会直接 abort。
    await waitForWaylandDisplay();

    try {
        const deEnv = getEnv();
        const requested = deEnv.MYDE_SECRET_BUS;
        const stores: secretStorage[] = [];

        // 默认两条都试，宿主优先：登录管理器 / pam_kwallet5 启动的 ksecretd 在宿主总线；
        // 内部总线是 myde 私有总线上的复制钱包，作为宿主不可用时的兜底。
        if (requested !== "session" && requested !== "internal") {
            stores.push(new secretStorage(await newDBusIO(false, "host")));
        }
        if (requested !== "host" && deEnv.MYDE_INTERNAL_BUS_ADDRESS) {
            stores.push(new secretStorage(await newDBusIO(false, "session")));
        }
        if (stores.length === 0) throw new Error("没有可用的 Secret Service 总线");

        const secret = new secretStorageSet(stores);
        await secret.init();
        const primary = secret.primary;
        if (primary) myde.MSysApi.secretStorage = primary;

        const agent = new networkSecretAgent({ systemBus: await newDBusIO(true), secret });
        await agent.init();
        myde.MSysApi.networkSecretAgent = agent;
        console.log("[nm-agent] 已注册到 NetworkManager");
    } catch (e) {
        console.warn("[nm-agent] 初始化失败，未注册:", e);
    }
}

type BusScope = "session" | "host";

/**
 * 连接 dbus。
 * system=true 走系统总线；否则 scope=session 用桌面/应用总线（有内部总线时优先内部），
 * scope=host 固定用宿主会话总线（mixed 模式的输入法等）。
 */
async function newDBusIO(system = false, scope: BusScope = "session") {
    const socket = new mus.USocket();
    if (system) {
        socket.connect("/run/dbus/system_bus_socket");
    } else {
        socket.connect(scope === "host" ? hostBusPath() : sessionBusPath());
    }
    const io = new dbusIO({ socket });
    await io.connect();
    return io;
}

/** unix:path=... → socket 路径；其他地址形式返回 undefined。 */
function busPathFromAddress(address: string | undefined) {
    if (!address) return undefined;
    const match = /(?:^|;)unix:path=([^;]+)/.exec(address);
    if (!match) return undefined;
    try {
        return decodeURIComponent(match[1]);
    } catch {
        return undefined;
    }
}

/** 宿主会话总线路径：优先 DBUS_SESSION_BUS_ADDRESS，其次 XDG_RUNTIME_DIR/bus。 */
function hostBusPath() {
    const env = getEnv();
    const fromAddress = busPathFromAddress(env.DBUS_SESSION_BUS_ADDRESS);
    if (fromAddress) return fromAddress;
    if (env.XDG_RUNTIME_DIR) return `${env.XDG_RUNTIME_DIR}/bus`;
    return `/run/user/${process.getuid?.() ?? 1000}/bus`;
}

/** 桌面服务总线：有内部总线时优先内部（应用都在这里），否则回落到宿主会话总线。 */
function sessionBusPath() {
    return busPathFromAddress(getEnv().MYDE_INTERNAL_BUS_ADDRESS) ?? hostBusPath();
}

initDKH({ pureStyle: true });
// 桌面是固定尺寸的画布：html/body 都不能滚动，溢出由各自的容器裁剪
addStyle({
    html: {
        width: "100%",
        height: "100%",
        overflow: "hidden",
        overscrollBehavior: "none",
    },
});
pack(document.body).style({
    width: "100vw",
    height: "100vh",
    overflow: "hidden",
    overscrollBehavior: "none",
    background: "black",
});

addStyle({
    "*": {
        cursor: "none !important",
    },
});

global.myde = _myde;

const urlParams = new URLSearchParams(window.location.search);
// 桌面模式才接 polkit；尽早建立 IPC 监听，主进程可能在 did-finish-load 时就转发事件
const sessionRemoteAgent = urlParams.get("displayType") === "desktop" ? new sessionRemote() : undefined;
const nodeModule = urlParams.get("nodeModule");
if (!nodeModule) {
    // @ts-expect-error
    delete window.require;
    // @ts-expect-error
    delete window.module;
    delete window.exports;
}
const desktopPath = urlParams.get("desktop");
if (desktopPath) {
    await loadDesktop(desktopPath);
}
