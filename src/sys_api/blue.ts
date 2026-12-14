import { dbusClient, type dbusInterface, type dbusIO } from "myde-dbus";
import { EventEmitter } from "../event-emitter/event-emitter";

export type BlueEvents = {
    "adapter-changed": [changedProperties: Record<string, unknown>];
    "device-added": [device: blueDevice];
    "device-removed": [path: string];
};

export type BlueDeviceEvents = {
    changed: [changedProperties: Record<string, unknown>];
};

export class blue extends EventEmitter<BlueEvents> {
    private dbus: dbusIO;
    private client: dbusClient;
    private devices = new Map<string, blueDevice>();

    constructor(dbus: dbusIO) {
        super();
        this.dbus = dbus;
        this.client = new dbusClient({ io: dbus });
    }

    async init() {
        await this.dbus.connect();
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const adapterIface = await adapter.getInterface("org.bluez.Adapter1");
        await adapterIface.propertiesChanged((changedProperties) => {
            this.emit("adapter-changed", changedProperties);
        });

        const objectManager = await (await this.client.getService("org.bluez")).getObject("/");
        const objManagerIface = await objectManager.getInterface("org.freedesktop.DBus.ObjectManager");

        await objManagerIface.on<"oa{sa{sv}}">("InterfacesAdded", async (path, interfaces) => {
            if (!interfaces.some(([name]) => name === "org.bluez.Device1") || this.devices.has(path)) return;
            const device = await this.createDevice(path);
            if (!device) return;
            this.devices.set(path, device);
            this.emit("device-added", device);
        });

        await objManagerIface.on<"oas">("InterfacesRemoved", (path, interfaces) => {
            if (!interfaces.includes("org.bluez.Device1")) return;
            this.removeDevice(path);
        });

        await this.syncDevices();
    }

    /**
     * 重新读一次 BlueZ 的设备表。
     * 配对、扫描这类外部变化不一定都能从属性信号看到，调用方需要可靠结果时用它补齐。
     */
    async refresh() {
        await this.syncDevices();
    }

    private async createDevice(path: string) {
        const device = new blueDevice(this.client, path);
        try {
            await device.init();
        } catch (error) {
            // 设备可能在初始化和订阅属性之间就被移除，交给下次 refresh 再试
            console.warn("blue: device init failed", path, error);
            return undefined;
        }
        return device;
    }

    private removeDevice(path: string) {
        const device = this.devices.get(path);
        if (!device) return;
        device.destroy();
        this.devices.delete(path);
        this.emit("device-removed", path);
    }

    /** 以 GetManagedObjects 为准补上缺失的设备、清掉已经不在的设备 */
    private async syncDevices() {
        const objects = await (await this.client.getService("org.bluez")).getObject("/");
        const introspectable = await objects.getInterface("org.freedesktop.DBus.ObjectManager");
        const [managedObjects] = await introspectable.call("GetManagedObjects").as<"a{oa{sa{sv}}}">();

        const paths = new Set<string>();
        for (const [path, interfaces] of managedObjects) {
            if (!interfaces.some(([name]) => name === "org.bluez.Device1")) continue;
            paths.add(path);
            if (this.devices.has(path)) continue;
            const device = await this.createDevice(path);
            if (!device) continue;
            this.devices.set(path, device);
            this.emit("device-added", device);
        }

        for (const path of this.devices.keys()) {
            if (paths.has(path)) continue;
            this.removeDevice(path);
        }
    }

    getDevices() {
        return Array.from(this.devices.values());
    }

    async getAdapterName() {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        const [name] = await infc.get<"s">("Name");
        return name;
    }

    async isPowered() {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        const [powered] = await infc.get<"b">("Powered");
        return powered;
    }

    async setPowered(powered: boolean) {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        await infc.set<"b">("Powered", [powered], "b");
    }

    async startDiscovery() {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        await infc.call("StartDiscovery").await();
    }

    async stopDiscovery() {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        await infc.call("StopDiscovery").await();
    }
}

export class blueDevice extends EventEmitter<BlueDeviceEvents> {
    private client: dbusClient;
    private path: string;
    // @ts-expect-error
    private infc: dbusInterface;
    private ready = false;
    private changedUnsub?: () => void;

    constructor(client: dbusClient, path: string) {
        super();
        this.client = client;
        this.path = path;
    }

    async init() {
        if (this.ready) return;
        const o = await (await this.client.getService("org.bluez")).getObject(this.path);
        this.infc = await o.getInterface("org.bluez.Device1");
        this.changedUnsub = await this.infc.propertiesChanged((changedProperties) => {
            this.emit("changed", changedProperties);
        });
        this.ready = true;
    }

    destroy() {
        this.changedUnsub?.();
        this.changedUnsub = undefined;
        this.ready = false;
        this.removeAllListeners("changed");
    }

    async getName() {
        const [name] = await this.infc.get<"s">("Name");
        return name;
    }

    async getAddress() {
        const [address] = await this.infc.get<"s">("Address");
        return address;
    }

    async isConnected() {
        const [connected] = await this.infc.get<"b">("Connected");
        return connected;
    }

    async isTrusted() {
        const [trusted] = await this.infc.get<"b">("Trusted");
        return trusted;
    }

    async isPaired() {
        const [paired] = await this.infc.get<"b">("Paired");
        return paired;
    }

    async isBonded() {
        const [bonded] = await this.infc.get<"b">("Bonded");
        return bonded;
    }

    async connect() {
        await this.infc.call("Connect").await();
    }

    async disconnect() {
        await this.infc.call("Disconnect").await();
    }

    async pair() {
        await this.infc.call("Pair").await();
    }

    async remove() {
        const s = await this.client.getService("org.bluez");
        const adapter = await s.getObject("/org/bluez/hci0");
        const infc = await adapter.getInterface("org.bluez.Adapter1");
        await infc.call("RemoveDevice", "o", this.path).await();
    }

    getPath() {
        return this.path;
    }
}
