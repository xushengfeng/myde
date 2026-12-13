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
