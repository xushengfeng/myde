import { constants } from "node:fs";
import {
    mkdir,
    mkdtemp,
    readdir,
    readFile,
    readlink,
    rename,
    rm,
    rmdir,
    stat,
    statfs,
    symlink,
    truncate,
    unlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FuseFileSystem, FuseStat } from "myde-fuse";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fuse } from "../fuse";

const DIR = 0o040000;
const FILE = 0o100000;

interface Entry {
    dir: boolean;
    data: Buffer;
    target?: string;
}

function fileError(code: string): Error {
    return Object.assign(new Error(code), { code });
}

function createFs(files: Map<string, Entry>): FuseFileSystem {
    const get = (path: string) => files.get(path);
    const statOf = (path: string): FuseStat | null => {
        const entry = get(path);
        if (!entry) return null;
        return {
            mode: entry.dir ? DIR | 0o755 : entry.target !== undefined ? 0o120000 | 0o777 : FILE | 0o644,
            size: entry.data.length,
            nlink: entry.dir ? 2 : 1,
        };
    };

    return {
        getattr(_ctx, path) {
            return statOf(path);
        },
        readdir(_ctx, path) {
            if (!get(path)?.dir) throw fileError("ENOTDIR");
            return [...files.keys()]
                .filter((key) => key !== "/" && dirname(key) === path)
                .map((key) => key.slice(key.lastIndexOf("/") + 1));
        },
        open(_ctx, path, flags) {
            const entry = get(path);
            if (!entry) throw fileError("ENOENT");
            if (entry.dir) throw fileError("EISDIR");
            if (flags & constants.O_TRUNC) entry.data = Buffer.alloc(0);
            return {};
        },
        read(_ctx, path, _fh, offset, size) {
            const entry = path ? get(path) : undefined;
            if (!entry) throw fileError("ENOENT");
            return entry.data.subarray(offset, offset + size);
        },
        write(_ctx, path, _fh, offset, data) {
            let entry = path ? get(path) : undefined;
            if (!entry) {
                entry = { dir: false, data: Buffer.alloc(0) };
                if (path) files.set(path, entry);
            }
            const next = Buffer.alloc(Math.max(entry.data.length, offset + data.length));
            entry.data.copy(next);
            Buffer.from(data).copy(next, offset);
            entry.data = next;
            return data.length;
        },
        create(_ctx, path) {
            files.set(path, { dir: false, data: Buffer.alloc(0) });
            return { stat: statOf(path) ?? { mode: FILE | 0o644 } };
        },
        mkdir(_ctx, path) {
            files.set(path, { dir: true, data: Buffer.alloc(0) });
            return statOf(path);
        },
        unlink(_ctx, path) {
            files.delete(path);
        },
        rmdir(_ctx, path) {
            files.delete(path);
        },
        symlink(_ctx, path, target) {
            files.set(path, { dir: false, data: Buffer.alloc(0), target });
            return statOf(path);
        },
        readlink(_ctx, path) {
            const target = get(path)?.target;
            if (target === undefined) throw fileError("EINVAL");
            return target;
        },
        statfs() {
            return { bsize: 4096, blocks: 32, bfree: 16, bavail: 16 };
        },
        rename(_ctx, path, newPath) {
            const entry = get(path);
            if (!entry) throw fileError("ENOENT");
            files.delete(path);
            files.set(newPath, entry);
        },
        setattr(_ctx, path, _fh, attrs) {
            const entry = path ? get(path) : undefined;
            if (!entry) throw fileError("ENOENT");
            if (attrs.size !== undefined) {
                const next = Buffer.alloc(attrs.size);
                entry.data.copy(next, 0, 0, Math.min(entry.data.length, attrs.size));
                entry.data = next;
            }
            return statOf(path as string);
        },
    };
}

const environment = new fuse({}).checkEnvironment();
const run = environment.available;

describe.runIf(run)("fuse", { timeout: 30_000 }, () => {
    let root = "";
    let mountpoint = "";
    let api: fuse | undefined;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "myde-fuse-test-"));
        api = new fuse({ XDG_RUNTIME_DIR: root });
        const files = new Map<string, Entry>([
            ["/", { dir: true, data: Buffer.alloc(0) }],
            ["/hello.txt", { dir: false, data: Buffer.from("hello world\n") }],
        ]);
        const volume = await api.mount({ name: "test", fs: createFs(files) });
        mountpoint = volume.mountpoint;
    });

    afterAll(async () => {
        await api?.destroy();
        if (root) await rm(root, { recursive: true, force: true });
    });

    it("lists and reads", async () => {
        expect(await readdir(mountpoint)).toEqual(["hello.txt"]);
        expect(await readFile(join(mountpoint, "hello.txt"), "utf8")).toBe("hello world\n");
        expect((await stat(join(mountpoint, "hello.txt"))).size).toBe(12);
    });

    it("writes and truncates", async () => {
        await writeFile(join(mountpoint, "hello.txt"), "HELLO");
        expect(await readFile(join(mountpoint, "hello.txt"), "utf8")).toBe("HELLO");
        await truncate(join(mountpoint, "hello.txt"), 2);
        expect(await readFile(join(mountpoint, "hello.txt"), "utf8")).toBe("HE");
    });

    it("creates, renames and removes", async () => {
        await writeFile(join(mountpoint, "new.txt"), "new file");
        expect(await readFile(join(mountpoint, "new.txt"), "utf8")).toBe("new file");

        await mkdir(join(mountpoint, "dir"));
        await rename(join(mountpoint, "new.txt"), join(mountpoint, "dir/moved.txt"));
        expect(await readdir(join(mountpoint, "dir"))).toEqual(["moved.txt"]);
        expect(await readFile(join(mountpoint, "dir/moved.txt"), "utf8")).toBe("new file");

        await unlink(join(mountpoint, "dir/moved.txt"));
        await rmdir(join(mountpoint, "dir"));
        expect(await readdir(mountpoint)).not.toContain("dir");
    });

    it("supports symlinks, statfs and ENOENT", async () => {
        await symlink(join(mountpoint, "hello.txt"), join(mountpoint, "link"));
        expect(await readlink(join(mountpoint, "link"))).toBe(join(mountpoint, "hello.txt"));
        expect((await statfs(mountpoint)).bsize).toBe(4096);
        await expect(readFile(join(mountpoint, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("reports the mount in list()", () => {
        const mounts = api?.list() ?? [];
        expect(mounts).toHaveLength(1);
        expect(mounts[0]?.mountpoint).toBe(mountpoint);
        expect(mounts[0]?.name).toBe("test");
        expect(mounts[0]?.created).toBe(true);
    });
});
