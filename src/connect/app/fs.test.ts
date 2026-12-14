import { describe, expect, it } from "vitest";
import { createConnectPair } from "../test_utils";
import type { FsEntry, FsProvider, FsSetAttr, FsStat } from "./index";
import { createAppClient } from "./index";

const DIR = 0o040000;
const FILE = 0o100000;

function statOf(kind: "file" | "directory", size: number): FsStat {
    return {
        kind,
        mode: (kind === "file" ? FILE : DIR) | 0o644,
        size,
        mtimeMs: 1,
        atimeMs: 1,
        ctimeMs: 1,
        nlink: 1,
        ino: 1,
        blocks: 0,
        blksize: 4096,
        rdev: 0,
    };
}

function createMemoryProvider() {
    const files = new Map<string, Uint8Array>([["/a.txt", new TextEncoder().encode("hello")]]);
    const dirs = new Set(["/", "/sub"]);
    const handles = new Map<number, { path: string; writable: boolean }>();
    let nextHandle = 1;

    const exists = (path: string) => files.has(path) || dirs.has(path);
    const parent = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
    const children = (path: string): FsEntry[] => {
        const prefix = path === "/" ? "/" : `${path}/`;
        const names = new Map<string, FsEntry>();
        for (const file of files.keys()) {
            if (!file.startsWith(prefix)) continue;
            const name = file.slice(prefix.length).split("/")[0];
            if (!name) continue;
            names.set(name, { name, stat: statOf("file", files.get(file)!.length) });
        }
        for (const dir of dirs) {
            if (dir === path || !dir.startsWith(prefix)) continue;
            const name = dir.slice(prefix.length).split("/")[0];
            if (name) names.set(name, { name, stat: statOf("directory", 0) });
        }
        return [...names.values()];
    };

    const provider: FsProvider = {
        async stat(path) {
            if (dirs.has(path)) return statOf("directory", 0);
            const data = files.get(path);
            return data ? statOf("file", data.length) : null;
        },
        async list(path) {
            if (!dirs.has(path)) throw Object.assign(new Error("ENOTDIR"), { code: "ENOTDIR" });
            return children(path);
        },
        async open(path, flags) {
            if (dirs.has(path)) throw Object.assign(new Error("EISDIR"), { code: "EISDIR" });
            if (!files.has(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            const fh = nextHandle++;
            handles.set(fh, { path, writable: (flags & 3) !== 0 });
            return { fh };
        },
        async read(fh, offset, size) {
            const handle = handles.get(fh);
            if (!handle) throw Object.assign(new Error("EBADF"), { code: "EBADF" });
            return (files.get(handle.path) ?? new Uint8Array(0)).slice(offset, offset + size);
        },
        async write(fh, offset, data) {
            const handle = handles.get(fh);
            if (!handle) throw Object.assign(new Error("EBADF"), { code: "EBADF" });
            const current = files.get(handle.path) ?? new Uint8Array(0);
            const next = new Uint8Array(Math.max(current.length, offset + data.length));
            next.set(current);
            next.set(data, offset);
            files.set(handle.path, next);
            return data.length;
        },
        async release(fh) {
            handles.delete(fh);
        },
        async create(path, _mode, _flags) {
            if (!dirs.has(parent(path))) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            files.set(path, new Uint8Array(0));
            const fh = nextHandle++;
            handles.set(fh, { path, writable: true });
            return { fh, stat: statOf("file", 0) };
        },
        async mkdir(path) {
            if (exists(path)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
            dirs.add(path);
            return statOf("directory", 0);
        },
        async unlink(path) {
            if (!files.delete(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
        async rmdir(path) {
            if (!dirs.delete(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        },
        async rename(from, to) {
            const data = files.get(from);
            if (!data) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
            files.delete(from);
            files.set(to, data);
        },
        async setattr(path, attrs: FsSetAttr) {
            if (attrs.size !== undefined) {
                const current = files.get(path);
                if (!current) return null;
                const next = new Uint8Array(attrs.size);
                next.set(current.slice(0, attrs.size));
                files.set(path, next);
            }
            return await provider.stat(path);
        },
        async statfs() {
            return {
                blocks: 100,
                bfree: 50,
                bavail: 50,
                files: 10,
                ffree: 5,
                bsize: 4096,
                namelen: 255,
                frsize: 4096,
            };
        },
        async access(path) {
            return exists(path);
        },
    };

    return { provider, files, dirs };
}

describe("connect fs", () => {
    it("serves stat/list/read/write between two peers", async () => {
        const { a, b } = await createConnectPair();
        const appA = createAppClient(a);
        const appB = createAppClient(b);
        await Promise.all([appA.ensurePeer("B"), appB.ensurePeer("A")]);

        const { provider, files } = createMemoryProvider();
        appB.fs.serve((from) => (from === "A" ? provider : undefined));

        expect(appA.fs.client.supports("B")).toBe(true);
        expect((await appA.fs.client.stat("B", "/a.txt"))?.size).toBe(5);
        expect(await appA.fs.client.stat("B", "/missing")).toBeNull();

        const entries = await appA.fs.client.list("B", "/");
        expect(entries.map((entry) => entry.name).sort()).toEqual(["a.txt", "sub"]);

        const opened = await appA.fs.client.open("B", "/a.txt", 2);
        const chunk = await appA.fs.client.read("B", opened.fh, 1, 3);
        expect(new TextDecoder().decode(chunk)).toBe("ell");
        await appA.fs.client.write("B", opened.fh, 0, new TextEncoder().encode("HELLO"));
        await appA.fs.client.release("B", opened.fh);
        expect(new TextDecoder().decode(files.get("/a.txt"))).toBe("HELLO");

        await appA.fs.client.mkdir("B", "/new", 0o755);
        await appA.fs.client.rename("B", "/a.txt", "/new/b.txt");
        expect(files.has("/new/b.txt")).toBe(true);
        await appA.fs.client.unlink("B", "/new/b.txt");
        await appA.fs.client.rmdir("B", "/new");
        expect(files.has("/new/b.txt")).toBe(false);
    });

    it("returns errno codes and refuses unknown providers", async () => {
        const { a, b } = await createConnectPair();
        const appA = createAppClient(a);
        const appB = createAppClient(b);
        await Promise.all([appA.ensurePeer("B"), appB.ensurePeer("A")]);

        const { provider } = createMemoryProvider();
        appB.fs.serve((from) => (from === "A" ? provider : undefined));

        await expect(appA.fs.client.stat("B", "/nope.txt")).resolves.toBeNull();
        await expect(appA.fs.client.open("B", "/nope.txt", 0)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(appA.fs.client.list("B", "/a.txt")).rejects.toMatchObject({ code: "ENOTDIR" });

        appB.fs.serve(() => undefined);
        await expect(appA.fs.client.stat("B", "/a.txt")).rejects.toMatchObject({ code: "ENOENT" });
    });
});
