import { describe, expect, it } from "vitest";
import { createHub } from "../../src/hub";
import { createLidPowerPolicy } from "../../src/policies";
import { Registry } from "../../src/registry";

type Raw = {
    "power.devA.lidClosed": boolean;
    "power.profile.devA"?: string;
};

const LID = "power.devA.lidClosed";
const PROFILE = "power.profile.devA";

function setup(initial: { lidClosed?: boolean; profile?: string } = {}) {
    const raw = new Registry<Raw>();
    raw.setData(LID, initial.lidClosed ?? false);
    if (initial.profile !== undefined) raw.setData(PROFILE, initial.profile);
    const hub = createHub({ raw });
    const lid = createLidPowerPolicy(hub, { deviceId: "devA" });
    return { raw, hub, lid };
}

describe("lid power policy", () => {
    it("switches to power-saver on close and restores on open", () => {
        const { raw, hub } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        expect(hub.store.get(PROFILE)).toBe("power-saver");
        expect(hub.get(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        expect(hub.store.get(PROFILE)).toBe("balanced");
        expect(hub.get(PROFILE)).toBe("balanced");
    });

    it("keeps the user's choice made while the lid is closed", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData(LID, true);

        hub.userSet(PROFILE, "performance");
        expect(hub.get(PROFILE)).toBe("performance");

        raw.setData(LID, false);
        expect(hub.get(PROFILE)).toBe("performance");
    });

    it("ignores the ui.mirror copy of the raw profile", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData(LID, true);

        // ui.mirror 把 daemon 回报的 profile 写进 user，不应被当成用户改过
        const mirror = hub.scope("ui.mirror", { writes: [`user.${PROFILE}`] });
        mirror.set(`user.${PROFILE}`, "power-saver");

        raw.setData(LID, false);
        expect(hub.store.get(PROFILE)).toBe("balanced");
    });

    it("does not stomp another policy that changed the profile while closed", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData(LID, true);

        const ai = hub.scope("ai", { writes: [`store.${PROFILE}`] });
        ai.set(PROFILE, "performance");

        raw.setData(LID, false);
        expect(hub.get(PROFILE)).toBe("performance");
    });

    it("handles a lid that is already closed at startup", () => {
        const { raw, hub } = setup({ lidClosed: true, profile: "balanced" });

        expect(hub.store.get(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        expect(hub.get(PROFILE)).toBe("balanced");
    });

    it("waits for the profile to become available after the lid is closed", () => {
        const { raw, hub } = setup({ lidClosed: true });

        expect(hub.store.get(PROFILE)).toBeUndefined();

        raw.setData(PROFILE, "balanced");
        expect(hub.store.get(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        expect(hub.get(PROFILE)).toBe("balanced");
    });

    it("ignores an empty profile at startup", () => {
        const { raw, hub } = setup({ lidClosed: true, profile: "" });

        expect(hub.store.get(PROFILE)).toBeUndefined();

        raw.setData(PROFILE, "balanced");
        expect(hub.store.get(PROFILE)).toBe("power-saver");
    });

    it("does not take over after the user changes while waiting for the profile", () => {
        const { raw, hub } = setup({ lidClosed: true });

        hub.userSet(PROFILE, "performance");
        raw.setData(PROFILE, "balanced");

        expect(hub.store.get(PROFILE)).toBeUndefined();
        expect(hub.get(PROFILE)).toBe("performance");
    });

    it("is idempotent for repeated lid events", () => {
        const { raw, hub, lid } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        raw.setData(LID, true);
        expect(lid.scope.ns("mem").get("active")).toBe(true);
        expect(hub.store.get(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        raw.setData(LID, false);
        expect(lid.scope.ns("mem").get("active")).toBe(false);
        expect(hub.get(PROFILE)).toBe("balanced");
    });
});
