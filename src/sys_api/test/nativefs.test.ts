import { constants, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

describe("nativefs root", () => {
    let base: string;
    let outside: string;

    beforeAll(() => {
        base = mkdtempSync(join(tmpdir(), "myde-nativefs-root-"));
        outside = mkdtempSync(join(tmpdir(), "myde-nativefs-outside-"));
        mkdirSync(join(base, "dir"));
        writeFileSync(join(base, "a.txt"), "hello");
        writeFileSync(join(outside, "secret.txt"), "secret");
        symlinkSync(join(base, "a.txt"), join(base, "link"));
        symlinkSync(join(outside, "secret.txt"), join(base, "escape"));
        symlinkSync(join(outside, "secret.txt"), join(base, "write-through"));
    });

    afterAll(() => {
        rmSync(base, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
    });

    it("lists and stats inside the root, following safe symlinks", async () => {
        const root = await new nativefs({}).root(base);
        expect((await root.stat(""))?.kind).toBe("directory");
        expect((await root.stat("a.txt"))?.kind).toBe("file");
        expect((await root.stat("link"))?.size).toBe(5);
        expect(await root.stat("escape")).toBeNull();
        expect(await root.stat("missing")).toBeNull();

        const names = (await root.list("")).map((entry) => entry.name);
        expect(names).toContain("a.txt");
        expect(names).toContain("dir");
        expect(names).toContain("link");
        expect(names).not.toContain("escape");
        expect(((await root.list("")).find((entry) => entry.name === "a.txt")?.stat.mode ?? 0) & 0o170000).toBe(
            0o100000,
        );
        await root.dispose();
    });

    it("reads and writes through file handles", async () => {
        const root = await new nativefs({}).root(base);
        const fh = await root.open("a.txt", constants.O_RDONLY);
        const data = await root.read(fh, 1, 4);
        expect(new TextDecoder().decode(data)).toBe("ello");
        await root.close(fh);

        const created = await root.create("new.txt", 0o644, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
        expect(await root.write(created.fh, 0, new TextEncoder().encode("hi"))).toBe(2);
        await root.close(created.fh);
        expect(readFileSync(join(base, "new.txt"), "utf8")).toBe("hi");

        await root.truncate("new.txt", 1);
        expect(readFileSync(join(base, "new.txt"), "utf8")).toBe("h");
        await root.unlink("new.txt");
        await root.dispose();
    });

    it("creates directories, renames and removes them", async () => {
        const root = await new nativefs({}).root(base);
        await root.mkdir("sub", 0o755);
        const created = await root.create("sub/x", 0o644, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
        await root.close(created.fh);
        await root.rename("sub/x", "sub/y");
        expect((await root.list("sub")).map((entry) => entry.name)).toEqual(["y"]);
        await root.unlink("sub/y");
        await root.rmdir("sub");
        expect(await root.stat("sub")).toBeNull();
        await root.dispose();
    });

    it("allows the filesystem root as a share root", async () => {
        const root = await new nativefs({}).root("/");
        expect((await root.stat("etc"))?.kind).toBe("directory");
        await root.dispose();
    });

    it("rejects paths and symlinks outside the root", async () => {
        const root = await new nativefs({}).root(base);
        await expect(root.stat("../outside")).rejects.toMatchObject({ code: "EACCES" });
        await expect(root.open("../outside", constants.O_RDONLY)).rejects.toMatchObject({ code: "EACCES" });
        await expect(root.open("escape", constants.O_RDONLY)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(root.create("write-through", 0o644, constants.O_WRONLY)).rejects.toBeDefined();
        expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
        await expect(root.unlink("escape")).resolves.toBeUndefined();
        expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
        await root.dispose();
    });
});
