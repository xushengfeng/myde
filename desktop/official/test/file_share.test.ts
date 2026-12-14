import { constants, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nativefs } from "../../../src/sys_api/nativefs";
import { OverlayShareFs, type ShareExport } from "../src/share_fs";

describe("share overlay", () => {
    let base: string;
    let photos: string;
    let outside: string;
    let files: nativefs;

    beforeAll(() => {
        base = mkdtempSync(join(tmpdir(), "myde-share-"));
        photos = join(base, "photos");
        outside = mkdtempSync(join(tmpdir(), "myde-share-outside-"));
        mkdirSync(photos);
        writeFileSync(join(base, "a.txt"), "hello");
        writeFileSync(join(photos, "p.jpg"), "photo");
        writeFileSync(join(outside, "secret.txt"), "secret");
        symlinkSync(join(outside, "secret.txt"), join(base, "escape"));
        files = new nativefs({});
    });

    afterAll(() => {
        rmSync(base, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
    });

    function create(exports: ShareExport[]) {
        return new OverlayShareFs({ nativefs: files, exports: () => exports });
    }

    it("exports a directory at the device root", async () => {
        const fs = create([{ localPath: base, remotePath: "/", writable: true }]);
        expect((await fs.stat("/"))?.kind).toBe("directory");
        const names = (await fs.list("/")).map((entry) => entry.name);
        expect(names).toContain("a.txt");
        expect(names).toContain("photos");
        expect(names).not.toContain("escape");
        expect(await fs.stat("/escape")).toBeNull();

        const opened = await fs.open("/a.txt", constants.O_RDWR);
        expect(new TextDecoder().decode(await fs.read(opened.fh, 0, 5))).toBe("hello");
        await fs.write(opened.fh, 0, new TextEncoder().encode("HELLO"));
        await fs.release(opened.fh);
        expect(readFileSync(join(base, "a.txt"), "utf8")).toBe("HELLO");

        await fs.mkdir("/new", 0o755);
        const created = await fs.create("/new/x", 0o644, constants.O_WRONLY);
        await fs.write(created.fh, 0, new TextEncoder().encode("x"));
        await fs.release(created.fh);
        await fs.rename("/new/x", "/new/y");
        expect((await fs.list("/new")).map((entry) => entry.name)).toEqual(["y"]);
        await fs.unlink("/new/y");
        await fs.rmdir("/new");
        await fs.dispose();
    });

    it("overlays nested exports and enforces per-export permissions", async () => {
        const fs = create([
            { localPath: base, remotePath: "/", writable: false },
            { localPath: photos, remotePath: "/photos", writable: true },
        ]);
        const root = await fs.list("/");
        expect(root.find((entry) => entry.name === "photos")?.stat.mode & 0o200).toBe(0o200);
        expect((await fs.stat("/photos"))?.mode & 0o200).toBe(0o200);

        await expect(fs.open("/a.txt", constants.O_WRONLY)).rejects.toMatchObject({ code: "EROFS" });
        const opened = await fs.open("/photos/p.jpg", constants.O_RDONLY);
        await fs.release(opened.fh);

        await expect(fs.rmdir("/photos")).rejects.toMatchObject({ code: "EBUSY" });
        await fs.mkdir("/photos/sub", 0o755);
        await expect(fs.rename("/photos/sub", "/sub")).rejects.toMatchObject({ code: "EXDEV" });
        await fs.rmdir("/photos/sub");
        await fs.dispose();
    });

    it("synthesizes intermediate directories and keeps them read-only", async () => {
        const fs = create([{ localPath: photos, remotePath: "/work/shared", writable: true }]);
        expect((await fs.stat("/work"))?.kind).toBe("directory");
        expect((await fs.list("/work")).map((entry) => entry.name)).toEqual(["shared"]);
        expect((await fs.stat("/work/shared"))?.kind).toBe("directory");
        expect((await fs.list("/work/shared")).map((entry) => entry.name)).toEqual(["p.jpg"]);

        await expect(fs.mkdir("/work/x")).rejects.toMatchObject({ code: "EROFS" });
        await expect(fs.create("/work/x", 0o644, constants.O_WRONLY)).rejects.toMatchObject({ code: "EROFS" });
        await expect(fs.rmdir("/work")).rejects.toMatchObject({ code: "EBUSY" });
        await expect(fs.rmdir("/work/shared")).rejects.toMatchObject({ code: "EBUSY" });
        await fs.dispose();
    });

    it("skips exports that no longer exist", async () => {
        const fs = create([
            { localPath: join(base, "gone"), remotePath: "/gone", writable: true },
            { localPath: photos, remotePath: "/photos", writable: false },
        ]);
        expect(await fs.stat("/gone")).toBeNull();
        expect((await fs.list("/")).map((entry) => entry.name)).toEqual(["photos"]);
        await fs.dispose();
    });
});
