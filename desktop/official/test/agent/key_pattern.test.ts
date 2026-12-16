import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FilterEngine, type FilterTrigger } from "../../agent/pi/filter_engine";
import { matchesKeyPattern } from "../../src/key_pattern";
import { Registry } from "../../src/registry";

const cleanups: Array<() => void> = [];

afterEach(() => {
    while (cleanups.length > 0) cleanups.pop()?.();
});

describe("key pattern matching", () => {
    it("treats * as one dot-free segment", () => {
        expect(matchesKeyPattern("power.battery.*", "power.battery.c459m3kz")).toBe(true);
        expect(matchesKeyPattern("power.battery.*", "power.battery.charging.c459m3kz")).toBe(false);
        expect(matchesKeyPattern("power.battery.*", "power.battery.present.c459m3kz")).toBe(false);
        expect(matchesKeyPattern("power.*.devices", "power.c459m3kz.devices")).toBe(true);
        expect(matchesKeyPattern("power.*.devices", "power.c459m3kz.devices.c459m3kz/x")).toBe(false);
    });

    it("matches literal item ids containing dots while wildcard stays on device", () => {
        expect(
            matchesKeyPattern("app.*.set.devA/org.kde.konsole.launch", "app.devB.set.devA/org.kde.konsole.launch"),
        ).toBe(true);
        expect(matchesKeyPattern("app.*.set.*.launch", "app.devA.set.devA/org.kde.konsole.launch")).toBe(false);
    });

    it("escapes regex metacharacters and preserves catch-all *", () => {
        expect(matchesKeyPattern("search.*.provider.devA/a+b.results", "search.devB.provider.devA/a+b.results")).toBe(
            true,
        );
        expect(matchesKeyPattern("search.*.provider.devA/a+b.results", "search.devB.provider.devA/abbb.results")).toBe(
            false,
        );
        expect(matchesKeyPattern("*", "power.battery.c459m3kz")).toBe(true);
        expect(matchesKeyPattern("power.battery.c459m3kz", "power.battery.c459m3kz")).toBe(true);
    });

    it("registry wildcard aggregation does not capture charging/present keys", () => {
        const registry = new Registry<Record<string, unknown>>();
        registry.setData("power.battery.present.devA", true);
        registry.setData("power.battery.charging.devA", false);
        registry.setData("power.battery.devA", 18);
        expect(registry.peek("power.battery.*")).toBe(18);
        expect(registry.has("power.battery.*")).toBe(true);
    });
});

describe("filter wildcard watch", () => {
    it("evaluates concrete matching keys and provides snapshot values", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "myde-filter-pattern-"));
        cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
        const triggers: FilterTrigger[] = [];
        const engine = new FilterEngine({
            dir,
            onTrigger: (trigger) => triggers.push(trigger),
        });
        engine.load();
        engine.writeRule({
            name: "battery wildcard",
            watch: ["power.battery.*"],
            code: `module.exports = {
                handle({ event, values, state }) {
                    if (event.initial) return { state };
                    const next = { count: (state.count ?? 0) + 1 };
                    return {
                        state: next,
                        emit: { text: "low", data: { key: event.key, value: event.value, values, count: next.count } },
                    };
                },
            };`,
        });

        engine.handleValue("power.battery.devA", true, 18, 100);
        engine.handleValue("power.battery.charging.devA", true, false, 101);
        engine.handleValue("power.battery.present.devA", true, true, 102);

        expect(triggers).toHaveLength(1);
        expect(triggers[0].data).toEqual({
            key: "power.battery.devA",
            value: 18,
            values: { "power.battery.*": 18 },
            count: 1,
        });
        expect(engine.watchesKey("power.battery.devA")).toBe(true);
        expect(engine.watchesKey("power.battery.charging.devA")).toBe(false);
    });
});
