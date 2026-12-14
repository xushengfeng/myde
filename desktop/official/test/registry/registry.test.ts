import { describe, expect, it } from "vitest";
import { Registry } from "../../src/registry";

describe("subscribers", () => {
    it("单个订阅者抛错不影响写入和其他订阅者", () => {
        const registry = new Registry<{ a: number }>();
        const seen: number[] = [];
        const errors: unknown[][] = [];
        const originalError = console.error;
        console.error = (...args: unknown[]) => {
            errors.push(args);
        };
        try {
            registry.setData("a", 0);
            registry.get("a").getAndSubscribe((v) => {
                if (v === 1) throw new Error("boom");
            });
            registry.get("a").getAndSubscribe((v) => seen.push(v));
            registry.setData("a", 1);
        } finally {
            console.error = originalError;
        }
        expect(registry.peek("a")).toBe(1);
        expect(seen).toEqual([0, 1]);
        expect(errors).toHaveLength(1);
    });
});

describe("build var id", () => {
    it("build", () => {
        const r = new Registry<{ "a[].b[].c": number }>();
        expect(r.buildVarId("a[].b[].c", ["1", "2"])).toEqual("a.1.b.2.c");
    });
    it("build err", () => {
        const r = new Registry<{ "a[].b[].c": number }>();
        expect(r.buildVarId("a[].b[].c", ["1"])).toEqual("a[].b[].c");
    });
    it("build err2", () => {
        const r = new Registry<{ "a[].b[].c": number }>();
        expect(r.buildVarId("a[].b[].c", [])).toEqual("a[].b[].c");
    });
});

describe("wildcard keys", () => {
    it("集合 key 聚合所有设备并随设备集合更新", () => {
        const r = new Registry<Record<string, unknown>>();
        r.setData("notification.A.set", ["A/1"]);
        r.setData("notification.A.set.A/1", { title: "a" });
        expect(r.peek("notification.*.set")).toEqual(["A/1"]);
        expect(r.peek("notification.*.set.A/1")).toEqual({ title: "a" });

        const seen: unknown[] = [];
        const unsub = r.get("notification.*.set").getAndSubscribe((v) => seen.push(v));
        r.setData("notification.B.set", ["B/2"]);
        expect(r.peek("notification.*.set")).toEqual(["A/1", "B/2"]);
        expect(seen).toEqual([["A/1"], ["A/1", "B/2"]]);

        r.deleteData("notification.A.set");
        expect(r.peek("notification.*.set")).toEqual(["B/2"]);
        expect(seen).toEqual([["A/1"], ["A/1", "B/2"], ["B/2"]]);
        unsub();
    });

    it("item 和 action wildcard 匹配具体设备 key", async () => {
        const r = new Registry<Record<string, unknown>>();
        const calls: unknown[] = [];
        r.setSetCallback("notification.A.set.A/1.delete", async () => {
            calls.push("deleted");
        });
        r.setData("notification.A.set.A/1", { title: "a" });
        expect(r.peek("notification.*.set.A/1")).toEqual({ title: "a" });
        expect(r.has("notification.*.set.A/1")).toBe(true);

        const binding = r.get("notification.*.set.A/1.delete");
        expect(binding.set).toBeTypeOf("function");
        await binding.set?.(true);
        expect(calls).toEqual(["deleted"]);
    });

    it("wildcard key 是只读视图", () => {
        const r = new Registry<Record<string, unknown>>();
        expect(() => r.setData("notification.*.set", [])).toThrow();
        expect(() => r.deleteData("notification.*.set")).toThrow();
    });
});
