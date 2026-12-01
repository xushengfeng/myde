import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { dbusIO, dbusMessage, MessageType } from "myde-dbus";
import { describe, expect, it } from "vitest";
import { type DesktopRunner, testRunnerDesktop } from "../../../src/test_runner/desktop_runner";

const mus = require("myde-unix-socket") as typeof import("myde-unix-socket");

const PORTAL_BUS_NAME = "org.freedesktop.portal.Desktop";
const PORTAL_PATH = "/org/freedesktop/portal/desktop";

type WireVar = { signature: string; value: unknown[] };
type WireDict = [string, WireVar][];
type SignalReply = { response: number; results: WireDict };

function variant(signature: string, value: unknown[]): WireVar {
    return { signature, value };
}

/** 用真实 xdg-desktop-portal 前端走一遍应用（OBS）的 SelectSources/Start 流程。 */
class PortalClient {
    private readonly io: dbusIO;
    private readonly replies = new Map<string, SignalReply>();

    private constructor(io: dbusIO) {
        this.io = io;
        io.addMessageHandler((msg) => {
            if (msg.getType() !== MessageType.Signal) return;
            if (msg.getInterface() !== "org.freedesktop.portal.Request") return;
            if (msg.getMember() !== "Response") return;
            const path = msg.getPath();
            if (!path) return;
            const body = msg.getBody();
            this.replies.set(path, {
                response: body[0] as number,
                results: body[1] as WireDict,
            });
        });
    }

    static async connect(busAddress: string): Promise<PortalClient> {
        const socket = new mus.USocket();
        await new Promise<void>((resolve, reject) => {
            socket.connect(busAddress.replace(/^unix:path=/, ""), () => resolve());
            socket.on("error", reject);
        });
        const io = new dbusIO({ socket });
        await io.connect();
        const client = new PortalClient(io);
        await client.addMatch("type='signal',interface='org.freedesktop.portal.Request',member='Response'");
        return client;
    }

    private async callBus(member: string, signature: string, args: unknown[]): Promise<dbusMessage> {
        const msg = new dbusMessage();
        msg.setType(MessageType.MethodCall);
        msg.setDestination("org.freedesktop.DBus");
        msg.setPath("/org/freedesktop/DBus");
        msg.setInterface("org.freedesktop.DBus");
        msg.setMember(member);
        msg.setSignature(signature);
        msg.setBody(args);
        return this.io.call(msg);
    }

    private async addMatch(rule: string): Promise<void> {
        await this.callBus("AddMatch", "s", [rule]);
    }

    /** 前端由桌面通知主进程后启动，可能比页面就绪稍晚。 */
    async waitForPortal(timeout = 15000): Promise<void> {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            const reply = await this.callBus("NameHasOwner", "s", [PORTAL_BUS_NAME]);
            if (reply.getBody()[0] === true) return;
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error("xdg-desktop-portal 前端没有在私有总线上出现");
    }

    private async call(iface: string, member: string, signature: string, args: unknown[]): Promise<dbusMessage> {
        const msg = new dbusMessage();
        msg.setType(MessageType.MethodCall);
        msg.setDestination(PORTAL_BUS_NAME);
        msg.setPath(PORTAL_PATH);
        msg.setInterface(iface);
        msg.setMember(member);
        msg.setSignature(signature);
        msg.setBody(args);
        return this.io.call(msg);
    }

    private async waitReply(handle: string, timeout = 30000): Promise<SignalReply> {
        const deadline = Date.now() + timeout;
        while (Date.now() < deadline) {
            const reply = this.replies.get(handle);
            if (reply) {
                this.replies.delete(handle);
                return reply;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`portal 请求没有回复: ${handle}`);
    }

    async createSession(token: string): Promise<string> {
        const reply = await this.call("org.freedesktop.portal.ScreenCast", "CreateSession", "a{sv}", [
            [
                ["handle_token", variant("s", [`${token}_request`])],
                ["session_handle_token", variant("s", [`${token}_session`])],
            ],
        ]);
        const handle = reply.getBody()[0] as string;
        const result = await this.waitReply(handle);
        expect(result.response, JSON.stringify(result.results)).toBe(0);
        const entry = result.results.find(([key]) => key === "session_handle");
        expect(entry, JSON.stringify(result.results)).toBeDefined();
        return String(entry?.[1].value[0]);
    }

    async createRemoteSession(token: string): Promise<string> {
        const reply = await this.call("org.freedesktop.portal.RemoteDesktop", "CreateSession", "a{sv}", [
            [
                ["handle_token", variant("s", [`${token}_request`])],
                ["session_handle_token", variant("s", [`${token}_session`])],
            ],
        ]);
        const handle = reply.getBody()[0] as string;
        const result = await this.waitReply(handle);
        expect(result.response, JSON.stringify(result.results)).toBe(0);
        const entry = result.results.find(([key]) => key === "session_handle");
        expect(entry, JSON.stringify(result.results)).toBeDefined();
        return String(entry?.[1].value[0]);
    }

    async selectDevices(sessionHandle: string, token: string, types = 7): Promise<void> {
        const reply = await this.call("org.freedesktop.portal.RemoteDesktop", "SelectDevices", "oa{sv}", [
            sessionHandle,
            [
                ["types", variant("u", [types])],
                ["handle_token", variant("s", [`${token}_devices`])],
            ],
        ]);
        const result = await this.waitReply(reply.getBody()[0] as string);
        expect(result.response, JSON.stringify(result.results)).toBe(0);
    }

    async startRemote(sessionHandle: string, token: string): Promise<SignalReply> {
        const reply = await this.call("org.freedesktop.portal.RemoteDesktop", "Start", "osa{sv}", [
            sessionHandle,
            "",
            [["handle_token", variant("s", [`${token}_remote_start`])]],
        ]);
        return this.waitReply(reply.getBody()[0] as string, 40000);
    }

    private async notify(member: string, signature: string, args: unknown[]): Promise<void> {
        await this.call("org.freedesktop.portal.RemoteDesktop", member, signature, args);
    }

    async notifyPointerMotionAbsolute(sessionHandle: string, stream: number, x: number, y: number): Promise<void> {
        await this.notify("NotifyPointerMotionAbsolute", "oa{sv}udd", [sessionHandle, [], stream, x, y]);
    }

    async notifyPointerButton(sessionHandle: string, button: number, state: number): Promise<void> {
        await this.notify("NotifyPointerButton", "oa{sv}iu", [sessionHandle, [], button, state]);
    }

    async notifyKeyboardKeycode(sessionHandle: string, keycode: number, state: number): Promise<void> {
        await this.notify("NotifyKeyboardKeycode", "oa{sv}iu", [sessionHandle, [], keycode, state]);
    }

    async notifyKeyboardKeysym(sessionHandle: string, keysym: number, state: number): Promise<void> {
        await this.notify("NotifyKeyboardKeysym", "oa{sv}iu", [sessionHandle, [], keysym, state]);
    }

    async selectSources(
        sessionHandle: string,
        token: string,
        cursorMode: number,
        types = 3,
        multiple = false,
    ): Promise<void> {
        const reply = await this.call("org.freedesktop.portal.ScreenCast", "SelectSources", "oa{sv}", [
            sessionHandle,
            [
                ["types", variant("u", [types])],
                ["multiple", variant("b", [multiple])],
                ["cursor_mode", variant("u", [cursorMode])],
                ["handle_token", variant("s", [`${token}_select`])],
            ],
        ]);
        const handle = reply.getBody()[0] as string;
        const result = await this.waitReply(handle);
        expect(result.response, JSON.stringify(result.results)).toBe(0);
    }

    async start(sessionHandle: string, token: string): Promise<SignalReply> {
        return this.waitReply(await this.startRequest(sessionHandle, token), 40000);
    }

    async startRequest(sessionHandle: string, token: string): Promise<string> {
        const reply = await this.call("org.freedesktop.portal.ScreenCast", "Start", "osa{sv}", [
            sessionHandle,
            "",
            [["handle_token", variant("s", [`${token}_start`])]],
        ]);
        return reply.getBody()[0] as string;
    }

    waitStart(handle: string, timeout = 40000): Promise<SignalReply> {
        return this.waitReply(handle, timeout);
    }

    async closeSession(sessionHandle: string): Promise<void> {
        const msg = new dbusMessage();
        msg.setType(MessageType.MethodCall);
        msg.setDestination(PORTAL_BUS_NAME);
        msg.setPath(sessionHandle);
        msg.setInterface("org.freedesktop.portal.Session");
        msg.setMember("Close");
        await this.io.call(msg);
    }
}

/** 官方桌面默认直接整屏；需要选择器的用例显式打开设置。 */
async function enableScreencastPicker(desktop: DesktopRunner): Promise<void> {
    await desktop.evaluate(`(() => {
        myde.MSetting.init({ version: "0.0.1", nameSpace: "desktop", defaultNsSetting: {} })
            .nset("screencastPicker", true);
        return true;
    })()`);
}

/** 记录录制源，不依赖宿主 PipeWire。 */
async function installFakeCapture(desktop: DesktopRunner): Promise<void> {
    await desktop.evaluate(`(() => {
        globalThis.__screencastCalls = [];
        myde.MSysApi.screencast = {
            setWindowPreview() {},
            async start(sources, options) {
                globalThis.__screencastCalls.push({ sources, options });
                return {
                    id: "test-screencast",
                    streams: sources.map((source, index) => ({
                        id: index + 1,
                        nodeId: 42 + index,
                        serial: 7 + index,
                        sourceType: source.type === "window" ? 2 : 1,
                        position: { x: 0, y: 0 },
                        size: { width: 1280, height: 720 },
                        pixelSize: { width: 1920, height: 1080 },
                    })),
                    async stop() {},
                };
            },
        };
        return true;
    })()`);
}

function onPath(name: string): boolean {
    return (process.env.PATH ?? "").split(":").some((dir) => dir && fs.existsSync(path.join(dir, name)));
}

const hasPortal = [
    process.env.MYDE_XDG_DESKTOP_PORTAL,
    "/usr/lib/xdg-desktop-portal",
    "/usr/libexec/xdg-desktop-portal",
    "/usr/bin/xdg-desktop-portal",
].some((p) => p && (path.isAbsolute(p) ? fs.existsSync(p) : onPath(p)));

// 需要真实的 xdg-desktop-portal 前端和私有 dbus；抓帧用假实现，不依赖 PipeWire。
describe.skipIf(!hasPortal || !onPath("dbus-daemon"))("official desktop screencast portal", () => {
    it("shows the picker for a real portal ScreenCast request", { timeout: 180000 }, async () => {
        await testRunnerDesktop(
            async (desktop: DesktopRunner) => {
                const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                expect(busAddress).toMatch(/^unix:path=/);

                await installFakeCapture(desktop);
                await enableScreencastPicker(desktop);

                const portal = await PortalClient.connect(busAddress);
                await portal.waitForPortal();
                const session = await portal.createSession("myde_test");
                // OBS 默认请求 hidden（1）；前端会先按后端属性校验这个值。
                await portal.selectSources(session, "myde_test", 1);

                const startPromise = portal.start(session, "myde_test");
                await desktop.waitFor("!!document.querySelector('[data-screencast-picker]')", 20000);
                // 还没选源，抓帧不应开始。
                expect(await desktop.evaluate<unknown[]>("globalThis.__screencastCalls ?? []")).toHaveLength(0);

                // 打开弹窗的那一下可能在弹窗出现前就按下了：它抬起后合成的 click
                // 会落在弹窗上，但不能被当成选择/取消。
                await desktop.evaluate("document.querySelector('[data-screencast-picker]')?.click(); true");
                expect(await desktop.evaluate<boolean>("!!document.querySelector('[data-screencast-picker]')")).toBe(
                    true,
                );

                await desktop.evaluate(`(() => {
                    const el = document.querySelector('[data-screencast-source="monitor"]');
                    el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                    el?.click();
                    return true;
                })()`);

                const start = await startPromise;
                expect(start.response, JSON.stringify(start.results)).toBe(0);
                const streams = start.results.find(([key]) => key === "streams")?.[1].value[0] as
                    | [number, WireDict][]
                    | undefined;
                expect(streams?.[0]?.[0]).toBe(42);

                const calls = await desktop.evaluate<{ sources: { type: string }[] }[]>(
                    "globalThis.__screencastCalls ?? []",
                );
                expect(calls).toHaveLength(1);
                expect(calls[0]?.sources[0]?.type).toBe("monitor");
            },
            {
                desktop: "desktop/official",
                env: { MYDE_INTERNAL_PORTAL: "1" },
                timeout: 60000,
                // 桌面脚本是异步加载的：等 portal 后端和选择器监听都就绪再调前端。
                ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('screencast.request')",
            },
        );
    });

    it("closes the old picker when the app closes its session", { timeout: 180000 }, async () => {
        await testRunnerDesktop(
            async (desktop: DesktopRunner) => {
                const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                await installFakeCapture(desktop);
                await enableScreencastPicker(desktop);
                const portal = await PortalClient.connect(busAddress);
                await portal.waitForPortal();
                const pickerCount = () =>
                    desktop.evaluate<number>("document.querySelectorAll('[data-screencast-picker]').length");

                // Chrome 打开窗口选择器时会先建一个会话；切换 tab 时直接关掉它。
                const sessionA = await portal.createSession("picker_a");
                await portal.selectSources(sessionA, "picker_a", 1);
                const startA = await portal.startRequest(sessionA, "picker_a");
                await desktop.waitFor("document.querySelectorAll('[data-screencast-picker]').length === 1", 20000);

                await portal.closeSession(sessionA);
                await desktop.waitFor("document.querySelectorAll('[data-screencast-picker]').length === 0", 10000);
                const replyA = await portal.waitStart(startA, 10000);
                expect(replyA.response, JSON.stringify(replyA.results)).toBe(1);

                // 新会话只应留下一个选择器，不能和旧会话叠在一起。
                const sessionB = await portal.createSession("picker_b");
                await portal.selectSources(sessionB, "picker_b", 1);
                const startB = await portal.startRequest(sessionB, "picker_b");
                await desktop.waitFor("document.querySelectorAll('[data-screencast-picker]').length === 1", 20000);
                expect(await pickerCount()).toBe(1);

                await desktop.evaluate(`(() => {
                    const el = document.querySelector('[data-screencast-source="monitor"]');
                    el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                    el?.click();
                    return true;
                })()`);
                const replyB = await portal.waitStart(startB);
                expect(replyB.response, JSON.stringify(replyB.results)).toBe(0);
            },
            {
                desktop: "desktop/official",
                env: { MYDE_INTERNAL_PORTAL: "1" },
                timeout: 60000,
                ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('screencast.request')",
            },
        );
    });

    const windowOpenBin = path.resolve("test/simple_app/target/debug/window_open");

    it.skipIf(!fs.existsSync(windowOpenBin))(
        "multiple=true without the picker records the whole screen and every window",
        { timeout: 180000 },
        async () => {
            await testRunnerDesktop(
                async (desktop: DesktopRunner) => {
                    const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                    await installFakeCapture(desktop);
                    const waylandDisplay = await desktop.evaluate<string>("process.env.MYDE_WAYLAND_DISPLAY || ''");
                    const app = spawn(windowOpenBin, [], {
                        env: {
                            ...process.env,
                            WAYLAND_DISPLAY: waylandDisplay,
                            APP_ID: "test.screencast.window",
                            LIFETIME_MS: "60000",
                        },
                        stdio: "ignore",
                    });
                    try {
                        await desktop.waitFor("document.querySelector('[data-window-id]') !== null", 20000);

                        const portal = await PortalClient.connect(busAddress);
                        await portal.waitForPortal();
                        const session = await portal.createSession("all_sources");
                        await portal.selectSources(session, "all_sources", 1, 3, true);
                        const start = await portal.start(session, "all_sources");
                        expect(start.response, JSON.stringify(start.results)).toBe(0);
                        const streams = start.results.find(([key]) => key === "streams")?.[1].value[0] as
                            | [number, WireDict][]
                            | undefined;
                        expect(streams).toHaveLength(2);
                        expect(
                            await desktop.evaluate<boolean>("!!document.querySelector('[data-screencast-picker]')"),
                        ).toBe(false);

                        const calls = await desktop.evaluate<{ sources: { type: string }[] }[]>(
                            "globalThis.__screencastCalls ?? []",
                        );
                        expect(calls).toHaveLength(1);
                        expect(calls[0]?.sources.map((source) => source.type)).toEqual(["monitor", "window"]);
                    } finally {
                        app.kill("SIGKILL");
                    }
                },
                {
                    desktop: "desktop/official",
                    env: { MYDE_INTERNAL_PORTAL: "1" },
                    timeout: 60000,
                    ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('screencast.request')",
                },
            );
        },
    );

    it.skipIf(!fs.existsSync(windowOpenBin))(
        "remote desktop controls only the selected window",
        { timeout: 180000 },
        async () => {
            await testRunnerDesktop(
                async (desktop: DesktopRunner) => {
                    const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                    await installFakeCapture(desktop);

                    const waylandDisplay = await desktop.evaluate<string>("process.env.MYDE_WAYLAND_DISPLAY || ''");
                    const app = spawn(windowOpenBin, [], {
                        env: {
                            ...process.env,
                            WAYLAND_DISPLAY: waylandDisplay,
                            APP_ID: "test.remote.window",
                            LIFETIME_MS: "60000",
                        },
                        stdio: "ignore",
                    });
                    try {
                        await desktop.waitFor("document.querySelector('[data-window-id]') !== null", 20000);
                        const handle = await desktop.evaluate<string>("__mydeTest.state().windows[0]?.handle ?? ''");
                        expect(handle).not.toBe("");

                        const portal = await PortalClient.connect(busAddress);
                        await portal.waitForPortal();
                        const session = await portal.createRemoteSession("remote");
                        await portal.selectDevices(session, "remote", 3);
                        await portal.selectSources(session, "remote", 1, 3);

                        const startPromise = portal.startRemote(session, "remote");
                        await desktop.waitFor("!!document.querySelector('[data-remote-control-picker]')", 20000);
                        // 选择要控制的窗口，再点“允许控制”。选择器本身是这次会话的授权。
                        await desktop.evaluate(`(() => {
                            const el = document.querySelector(
                                '[data-remote-control-picker] [data-screencast-source="window"]',
                            );
                            el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                            el?.click();
                            return true;
                        })()`);
                        await desktop.evaluate(`(() => {
                            const el = document.querySelector('[data-remote-control-accept]');
                            el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                            el?.click();
                            return true;
                        })()`);

                        const start = await startPromise;
                        expect(start.response, JSON.stringify(start.results)).toBe(0);
                        const streams = start.results.find(([key]) => key === "streams")?.[1].value[0] as
                            | [number, WireDict][]
                            | undefined;
                        expect(streams).toHaveLength(1);
                        expect(start.results.find(([key]) => key === "devices")?.[1].value[0]).toBe(3);

                        const calls = await desktop.evaluate<{ sources: { type: string; id?: string }[] }[]>(
                            "globalThis.__screencastCalls ?? []",
                        );
                        expect(calls).toHaveLength(1);
                        expect(calls[0]?.sources[0]?.type).toBe("window");
                        expect(calls[0]?.sources[0]?.id).toBe(handle);

                        await desktop.evaluate("__mydeTest.clearNotifyCalls(); true");
                        await portal.notifyPointerMotionAbsolute(session, 0, 100, 120);
                        await desktop.waitFor(
                            "__mydeTest.notifyCalls().some((c) => c.key === 'input.pointer' && c.args[1]?.type === 'move')",
                            10000,
                        );
                        await portal.notifyPointerButton(session, 0x110, 1);
                        await portal.notifyPointerButton(session, 0x110, 0);
                        await desktop.waitFor(
                            "__mydeTest.notifyCalls().filter((c) => c.key === 'input.pointer' && c.args[1]?.type === 'down').length === 1",
                            10000,
                        );

                        await portal.notifyKeyboardKeycode(session, 30, 1);
                        await desktop.waitFor("__mydeTest.notifyCalls().some((c) => c.key === 'input.key')", 10000);

                        const notifyCalls =
                            await desktop.evaluate<{ key: string; args: unknown[] }[]>("__mydeTest.notifyCalls()");
                        const pointerDown = notifyCalls.find(
                            (call) =>
                                call.key === "input.pointer" && (call.args[1] as { type?: string })?.type === "down",
                        );
                        expect(pointerDown?.args[0]).toBe(handle);
                        expect((pointerDown?.args[1] as { button?: number })?.button).toBe(0);
                        // window_open 不 bind 任何 seat；没有 seat1 时回退 seat0。
                        expect(pointerDown?.args[2]).toBe("seat0");
                        const keyPress = notifyCalls.find(
                            (call) => call.key === "input.key" && call.args[2] === "pressed",
                        );
                        expect(keyPress?.args[0]).toBe(handle);
                        expect(keyPress?.args[1]).toBe(30);
                        expect(keyPress?.args[3]).toBe("seat0");

                        // RustDesk 的 portal 输入模式对 ASCII 用 keysym；大写 A 应自动补 Shift。
                        await portal.notifyKeyboardKeycode(session, 30, 0);
                        await desktop.evaluate("__mydeTest.clearNotifyCalls(); true");
                        await portal.notifyKeyboardKeysym(session, 0x41, 1);
                        await portal.notifyKeyboardKeysym(session, 0x41, 0);
                        await desktop.waitFor(
                            "__mydeTest.notifyCalls().filter((c) => c.key === 'input.key').length >= 4",
                            10000,
                        );
                        const keysymCalls =
                            await desktop.evaluate<{ key: string; args: unknown[] }[]>("__mydeTest.notifyCalls()");
                        const shiftPress = keysymCalls.find(
                            (call) => call.key === "input.key" && call.args[1] === 42 && call.args[2] === "pressed",
                        );
                        const letterPress = keysymCalls.find(
                            (call) => call.key === "input.key" && call.args[1] === 30 && call.args[2] === "pressed",
                        );
                        const shiftRelease = keysymCalls.find(
                            (call) => call.key === "input.key" && call.args[1] === 42 && call.args[2] === "released",
                        );
                        expect(shiftPress?.args[0]).toBe(handle);
                        expect(letterPress?.args[0]).toBe(handle);
                        expect(shiftRelease?.args[0]).toBe(handle);

                        // 会话关闭后路由停止；close 本身会补发仍按着的键。
                        await portal.closeSession(session);
                        await new Promise((resolve) => setTimeout(resolve, 300));
                        await desktop.evaluate("__mydeTest.clearNotifyCalls(); true");
                        await new Promise((resolve) => setTimeout(resolve, 300));
                        expect(await desktop.evaluate<number>("__mydeTest.notifyCalls().length")).toBe(0);
                    } finally {
                        app.kill("SIGKILL");
                    }
                },
                {
                    desktop: "desktop/official",
                    env: { MYDE_INTERNAL_PORTAL: "1" },
                    timeout: 60000,
                    ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('remoteDesktop.request')",
                },
            );
        },
    );

    it.skipIf(!fs.existsSync(windowOpenBin))(
        "remote desktop controls the whole screen through the window under the pointer",
        { timeout: 180000 },
        async () => {
            await testRunnerDesktop(
                async (desktop: DesktopRunner) => {
                    const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                    await installFakeCapture(desktop);

                    const waylandDisplay = await desktop.evaluate<string>("process.env.MYDE_WAYLAND_DISPLAY || ''");
                    const app = spawn(windowOpenBin, [], {
                        env: {
                            ...process.env,
                            WAYLAND_DISPLAY: waylandDisplay,
                            APP_ID: "test.remote.screen",
                            LIFETIME_MS: "60000",
                        },
                        stdio: "ignore",
                    });
                    try {
                        await desktop.waitFor(
                            "(() => { const el = document.querySelector('[data-window-id]'); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()",
                            20000,
                        );
                        const handle = await desktop.evaluate<string>("__mydeTest.state().windows[0]?.handle ?? ''");
                        const point = await desktop.evaluate<{ x: number; y: number; width: number; height: number }>(
                            `(() => {
                                const el = document.querySelector('[data-window-id]');
                                const r = el.getBoundingClientRect();
                                return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
                            })()`,
                        );

                        const portal = await PortalClient.connect(busAddress);
                        await portal.waitForPortal();
                        const session = await portal.createRemoteSession("remote_screen");
                        await portal.selectDevices(session, "remote_screen", 3);
                        // RustDesk 只请求 monitor，选择器仍然给整屏和窗口两种源。
                        await portal.selectSources(session, "remote_screen", 1, 1);

                        const startPromise = portal.startRemote(session, "remote_screen");
                        await desktop.waitFor("!!document.querySelector('[data-remote-control-picker]')", 20000);
                        await desktop.evaluate(`(() => {
                            const el = document.querySelector(
                                '[data-remote-control-picker] [data-screencast-source="monitor"]',
                            );
                            el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                            el?.click();
                            return true;
                        })()`);
                        await desktop.evaluate(`(() => {
                            const el = document.querySelector('[data-remote-control-accept]');
                            el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                            el?.click();
                            return true;
                        })()`);

                        const start = await startPromise;
                        expect(start.response, JSON.stringify(start.results)).toBe(0);
                        const streams = start.results.find(([key]) => key === "streams")?.[1].value[0] as
                            | [number, WireDict][]
                            | undefined;
                        expect(streams).toHaveLength(1);
                        const calls = await desktop.evaluate<{ sources: { type: string }[] }[]>(
                            "globalThis.__screencastCalls ?? []",
                        );
                        expect(calls[0]?.sources[0]?.type).toBe("monitor");

                        // 假流固定报 1280x720，绝对坐标按整屏换算；窗口中心的指针应落到它的 handle。
                        const iw = await desktop.evaluate<number>("innerWidth");
                        const ih = await desktop.evaluate<number>("innerHeight");
                        await desktop.evaluate("__mydeTest.clearNotifyCalls(); true");
                        await portal.notifyPointerMotionAbsolute(
                            session,
                            0,
                            (point.x / iw) * 1280,
                            (point.y / ih) * 720,
                        );
                        await desktop.waitFor(
                            `__mydeTest.notifyCalls().some((c) => c.key === 'input.pointer' && c.args[0] === ${JSON.stringify(handle)} && c.args[1]?.type === 'move')`,
                            10000,
                        );

                        await portal.notifyPointerButton(session, 0x110, 1);
                        await portal.notifyPointerButton(session, 0x110, 0);
                        await desktop.waitFor(
                            `__mydeTest.notifyCalls().some((c) => c.key === 'input.pointer' && c.args[0] === ${JSON.stringify(handle)} && c.args[1]?.type === 'down')`,
                            10000,
                        );
                        await portal.notifyKeyboardKeycode(session, 30, 1);
                        await desktop.waitFor(
                            `__mydeTest.notifyCalls().some((c) => c.key === 'input.key' && c.args[0] === ${JSON.stringify(handle)})`,
                            10000,
                        );

                        const notifyCalls =
                            await desktop.evaluate<{ key: string; args: unknown[] }[]>("__mydeTest.notifyCalls()");
                        const pointerMove = notifyCalls.find(
                            (call) =>
                                call.key === "input.pointer" &&
                                call.args[0] === handle &&
                                (call.args[1] as { type?: string })?.type === "move",
                        );
                        const local = pointerMove?.args[1] as { x?: number; y?: number } | undefined;
                        expect(local?.x).toBeGreaterThan(0);
                        expect(local?.y).toBeGreaterThan(0);
                        const keyPress = notifyCalls.find(
                            (call) => call.key === "input.key" && call.args[2] === "pressed",
                        );
                        // 整屏模式复用桌面输入管线：按键和本机一样落到 seat0（缺省）。
                        expect(keyPress?.args[0]).toBe(handle);
                        expect(keyPress?.args[3] ?? "seat0").toBe("seat0");
                    } finally {
                        app.kill("SIGKILL");
                    }
                },
                {
                    desktop: "desktop/official",
                    env: { MYDE_INTERNAL_PORTAL: "1" },
                    timeout: 60000,
                    ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('remoteDesktop.request')",
                },
            );
        },
    );

    it("remote desktop whole screen also drives the desktop UI", { timeout: 180000 }, async () => {
        await testRunnerDesktop(
            async (desktop: DesktopRunner) => {
                const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                await installFakeCapture(desktop);
                // 界面缩放不是 1 时，选择器也要按视觉尺寸居中，不能停在 680px。
                await desktop.evaluate("__mydeTest.applyUiScale(1.5); true");

                const portal = await PortalClient.connect(busAddress);
                await portal.waitForPortal();
                const session = await portal.createRemoteSession("remote_ui");
                await portal.selectDevices(session, "remote_ui", 3);
                await portal.selectSources(session, "remote_ui", 1, 1);

                const startPromise = portal.startRemote(session, "remote_ui");
                await desktop.waitFor("!!document.querySelector('[data-remote-control-picker]')", 20000);
                const picker = await desktop.evaluate<{ width: number; left: number; iw: number }>(`(() => {
                    const el = document.querySelector('[data-remote-control-picker] > *');
                    const r = el.getBoundingClientRect();
                    return { width: r.width, left: r.left, iw: innerWidth };
                })()`);
                expect(picker.width).toBeGreaterThan(900);
                expect(Math.abs(picker.left * 2 + picker.width - picker.iw)).toBeLessThan(2);
                await desktop.evaluate(`(() => {
                    const el = document.querySelector(
                        '[data-remote-control-picker] [data-screencast-source="monitor"]',
                    );
                    el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                    el?.click();
                    return true;
                })()`);
                await desktop.evaluate(`(() => {
                    const el = document.querySelector('[data-remote-control-accept]');
                    el?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
                    el?.click();
                    return true;
                })()`);
                const start = await startPromise;
                expect(start.response, JSON.stringify(start.results)).toBe(0);

                // 整屏输入走桌面自己的输入管线：工具栏按钮和窗口内容一样能点。
                const point = await desktop.evaluate<{ x: number; y: number } | null>(`(() => {
                    const el = document.querySelector('[data-tool="overview"]');
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                })()`);
                expect(point).not.toBeNull();
                const iw = await desktop.evaluate<number>("innerWidth");
                const ih = await desktop.evaluate<number>("innerHeight");
                await portal.notifyPointerMotionAbsolute(
                    session,
                    0,
                    ((point?.x ?? 0) / iw) * 1280,
                    ((point?.y ?? 0) / ih) * 720,
                );
                await portal.notifyPointerButton(session, 0x110, 1);
                await portal.notifyPointerButton(session, 0x110, 0);
                await desktop.waitFor("__mydeTest.state().overview === true", 10000);
            },
            {
                desktop: "desktop/official",
                env: { MYDE_INTERNAL_PORTAL: "1" },
                timeout: 60000,
                ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('remoteDesktop.request')",
            },
        );
    });

    it("records the whole screen without the picker by default", { timeout: 180000 }, async () => {
        await testRunnerDesktop(
            async (desktop: DesktopRunner) => {
                const busAddress = await desktop.evaluate<string>("process.env.MYDE_INTERNAL_BUS_ADDRESS || ''");
                await installFakeCapture(desktop);
                const portal = await PortalClient.connect(busAddress);
                await portal.waitForPortal();

                // 请求只允许 window，默认不限制时后端仍然给整屏。
                const session = await portal.createSession("auto_screen");
                await portal.selectSources(session, "auto_screen", 1, 2);
                const start = await portal.start(session, "auto_screen");
                expect(start.response, JSON.stringify(start.results)).toBe(0);
                const streams = start.results.find(([key]) => key === "streams")?.[1].value[0] as
                    | [number, WireDict][]
                    | undefined;
                expect(streams?.[0]?.[0]).toBe(42);
                expect(await desktop.evaluate<boolean>("!!document.querySelector('[data-screencast-picker]')")).toBe(
                    false,
                );

                const calls = await desktop.evaluate<{ sources: { type: string }[] }[]>(
                    "globalThis.__screencastCalls ?? []",
                );
                expect(calls).toHaveLength(1);
                expect(calls[0]?.sources[0]?.type).toBe("monitor");
            },
            {
                desktop: "desktop/official",
                env: { MYDE_INTERNAL_PORTAL: "1" },
                timeout: 60000,
                ready: "!!globalThis.myde?.MSysApi?.portal?.listenerCount('screencast.request')",
            },
        );
    });
});
