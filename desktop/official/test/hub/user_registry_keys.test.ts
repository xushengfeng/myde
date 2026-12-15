import { describe, expect, it } from "vitest";
import {
    makeUserId,
    parseUserId,
    sharedCollectionKey,
    sharedItemKey,
    sharedLocalItemKey,
    userIdLocal,
} from "../../src/user_registry_keys";

describe("registry id 规则", () => {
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

    it("共享集合 key 统一带设备 id", () => {
        expect(sharedCollectionKey("notification.list", "devA")).toBe("notification.devA.set");
        expect(sharedItemKey("notification.list", "devA", "devA/42", ".delete")).toBe(
            "notification.devA.set.devA/42.delete",
        );
        expect(sharedLocalItemKey("app.list", "devA", "foo.desktop", ".launch")).toBe(
            "app.devA.set.devA/foo.desktop.launch",
        );
        expect(sharedCollectionKey("power.devices", "devA")).toBe("power.devA.devices");
        expect(sharedItemKey("brightness.displays", "devA", makeUserId("devA", "d1"), ".brightness")).toBe(
            "brightness.devA.displays.devA/d1.brightness",
        );
    });
});
