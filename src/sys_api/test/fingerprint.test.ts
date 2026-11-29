import { dbusServer, dbusVariant } from "myde-dbus";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fingerprint, fingerprintErrorName } from "../fingerprint";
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
});
