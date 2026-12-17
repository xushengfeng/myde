import { describe, expect, it } from "vitest";
import { createConnectPair, sleep, waitFor } from "../../../src/connect/test_utils";
import { createHub, type Hub } from "../src/hub";
import { createInterconnectBridge, type InterconnectActions, parseIconRefId } from "../src/interconnect";
import { type BindingSource, Registry } from "../src/registry";
import type { RegistrySchema, UserRegistrySchema } from "../src/registry_schema";
import { makeUserId, type SharedSetKey, sharedCollectionKey, sharedLocalItemKey } from "../src/user_registry_keys";

function userPeek<T = any>(user: Registry<UserRegistrySchema>, key: string): T | undefined {
    return (user.peek as (id: string) => unknown)(key) as T | undefined;
}

function userGet<T = any>(user: Registry<UserRegistrySchema>, key: string): BindingSource<T> {
    return (user.get as (id: string) => BindingSource<T>)(key);
}

const rawListKey = (list: SharedSetKey, deviceId: string) => sharedCollectionKey(list, deviceId);
const rawItemKey = (list: SharedSetKey, deviceId: string, localId: string) =>
    sharedLocalItemKey(list, deviceId, localId);
const globalId = (deviceId: string, localId: string) => makeUserId(deviceId, localId);

const actions: InterconnectActions = {
    clipboardRead() {
        return undefined;
    },
    clipboardApply() {
        return undefined;
    },
    clipboardCopy() {},
    clipboardRemove() {},
    appIcon() {
        return Promise.resolve(undefined);
    },
};

async function createPair(
    actionsA: InterconnectActions = actions,
    actionsB: InterconnectActions = actions,
    beforeBridge?: (rawA: Registry<RegistrySchema>, rawB: Registry<RegistrySchema>) => void,
) {
    const { a, b } = await createConnectPair();

    const rawA = new Registry<RegistrySchema>();
    const rawB = new Registry<RegistrySchema>();
    const userA = new Registry<UserRegistrySchema>();
    const userB = new Registry<UserRegistrySchema>();
    beforeBridge?.(rawA, rawB);
    const hubA: Hub = createHub({ raw: rawA, view: userA, actions: userA });
    const hubB: Hub = createHub({ raw: rawB, view: userB, actions: userB });
    const bridgeA = createInterconnectBridge({
        connect: a,
        hub: hubA,
        user: userA,
        actions: actionsA,
    });
    const bridgeB = createInterconnectBridge({
        connect: b,
        hub: hubB,
        user: userB,
        actions: actionsB,
    });
    await sleep(100);
    return { rawA, rawB, userA, userB, hubA, hubB, bridgeA, bridgeB, connectA: a, connectB: b };
}

const notification = {
    title: "hello",
    content: "world",
    id: "A/1",
    sourceId: 1,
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
    it("本地 raw 镜像到 user，远端写入 user 而不进 raw", async () => {
        const { rawA, rawB, userA, userB } = await createPair();
        const remoteId = "A/1";

        rawA.setData(rawItemKey("notification.set", "A", "1") as never, notification);
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);

        const expected = { ...notification, id: remoteId, sourceId: 1 };

        // 本地：raw → user，raw 仍只有本地 id；user 里本地和远端用同一个全局 id
        await waitFor(() => userPeek(userA, "notification.*.set")?.includes(remoteId) ?? false);
        expect(rawA.peek(rawListKey("notification.set", "A"))).toEqual([globalId("A", "1")]);
        expect(userPeek(userA, "notification.A.set")).toEqual([remoteId]);
        expect(userPeek(userA, `notification.A.set.${remoteId}` as "notification[].set[]")).toEqual(expected);

        // 远端：只进 user
        await waitFor(() => userPeek(userB, "notification.*.set")?.includes(remoteId) ?? false);
        expect(userPeek(userB, `notification.A.set.${remoteId}` as "notification[].set[]")).toEqual(expected);
        expect(rawB.peek(rawListKey("notification.set", "B"))).toBeUndefined();
        expect(rawB.has(`notification.A.set.${remoteId}`)).toBe(false);

        rawA.setData(rawItemKey("notification.set", "A", "1") as never, { ...notification, title: "updated" });
        await waitFor(() => {
            const item = userPeek(userB, `notification.A.set.${remoteId}` as "notification[].set[]");
            return item?.title === "updated";
        });

        rawA.setData(rawListKey("notification.set", "A"), [] as never);
        rawA.deleteData(rawItemKey("notification.set", "A", "1") as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return (ids?.length ?? 0) === 0 && !userB.has(`notification.A.set.${remoteId}`);
        });
        expect(userB.has(`notification.A.set.${remoteId}`)).toBe(false);
    });

    it("空闲订阅集合同步到其他设备但不进对端 raw", async () => {
        const { rawA, rawB, userA, userB } = await createPair();
        const itemKey = rawItemKey("desktop.idle", "A", "p1");
        rawA.setData(rawListKey("desktop.idle", "A") as never, [globalId("A", "p1")] as never);
        rawA.setData(itemKey as never, { time: 0, id: "p1" });
        await waitFor(() => userPeek(userA, "desktop.A.idle")?.includes("A/p1") ?? false);

        rawA.setData(itemKey as never, { time: 12, id: "p1" });
        await waitFor(() => userPeek(userB, itemKey as never)?.time === 12);
        expect(userPeek(userB, itemKey as never)).toEqual({ time: 12, id: "p1" });
        expect(rawB.has(itemKey)).toBe(false);
        expect(rawB.has("desktop.A.idle")).toBe(false);
    });

    it("同一 key 的连续本地观测在广播前合并为最终值", async () => {
        const { rawA, hubB } = await createPair();
        const itemKey = rawItemKey("notification.set", "A", "1");
        const seen: string[] = [];
        hubB.onObservation(itemKey, (event) => {
            const value = event.value as { title?: string } | undefined;
            if (value?.title) seen.push(value.title);
        });

        rawA.setData(itemKey as never, { ...notification, title: "first" });
        rawA.setData(itemKey as never, { ...notification, title: "second" });
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);

        await waitFor(() => seen.includes("second"));
        expect(seen).toEqual(["second"]);
    });

    it("本地 publisher 写 raw 列表不会冲掉 user 里的远端项", async () => {
        const { rawA, rawB, userB } = await createPair();
        const remoteId = "A/1";

        rawA.setData(rawItemKey("notification.set", "A", "1") as never, notification);
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);
        await waitFor(() => userPeek(userB, "notification.*.set")?.includes(remoteId) ?? false);

        rawB.setData(rawItemKey("notification.set", "B", "2") as never, {
            ...notification,
            id: globalId("B", "2"),
            sourceId: 2,
        });
        rawB.setData(rawListKey("notification.set", "B"), [globalId("B", "2")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.length === 2 && ids.includes("B/2") && ids.includes(remoteId);
        });

        rawB.setData(rawItemKey("notification.set", "B", "3") as never, {
            ...notification,
            id: globalId("B", "3"),
            sourceId: 3,
        });
        rawB.setData(rawListKey("notification.set", "B"), [globalId("B", "2"), globalId("B", "3")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.length === 3 && ["B/2", "B/3", remoteId].every((id) => ids.includes(id));
        });
        expect(rawB.peek(rawListKey("notification.set", "B"))).toEqual([globalId("B", "2"), globalId("B", "3")]);
    });

    it("media 的 item 和 play/currentTime 一起同步到 user", async () => {
        const { rawA, userB } = await createPair();
        const uid = "spotify";
        const remoteId = `A/${uid}`;
        rawA.setData(rawItemKey("media.set", "A", "spotify") as never, {
            title: "song",
            cover: "",
            artist: ["artist"],
            duration: 200,
        });
        rawA.setData(`${rawItemKey("media.set", "A", "spotify")}.play` as never, true);
        rawA.setData(rawListKey("media.set", "A"), [globalId("A", uid)] as never);

        await waitFor(() => {
            const ids = userPeek(userB, "media.*.set") as string[] | undefined;
            return ids?.includes(remoteId) ?? false;
        });
        expect(userPeek(userB, `media.A.set.${remoteId}.play` as "media[].set[].play")).toBe(true);

        rawA.setData(`${rawItemKey("media.set", "A", "spotify")}.currentTime` as never, 42);
        await waitFor(
            () => userPeek(userB, `media.A.set.${remoteId}.currentTime` as "media[].set[].currentTime") === 42,
            4000,
        );
    });

    it("媒体 list 更新时先注册动作，UI 立刻取绑定也能控制", async () => {
        const calls: Array<{ uid: string; action: string; value: unknown }> = [];
        const { rawA, userB, userA } = await createPair();
        userA.setSetCallback(`${rawItemKey("media.set", "A", "spotify")}.play` as never, async (value: unknown) => {
            calls.push({ uid: "spotify", action: "play", value });
        });
        let remoteId = "";
        let play: { set?: (value: boolean) => Promise<void> } | undefined;
        // 模拟媒体面板：list 一变就同步取 play 绑定
        const unsub = userGet(userB, "media.*.set").subscribe((ids) => {
            const id = ids.find((item) => item.startsWith("A/"));
            if (!id) return;
            remoteId = id;
            play = userGet(userB, `media.*.set.${id}.play` as "media[].set[].play");
        });

        rawA.setData(rawItemKey("media.set", "A", "spotify") as never, {
            title: "song",
            cover: "",
            artist: ["artist"],
            duration: 200,
        });
        rawA.setData(`${rawItemKey("media.set", "A", "spotify")}.play` as never, true);
        rawA.setData(rawListKey("media.set", "A"), [globalId("A", "spotify")] as never);

        await waitFor(() => remoteId === "A/spotify");
        expect(play?.set).toBeTypeOf("function");
        await play?.set?.(false);
        await waitFor(() => calls.length > 0);
        expect(calls[0]).toEqual({ uid: "spotify", action: "play", value: false });
        unsub();
    });

    it("app.set 应用和快捷动作同步，启动动作路由回属主设备", async () => {
        const launched: Array<{ uid: string; actionId?: string }> = [];
        const { rawA, userB, userA } = await createPair();
        const uid = "foo.desktop";
        const remoteId = `A/${uid}`;
        userA.setSetCallback(`${rawItemKey("app.set", "A", uid)}.launch` as never, async (value: unknown) => {
            const actionId = typeof value === "string" ? value : undefined;
            launched.push({ uid, actionId });
        });
        rawA.setData(rawItemKey("app.set", "A", uid) as never, {
            id: uid,
            desktopFile: uid,
            name: "Foo",
            nameLocal: "Foo",
            comment: "",
            commentLocal: "",
            icon: "",
            exec: "foo",
            actions: [{ id: "new-window", name: "New Window", nameLocal: "新窗口", icon: "", exec: "foo --new" }],
        });
        rawA.setData(rawListKey("app.set", "A"), [globalId("A", uid)] as never);

        await waitFor(() => (userPeek(userB, "app.*.set") as string[] | undefined)?.includes(remoteId) ?? false);
        expect(userPeek(userB, `app.A.set.${remoteId}` as "app[].set[]")?.actions?.[0]?.id).toBe("new-window");

        // 点图标：true 启动应用；点快捷动作：字符串是动作 id
        const launch = userGet(userB, `app.*.set.${remoteId}.launch` as "app[].set[].launch");
        await launch.set?.(true);
        await launch.set?.("new-window");
        await waitFor(() => launched.length === 2);
        expect(launched).toEqual([
            { uid, actionId: undefined },
            { uid, actionId: "new-window" },
        ]);
    });

    it("托盘图标和菜单同步，激活与菜单点击路由回属主设备", async () => {
        const calls: Array<{ kind: "activate" | "menu"; uid: string; menuId?: number }> = [];
        const { rawA, userB, userA } = await createPair();
        const uid = "org.kde.StatusNotifierItem-1";
        const remoteId = `A/${uid}`;
        const trayKey = rawItemKey("tray.set", "A", uid);
        userA.setSetCallback(`${trayKey}.active` as never, async () => {
            calls.push({ kind: "activate", uid });
        });
        userA.setSetCallback(`${trayKey}.menuClick` as never, async (value: unknown) => {
            calls.push({ kind: "menu", uid, menuId: Number(value) });
        });
        rawA.setData(rawItemKey("tray.set", "A", uid) as never, {
            icon: "data:image/png;base64,AA",
            title: "Test Tray",
            itemIsMenu: false,
        });
        rawA.setData(`${rawItemKey("tray.set", "A", uid)}.menu` as never, [
            {
                id: 1,
                type: "standard",
                label: "Open",
                enabled: true,
                visible: true,
                icon: "data:image/png;base64,BB",
                iconUrl: () => Promise.resolve("blob:local-only"),
                click() {},
            },
            {
                id: 2,
                type: "standard",
                label: "More",
                enabled: true,
                visible: true,
                click() {},
                children: [
                    {
                        id: 3,
                        type: "standard",
                        label: "Sub",
                        enabled: true,
                        visible: true,
                        click() {},
                    },
                ],
            },
        ]);
        rawA.setData(rawListKey("tray.set", "A"), [globalId("A", uid)] as never);

        await waitFor(() => (userPeek(userB, "tray.*.set") as string[] | undefined)?.includes(remoteId) ?? false);
        expect(userPeek(userB, `tray.A.set.${remoteId}` as "tray[].set[]")).toMatchObject({
            title: "Test Tray",
            itemIsMenu: false,
        });
        const menu = userPeek(userB, `tray.A.set.${remoteId}.menu` as "tray[].set[].menu");
        expect(menu?.[0]?.icon).toBe("data:image/png;base64,BB");
        expect(menu?.[0]?.click).toBeUndefined();
        expect(menu?.[0]?.iconUrl).toBeUndefined();
        expect(menu?.[1]?.children?.[0]?.id).toBe(3);

        await userGet(userB, `tray.*.set.${remoteId}.active` as "tray[].set[].active").set?.(true);
        await userGet(userB, `tray.A.set.${remoteId}.menuClick` as "tray[].set[].menuClick").set?.(3);
        await waitFor(() => calls.length === 2);
        expect(calls).toEqual([
            { kind: "activate", uid },
            { kind: "menu", uid, menuId: 3 },
        ]);
    });

    it("托盘图标只同步对端可加载的来源", async () => {
        const { rawA, userB } = await createPair();
        const uid = "tray-blob";
        const remoteId = `A/${uid}`;
        rawA.setData(rawItemKey("tray.set", "A", uid) as never, {
            icon: "blob:local-only",
            title: "Blob Tray",
            itemIsMenu: false,
        });
        rawA.setData(`${rawItemKey("tray.set", "A", uid)}.menu` as never, [
            {
                id: 1,
                type: "standard",
                label: "Open",
                enabled: true,
                visible: true,
                icon: "file:///tmp/local-only.png",
                click() {},
            },
        ]);
        rawA.setData(rawListKey("tray.set", "A"), [globalId("A", uid)] as never);

        await waitFor(() => (userPeek(userB, "tray.*.set") as string[] | undefined)?.includes(remoteId) ?? false);
        expect(userPeek(userB, `tray.A.set.${remoteId}` as "tray[].set[]")?.icon).toBe("");
        expect(userPeek(userB, `tray.A.set.${remoteId}.menu` as "tray[].set[].menu")?.[0]?.icon).toBe("");
    });

    it("大托盘图标走 icon 流分块拉取，更新图标后重新拉取", async () => {
        const bytes = new Uint8Array(600 * 1024);
        for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
        const readOffsets: number[] = [];
        const resolvedIds: string[] = [];
        const { rawA, userB, bridgeA } = await createPair();
        bridgeA.app.icon.setResolver((id) => {
            resolvedIds.push(id);
            return {
                mime: "image/png",
                size: bytes.length,
                read: async (offset, length) => {
                    readOffsets.push(offset);
                    return bytes.slice(offset, Math.min(bytes.length, offset + length));
                },
            };
        });
        const uid = "big-icon-tray";
        const remoteId = `A/${uid}`;
        const bigIcon = `data:image/png;base64,${"A".repeat(40 * 1024)}`;
        const bigMenuIcon = `data:image/svg+xml,${"B".repeat(40 * 1024)}`;
        rawA.setData(rawItemKey("tray.set", "A", uid) as never, {
            icon: bigIcon,
            title: "Big Tray",
            itemIsMenu: false,
        });
        rawA.setData(`${rawItemKey("tray.set", "A", uid)}.menu` as never, [
            {
                id: 1,
                type: "standard",
                label: "Open",
                enabled: true,
                visible: true,
                icon: bigMenuIcon,
                click() {},
            },
        ]);
        rawA.setData(rawListKey("tray.set", "A"), [globalId("A", uid)] as never);

        await waitFor(() => {
            const icon = userPeek(userB, `tray.A.set.${remoteId}` as "tray[].set[]")?.icon;
            return typeof icon === "string" && icon.startsWith("blob:");
        });
        const firstUrl = userPeek(userB, `tray.A.set.${remoteId}` as "tray[].set[]")?.icon ?? "";
        const pulled = new Uint8Array(await (await fetch(firstUrl)).arrayBuffer());
        expect(Buffer.from(pulled).equals(Buffer.from(bytes))).toBe(true);
        expect(readOffsets.length).toBeGreaterThan(1);

        await waitFor(() => {
            const icon = userPeek(userB, `tray.A.set.${remoteId}.menu` as "tray[].set[].menu")?.[0]?.icon;
            return typeof icon === "string" && icon.startsWith("blob:");
        });
        expect(
            resolvedIds.some((id) => {
                const ref = parseIconRefId(id);
                return ref?.key === `tray.A.set.A/${uid}` && ref.path.join(".") === "icon";
            }),
        ).toBe(true);
        expect(
            resolvedIds.some((id) => {
                const ref = parseIconRefId(id);
                return ref?.key === `tray.A.set.A/${uid}.menu` && ref.path.join(".") === "0.icon";
            }),
        ).toBe(true);

        // 图标内容变化 → 引用 revision 变化 → 重新拉取并换新 URL
        rawA.setData(rawItemKey("tray.set", "A", uid) as never, {
            icon: `data:image/png;base64,${"C".repeat(40 * 1024)}`,
            title: "Big Tray",
            itemIsMenu: false,
        });
        await waitFor(() => {
            const icon = userPeek(userB, `tray.A.set.${remoteId}` as "tray[].set[]")?.icon;
            return typeof icon === "string" && icon.startsWith("blob:") && icon !== firstUrl;
        });
    });

    it("通知图片、媒体封面和远程应用图标走 icon 流", async () => {
        const bytes = new Uint8Array(320 * 1024);
        for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 7) % 251;
        const resolvedIds: string[] = [];
        const { rawA, userB, bridgeA, bridgeB } = await createPair();
        bridgeA.app.icon.setResolver((id) => {
            resolvedIds.push(id);
            return {
                mime: "image/png",
                size: bytes.length,
                read: async (offset, length) => bytes.slice(offset, Math.min(bytes.length, offset + length)),
            };
        });
        const big = `data:image/png;base64,${"D".repeat(40 * 1024)}`;
        rawA.setData(rawItemKey("notification.set", "A", "1") as never, {
            ...notification,
            appIcon: big,
            image: big,
        });
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);
        rawA.setData(rawItemKey("media.set", "A", "spotify") as never, {
            title: "song",
            cover: big,
            artist: ["artist"],
            duration: 200,
        });
        rawA.setData(rawListKey("media.set", "A"), [globalId("A", "spotify")] as never);

        await waitFor(() => {
            const note = userPeek(userB, "notification.A.set.A/1" as "notification[].set[]");
            const media = userPeek(userB, "media.A.set.A/spotify" as "media[].set[]");
            return !!(
                note?.appIcon.startsWith("blob:") &&
                note?.image?.startsWith("blob:") &&
                media?.cover.startsWith("blob:")
            );
        });
        expect(
            resolvedIds.some((id) => {
                const ref = parseIconRefId(id);
                return ref?.key === "notification.A.set.A/1" && ref.path.join(".") === "appIcon";
            }),
        ).toBe(true);
        expect(
            resolvedIds.some((id) => {
                const ref = parseIconRefId(id);
                return ref?.key === "notification.A.set.A/1" && ref.path.join(".") === "image";
            }),
        ).toBe(true);
        expect(
            resolvedIds.some((id) => {
                const ref = parseIconRefId(id);
                return ref?.key === "media.A.set.A/spotify" && ref.path.join(".") === "cover";
            }),
        ).toBe(true);

        const appIcon = await bridgeB.fetchAppIcon("A", "foo.desktop", 64);
        expect(appIcon?.startsWith("blob:")).toBe(true);
        expect(resolvedIds.some((id) => id === "app-icon:foo.desktop:64")).toBe(true);
        const pulled = new Uint8Array(await (await fetch(appIcon ?? "")).arrayBuffer());
        expect(Buffer.from(pulled).equals(Buffer.from(bytes))).toBe(true);
    });

    it("亮度 item、亮度和远端控制同步到 user", async () => {
        const calls: Array<{ uid: string; value: number }> = [];
        const { rawA, userB, userA } = await createPair();
        const uid = "d1";
        const remoteId = `A/${uid}`;
        const localBrightness = `${rawItemKey("brightness.displays", "A", uid)}.brightness`;
        userA.setSetCallback(localBrightness as never, async (value: unknown) => {
            calls.push({ uid, value: Number(value) });
        });
        const remoteBrightness = `brightness.A.displays.${remoteId}.brightness`;

        rawA.setData(rawItemKey("brightness.displays", "A", "d1") as never, {
            name: "eDP",
            kind: "internal",
            writable: true,
        });
        rawA.setData(localBrightness as never, 50 as never);
        rawA.setData(rawListKey("brightness.displays", "A"), [globalId("A", uid)] as never);

        await waitFor(() => userPeek(userB, remoteBrightness) === 50);
        expect(userPeek(userB, `brightness.A.displays.${remoteId}` as "brightness.displays[]")).toMatchObject({
            name: "eDP",
            kind: "internal",
            writable: true,
        });
        expect(userPeek(userB, remoteBrightness)).toBe(50);

        const wildcardBrightness = `brightness.*.displays.${remoteId}.brightness`;
        const binding = userGet(userB, wildcardBrightness);
        expect(binding.set).toBeTypeOf("function");
        rawA.setData(localBrightness as never, 70 as never);
        await waitFor(() => userPeek(userB, remoteBrightness) === 70);

        await binding.set?.(80);
        await waitFor(() => calls.length > 0);
        expect(calls[0]).toEqual({ uid, value: 80 });
    });

    it("power.devices 的完整 key 在 user 里同步，raw 保持本地", async () => {
        const { rawA, rawB, userB } = await createPair();
        const path = "/org/freedesktop/UPower/devices/battery_BAT0";
        const localKey = rawItemKey("power.devices", "A", path);
        const remoteKey = globalId("A", path);
        const device = {
            name: "BAT0",
            percentage: 80,
            status: "Discharging" as const,
            type: "Battery",
            path,
            primary: true,
            deviceId: "A",
        };

        rawA.setData(localKey as never, device as never);
        rawA.setData(rawListKey("power.devices", "A"), [globalId("A", path)] as never);

        await waitFor(() => {
            const ids = userPeek(userB, "power.*.devices") as string[] | undefined;
            return ids?.includes(remoteKey) ?? false;
        });
        expect(userPeek(userB, `power.A.devices.${remoteKey}` as "power.devices[]")).toEqual(device);
        expect(rawB.peek(rawListKey("power.devices", "B"))).toBeUndefined();
    });

    it("power.devices 设备移除会同步", async () => {
        const { rawA, userB } = await createPair();
        const path = "/org/freedesktop/UPower/devices/headset";
        const localKey = rawItemKey("power.devices", "A", path);
        const remoteKey = globalId("A", path);
        const device = {
            name: "Headset",
            percentage: 60,
            status: "Discharging" as const,
            type: "Headset",
            path,
            primary: false,
            deviceId: "A",
        };

        rawA.setData(localKey as never, device as never);
        rawA.setData(rawListKey("power.devices", "A"), [globalId("A", path)] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "power.*.devices") as string[] | undefined;
            return ids?.includes(remoteKey) ?? false;
        });

        rawA.setData(rawListKey("power.devices", "A"), [] as never);
        rawA.deleteData(localKey as never);
        await waitFor(() => {
            const ids = userPeek(userB, "power.*.devices") as string[] | undefined;
            return !(ids?.includes(remoteKey) ?? false) && !userB.has(`power.A.devices.${remoteKey}`);
        });
    });

    it("断开设备后清空该设备同步来的远端条目", async () => {
        const { rawA, userB, connectB } = await createPair();
        const path = "/org/freedesktop/UPower/devices/battery_BAT0";
        const localKey = rawItemKey("power.devices", "A", path);
        const remoteKey = globalId("A", path);

        rawA.setData(localKey as "power.devices[]", {
            name: "BAT0",
            percentage: 80,
            status: "Discharging" as const,
            type: "Battery",
            path,
            primary: true,
            deviceId: "A",
        });
        rawA.setData(rawListKey("power.devices", "A"), [globalId("A", path)] as never);
        await waitFor(() => userPeek(userB, "power.*.devices")?.includes(remoteKey) ?? false);

        await connectB.disconnect("A");
        await waitFor(() => {
            const ids = userPeek(userB, "power.*.devices") as string[] | undefined;
            return !(ids?.includes(remoteKey) ?? false) && !userB.has(remoteKey);
        });
    });

    it("UI 订阅者收到 undefined 抛错不妨碍断开清理", async () => {
        const { rawA, userB, connectB } = await createPair();
        const displayId = "d1";
        const itemKey = `brightness.A.displays.A/${displayId}`;
        const brightnessKey = `${itemKey}.brightness`;
        const devicePath = "/org/freedesktop/UPower/devices/headset";
        const powerId = `A/${encodeURIComponent(devicePath)}`;
        const powerKey = `power.A.devices.${powerId}`;

        rawA.setData(rawItemKey("brightness.displays", "A", displayId) as never, {
            name: "eDP",
            kind: "internal",
            writable: true,
        });
        rawA.setData(`${rawItemKey("brightness.displays", "A", displayId)}.brightness` as never, 50 as never);
        rawA.setData(rawListKey("brightness.displays", "A"), [globalId("A", displayId)] as never);
        rawA.setData(rawItemKey("power.devices", "A", devicePath) as never, {
            name: "Headset",
            percentage: 60,
            status: "Discharging" as const,
            type: "Headset",
            path: devicePath,
            primary: false,
            deviceId: "A",
        });
        rawA.setData(rawListKey("power.devices", "A"), [globalId("A", devicePath)] as never);

        await waitFor(() => userB.has(brightnessKey) && userB.has(powerKey));
        expect(userB.has("brightness.A.displays")).toBe(true);
        expect(userB.has("power.A.devices")).toBe(true);

        // 模拟仍有 UI 直接读取 item：收到 undefined 会抛错
        const unsubscribe = userGet(userB, itemKey as "brightness.displays[]").getAndSubscribe((value) => {
            if (!value) throw new Error("item removed");
        });

        await connectB.disconnect("A");
        await waitFor(
            () =>
                !userB.has(itemKey) &&
                !userB.has(brightnessKey) &&
                !userB.has(powerKey) &&
                !userB.has("brightness.A.displays") &&
                !userB.has("power.A.devices") &&
                !(userPeek(userB, "power.*.devices") as string[] | undefined)?.includes(powerId),
        );
        unsubscribe();
    });

    it("建立桥之前已有的通知也能快照到新节点", async () => {
        const existing = {
            ...notification,
            id: globalId("A", "7"),
            sourceId: 7,
            title: "before bridge",
        };
        const { userB } = await createPair(actions, actions, (rawA) => {
            rawA.setData(rawItemKey("notification.set", "A", "7") as never, existing);
            rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "7")] as never);
        });
        const remoteId = "A/7";

        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.includes(remoteId) ?? false;
        });
        expect(userPeek(userB, `notification.A.set.${remoteId}` as "notification[].set[]")).toEqual({
            ...existing,
            id: remoteId,
        });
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
        expect(rawB.peek(rawListKey("notification.set", "B"))).toBeUndefined();
        off();
    });

    it("远端通知删除动作发回源设备", async () => {
        let deleted = "";
        const { rawA, userB, userA } = await createPair();
        userA.setSetCallback(`${rawItemKey("notification.set", "A", "1")}.delete` as never, async () => {
            deleted = "1";
        });
        rawA.setData(rawItemKey("notification.set", "A", "1") as never, notification);
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.includes("A/1") ?? false;
        });

        const binding = userGet(userB, "notification.*.set.A/1.delete" as "notification[].set[].delete");
        expect(binding.set).toBeTypeOf("function");
        await binding.set?.(true);
        await waitFor(() => deleted === "1");
    });

    it("远端动作只在属主操作边界产生 remote 意图，本机转发侧不产生意图", async () => {
        let deleted = "";
        const { rawA, userB, userA, hubA, hubB, connectB } = await createPair();
        const ownerIntents: Array<{ key: string; origin: unknown }> = [];
        const senderIntents: unknown[] = [];
        const observations: Array<{ source: string; key: string }> = [];
        userA.setSetCallback(`${rawItemKey("notification.set", "A", "1")}.delete` as never, async () => {
            deleted = "1";
        });
        hubA.onIntent("notification.A.set.A/1.delete", (intent) => {
            ownerIntents.push({ key: intent.key, origin: intent.origin });
        });
        hubB.onIntent("*", (intent) => senderIntents.push(intent));
        hubB.onObservation("notification.A.set.A/1", (event) => {
            observations.push({ source: event.source, key: event.key });
        });

        rawA.setData(rawItemKey("notification.set", "A", "1") as never, notification);
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "1")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.includes("A/1") ?? false;
        });
        expect(observations.some((event) => event.source === "remote")).toBe(true);

        const binding = userGet(userB, "notification.*.set.A/1.delete" as "notification[].set[].delete");
        await binding.set?.(true);
        await waitFor(() => deleted === "1");
        expect(ownerIntents).toEqual([
            {
                key: "notification.A.set.A/1.delete",
                origin: { kind: "remote", from: connectB.getId() },
            },
        ]);
        expect(senderIntents).toEqual([]);
    });

    it("通知 item 先于 list 到达也能补发", async () => {
        const { rawA, userB } = await createPair();
        rawA.setData(rawItemKey("notification.set", "A", "2") as never, {
            ...notification,
            id: globalId("A", "2"),
            sourceId: 2,
        });
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "2")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.includes("A/2") ?? false;
        });
        expect(userPeek(userB, "notification.A.set.A/2" as "notification[].set[]")).toMatchObject({
            id: "A/2",
            sourceId: 2,
        });
    });

    it("通知 hints 里的 bigint 也能同步", async () => {
        const { rawA, userB } = await createPair();
        const withBigint = {
            ...notification,
            id: globalId("A", "9"),
            sourceId: 9,
            hints: { "sender-pid": 4242n },
        };
        rawA.setData(rawItemKey("notification.set", "A", "9") as never, withBigint);
        rawA.setData(rawListKey("notification.set", "A"), [globalId("A", "9")] as never);
        await waitFor(() => {
            const ids = userPeek(userB, "notification.*.set") as string[] | undefined;
            return ids?.includes("A/9") ?? false;
        });
        expect(userPeek(userB, "notification.A.set.A/9" as "notification[].set[]")).toMatchObject({
            title: "hello",
        });
        expect(String(userPeek(userB, "notification.A.set.A/9" as "notification[].set[]")?.hints?.["sender-pid"])).toBe(
            "4242",
        );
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
                rawB?.setData(rawItemKey("clipboard.set", "B", id) as never, {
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
                rawB?.setData(rawListKey("clipboard.set", "B"), [
                    ...((rawB.peek(rawListKey("clipboard.set", "B")) as string[]) ?? []),
                    globalId("B", id),
                ] as never);
                return id;
            },
        };

        const pair = await createPair(actionsA, actionsB);
        rawB = pair.rawB;
        store.set("cb-1", new Map([["text/plain", new TextEncoder().encode("hello")]]));

        pair.rawA.setData(rawItemKey("clipboard.set", "A", "cb-1") as never, {
            id: "cb-1",
            mimes: ["text/plain"],
            text: "hello",
            appid: "test",
            seat: "seat0",
            time: 1,
            kind: "clipboard",
            size: 5,
        });
        pair.rawA.setData(rawListKey("clipboard.set", "A"), [globalId("A", "cb-1")] as never);

        await waitFor(() => store.has("B-local-1"));
        expect(new TextDecoder().decode(store.get("B-local-1")?.get("text/plain"))).toBe("hello");
        expect(origins.get("B-local-1")).toBe("A");
        await sleep(100);
        expect(pair.rawA.peek(rawListKey("clipboard.set", "A"))).toEqual([globalId("A", "cb-1")]);
    });

    it("clipboard 广播使用虚拟路径，拉取响应带 paths", async () => {
        const store = new Map<string, Map<string, Uint8Array>>();
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        let received: { mimes: string[]; bytes: Map<string, Uint8Array>; origin: string; paths?: string[] } | undefined;

        const actionsA: InterconnectActions = {
            ...actions,
            clipboardRead(uid, mime) {
                return store.get(uid)?.get(mime);
            },
            shareClipboardText(text) {
                return text.replace("/home/a/photo.jpg", "/photos/photo.jpg");
            },
            shareClipboardMime(mime, data) {
                if (mime !== "text/plain" || !decoder.decode(data).includes("/home/a/photo.jpg")) return undefined;
                return { data: encoder.encode("/photos/photo.jpg"), paths: ["/photos/photo.jpg"] };
            },
        };
        const actionsB: InterconnectActions = {
            ...actions,
            clipboardApply(mimes, bytes, origin, paths) {
                received = { mimes, bytes: new Map(bytes), origin, paths };
                return "B-local";
            },
        };

        const pair = await createPair(actionsA, actionsB);
        store.set("cb-1", new Map([["text/plain", encoder.encode("/home/a/photo.jpg")]]));
        pair.rawA.setData(rawItemKey("clipboard.set", "A", "cb-1") as never, {
            id: "cb-1",
            mimes: ["text/plain"],
            text: "/home/a/photo.jpg",
            appid: "test",
            seat: "seat0",
            time: 1,
            kind: "clipboard",
            size: 18,
        });
        pair.rawA.setData(rawListKey("clipboard.set", "A"), [globalId("A", "cb-1")] as never);

        await waitFor(() => !!received);
        expect(decoder.decode(received?.bytes.get("text/plain"))).toBe("/photos/photo.jpg");
        expect(received?.paths).toEqual(["/photos/photo.jpg"]);
        expect(received?.origin).toBe("A");

        const remote = userPeek(pair.userB, "clipboard.A.set.A/cb-1");
        expect(remote?.text).toBe("/photos/photo.jpg");
    });

    it("桌面虚拟屏、窗口和导航状态同步，聚焦动作回到属主设备", async () => {
        const viewState = { currentScreen: "A/view-1", focusedWindow: "A/win-1" };
        let focusedUid = "";
        let focusedValue: unknown;
        let remoteViewState: unknown;
        const actionsA: InterconnectActions = {
            ...actions,
            desktopViewStateSnapshot() {
                return viewState;
            },
        };
        const actionsB: InterconnectActions = {
            ...actions,
            desktopViewState(_deviceId, state) {
                remoteViewState = state;
            },
        };
        const pair = await createPair(actionsA, actionsB);
        pair.userA.setSetCallback("desktop.A.windows.A/win-1.focus" as never, async (value: unknown) => {
            focusedUid = "win-1";
            focusedValue = value;
        });

        pair.rawA.setData(rawItemKey("desktop.virtualScreens", "A", "view-1") as never, {
            id: "A/view-1",
            index: 0,
            kind: "workspace",
            windowIds: ["A/win-1"],
        });
        pair.rawA.setData(rawItemKey("desktop.windows", "A", "win-1") as never, {
            id: "A/win-1",
            title: "终端",
            appId: "foot",
            kind: "wayland",
        });
        pair.rawA.setData(rawListKey("desktop.virtualScreens", "A"), [globalId("A", "view-1")] as never);
        pair.rawA.setData(rawListKey("desktop.windows", "A"), [globalId("A", "win-1")] as never);

        await waitFor(
            () =>
                !!userPeek(pair.userB, "desktop.A.windows.A/win-1") &&
                ((userPeek(pair.userB, "desktop.A.virtualScreens") as string[] | undefined)?.includes("A/view-1") ??
                    false),
        );
        expect(userPeek(pair.userB, "desktop.A.virtualScreens")).toEqual(["A/view-1"]);
        expect(userPeek(pair.userB, "desktop.A.virtualScreens.A/view-1")).toMatchObject({
            windowIds: ["A/win-1"],
        });
        expect(remoteViewState).toEqual(viewState);

        await userGet(pair.userB, "desktop.A.windows.A/win-1.focus").set?.(true);
        await waitFor(() => focusedUid === "win-1");
        expect(focusedValue).toBe(true);
    });
});
