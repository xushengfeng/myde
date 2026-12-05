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

async function createPair(actionsA: InterconnectActions = actions, actionsB: InterconnectActions = actions) {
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
