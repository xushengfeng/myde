import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { describe, expect, it } from "vitest";
import { Connect } from "../../../src/connect/connect";
import { createInterconnectBridge, type InterconnectActions, mergeRemoteIds } from "../src/interconnect";
import { Registry } from "../src/registry";
import type { RegistrySchema } from "../src/registry_schema";

async function sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, timeout = 3000): Promise<void> {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeout) throw new Error("waitFor timeout");
        await sleep(10);
    }
}

const actions: InterconnectActions = {
    notificationDelete() {},
    media() {},
    brightness() {},
    clipboardRead() {
        return undefined;
    },
    clipboardApply() {
        return undefined;
    },
    clipboardCopy() {},
    clipboardRemove() {},
    clipboardOrigin() {
        return undefined;
    },
};

async function createPair(
    actionsA: InterconnectActions = actions,
    actionsB: InterconnectActions = actions,
    beforeBridge?: (rawA: Registry<RegistrySchema>, rawB: Registry<RegistrySchema>) => void,
) {
    const manager = new LoopbackAdapterManager();
    const a = new Connect({ id: "A", adapter: () => manager.newAdapter() });
    const b = new Connect({ id: "B", adapter: () => manager.newAdapter() });
    a.setConnectionConfig({
        targetId: Connect.pointDeviceId("B"),
        from: Connect.pointId("A-B"),
        to: Connect.pointId("B-A"),
        remoteDeviceName: "B",
        cert: "",
    });
    b.setConnectionConfig({
        targetId: Connect.pointDeviceId("A"),
        from: Connect.pointId("B-A"),
        to: Connect.pointId("A-B"),
        remoteDeviceName: "A",
        cert: "",
    });
    await a.init();
    await b.init();
    await a.connect({ targetId: "B" });
    await sleep(50);

    const rawA = new Registry<RegistrySchema>();
    const rawB = new Registry<RegistrySchema>();
    const userA = new Registry<RegistrySchema>();
    const userB = new Registry<RegistrySchema>();
    beforeBridge?.(rawA, rawB);
    const bridgeA = createInterconnectBridge({
        connect: a,
        raw: rawA,
        user: userA,
        actions: actionsA,
    });
    const bridgeB = createInterconnectBridge({
        connect: b,
        raw: rawB,
        user: userB,
        actions: actionsB,
    });
    await sleep(100);
    return { rawA, rawB, bridgeA, bridgeB };
}

const notification = {
    title: "hello",
    content: "world",
    id: 1,
    appName: "test",
    appIcon: "",
    actions: [],
    hints: {},
    expireTimeout: 0,
    replacesId: 0,
    closed: false,
    reason: 0,
    time: 1000,
};

describe("interconnect bridge", () => {
    it("diff list/item 并广播 add/update/remove", async () => {
        const { rawA, rawB } = await createPair();
        const remoteId = "remote:A/1";

        rawA.setData("notification.list.1" as "notification.list[]", notification);
        rawA.setData("notification.list", ["1"] as never);

        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.includes(remoteId) ?? false;
        });
        expect(rawB.peek(`notification.list.${remoteId}` as "notification.list[]")).toEqual(notification);

        rawA.setData("notification.list.1" as "notification.list[]", { ...notification, title: "updated" });
        await waitFor(() => {
            const item = rawB.peek(`notification.list.${remoteId}` as "notification.list[]");
            return item?.title === "updated";
        });

        rawA.setData("notification.list", [] as never);
        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.length === 0 && !rawB.has(`notification.list.${remoteId}`);
        });

        expect(rawB.has(`notification.list.${remoteId}`)).toBe(false);
    });

    it("mergeRemoteIds 保留远端 id 且以本地列表为准", () => {
        expect(mergeRemoteIds(["remote:A/1", "2"], ["2", "3"])).toEqual(["2", "3", "remote:A/1"]);
        expect(mergeRemoteIds(["remote:A/1"], [])).toEqual(["remote:A/1"]);
        expect(mergeRemoteIds(undefined, ["1"])).toEqual(["1"]);
    });

    it("media 的 item 和 play/currentTime 一起同步", async () => {
        const { rawA, rawB } = await createPair();
        const uid = "spotify";
        const remoteId = `remote:A/${uid}`;
        rawA.setData("media.list.spotify" as "media.list[]", {
            title: "song",
            cover: "",
            artist: ["artist"],
            duration: 200,
        });
        rawA.setData("media.list.spotify.play" as "media.list[].play", true);
        rawA.setData("media.list", [uid] as never);

        await waitFor(() => {
            const ids = rawB.peek("media.list") as string[] | undefined;
            return ids?.includes(remoteId) ?? false;
        });
        expect(rawB.peek(`media.list.${remoteId}.play` as "media.list[].play")).toBe(true);

        rawA.setData("media.list.spotify.currentTime" as "media.list[].currentTime", 42);
        await waitFor(() => rawB.peek(`media.list.${remoteId}.currentTime` as "media.list[].currentTime") === 42, 4000);
    });

    it("媒体 list 更新时先注册动作，UI 立刻取绑定也能控制", async () => {
        const calls: Array<{ uid: string; action: string; value: unknown }> = [];
        const actionsA: InterconnectActions = {
            ...actions,
            media(uid, action, value) {
                calls.push({ uid, action, value });
            },
        };
        const { rawA, rawB } = await createPair(actionsA);
        let remoteId = "";
        let play: { set?: (value: boolean) => Promise<void> } | undefined;
        // 模拟媒体面板：list 一变就同步取 play 绑定
        const unsub = rawB.get("media.list").subscribe((ids) => {
            const id = ids.find((item) => item.startsWith("remote:"));
            if (!id) return;
            remoteId = id;
            play = rawB.get(`media.list.${id}.play` as "media.list[].play");
        });

        rawA.setData("media.list.spotify" as "media.list[]", {
            title: "song",
            cover: "",
            artist: ["artist"],
            duration: 200,
        });
        rawA.setData("media.list.spotify.play" as "media.list[].play", true);
        rawA.setData("media.list", ["spotify"] as never);

        await waitFor(() => remoteId === "remote:A/spotify");
        expect(play?.set).toBeTypeOf("function");
        await play?.set?.(false);
        await waitFor(() => calls.length > 0);
        expect(calls[0]).toEqual({ uid: "spotify", action: "play", value: false });
        unsub();
    });

    it("亮度 item、亮度和远端控制同步", async () => {
        const calls: Array<{ uid: string; value: number }> = [];
        const actionsA: InterconnectActions = {
            ...actions,
            brightness(uid, value) {
                calls.push({ uid, value });
            },
        };
        const { rawA, rawB } = await createPair(actionsA);
        const uid = "d1";
        const remoteId = `remote:A/${uid}`;
        const localBrightness = "brightness.displays.d1.brightness" as "brightness.displays[].brightness";
        const remoteBrightness = `brightness.displays.${remoteId}.brightness` as "brightness.displays[].brightness";

        rawA.setData("brightness.displays.d1" as "brightness.displays[]", {
            name: "eDP",
            kind: "internal",
            writable: true,
        });
        rawA.setData(localBrightness, 50);
        rawA.setData("brightness.displays", [uid] as never);

        await waitFor(() => rawB.peek(remoteBrightness) === 50);
        expect(rawB.peek(`brightness.displays.${remoteId}` as "brightness.displays[]")).toMatchObject({
            name: "eDP",
            brightness: 50,
        });

        const binding = rawB.get(remoteBrightness);
        expect(binding.set).toBeTypeOf("function");
        rawA.setData(localBrightness, 70);
        await waitFor(() => rawB.peek(remoteBrightness) === 70);

        await binding.set?.(80);
        await waitFor(() => calls.length > 0);
        expect(calls[0]).toEqual({ uid, value: 80 });
    });

    it("power.devices 的完整 key 也能同步", async () => {
        const { rawA, rawB } = await createPair();
        const path = "/org/freedesktop/UPower/devices/battery_BAT0";
        const localKey = `power.devices.${path}`;
        const remoteKey = `power.devices.remote:A/${encodeURIComponent(path)}`;
        const device = {
            name: "BAT0",
            percentage: 80,
            status: "Discharging" as const,
            type: "Battery",
            path,
            primary: true,
            deviceId: "A",
        };

        rawA.setData(localKey as "power.devices[]", device);
        rawA.setData("power.devices", [localKey] as never);

        await waitFor(() => {
            const ids = rawB.peek("power.devices") as string[] | undefined;
            return ids?.includes(remoteKey) ?? false;
        });
        expect(rawB.peek(remoteKey as "power.devices[]")).toEqual(device);
    });

    it("power.devices 设备移除会同步", async () => {
        const { rawA, rawB } = await createPair();
        const path = "/org/freedesktop/UPower/devices/headset";
        const localKey = `power.devices.${path}`;
        const remoteKey = `power.devices.remote:A/${encodeURIComponent(path)}`;
        const device = {
            name: "Headset",
            percentage: 60,
            status: "Discharging" as const,
            type: "Headset",
            path,
            primary: false,
            deviceId: "A",
        };

        rawA.setData(localKey as "power.devices[]", device);
        rawA.setData("power.devices", [localKey] as never);
        await waitFor(() => {
            const ids = rawB.peek("power.devices") as string[] | undefined;
            return ids?.includes(remoteKey) ?? false;
        });

        rawA.setData("power.devices", [] as never);
        await waitFor(() => {
            const ids = rawB.peek("power.devices") as string[] | undefined;
            return !(ids?.includes(remoteKey) ?? false) && !rawB.has(remoteKey);
        });
    });
    it("建立桥之前已有的通知也能快照到新节点", async () => {
        const existing = { ...notification, title: "before bridge" };
        const { rawB } = await createPair(actions, actions, (rawA) => {
            rawA.setData("notification.list.7" as "notification.list[]", existing);
            rawA.setData("notification.list", ["7"] as never);
        });
        const remoteId = "remote:A/7";

        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.includes(remoteId) ?? false;
        });
        expect(rawB.peek(`notification.list.${remoteId}` as "notification.list[]")).toEqual(existing);
    });

    it("临时消息通过桥转发且不进入 registry", async () => {
        const { bridgeA, bridgeB, rawB } = await createPair();
        const got = Promise.withResolvers<{ from: string; text: string; time: number }>();
        const off = bridgeB.onMessage((message) => got.resolve(message));

        await bridgeA.sendMessage("B", "临时消息");
        const message = await got.promise;
        expect(message.from).toBe("A");
        expect(message.text).toBe("临时消息");
        expect(typeof message.time).toBe("number");
        expect(rawB.peek("notification.list")).toBeUndefined();
        off();
    });

    it("远端通知删除动作发回源设备", async () => {
        let deleted = "";
        const actionsA: InterconnectActions = {
            ...actions,
            notificationDelete(uid) {
                deleted = uid;
            },
        };
        const { rawA, rawB } = await createPair(actionsA);
        rawA.setData("notification.list.1" as "notification.list[]", notification);
        rawA.setData("notification.list", ["1"] as never);
        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.includes("remote:A/1") ?? false;
        });

        const binding = rawB.get("notification.list.remote:A/1.delete" as "notification.list[].delete");
        expect(binding.set).toBeTypeOf("function");
        await binding.set?.(true);
        await waitFor(() => deleted === "1");
    });

    it("通知 item 先于 list 到达也能补发", async () => {
        const { rawA, rawB } = await createPair();
        rawA.setData("notification.list.2" as "notification.list[]", { ...notification, id: 2 });
        rawA.setData("notification.list", ["2"] as never);
        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.includes("remote:A/2") ?? false;
        });
        expect(rawB.peek("notification.list.remote:A/2" as "notification.list[]")).toMatchObject({ id: 2 });
    });

    it("通知 hints 里的 bigint 也能同步", async () => {
        const { rawA, rawB } = await createPair();
        const withBigint = { ...notification, id: 9, hints: { "sender-pid": 4242n } };
        rawA.setData("notification.list.9" as "notification.list[]", withBigint);
        rawA.setData("notification.list", ["9"] as never);
        await waitFor(() => {
            const ids = rawB.peek("notification.list") as string[] | undefined;
            return ids?.includes("remote:A/9") ?? false;
        });
        expect(rawB.peek("notification.list.remote:A/9" as "notification.list[]")).toMatchObject({
            title: "hello",
        });
        expect(
            String((rawB.peek("notification.list.remote:A/9" as "notification.list[]")?.hints ?? {})["sender-pid"]),
        ).toBe("4242");
    });

    it("clipboard 元数据 diff 后按需拉取 bytes，且不回环", async () => {
        const store = new Map<string, Map<string, Uint8Array>>();
        const origins = new Map<string, string>();
        let seq = 0;
        let rawB: Registry<RegistrySchema> | undefined;

        const actionsA: InterconnectActions = {
            ...actions,
            clipboardRead(uid, mime) {
                return store.get(uid)?.get(mime);
            },
        };
        const actionsB: InterconnectActions = {
            ...actions,
            clipboardRead(uid, mime) {
                return store.get(uid)?.get(mime);
            },
            clipboardApply(mimes, bytes, origin) {
                const id = `B-local-${++seq}`;
                store.set(id, new Map(bytes));
                origins.set(id, origin);
                rawB?.setData(`clipboard.list.${id}` as "clipboard.list[]", {
                    id,
                    mimes,
                    text: "",
                    appid: origin.slice(0, 8),
                    seat: "seat0",
                    time: 1,
                    kind: "clipboard",
                    size: 5,
                    origin,
                });
                rawB?.setData("clipboard.list", [...(rawB.peek("clipboard.list") ?? []), id] as never);
                return id;
            },
            clipboardOrigin(uid) {
                return origins.get(uid);
            },
        };

        const pair = await createPair(actionsA, actionsB);
        rawB = pair.rawB;
        store.set("cb-1", new Map([["text/plain", new TextEncoder().encode("hello")]]));

        pair.rawA.setData("clipboard.list.cb-1" as "clipboard.list[]", {
            id: "cb-1",
            mimes: ["text/plain"],
            text: "hello",
            appid: "test",
            seat: "seat0",
            time: 1,
            kind: "clipboard",
            size: 5,
        });
        pair.rawA.setData("clipboard.list", ["cb-1"] as never);

        await waitFor(() => store.has("B-local-1"));
        expect(new TextDecoder().decode(store.get("B-local-1")?.get("text/plain"))).toBe("hello");
        expect(origins.get("B-local-1")).toBe("A");
        await sleep(100);
        expect(pair.rawA.peek("clipboard.list")).toEqual(["cb-1"]);
    });
});
