import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppClient } from "../../../src/connect/app";
import { createConnectPair } from "../../../src/connect/test_utils";
import type { FuseVolume } from "../../../src/sys_api/fuse";
import { fuse } from "../../../src/sys_api/fuse";
import { nativefs } from "../../../src/sys_api/nativefs";
import { DeviceTree, FileShareManager } from "../src/file_share";

const environment = new fuse({}).checkEnvironment();

describe.skipIf(!environment.available)("device tree mount", () => {
    let base: string;
    let share: string;
    let mountpoint: string;
    let volume: FuseVolume | undefined;

    beforeAll(() => {
        base = mkdtempSync(join(tmpdir(), "myde-file-share-"));
        share = join(base, "share");
        mountpoint = join(base, "devices");
        mkdirSync(share);
        writeFileSync(join(share, "a.txt"), "hello");
        mkdirSync(join(share, "sub"));
    });

    afterAll(async () => {
        if (volume) await volume.unmount(true).catch(() => {});
        rmSync(base, { recursive: true, force: true });
    });

    it("mounts a peer tree, writes through, and fails offline devices with EIO", async () => {
        const { a, b } = await createConnectPair();
        const appA = createAppClient(a);
        const appB = createAppClient(b);
        await Promise.all([appA.ensurePeer("B"), appB.ensurePeer("A")]);

        const fuseApi = new fuse({});
        const files = new nativefs({});
        new FileShareManager({
            connect: a,
            app: appA,
            nativefs: files,
            fuse: fuseApi,
            mountpoint: join(base, "unused"),
            isEnabled: () => true,
            getExports: () => [{ localPath: share, remotePath: "/", writable: true }],
        });

        const tree = new DeviceTree({ connect: b, app: appB, fuse: fuseApi });
        volume = await fuseApi.mount({ mountpoint, fs: tree, fsName: "myde-devices" });

        const device = join(mountpoint, "A");
        expect(await readFile(join(device, "a.txt"), "utf8")).toBe("hello");
        expect(await readFile(join(device, "sub", "..", "a.txt"), "utf8")).toBe("hello");

        await writeFile(join(device, "b.txt"), "new");
        expect(await readFile(join(share, "b.txt"), "utf8")).toBe("new");
        await rename(join(device, "b.txt"), join(device, "c.txt"));
        expect(await readFile(join(share, "c.txt"), "utf8")).toBe("new");
        await unlink(join(device, "c.txt"));
        await expect(readFile(join(share, "c.txt"))).rejects.toMatchObject({ code: "ENOENT" });

        await b.disconnect("A");
        await expect(stat(join(device, "a.txt"))).rejects.toMatchObject({ code: "EIO" });
    });
});
