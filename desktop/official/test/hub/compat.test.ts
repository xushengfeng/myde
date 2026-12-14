import { describe, expect, it } from "vitest";
import { createHub } from "../../src/hub";
import { createLidPowerPolicy } from "../../src/policies";
import { Registry } from "../../src/registry";
import type { RegistrySchema, UserRegistrySchema } from "../../src/registry_schema";
import { createUserKeyMapper, makeUserId, parseUserId, userIdLocal } from "../../src/user_registry_keys";

describe("user registry id 规则", () => {
    it("共享集合 id 是全网唯一 <deviceId>/<localId>", () => {
        const id = makeUserId("devA", "/org/freedesktop/UPower/devices/BAT0");
        expect(id).toBe("devA/%2Forg%2Ffreedesktop%2FUPower%2Fdevices%2FBAT0");
        expect(parseUserId(id)).toEqual({
            deviceId: "devA",
            localId: "/org/freedesktop/UPower/devices/BAT0",
        });
        expect(makeUserId("devA", "42")).toBe("devA/42");
        expect(parseUserId("devA/42")).toEqual({ deviceId: "devA", localId: "42" });
        expect(userIdLocal("devA/org.mpris.MediaPlayer2.spotify")).toBe("org.mpris.MediaPlayer2.spotify");
    });

    it("旧本地 key 与 user key 双向对应", () => {
        const mapper = createUserKeyMapper("devA");
        const pairs: Array<[string, string]> = [
            ["power.profile", "power.profile.devA"],
            ["power.battery", "power.battery.devA"],
            ["power.battery.charging", "power.battery.charging.devA"],
            ["power.profiles", "power.profiles.devA"],
            ["power.profiles.balanced", "power.profiles.devA.balanced"],
            ["wifi.enabled", "wifi.devA.enabled"],
            ["wifi.accessPoints", "wifi.devA.accessPoints"],
            ["wifi.accessPoints.home", "wifi.devA.accessPoints.home"],
            ["volume.output.default.volume", "volume.devA.output.default.volume"],
            ["time.hour", "time.devA.hour"],
            ["notification.list", "notification.list"],
            ["notification.list.42", "notification.list.devA/42"],
            ["notification.list.42.delete", "notification.list.devA/42.delete"],
            ["app.list.foo.desktop.launch", "app.list.devA/foo.desktop.launch"],
            ["power.devices./org/path", "power.devices.devA/%2Forg%2Fpath"],
        ];
        for (const [legacy, userKey] of pairs) {
            expect(mapper.toUserKey(legacy)).toBe(userKey);
            expect(mapper.fromUserKey(userKey)).toBe(legacy);
        }
        expect(mapper.fromUserKey("notification.list.devB/42")).toBeUndefined();
        expect(mapper.fromUserKey("wifi.devB.enabled")).toBeUndefined();
    });
});

describe("hub user 兼容", () => {
    function setup() {
        const raw = new Registry<RegistrySchema>();
        const user = new Registry<UserRegistrySchema>();
        raw.setData("power.profile", "balanced");
        raw.setData("wifi.enabled", true);
        raw.setData("wifi.accessPoints.home" as "wifi.accessPoints[]", { ssid: "home", connected: true });
        raw.setData("wifi.accessPoints", ["wifi.accessPoints.home"] as never);
        const mapper = createUserKeyMapper("devA");
        const hub = createHub({
            raw,
            user,
            userCompat: {
                toUserKey: mapper.toUserKey,
                fromUserKey: mapper.fromUserKey,
                mirrorRaw: {
                    keys: ["power.profile", "wifi.enabled"],
                    lists: ["wifi.accessPoints"],
                    origin: "ui.mirror",
                },
            },
        });
        return { raw, user, hub };
    }

    it("raw 镜像到 id 化 user key，并保持镜像 origin", () => {
        const { raw, user, hub } = setup();
        expect(user.peek("power.profile.devA")).toBe("balanced");
        expect(user.peek("wifi.devA.enabled")).toBe(true);
        expect(user.peek("wifi.devA.accessPoints")).toEqual(["home"]);
        expect(user.peek("wifi.devA.accessPoints.home" as "wifi[].accessPoints[]")).toEqual({
            ssid: "home",
            connected: true,
        });

        const events: Array<{ value: unknown; origin: string }> = [];
        const scope = hub.scope("observer", { reads: ["user.power.profile"] });
        scope.on("user.power.profile", (value, event) => events.push({ value, origin: event.origin }));

        raw.setData("power.profile", "performance");
        expect(user.peek("power.profile.devA")).toBe("performance");
        expect(events).toEqual([{ value: "performance", origin: "ui.mirror" }]);
    });

    it("既有策略通过 hub 兼容读写 user 新 key", () => {
        const { raw, user, hub } = setup();
        raw.setData("power.lidClosed", false);
        createLidPowerPolicy(hub);

        raw.setData("power.lidClosed", true);
        expect(hub.store.get("power.profile")).toBe("power-saver");

        hub.userSet("power.profile", "performance");
        expect(user.peek("power.profile.devA")).toBe("performance");

        raw.setData("power.lidClosed", false);
        expect(hub.get("power.profile")).toBe("performance");
    });

    it("hub 旧 key 读写映射到 user 新 key", () => {
        const { raw, user, hub } = setup();
        hub.userSet("power.profile", "performance");
        expect(user.peek("power.profile.devA")).toBe("performance");
        expect(hub.get("power.profile")).toBe("performance");

        const scope = hub.scope("policy", { writes: ["store.power.profile", "user.power.profile"] });
        scope.set("user.power.profile", "power-saver");
        expect(user.peek("power.profile.devA")).toBe("power-saver");
        expect(hub.explain("power.profile").user).toEqual({ has: true, value: "power-saver" });

        raw.setData("power.profile", "balanced");
        expect(user.peek("power.profile.devA")).toBe("balanced");
        expect(hub.explain("power.profile").effectiveFrom).toBe("user");
    });
});
