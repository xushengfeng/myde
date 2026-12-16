import { dbusServer, dbusVariant } from "myde-dbus";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprint, fingerprintErrorName, fingerprintVerifySession } from "../fingerprint";
import { DBusTestEnv } from "./utils/dbus_env/dbus-env";

const FPRINT_BUS = "net.reactivated.Fprint";
const MANAGER_PATH = "/net/reactivated/Fprint/Manager";
const MANAGER_IFACE = "net.reactivated.Fprint.Manager";
const DEVICE_PATH = "/net/reactivated/Fprint/Device/0";
const DEVICE_IFACE = "net.reactivated.Fprint.Device";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(fn: () => T | undefined, timeout = 10000): Promise<T> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const value = fn();
        if (value !== undefined) return value;
        await sleep(20);
    }
    throw new Error("等待超时");
}

function dbusError(name: string, message: string) {
    const error = new Error(message);
    error.name = name;
    return error;
}

/** serverReturn 的泛型在 a{sv} 这类签名上会递归过深，测试里直接用相同结构 */
function reply(signature: string, value: unknown[]) {
    return { signature, value };
}

describe("fingerprint", () => {
    let env: DBusTestEnv;
    let server: dbusServer;
    let fp: fingerprint;
    let claimedBy: string | undefined;
    let verifyFinger: string | undefined;
    let verifyStopped = 0;
    let released = 0;
    let noEnrolledPrints = false;

    const properties: [string, { signature: string; value: unknown }][] = [
        ["name", dbusVariant<"s">("s", "Fake Fingerprint Sensor")],
        ["scan-type", dbusVariant<"s">("s", "press")],
        ["num-enroll-stages", dbusVariant<"i">("i", 5)],
        ["finger-present", dbusVariant<"b">("b", false)],
        ["finger-needed", dbusVariant<"b">("b", false)],
    ];

    beforeAll(async () => {
        env = new DBusTestEnv();
        await env.start();
        const io = await env.createConnection();

        server = new dbusServer(io, FPRINT_BUS);
        await server.init();
        server.addObject(MANAGER_PATH, MANAGER_IFACE, {
            GetDevices: () => reply("ao", [[DEVICE_PATH]]),
            GetDefaultDevice: () => reply("o", [DEVICE_PATH]),
        });
        server.addObject(DEVICE_PATH, DEVICE_IFACE, {
            Claim: (username: string) => {
                claimedBy = username;
            },
            Release: () => {
                released++;
            },
            ListEnrolledFingers: () => {
                if (noEnrolledPrints) {
                    throw dbusError("net.reactivated.Fprint.Error.NoEnrolledPrints", "The user has no enrolled prints");
                }
                return reply("as", [["right-index-finger"]]);
            },
            VerifyStart: (finger: string) => {
                verifyFinger = finger;
            },
            VerifyStop: () => {
                verifyStopped++;
            },
            EnrollStart: () => undefined,
            EnrollStop: () => undefined,
            DeleteEnrolledFinger: () => undefined,
            DeleteEnrolledFingers2: () => undefined,
        });
        server.addObject(DEVICE_PATH, "org.freedesktop.DBus.Properties", {
            Get: (_iface: string, name: string) => {
                const property = properties.find(([key]) => key === name);
                if (!property) {
                    throw dbusError("org.freedesktop.DBus.Error.UnknownProperty", `未知属性 ${name}`);
                }
                return reply("v", [property[1]]);
            },
            GetAll: () => reply("a{sv}", [properties]),
        });

        fp = new fingerprint(io);
    });

    afterAll(async () => {
        fp?.destroy();
        await env.stop();
    });

    it("枚举设备并读取属性、已录入手指", { timeout: 20000 }, async () => {
        await fp.init();
        expect(fp.isReady()).toBe(true);
        const devices = fp.getDevices();
        expect(devices).toHaveLength(1);

        const device = await fp.getDefaultDevice();
        expect(device).toBe(devices[0]);
        expect(await device?.getName()).toBe("Fake Fingerprint Sensor");
        expect(await device?.getScanType()).toBe("press");
        expect(await device?.getNumEnrollStages()).toBe(5);
        expect(await device?.listEnrolledFingers()).toEqual(["right-index-finger"]);

        noEnrolledPrints = true;
        try {
            expect(await device?.listEnrolledFingers()).toEqual([]);
        } finally {
            noEnrolledPrints = false;
        }
    });

    it("claim、验证并收到状态信号", { timeout: 20000 }, async () => {
        const device = await fp.getDefaultDevice();
        if (!device) throw new Error("没有默认指纹设备");

        const statuses: { result: string; done: boolean }[] = [];
        device.on("verify-status", (status) => statuses.push(status));

        await device.claim();
        expect(claimedBy).toBe("");
        expect(device.isClaimed()).toBe(true);

        await device.verifyStart("any");
        expect(verifyFinger).toBe("any");

        await server.emitSignal(DEVICE_PATH, DEVICE_IFACE, "VerifyStatus", "sb", ["verify-match", true]);
        expect(await waitFor(() => (statuses.length ? statuses[0] : undefined))).toEqual({
            result: "verify-match",
            done: true,
        });

        await device.verifyStop();
        expect(verifyStopped).toBe(1);
        await device.release();
        expect(released).toBe(1);
        expect(device.isClaimed()).toBe(false);
    });

    it("解析 fprintd 错误名", () => {
        expect(fingerprintErrorName(new Error("[net.reactivated.Fprint.Error.AlreadyInUse] 设备被占用"))).toBe(
            "AlreadyInUse",
        );
        expect(fingerprintErrorName(new Error("普通错误"))).toBeUndefined();
    });

    it("设备可用性与已录入指纹查询", { timeout: 20000 }, async () => {
        expect(fp.isAvailable()).toBe(true);
        expect(await fp.hasEnrolledFingers()).toBe(true);
        noEnrolledPrints = true;
        try {
            expect(await fp.hasEnrolledFingers()).toBe(false);
            const device = await fp.getDefaultDevice();
            expect(await device?.hasEnrolledFingers()).toBe(false);
        } finally {
            noEnrolledPrints = false;
        }
    });

    it("验证会话共享设备并广播 match", { timeout: 20000 }, async () => {
        const session = fp.verifySession();
        verifyFinger = undefined;
        const releasedBefore = released;
        const states: string[] = [];
        session.on("state", (state) => states.push(state.state));

        const leaseA = session.acquire("a");
        const leaseB = session.acquire("b");
        expect(session.getState().owners).toEqual(["a", "b"]);

        await waitFor(() => (verifyFinger === "any" ? true : undefined));
        await server.emitSignal(DEVICE_PATH, DEVICE_IFACE, "VerifyStatus", "sb", ["verify-match", true]);
        await waitFor(() => (session.getState().state === "matched" ? true : undefined));

        expect(session.getState()).toMatchObject({
            state: "matched",
            match: true,
            active: false,
            owners: [],
            result: "match",
            rawResult: "verify-match",
        });
        expect(states).toContain("verifying");
        await waitFor(() => (released > releasedBefore ? true : undefined));
        await leaseA.release();
        await leaseB.release();
    });

    it("stop 只结束自己的 owner，最后一个 owner 才释放", { timeout: 20000 }, async () => {
        const session = fp.verifySession();
        const first = session.acquire("first");
        const second = session.acquire("second");
        expect(session.getState().active).toBe(true);

        await first.release();
        expect(session.getState()).toMatchObject({
            active: true,
            owners: ["second"],
            reason: "stopped",
            endedOwner: "first",
        });

        await second.release();
        await waitFor(() => (session.getState().active === false ? true : undefined));
        expect(session.getState().owners).toEqual([]);
    });

    it("owner 租约超时会移除该 owner", { timeout: 20000 }, async () => {
        const session = fp.verifySession();
        const timeouts: string[] = [];
        session.on("timeout", (owner) => timeouts.push(owner));

        session.acquire("short", { ttlMs: 50 });
        await waitFor(() => (timeouts.includes("short") ? true : undefined));
        expect(session.getState()).toMatchObject({
            active: false,
            owners: [],
            reason: "timeout",
            endedOwner: "short",
        });

        // 超时后重新申请应能重新开始验证
        verifyFinger = undefined;
        const lease = session.acquire("again");
        await waitFor(() => (verifyFinger === "any" ? true : undefined));
        await lease.release();
        await waitFor(() => (session.getState().active === false ? true : undefined));
    });

    it("testMode 注入验证状态", async () => {
        const session = new fingerprintVerifySession(fp, { testMode: true });
        session.acquire("test");
        session.injectStatus("verify-retry-scan", false);
        expect(session.getState()).toMatchObject({
            state: "verifying",
            result: "retry",
            rawResult: "verify-retry-scan",
        });

        // 运行中租约超时后立即续租：新状态要清掉 timeout，订阅方才知道会话仍然活跃
        session.on("state", (state) => {
            if (state.reason === "timeout" && state.endedOwner === "test") session.acquire("test", { ttlMs: 50 });
        });
        session.acquire("test", { ttlMs: 50 });
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(session.getState()).toMatchObject({ active: true, owners: ["test"] });
        expect(session.getState().reason).toBeUndefined();
        expect(session.getState().endedOwner).toBeUndefined();

        session.injectStatus("verify-match", true);
        expect(session.getState()).toMatchObject({
            state: "matched",
            match: true,
            active: false,
        });
        await session.dispose();
    });
});
