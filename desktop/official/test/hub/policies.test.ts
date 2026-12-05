import { describe, expect, it } from "vitest";
import { createHub } from "../../src/hub";
import { createLidPowerPolicy } from "../../src/policies";
import { Registry } from "../../src/registry";

type Raw = {
    "power.lidClosed": boolean;
    "power.profile"?: string;
};

function setup(initial: { lidClosed?: boolean; profile?: string } = {}) {
    const raw = new Registry<Raw>();
    raw.setData("power.lidClosed", initial.lidClosed ?? false);
    if (initial.profile !== undefined) raw.setData("power.profile", initial.profile);
    const hub = createHub({ raw });
    const lid = createLidPowerPolicy(hub);
    return { raw, hub, lid };
}

describe("lid power policy", () => {
    it("switches to power-saver on close and restores on open", () => {
        const { raw, hub } = setup({ profile: "balanced" });

        raw.setData("power.lidClosed", true);
        expect(hub.store.get("power.profile")).toBe("power-saver");
        expect(hub.get("power.profile")).toBe("power-saver");

        raw.setData("power.lidClosed", false);
        expect(hub.store.get("power.profile")).toBe("balanced");
        expect(hub.get("power.profile")).toBe("balanced");
    });

    it("keeps the user's choice made while the lid is closed", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData("power.lidClosed", true);

        hub.userSet("power.profile", "performance");
        expect(hub.get("power.profile")).toBe("performance");

        raw.setData("power.lidClosed", false);
        expect(hub.get("power.profile")).toBe("performance");
    });

    it("ignores the ui.mirror copy of the raw profile", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData("power.lidClosed", true);

        // ui.mirror 把 daemon 回报的 profile 写进 user，不应被当成用户改过
        const mirror = hub.scope("ui.mirror", { writes: ["user.power.profile"] });
        mirror.set("user.power.profile", "power-saver");

        raw.setData("power.lidClosed", false);
        expect(hub.store.get("power.profile")).toBe("balanced");
    });

    it("does not stomp another policy that changed the profile while closed", () => {
        const { raw, hub } = setup({ profile: "balanced" });
        raw.setData("power.lidClosed", true);

        const ai = hub.scope("ai", { writes: ["store.power.profile"] });
        ai.set("power.profile", "performance");

        raw.setData("power.lidClosed", false);
        expect(hub.get("power.profile")).toBe("performance");
    });

    it("handles a lid that is already closed at startup", () => {
        const { raw, hub } = setup({ lidClosed: true, profile: "balanced" });

        expect(hub.store.get("power.profile")).toBe("power-saver");

        raw.setData("power.lidClosed", false);
        expect(hub.get("power.profile")).toBe("balanced");
    });

    it("waits for the profile to become available after the lid is closed", () => {
        const { raw, hub } = setup({ lidClosed: true });

        expect(hub.store.get("power.profile")).toBeUndefined();

        raw.setData("power.profile", "balanced");
        expect(hub.store.get("power.profile")).toBe("power-saver");

        raw.setData("power.lidClosed", false);
        expect(hub.get("power.profile")).toBe("balanced");
    });

    it("ignores an empty profile at startup", () => {
        const { raw, hub } = setup({ lidClosed: true, profile: "" });

        expect(hub.store.get("power.profile")).toBeUndefined();

        raw.setData("power.profile", "balanced");
        expect(hub.store.get("power.profile")).toBe("power-saver");
    });

    it("does not take over after the user changes while waiting for the profile", () => {
        const { raw, hub } = setup({ lidClosed: true });

        hub.userSet("power.profile", "performance");
        raw.setData("power.profile", "balanced");

        expect(hub.store.get("power.profile")).toBeUndefined();
        expect(hub.get("power.profile")).toBe("performance");
    });

    it("is idempotent for repeated lid events", () => {
        const { raw, hub, lid } = setup({ profile: "balanced" });

        raw.setData("power.lidClosed", true);
        raw.setData("power.lidClosed", true);
        expect(lid.scope.ns("mem").get("active")).toBe(true);
        expect(hub.store.get("power.profile")).toBe("power-saver");

        raw.setData("power.lidClosed", false);
        raw.setData("power.lidClosed", false);
        expect(lid.scope.ns("mem").get("active")).toBe(false);
        expect(hub.get("power.profile")).toBe("balanced");
    });
});
