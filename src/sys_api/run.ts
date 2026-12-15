const child_process = require("node:child_process") as typeof import("node:child_process");
const fs = require("node:fs") as typeof import("node:fs");
const os = require("node:os") as typeof import("node:os");
const path = require("node:path") as typeof import("node:path");

import { AppOutputLog, formatLogTime, getAppLogPath, pruneAppLogs, RotatingLogFile } from "../utils/log";
import type { renderTools } from "../wayland";
import { createServer } from "../wayland";
import { AppProcess } from "./app_process";
import { getEnv } from "./env";

function findExecutable(name: string, pathEnv: string | undefined): string | undefined {
    if (name.includes("/")) return fs.existsSync(name) ? name : undefined;
    const searchPath = pathEnv || "/usr/local/bin:/usr/bin:/bin";
    for (const dir of searchPath.split(":")) {
        if (!dir) continue;
        const full = path.join(dir, name);
        if (fs.existsSync(full)) return full;
    }
    return undefined;
}

function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 只有真正拿到合法 display 时才向应用传 DISPLAY。 */
function hasDisplayNumber(n: number | undefined): n is number {
    return typeof n === "number" && Number.isInteger(n) && n >= 0;
}

/** LANGUAGE 缺省时从 LANG 推导（zh_CN.UTF-8@variant → zh_CN）；C/POSIX 等没有语言信息时返回 undefined。 */
function languageFromLang(lang: string | undefined): string | undefined {
    return lang?.match(/^([a-zA-Z]{2,3}(?:_[a-zA-Z0-9]+)?)(?:[.@]|$)/)?.[1];
}

type Identity = { uid?: number; gid?: number; name?: string; home?: string };

function lookupUser(name: string): Identity {
    try {
        const uid = Number(child_process.execFileSync("id", ["-u", name], { encoding: "utf8" }).trim());
        const gid = Number(child_process.execFileSync("id", ["-g", name], { encoding: "utf8" }).trim());
        return { uid: Number.isFinite(uid) ? uid : undefined, gid: Number.isFinite(gid) ? gid : undefined, name };
    } catch {
        return {};
    }
}

/**
 * 启动应用时用的用户身份。
 *
 * 必须以进程自身身份为准，不能只看 USER：应用内再启动桌面时（例如在 myde
 * 原生模式的终端里跑窗口模式桌面），这个桌面的环境来自 runApp，可能没有
 * USER。此时按 USER 退化成 root，会给非 root 进程设置 uid=0，spawn 直接
 * EPERM。以 root 运行但环境指定了其他用户时，仍然降权到该用户。
 */
function resolveIdentity(env: Record<string, string>): Identity {
    let self: Identity = {};
    try {
        const info = os.userInfo();
        self = { uid: info.uid, gid: info.gid, name: info.username, home: info.homedir };
    } catch {
        // 某些容器里没有 passwd 记录；继续用环境变量兜底
    }
    if (self.uid === 0 && env.USER && env.USER !== "root") {
        const target = lookupUser(env.USER);
        if (target.uid !== undefined) return { ...target, home: self.home };
    }
    if (self.uid === undefined && env.USER) {
        return { ...lookupUser(env.USER), home: env.HOME };
    }
    return self;
}

async function waitForXSocket(display: number, child: AppProcess, timeout: number) {
    const socketPath = `/tmp/.X11-unix/X${display}`;
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        if (fs.existsSync(socketPath)) return true;
        if (child.exitCode !== null) return false;
        await sleep(50);
    }
    return fs.existsSync(socketPath);
}

export function server(op: { dev?: boolean; render: renderTools }) {
    const env = getEnv();
    const server = createServer({
        render: op.render,
        socketDir: env.XDG_RUNTIME_DIR || "/tmp",
        displayName: env.MYDE_WAYLAND_DISPLAY,
    });
    // 录屏窗口源从当前桌面的 Wayland server 取窗口合成帧。
    globalThis.myde?.MSysApi?.screencast?.setWindowPreview((handle) =>
        server.windows.preview(handle, { contentOnly: true }),
    );
    const identity = resolveIdentity(env);
    const user = identity.name || env.USER || "root";
    const uid = identity.uid;
    const gid = identity.gid;

    let xwaylandDisplay: number | undefined;
    let xwaylandChild: AppProcess | undefined;
    let xwaylandTask: Promise<number | undefined> | undefined;
    let xwaylandWarned = false;

    const deEnv = {
        HOME: env.HOME || identity.home || "",
        USER: user,
        LOGNAME: user,
        LANG: env.LANG,
        LANGUAGE: env.LANGUAGE,
        PATH: env.PATH,
        DBUS_SESSION_BUS_ADDRESS: env.MYDE_INTERNAL_BUS_ADDRESS || env.DBUS_SESSION_BUS_ADDRESS,
        // 应用（以及嵌套启动的桌面）靠它找登录会话，logind 在 app-*.scope 里
        // 无法按 PID 反查会话
        XDG_SESSION_ID: env.XDG_SESSION_ID,
        XDG_CURRENT_DESKTOP: env.XDG_CURRENT_DESKTOP || "MyDE",
        ...(op?.dev ? { WAYLAND_DEBUG: "1" } : {}),
    };

    const spawnAppParts = (
        execPath: string,
        args: string[],
        xServerNum?: number,
        deEnvOverride: typeof deEnv = deEnv,
        extraEnv?: Record<string, string>,
        local = false,
    ) => {
        return runApp(execPath, {
            args,
            deEnv: deEnvOverride,
            server: { socketDir: server.socketDir, socketName: server.socketName },
            xServerNum,
            env: extraEnv,
            user: { uid, gid },
            local,
        });
    };

    const spawnApp = (exec: string, op?: number | RunAppOptions) => {
        const options: RunAppOptions = typeof op === "number" ? { xServerNum: op } : (op ?? {});
        const execParts = exec.trim().split(" ");
        return spawnAppParts(execParts[0], execParts.slice(1), options.xServerNum, deEnv, options.env);
    };

    const startXwayland = () => {
        if (xwaylandDisplay !== undefined) return Promise.resolve(xwaylandDisplay);
        if (xwaylandTask) return xwaylandTask;

        xwaylandTask = (async () => {
            try {
                const satelliteName = env.MYDE_XWAYLAND_SATELLITE || "xwayland-satellite";
                const satellite = findExecutable(satelliteName, env.PATH);
                if (!satellite) {
                    if (!xwaylandWarned) {
                        xwaylandWarned = true;
                        console.warn(`[xwayland] 未找到 ${satelliteName}；X11 应用将不可用`);
                    }
                    return undefined;
                }
                if (!findExecutable("Xwayland", env.PATH)) {
                    console.warn("[xwayland] PATH 中未找到 Xwayland，仍尝试启动 xwayland-satellite");
                }

                // 连续失败通常不是 display 被占用，而是 satellite/Xwayland 本身起不来，试几个就停。
                for (let attempt = 0; attempt < 3; attempt++) {
                    let display = -1;
                    for (let i = 0; i < 100; i++) {
                        if (!fs.existsSync(`/tmp/.X11-unix/X${i}`) && !fs.existsSync(`/tmp/.X${i}-lock`)) {
                            display = i;
                            break;
                        }
                    }
                    if (display === -1) break;

                    const child = spawnAppParts(
                        satellite,
                        [`:${display}`],
                        undefined,
                        { ...deEnv, WAYLAND_DEBUG: "" },
                        undefined,
                        true,
                    );
                    xwaylandChild = child;
                    child.stdout?.on("data", (data) => console.log("[xwayland-satellite]", data.toString().trim()));
                    child.stderr?.on("data", (data) => console.warn("[xwayland-satellite]", data.toString().trim()));
                    child.once("exit", (code) => {
                        if (xwaylandChild === child) {
                            xwaylandChild = undefined;
                            xwaylandDisplay = undefined;
                            xwaylandTask = undefined;
                        }
                        if (code !== null && code !== 0) console.warn(`[xwayland] xwayland-satellite 退出: ${code}`);
                    });

                    const ok = await waitForXSocket(display, child, 5000);
                    if (ok && child.exitCode === null) {
                        xwaylandDisplay = display;
                        console.log(`[xwayland] 已启动，DISPLAY=:${display}`);
                        return display;
                    }
                    child.kill();
                    if (xwaylandChild === child) xwaylandChild = undefined;
                }
                console.warn("[xwayland] 启动失败，X11 应用将不可用");
                return undefined;
            } catch (e) {
                console.warn("[xwayland] 启动异常:", e);
                return undefined;
            } finally {
                if (xwaylandDisplay === undefined) xwaylandTask = undefined;
            }
        })();
        return xwaylandTask;
    };

    const stopXwayland = () => {
        xwaylandChild?.kill();
        xwaylandChild = undefined;
        xwaylandDisplay = undefined;
        xwaylandTask = undefined;
    };

    return {
        /** 启动应用（命令按空格拆分，兼容旧调用）；第二个参数可以是 display 编号，也可以是 { xServerNum, env } */
        runApp: (exec: string, op?: number | RunAppOptions) => {
            const options: RunAppOptions = typeof op === "number" ? { xServerNum: op } : (op ?? {});
            return spawnApp(exec, {
                ...options,
                xServerNum: hasDisplayNumber(options.xServerNum) ? options.xServerNum : xwaylandDisplay,
            });
        },
        /** 以参数数组启动应用，不经过 shell，也不拆分程序名/参数 */
        runAppArgs: (program: string, args: readonly string[] = [], op?: RunAppOptions) => {
            const options = op ?? {};
            return spawnAppParts(
                program,
                [...args],
                hasDisplayNumber(options.xServerNum) ? options.xServerNum : xwaylandDisplay,
                deEnv,
                options.env,
            );
        },
        startXwayland,
        stopXwayland,
        server,
    };
}

/** runApp 的额外参数 */
export type RunAppOptions = {
    /** 直接指定 X display 编号；不传则用正在运行的 xwayland */
    xServerNum?: number;
    /** 应用自带的环境变量（如 .desktop 里声明的），会覆盖桌面的默认值 */
    env?: Record<string, string>;
};

/** 桌面继承给应用的身份/语言等环境变量 */
export type RunAppDeEnv = {
    HOME: string;
    USER?: string;
    LOGNAME?: string;
    LANG?: string;
    LANGUAGE?: string;
    WAYLAND_DEBUG?: string;
    PATH?: string;
    DBUS_SESSION_BUS_ADDRESS?: string;
    XDG_SESSION_ID?: string;
    XDG_CURRENT_DESKTOP?: string;
};

/** 桌面自己的 Wayland server 地址 */
export type RunAppServer = {
    socketDir: string;
    socketName: string;
};

/** 把应用环境变量拼好；本地 spawn 和 helper 代启动共用 */
function appEnv(op: {
    deEnv: RunAppDeEnv;
    server: RunAppServer;
    xServerNum?: number;
    env?: Record<string, string>;
}): Record<string, string> {
    const lang = op.deEnv.LANG || "en_US.UTF-8";
    const language = op.deEnv.LANGUAGE || languageFromLang(lang);
    return {
        HOME: op.deEnv.HOME,
        PATH: op.deEnv.PATH || "/usr/local/bin:/usr/bin:/bin",
        ...(op.deEnv.USER ? { USER: op.deEnv.USER } : {}),
        ...(op.deEnv.LOGNAME ? { LOGNAME: op.deEnv.LOGNAME } : {}),
        LANG: lang,
        ...(language ? { LANGUAGE: language } : {}),
        XDG_SESSION_TYPE: "wayland",
        ...(op.deEnv.XDG_SESSION_ID ? { XDG_SESSION_ID: op.deEnv.XDG_SESSION_ID } : {}),
        XDG_RUNTIME_DIR: op.server.socketDir,
        XDG_CURRENT_DESKTOP: op.deEnv.XDG_CURRENT_DESKTOP || "MyDE",
        XDG_SESSION_DESKTOP: "MyDE",
        DBUS_SESSION_BUS_ADDRESS: op.deEnv.DBUS_SESSION_BUS_ADDRESS || `unix:path=${op.server.socketDir}/bus`,
        WAYLAND_DISPLAY: op.server.socketName,
        WAYLAND_DEBUG: op.deEnv.WAYLAND_DEBUG || "",
        ...(hasDisplayNumber(op.xServerNum) ? { DISPLAY: `:${op.xServerNum}` } : {}),
        // 应用自带的环境变量（.desktop 里声明的）放最后，可以覆盖上面的默认值
        ...op.env,
    };
}

export function runApp(
    execPath: string,
    op: {
        args: string[];
        deEnv: RunAppDeEnv;
        server: RunAppServer;
        xServerNum?: number;
        /** 应用自带的环境变量，最后合并，优先级最高 */
        env?: Record<string, string>;
        user?: { uid?: number; gid?: number };
        /** 不经过 session helper，直接本地 spawn（内部辅助进程用） */
        local?: boolean;
    },
): AppProcess {
    const env = appEnv(op);

    // 桌面模式下经 session helper 启动：应用进入登录会话的 cgroup，polkit 的会话级
    // agent 才能接住它（以及终端里再派生的 systemctl 之类）的认证。helper 不可用
    // （窗口模式、测试、被关闭）时回退到本地 spawn。
    const sessionApi = globalThis.myde?.MSysApi?.session;
    if (!op.local && sessionApi?.available) {
        return sessionApi.spawnApp({
            exec: execPath,
            args: op.args,
            env,
            cwd: op.deEnv.HOME,
            uid: op.user?.uid,
            gid: op.user?.gid,
        });
    }

    const startedAt = Date.now();
    const subprocess = child_process.spawn(execPath, op.args, {
        stdio: ["ignore", "pipe", "pipe"],
        env,
        cwd: op.deEnv.HOME,
        uid: op.user?.uid,
        gid: op.user?.gid,
    });

    const app = new AppProcess(subprocess.pid, (signal) => subprocess.kill(signal));
    app.stdout = subprocess.stdout ?? undefined;
    app.stderr = subprocess.stderr ?? undefined;

    // 会话级 polkit agent 由主进程最早启动的 session helper 注册；这里再给应用补一个
    // 进程级 agent，helper 不可用或应用不在会话里时仍能弹认证
    const appPid = subprocess.pid;
    if (appPid) void globalThis.myde?.MSysApi?.polkit?.watchProcess(appPid);

    // stdout/stderr 是 pipe 就必须读：否则写满 64 KiB 后应用会阻塞在 write()，
    // 表现为窗口画面卡死而桌面仍然流畅；同时把输出留到文件里供事后排查。
    pruneAppLogs();
    const appLog = new RotatingLogFile(getAppLogPath(execPath, subprocess.pid ?? 0), 10 * 1024 * 1024, 2);
    appLog.write(`${formatLogTime()} [myde] started: ${execPath}${op.args.length ? ` ${op.args.join(" ")}` : ""}\n`);

    const outLog = new AppOutputLog(appLog, "out");
    const errLog = new AppOutputLog(appLog, "err");
    subprocess.stdout?.on("data", (data: Buffer) => outLog.push(data));
    subprocess.stderr?.on("data", (data: Buffer) => errLog.push(data));

    let finished = false;
    const finish = (summary: string) => {
        if (finished) return;
        finished = true;
        outLog.flush();
        errLog.flush();
        appLog.write(`${formatLogTime()} [myde] ${summary}\n`);
        appLog.close();
    };
    let exited = false;
    subprocess.on("exit", (code, signal) => {
        exited = true;
        if (appPid) void globalThis.myde?.MSysApi?.polkit?.unwatchProcess(appPid);
        app.exitCode = code;
        app.emit("exit", code, signal);
    });
    subprocess.on("close", (code, signal) => {
        finish(`exited: code=${code} signal=${signal} duration=${Date.now() - startedAt}ms`);
        // 启动失败时没有 exit 事件，用 close 兜底
        if (!exited) {
            if (appPid) void globalThis.myde?.MSysApi?.polkit?.unwatchProcess(appPid);
            app.exitCode = code;
            app.emit("exit", code, signal);
        }
    });
    subprocess.on("error", (e) => {
        finish(`spawn error: ${String((e as Error)?.stack ?? e)}`);
        app.emit("error", e instanceof Error ? e : new Error(String(e)));
    });

    console.log(`Running application: ${execPath} (pid ${subprocess.pid}, logs: ${appLog.filePath})`);

    return app;
}
