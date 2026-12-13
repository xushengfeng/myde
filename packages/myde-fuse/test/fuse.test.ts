import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkEnvironment, type FuseFileSystem, FuseMode, type FuseVolume, mount } from "../src/index";

const environment = checkEnvironment();

describe.runIf(environment.available)("myde-fuse", { timeout: 30_000 }, () => {
    let root = "";
    let mountpoint = "";
    let volume: FuseVolume | undefined;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), "myde-fuse-pkg-"));
        mountpoint = join(root, "mnt");
        await mkdir(mountpoint);

        const data = Buffer.from("hello\n");
        const fs: FuseFileSystem = {
            getattr(_ctx, path) {
                if (path === "/") return { mode: FuseMode.Directory | 0o755, nlink: 2 };
                if (path === "/hello.txt") return { mode: FuseMode.File | 0o644, size: data.length };
                return null;
            },
            readdir(_ctx, path) {
                return path === "/" ? ["hello.txt"] : [];
            },
            read(_ctx, path, _fh, offset, size) {
                if (path !== "/hello.txt") throw new Error("ENOENT");
                return data.subarray(offset, offset + size);
            },
        };

        volume = await mount(mountpoint, fs, { fsName: "myde-fuse-test" });
    });

    afterAll(async () => {
        await volume?.unmount(true);
        if (root) await rm(root, { recursive: true, force: true });
    });

    it("mounts and serves files", async () => {
        expect(await readdir(mountpoint)).toEqual(["hello.txt"]);
        expect(await readFile(join(mountpoint, "hello.txt"), "utf8")).toBe("hello\n");
    });
});
