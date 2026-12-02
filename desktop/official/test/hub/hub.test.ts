import { describe, expect, it } from "vitest";
import { createHub } from "../../src/hub";
import { Registry } from "../../src/registry";

type Raw = {
    lidClosed: boolean;
    "power.profile": string;
    "time.second"?: number;
};

function setup() {
    const raw = new Registry<Raw>();
    raw.setData("lidClosed", false);
    raw.setData("power.profile", "balanced");
    const user = new Registry<Raw>();
    const hub = createHub({ raw, user });
    return { raw, user, hub };
}

describe("layer wrap", () => {
    it("reads raw / user / store and resolves effective", () => {
        const { raw, hub } = setup();
        expect(hub.raw.get("power.profile")).toBe("balanced");
        expect(hub.get("power.profile")).toBe("balanced");

        hub.userSet("power.profile", "performance");
        expect(hub.user.get("power.profile")).toBe("performance");
        // store 还没值，effective 先落到 user
        expect(hub.get("power.profile")).toBe("performance");

        const scope = hub.scope("ui", { writes: ["store.power.profile"] });
        scope.set("power.profile", "power-saver");
        expect(hub.store.get("power.profile")).toBe("power-saver");
        expect(hub.get("power.profile")).toBe("power-saver");
        expect(hub.get("store.power.profile")).toBe("power-saver");
        expect(hub.get("user.power.profile")).toBe("performance");
        expect(raw.peek("power.profile")).toBe("balanced");
    });

    it("lets a newer user write win over store", () => {
        const { hub } = setup();
        const scope = hub.scope("ui", { writes: ["store.power.profile"] });

        scope.set("power.profile", "power-saver");
        expect(hub.get("power.profile")).toBe("power-saver");
        expect(hub.explain("power.profile").effectiveFrom).toBe("store");

        hub.userSet("power.profile", "performance");
        expect(hub.user.get("power.profile")).toBe("performance");
        expect(hub.get("power.profile")).toBe("performance");
        expect(hub.explain("power.profile").effectiveFrom).toBe("user");

        // 策略之后再写 store，又成为更新的值
        scope.set("power.profile", "balanced");
        expect(hub.get("power.profile")).toBe("balanced");
    });

    it("explains the three layers and writers/readers", () => {
        const { hub } = setup();
        const scope = hub.scope("lid.power", {
            reads: ["raw.lidClosed"],
            writes: ["store.power.profile"],
        });
        scope.on("raw.lidClosed", () => {});
        scope.set("power.profile", "power-saver");

        const explain = hub.explain("power.profile");
        expect(explain.raw).toEqual({ has: true, value: "balanced" });
        expect(explain.store).toEqual({ has: true, value: "power-saver" });
        expect(explain.effective).toBe("power-saver");
        expect(explain.writers).toContain("lid.power");
        expect(explain.readers).toEqual([]);

        const lidExplain = hub.explain("raw.lidClosed");
        expect(lidExplain.readers).toContain("lid.power");
    });
});

describe("callback dispatch", () => {
    it("routes raw events to scopes and records the resulting store change", () => {
        const { raw, hub } = setup();
        const seen: unknown[] = [];
        const scope = hub.scope("lid.power", {
            reads: ["raw.lidClosed"],
            writes: ["store.power.profile"],
        });
        scope.on("raw.lidClosed", (closed) => {
            seen.push(closed);
            scope.set("power.profile", closed ? "power-saver" : "balanced");
        });

        raw.setData("lidClosed", true);

        expect(seen).toEqual([true]);
        expect(hub.store.get("power.profile")).toBe("power-saver");
        const entries = hub.history("power.profile");
        expect(entries).toHaveLength(1);
        expect(entries[0].cause).toBe("raw.lidClosed");
        expect(entries[0].changes).toEqual([
            { key: "power.profile", from: undefined, to: "power-saver", origin: "lid.power", source: "store" },
        ]);
    });

    it("routes user writes to scopes", () => {
        const { hub } = setup();
        const seen: unknown[] = [];
        const scope = hub.scope("lid.power", {
            reads: ["user.power.profile"],
            writes: ["store.power.profile"],
        });
        scope.on("user.power.profile", (value) => {
            seen.push(value);
            scope.set("power.profile", value);
        });

        hub.userSet("power.profile", "performance");

        expect(seen).toEqual(["performance"]);
        expect(hub.store.get("power.profile")).toBe("performance");
        expect(hub.history("user.power.profile")).toHaveLength(1);
    });

    it("does not deliver a scope its own writes", () => {
        const { hub } = setup();
        const calls: string[] = [];
        const a = hub.scope("a", { writes: ["store.x"] });
        const b = hub.scope("b");
        a.on("store.x", () => calls.push("a"));
        b.on("store.x", () => calls.push("b"));

        a.set("x", 1);

        expect(calls).toEqual(["b"]);
    });

    it("cascades store writes through other scopes", () => {
        const { hub } = setup();
        const a = hub.scope("a", { writes: ["store.x"] });
        const b = hub.scope("b", { reads: ["store.x"], writes: ["store.y"] });
        b.on("store.x", (value) => b.set("y", Number(value) + 1));

        a.set("x", 1);

        expect(hub.store.get("y")).toBe(2);
        const entries = hub.history("y");
        expect(entries).toHaveLength(1);
        expect(entries[0].changes.map((change) => change.key)).toEqual(["x", "y"]);
    });

    it("stops mutual recursion at maxSteps", () => {
        const { hub } = setup();
        const a = hub.scope("a", { reads: ["store.y"], writes: ["store.x"] });
        const b = hub.scope("b", { reads: ["store.x"], writes: ["store.y"] });
        a.on("store.y", (value) => a.set("x", Number(value) + 1));
        b.on("store.x", (value) => b.set("y", Number(value) + 1));

        a.set("x", 1);

        const entry = hub.history().at(-1);
        expect(entry?.rejected.some((rejection) => rejection.reason === "max-steps")).toBe(true);
    });

    it("does not dispatch unchanged values", () => {
        const { raw, hub } = setup();
        let count = 0;
        const scope = hub.scope("counter", { reads: ["raw.lidClosed"] });
        scope.on("raw.lidClosed", () => count++);

        raw.setData("lidClosed", true);
        raw.setData("lidClosed", true);

        expect(count).toBe(1);
    });

    it("disposes a scope and its subscriptions", () => {
        const { raw, hub } = setup();
        const seen: unknown[] = [];
        const scope = hub.scope("lid.power", { reads: ["raw.lidClosed"] });
        scope.on("raw.lidClosed", (closed) => seen.push(closed));
        scope.dispose();

        raw.setData("lidClosed", true);

        expect(seen).toEqual([]);
        expect(hub.scopes()).toEqual([]);
        expect(() => scope.set("x", 1)).toThrow("scope disposed");
    });
});

describe("permissions", () => {
    it("defaults writes to store only", () => {
        const { hub } = setup();
        const scope = hub.scope("free");

        scope.set("x", 1);
        expect(hub.store.get("x")).toBe(1);
        expect(() => scope.set("raw.lidClosed", true)).toThrow("cannot write raw.lidClosed");
        expect(() => scope.set("user.power.profile", "performance")).toThrow("cannot write user.power.profile");
    });

    it("can write raw and user when declared", () => {
        const { raw, hub } = setup();
        const scope = hub.scope("bridge", { writes: ["raw.lidClosed", "user.power.profile"] });

        scope.set("raw.lidClosed", true);
        scope.set("user.power.profile", "performance");

        expect(raw.peek("lidClosed")).toBe(true);
        expect(hub.user.get("power.profile")).toBe("performance");
        expect(hub.get("power.profile")).toBe("performance");
        expect(hub.explain("power.profile").effectiveFrom).toBe("user");
        expect(hub.history("user.power.profile")[0].changes[0]).toMatchObject({
            key: "power.profile",
            origin: "bridge",
            source: "user",
        });
    });

    it("does not loop when a scope writes raw", () => {
        const { hub } = setup();
        const seen: unknown[] = [];
        let self = 0;
        const writer = hub.scope("bridge", { reads: ["raw.lidClosed"], writes: ["raw.lidClosed"] });
        const observer = hub.scope("observer", { reads: ["raw.lidClosed"] });
        writer.on("raw.lidClosed", () => self++);
        observer.on("raw.lidClosed", (value) => seen.push(value));

        writer.set("raw.lidClosed", true);

        expect(self).toBe(0);
        expect(seen).toEqual([true]);
    });

    it("rejects reads and writes outside the scope", () => {
        const { raw, hub } = setup();
        const scope = hub.scope("lid.power", {
            reads: ["raw.lidClosed"],
            writes: ["store.power.profile"],
        });

        expect(() => scope.on("raw.power.profile", () => {})).toThrow("cannot read");
        expect(() => scope.set("other", 1)).toThrow("cannot write");
        expect(() => scope.set("raw.lidClosed", true)).toThrow("cannot write raw.lidClosed");

        scope.on("raw.lidClosed", () => {
            scope.set("other", 1);
        });
        raw.setData("lidClosed", true);

        const entry = hub.history("raw.lidClosed")[0];
        expect(entry.rejected.some((rejection) => rejection.reason === "callback-error")).toBe(true);
        expect(entry.rejected.some((rejection) => rejection.reason === "write-denied")).toBe(true);
    });

    it("records callback errors without breaking other scopes", () => {
        const { raw, hub } = setup();
        const good = hub.scope("good", { reads: ["raw.lidClosed"], writes: ["store.ok"] });
        const bad = hub.scope("bad", { reads: ["raw.lidClosed"] });
        good.on("raw.lidClosed", () => good.set("ok", true));
        bad.on("raw.lidClosed", () => {
            throw new Error("boom");
        });

        raw.setData("lidClosed", true);

        expect(hub.store.get("ok")).toBe(true);
        const entry = hub.history("raw.lidClosed")[0];
        expect(entry.rejected.some((rejection) => rejection.reason === "callback-error")).toBe(true);
    });
});

describe("namespaces", () => {
    it("prefixes keys and isolates memory", () => {
        const { hub } = setup();
        const scope = hub.scope("lid.power", { writes: ["store.lid.power.*"] });
        const mem = scope.ns("mem");

        mem.set("active", true);
        mem.set("restore", "balanced");

        expect(hub.store.get("lid.power.mem.active")).toBe(true);
        expect(mem.get("active")).toBe(true);
        expect(mem.has("restore")).toBe(true);
        expect(mem.keys().sort()).toEqual(["active", "restore"]);

        mem.delete("restore");
        expect(mem.has("restore")).toBe(false);
    });

    it("uses the scope id as the default namespace", () => {
        const { hub } = setup();
        const scope = hub.scope("lid.power", { writes: ["store.lid.power.*"] });
        scope.ns().set("active", true);
        expect(hub.store.get("lid.power.active")).toBe(true);
    });
});

describe("history", () => {
    it("filters by key and limits entries", () => {
        const { raw, hub } = setup();
        const scope = hub.scope("lid.power", {
            reads: ["raw.lidClosed"],
            writes: ["store.power.profile"],
        });
        scope.on("raw.lidClosed", (closed) => scope.set("power.profile", closed ? "power-saver" : "balanced"));

        raw.setData("lidClosed", true);
        raw.setData("lidClosed", false);

        expect(hub.history("power.profile")).toHaveLength(2);
        expect(hub.history("power.profile", 1)).toHaveLength(1);
        expect(hub.history("raw.lidClosed")).toHaveLength(2);
        expect(hub.history("nothing")).toHaveLength(0);
    });

    it("can skip high-frequency keys", () => {
        const raw = new Registry<Raw>();
        raw.setData("lidClosed", false);
        const hub = createHub({
            raw,
            record: ({ key }) => key !== "lidClosed" && key !== "time.second",
        });
        const scope = hub.scope("lid.power", {
            reads: ["raw.lidClosed"],
            writes: ["store.power.profile"],
        });
        scope.on("raw.lidClosed", (closed) => scope.set("power.profile", closed ? "power-saver" : "balanced"));

        raw.setData("time.second", 1);
        raw.setData("lidClosed", true);

        expect(hub.history("power.profile")).toHaveLength(1);
        expect(hub.history("raw.time.second")).toHaveLength(0);
    });
});
