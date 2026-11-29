import { dbusClient, type dbusInterface, type dbusIO } from "myde-dbus";
import { EventEmitter } from "../event-emitter/event-emitter";

const FPRINT_BUS = "net.reactivated.Fprint";
const MANAGER_PATH = "/net/reactivated/Fprint/Manager";
const MANAGER_IFACE = "net.reactivated.Fprint.Manager";
const DEVICE_IFACE = "net.reactivated.Fprint.Device";

/** fprintd 支持的手指名；"any" 只用于 VerifyStart */
export type FingerprintFingerName =
    | "any"
    | "left-thumb"
    | "left-index-finger"
    | "left-middle-finger"
    | "left-ring-finger"
    | "left-little-finger"
    | "right-thumb"
    | "right-index-finger"
    | "right-middle-finger"
    | "right-ring-finger"
    | "right-little-finger";

/** 验证状态，result 是 fprintd 的 verify-* 字符串，done 表示本次验证已结束 */
export type FingerprintVerifyStatus = {
    result: string;
    done: boolean;
};

/** 录入状态，result 是 fprintd 的 enroll-* 字符串，done 表示本次录入已结束 */
export type FingerprintEnrollStatus = {
    result: string;
    done: boolean;
};

export type FingerprintDeviceEvents = {
    changed: [changedProperties: Record<string, unknown>];
    "verify-status": [status: FingerprintVerifyStatus];
    "enroll-status": [status: FingerprintEnrollStatus];
    /** VerifyStart("any") 时 fprintd 选中的手指 */
    "finger-selected": [finger: string];
    /** 手指是否放在传感器上 */
    "finger-present": [present: boolean];
};

export type FingerprintEvents = {
    "device-added": [device: fingerprintDevice];
    "device-removed": [path: string];
};

const ERROR_PREFIX = "net.reactivated.Fprint.Error.";

/** 从 myde-dbus 抛出的 `[net.reactivated.Fprint.Error.Xxx] 消息` 中取出 Xxx */
export function fingerprintErrorName(error: unknown): string | undefined {
    const message = error instanceof Error ? error.message : String(error);
    const match = /^\[([^\]]+)\]/.exec(message);
    if (!match) return undefined;
    const name = match[1];
    return name.startsWith(ERROR_PREFIX) ? name.slice(ERROR_PREFIX.length) : name;
}

function isError(error: unknown, name: string) {
    return fingerprintErrorName(error) === name;
}

function firstValue(value: unknown) {
    // myde-dbus 的 PropertiesChanged 值可能已被拆成标量，也可能仍是变体内容数组
    return Array.isArray(value) ? value[0] : value;
}

/**
 * fprintd 指纹设备。
 *
 * `org.freedesktop.DBus.Properties` 的键名在不同 fprintd 版本里有 `name` / `Name`
 * 两种写法，读取时逐个尝试。
 */
export class fingerprintDevice extends EventEmitter<FingerprintDeviceEvents> {
    private client: dbusClient;
    private path: string;
    // @ts-expect-error
    private infc: dbusInterface;
    private ready = false;
    private claimed = false;
    private unsubs: (() => void)[] = [];

    constructor(client: dbusClient, path: string) {
        super();
        this.client = client;
        this.path = path;
    }

    getPath() {
        return this.path;
    }

    async init() {
        if (this.ready) return;
        const object = await (await this.client.getService(FPRINT_BUS)).getObject(this.path);
        this.infc = await object.getInterface(DEVICE_IFACE);

        this.unsubs.push(
            await this.infc.propertiesChanged((changedProperties) => {
                this.handlePropertiesChanged(changedProperties);
            }),
        );
        this.unsubs.push(
            await this.infc.on<"sb">("VerifyStatus", (result, done) => {
                this.emit("verify-status", { result, done });
            }),
        );
        this.unsubs.push(
            await this.infc.on<"sb">("EnrollStatus", (result, done) => {
                this.emit("enroll-status", { result, done });
            }),
        );
        this.unsubs.push(
            await this.infc.on<"s">("VerifyFingerSelected", (finger) => {
                this.emit("finger-selected", finger);
            }),
        );
        this.ready = true;
    }

    private handlePropertiesChanged(changedProperties: Record<string, unknown>) {
        this.emit("changed", changedProperties);
        const present = firstValue(changedProperties["finger-present"] ?? changedProperties.FingerPresent);
        if (typeof present === "boolean") this.emit("finger-present", present);
    }

    private async read<T extends string>(...names: string[]) {
        let lastError: unknown;
        for (const name of names) {
            try {
                return await this.infc.get<T>(name);
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    }

    destroy() {
        for (const unsubscribe of this.unsubs) unsubscribe();
        this.unsubs = [];
        this.ready = false;
        this.claimed = false;
        this.removeAllListeners("changed");
        this.removeAllListeners("verify-status");
        this.removeAllListeners("enroll-status");
        this.removeAllListeners("finger-selected");
        this.removeAllListeners("finger-present");
    }

    /** 设备产品名 */
    async getName() {
        const [name] = await this.read<"s">("name", "Name");
        return name;
    }

    /** "press"（按压）或 "swipe"（滑动） */
    async getScanType() {
        const [scanType] = await this.read<"s">("scan-type", "ScanType");
        return scanType;
    }

    /** 录入需要的次数；未 claim 时可能是 -1 */
    async getNumEnrollStages() {
        const [stages] = await this.read<"i">("num-enroll-stages", "NumEnrollStages", "NumEnrolls");
        return stages;
    }

    async isFingerPresent() {
        const [present] = await this.read<"b">("finger-present", "FingerPresent");
        return present;
    }

    async isFingerNeeded() {
        const [needed] = await this.read<"b">("finger-needed", "FingerNeeded");
        return needed;
    }

    isClaimed() {
        return this.claimed;
    }

    /**
     * 认领设备，验证/录入前必须调用。username 传空字符串表示当前进程用户，
     * 其他用户需要 polkit 的 setusername 授权。
     */
    async claim(username = "") {
        if (this.claimed) return;
        await this.infc.call("Claim", "s", username).await();
        this.claimed = true;
    }

    async release() {
        if (!this.claimed) return;
        // 先清本地状态：设备已断开时 Release 会失败，下次不能因为 claimed 仍是 true 而跳过 claim
        this.claimed = false;
        await this.infc.call("Release").await();
    }

    /** 当前用户已录入的手指；没有录入时返回空数组 */
    async listEnrolledFingers(username = "") {
        try {
            const [fingers] = await this.infc.call("ListEnrolledFingers", "s", username).as<"as">();
            return fingers;
        } catch (error) {
            if (isError(error, "NoEnrolledPrints")) return [];
            throw error;
        }
    }

    /** 开始验证；device 必须已经 claim，finger 通常传 "any" */
    async verifyStart(finger: FingerprintFingerName | string = "any") {
        await this.infc.call("VerifyStart", "s", finger).await();
    }

    async verifyStop() {
        await this.infc.call("VerifyStop").await();
    }

    /** 开始录入；device 必须已经 claim，finger 不能是 "any" */
    async enrollStart(finger: FingerprintFingerName | string) {
        await this.infc.call("EnrollStart", "s", finger).await();
    }

    async enrollStop() {
        await this.infc.call("EnrollStop").await();
    }

    async deleteEnrolledFinger(finger: FingerprintFingerName | string) {
        await this.infc.call("DeleteEnrolledFinger", "s", finger).await();
    }

    /** 删除当前 claim 用户的全部指纹 */
    async deleteEnrolledFingers() {
        await this.infc.call("DeleteEnrolledFingers2").await();
    }
}

/**
 * fprintd 指纹识别。
 *
 * 每个设备同一时间只能被一个客户端 claim，锁屏等场景用完要 release。
 * fprintd 没有设备热插拔信号，`refreshDevices()` 重新枚举并发出 `device-added` /
 * `device-removed`。
 */
export class fingerprint extends EventEmitter<FingerprintEvents> {
    private dbus: dbusIO;
    private client: dbusClient;
    // @ts-expect-error
    private infc: dbusInterface;
    private devices = new Map<string, fingerprintDevice>();
    private ready = false;

    constructor(dbus: dbusIO) {
        super();
        this.dbus = dbus;
        this.client = new dbusClient({ io: dbus });
    }

    async init() {
        if (this.ready) return;
        await this.dbus.connect();
        const manager = await (await this.client.getService(FPRINT_BUS)).getObject(MANAGER_PATH);
        this.infc = await manager.getInterface(MANAGER_IFACE);
        await this.refreshDevices();
        this.ready = true;
    }

    isReady() {
        return this.ready;
    }

    getDevices() {
        return Array.from(this.devices.values());
    }

    /** 默认指纹设备；没有设备或 fprintd 不可用时返回 undefined */
    async getDefaultDevice(): Promise<fingerprintDevice | undefined> {
        let path: string;
        try {
            [path] = await this.infc.call("GetDefaultDevice").as<"o">();
        } catch {
            return undefined;
        }
        const existing = this.devices.get(path);
        if (existing) return existing;
        return this.addDevice(path);
    }

    /** 重新枚举设备，处理 USB 指纹仪热插拔 */
    async refreshDevices() {
        const [paths] = await this.infc.call("GetDevices").as<"ao">();
        const alive = new Set(paths);
        for (const [path, device] of this.devices) {
            if (alive.has(path)) continue;
            device.destroy();
            this.devices.delete(path);
            this.emit("device-removed", path);
        }
        for (const path of paths) {
            if (this.devices.has(path)) continue;
            const device = await this.addDevice(path);
            if (device) this.emit("device-added", device);
        }
    }

    private async addDevice(path: string) {
        const device = new fingerprintDevice(this.client, path);
        try {
            await device.init();
        } catch (error) {
            console.warn(`[fingerprint] 初始化设备 ${path} 失败:`, error);
            return undefined;
        }
        this.devices.set(path, device);
        return device;
    }

    destroy() {
        for (const device of this.devices.values()) device.destroy();
        this.devices.clear();
        this.ready = false;
        this.removeAllListeners("device-added");
        this.removeAllListeners("device-removed");
    }
}
