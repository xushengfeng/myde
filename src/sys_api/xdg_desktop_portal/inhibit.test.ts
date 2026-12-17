import { type DBusTypes, dbusClient } from "myde-dbus";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DBusTestEnv } from "../test/utils/dbus_env/dbus-env";
import { xdgDesktopPortal } from "./xdg_desktop_portal";

const HANDLE_NO_IDLE = "/org/freedesktop/portal/desktop/request/test/inhibit_1";
const HANDLE_IDLE = "/org/freedesktop/portal/desktop/request/test/inhibit_2";
const MONITOR_HANDLE = "/org/freedesktop/portal/desktop/request/test/monitor";
const MONITOR_SESSION = "/org/freedesktop/portal/desktop/session/test/monitor";
const BUS_NAME = "org.freedesktop.impl.portal.desktop.myde";

type CallOptions = DBusTypes<"a{sv}">[0];

describe("xdg desktop portal inhibit", () => {
    let env: DBusTestEnv;
    let portal: xdgDesktopPortal;
    let client: dbusClient;

    beforeAll(async () => {
        env = new DBusTestEnv();
        await env.start();
        portal = new xdgDesktopPortal(await env.createConnection());
        await portal.init();
        client = new dbusClient({ io: await env.createConnection() });
    });

    afterAll(async () => {
        await portal?.destroy();
        await env?.stop();
    });

    it("flags 含 idle 时变更 idle 状态，Request.Close 释放；非 idle 标志不影响空闲", async () => {
        const changes: boolean[] = [];
        portal.on("inhibit.changed", (inhibited) => changes.push(inhibited));

        const service = await client.getService(BUS_NAME);
        const obj = await service.getObject("/org/freedesktop/portal/desktop");
        const ifc = await obj.getInterface("org.freedesktop.impl.portal.Inhibit");
        const options = [["reason", { signature: "s", value: ["playing video"] }]] as unknown as CallOptions;

        const requestInterface = async (handle: string) =>
            (await service.getObject(handle)).getInterface("org.freedesktop.impl.portal.Request");

        // 只有 suspend 位：不应影响空闲锁屏
        await ifc.call("Inhibit", "ossua{sv}", HANDLE_NO_IDLE, "org.example.Player", "", 4, options).await();
        expect(portal.isIdleInhibited()).toBe(false);
        expect(changes).toEqual([]);
        await (await requestInterface(HANDLE_NO_IDLE)).call("Close", "").await();
        expect(portal.isIdleInhibited()).toBe(false);
        expect(changes).toEqual([]);

        // idle 位：进入抑制，Request.Close 后释放
        await ifc.call("Inhibit", "ossua{sv}", HANDLE_IDLE, "org.example.Player", "", 8, options).await();
        expect(portal.isIdleInhibited()).toBe(true);
        expect(changes).toEqual([true]);
        await (await requestInterface(HANDLE_IDLE)).call("Close", "").await();
        expect(portal.isIdleInhibited()).toBe(false);
        expect(changes).toEqual([true, false]);

        // 多个请求并存时最后一个 idle inhibitor 释放才恢复
        await ifc.call("Inhibit", "ossua{sv}", HANDLE_NO_IDLE, "org.example.A", "", 8, options).await();
        await ifc.call("Inhibit", "ossua{sv}", HANDLE_IDLE, "org.example.B", "", 8, options).await();
        expect(changes).toEqual([true, false, true]);
        await (await requestInterface(HANDLE_NO_IDLE)).call("Close", "").await();
        expect(portal.isIdleInhibited()).toBe(true);
        await (await requestInterface(HANDLE_IDLE)).call("Close", "").await();
        expect(portal.isIdleInhibited()).toBe(false);
        expect(changes).toEqual([true, false, true, false]);
    });

    it("CreateMonitor 返回成功并导出可关闭的 Session", async () => {
        const service = await client.getService(BUS_NAME);
        const obj = await service.getObject("/org/freedesktop/portal/desktop");
        const ifc = await obj.getInterface("org.freedesktop.impl.portal.Inhibit");
        const [response] = await ifc
            .call("CreateMonitor", "ooss", MONITOR_HANDLE, MONITOR_SESSION, "org.example.Player", "")
            .as<"u">();
        expect(response).toBe(0);
        const session = await (await service.getObject(MONITOR_SESSION)).getInterface(
            "org.freedesktop.impl.portal.Session",
        );
        await session.call("Close", "").await();
        await ifc.call("QueryEndResponse", "o", MONITOR_SESSION).await();
    });
});
