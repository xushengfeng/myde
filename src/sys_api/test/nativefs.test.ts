import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nativefs } from "../nativefs";

describe("nativefs namespace", () => {
    let root: string;

    beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), "myde-nativefs-"));
    });

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
    });

    function store(name = "official") {
        return new nativefs({ XDG_STATE_HOME: root }).namespace(name);
    }

    it("writes, appends, reads, lists and removes files", async () => {
        const space = store();
        expect(space.root).toBe(join(root, "myde", "official"));

        await space.writeText("perf/a.json", '{"a":1}');
        await space.appendText("perf/a.json", "\n");
        expect(await space.readText("perf/a.json")).toBe('{"a":1}\n');

        const listing = await space.list("perf");
        expect(listing.entries.map((entry) => entry.name)).toEqual(["a.json"]);
        expect(listing.entries[0].size).toBeGreaterThan(0);

        await space.remove("perf/a.json");
        expect(await space.readText("perf/a.json")).toBeNull();
    });

    it("rejects paths outside the namespace", async () => {
        const space = store();
        await expect(space.writeText("../escape.txt", "x")).rejects.toThrow();
        await expect(space.writeText("/tmp/escape.txt", "x")).rejects.toThrow();
        await expect(space.readText("perf/../../escape.txt")).rejects.toThrow();
    });

    it("rejects invalid namespace names", () => {
        expect(() => new nativefs().namespace("../official")).toThrow();
        expect(() => new nativefs().namespace("official/other")).toThrow();
        expect(() => new nativefs().namespace("Official")).toThrow();
    });
});
