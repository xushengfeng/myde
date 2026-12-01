import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { testRunnerApp } from "../../test_runner/test_runner";
import { DBusTestEnv } from "../test/utils/dbus_env/dbus-env";

/**
 * 真 Electron 集成测试：
 * - 桌面进程里初始化 xdgDesktopPortal 后端；
 * - 测试进程用 gdbus 直接调 impl 的 CreateSession / SelectSources / Start / Session.Close；
 * - 桌面脚本监听 screencast.request，用假的 MSysApi.screencast 接受请求；
 * - 断言 streams 结果、session 属性和关闭时 stop 被调用。
 *
 * 不启动系统 xdg-desktop-portal，也不依赖宿主 PipeWire。
 */

const READY_FILE = "/tmp/myde-portal-screencast-ready";
const REPORT_FILE = "/tmp/myde-portal-screencast-report.jsonl";
const REQUEST_HANDLE = "/org/freedesktop/portal/desktop/request/test/screencast-create";
const SELECT_HANDLE = "/org/freedesktop/portal/desktop/request/test/screencast-select";
const START_HANDLE = "/org/freedesktop/portal/desktop/request/test/screencast-start";
const SESSION_HANDLE = "/org/freedesktop/portal/desktop/session/test/screencast";
const BUS_NAME = "org.freedesktop.impl.portal.desktop.myde";
const OBJECT_PATH = "/org/freedesktop/portal/desktop";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("xdg desktop portal screencast", () => {
    let env: DBusTestEnv;
    let oldBusAddress: string | undefined;

    function gdbusAt(objectPath: string, method: string, ...args: string[]): string {
        return execFileSync(
            "gdbus",
            [
                "call",
                "--address",
                env.busAddress,
                "--dest",
                BUS_NAME,
                "--object-path",
                objectPath,
                "--method",
                method,
                ...args,
            ],
            { encoding: "utf8", timeout: 30000 },
        );
    }

    function gdbus(method: string, ...args: string[]): string {
        return gdbusAt(OBJECT_PATH, method, ...args);
    }

    beforeAll(async () => {
        fs.rmSync(READY_FILE, { force: true });
        fs.rmSync(REPORT_FILE, { force: true });
        env = new DBusTestEnv();
        await env.start();
        oldBusAddress = process.env.DBUS_SESSION_BUS_ADDRESS;
        process.env.DBUS_SESSION_BUS_ADDRESS = env.busAddress;
    });

    afterAll(async () => {
        if (oldBusAddress === undefined) delete process.env.DBUS_SESSION_BUS_ADDRESS;
        else process.env.DBUS_SESSION_BUS_ADDRESS = oldBusAddress;
        fs.rmSync(READY_FILE, { force: true });
        fs.rmSync(REPORT_FILE, { force: true });
        await env.stop();
    });

    it("CreateSession/SelectSources/Start/Session.Close", { timeout: 60000 }, async () => {
        const runner = testRunnerApp("/bin/true", ({ runner }) => {
            const fs = require("node:fs") as typeof import("node:fs");
            const portal = myde.MSysApi.portal;
            const reportFile = "/tmp/myde-portal-screencast-report.jsonl";
            const report = (data: unknown) => fs.appendFileSync(reportFile, `${JSON.stringify(data)}\n`);
            if (!portal) {
                fs.writeFileSync("/tmp/myde-portal-screencast-ready", "missing");
                runner.sendData({ type: "error", error: "MSysApi.portal 未初始化" });
                return;
            }

            let stopped = false;
            // 假抓帧 API，避免测试依赖 PipeWire。
            myde.MSysApi.screencast = {
                async start(
                    sources: {
                        type: string;
                        id?: string;
                        rect?: { x: number; y: number; width: number; height: number };
                    }[],
                ) {
                    report({ type: "capture-start", sources });
                    return {
                        id: "test-screencast",
                        streams: [
                            {
                                id: 1,
                                nodeId: 42,
                                serial: 7,
                                sourceType: 1 as const,
                                position: { x: 0, y: 0 },
                                size: { width: 1280, height: 720 },
                                pixelSize: { width: 1920, height: 1080 },
                            },
                        ],
                        async stop() {
                            stopped = true;
                            report({ type: "capture-stop" });
                        },
                    };
                },
            } as unknown as typeof myde.MSysApi.screencast;

            portal.on("screencast.request", async (request) => {
                report({
                    type: "screencast-request",
                    id: request.id,
                    appId: request.appId,
                    sessionId: request.sessionId,
                    types: request.types,
                    multiple: request.multiple,
                    cursorMode: request.cursorMode,
                });
                const result = await request.accept([{ type: "monitor" }], { frameRate: 24 });
                report({
                    type: "screencast-accept",
                    ok: result.ok,
                    error: result.ok ? undefined : result.error,
                    streams: result.ok ? result.session.streams : undefined,
                });
                if (result.ok) {
                    result.session.onStop((reason) => report({ type: "screencast-stop-event", reason, stopped }));
                }
            });

            fs.writeFileSync("/tmp/myde-portal-screencast-ready", "ok");
        });

        try {
            let ready = "";
            for (let i = 0; i < 160; i += 1) {
                if (fs.existsSync(READY_FILE)) {
                    ready = fs.readFileSync(READY_FILE, "utf8");
                    if (ready) break;
                }
                await sleep(100);
            }
            expect(ready, `桌面脚本没有注册 portal 监听: ${ready}`).toBe("ok");

            const props = gdbus("org.freedesktop.DBus.Properties.GetAll", "org.freedesktop.impl.portal.ScreenCast");
            expect(props).toContain("'version': <uint32 3>");
            expect(props).toContain("'AvailableSourceTypes': <uint32 3>");
            expect(props).toContain("'AvailableCursorModes': <uint32 3>");

            const createReply = gdbus(
                "org.freedesktop.impl.portal.ScreenCast.CreateSession",
                REQUEST_HANDLE,
                SESSION_HANDLE,
                "org.example.Test",
                "@a{sv} {}",
            );
            expect(createReply).toContain("uint32 0");

            const sessionProps = gdbusAt(
                SESSION_HANDLE,
                "org.freedesktop.DBus.Properties.GetAll",
                "org.freedesktop.impl.portal.Session",
            );
            expect(sessionProps).toContain("'version': <uint32 1>");

            const selectReply = gdbus(
                "org.freedesktop.impl.portal.ScreenCast.SelectSources",
                SELECT_HANDLE,
                SESSION_HANDLE,
                "org.example.Test",
                "@a{sv} {'types': <uint32 1>, 'multiple': <false>, 'cursor_mode': <uint32 2>}",
            );
            expect(selectReply).toContain("uint32 0");

            const startReply = gdbus(
                "org.freedesktop.impl.portal.ScreenCast.Start",
                START_HANDLE,
                SESSION_HANDLE,
                "org.example.Test",
                "",
                "@a{sv} {}",
            );
            expect(startReply).toContain("uint32 0");
            expect(startReply).toContain("uint32 42");
            expect(startReply).toContain("1280");
            expect(startReply).toContain("720");

            const closeReply = gdbusAt(SESSION_HANDLE, "org.freedesktop.impl.portal.Session.Close");
            expect(closeReply.trim()).toBe("()");
            await sleep(500);
        } finally {
            runner.kill();
        }

        await runner.waitExit();
        const raw = fs.existsSync(REPORT_FILE)
            ? fs
                  .readFileSync(REPORT_FILE, "utf8")
                  .split("\n")
                  .filter((line) => line.length > 0)
                  .map((line) => JSON.parse(line) as Record<string, unknown>)
            : [];
        const request = raw.find((r) => r.type === "screencast-request") as
            | {
                  id: string;
                  appId: string;
                  sessionId: string;
                  types: string[];
                  multiple: boolean;
                  cursorMode: string;
              }
            | undefined;
        expect(request, `桌面没有收到 screencast.request: ${JSON.stringify(raw).slice(0, 800)}`).toBeDefined();
        if (!request) throw new Error("桌面没有收到 screencast.request");
        expect(request.id).toBe(START_HANDLE);
        expect(request.appId).toBe("org.example.Test");
        expect(request.types).toEqual(["monitor"]);
        expect(request.multiple).toBe(false);
        expect(request.cursorMode).toBe("embedded");
        expect(raw.find((r) => r.type === "screencast-accept")?.ok).toBe(true);
        expect(raw.find((r) => r.type === "capture-stop")).toBeDefined();
    });
});
