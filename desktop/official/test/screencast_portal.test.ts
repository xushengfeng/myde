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
