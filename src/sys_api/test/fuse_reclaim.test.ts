import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fuse } from "../fuse";

const environment = new fuse({}).checkEnvironment();

describe.runIf(environment.available)("fuse reclaim", () => {
    const root = mkdtempSync(join(tmpdir(), "myde-reclaim-"));
    const mountpoint = join(root, "mnt");

    afterAll(() => {
        rmSync(root, { recursive: true, force: true });
    });

    it("reclaims a stale mount from a dead process", { timeout: 30000 }, async () => {
        const child = spawn(
            process.execPath,
            [
                "-e",
                `const { mount } = require("myde-fuse");
                 const { mkdirSync } = require("node:fs");
                 mkdirSync(${JSON.stringify(mountpoint)}, { recursive: true });
                 mount(${JSON.stringify(mountpoint)}, {
                     getattr: (_c, p) => p === "/" ? { mode: 0o040755, nlink: 2 } : null,
                     readdir: () => ["stale"],
                 }).then(() => { console.log("READY"); setInterval(() => {}, 1000); });`,
            ],
            { cwd: "/home/xsf/Projects/myde", stdio: ["ignore", "pipe", "pipe"] },
        );
        await new Promise<void>((resolve, reject) => {
            child.stdout?.on("data", (chunk) => {
                if (String(chunk).includes("READY")) resolve();
            });
            child.on("exit", () => reject(new Error("child exited")));
        });
        child.kill("SIGKILL");
        await new Promise((resolve) => child.on("exit", resolve));

        const api = new fuse({});
        const volume = await api.mount({
            mountpoint,
            reclaim: true,
            fs: {
                getattr: (_c: unknown, p: string) => (p === "/" ? { mode: 0o040755, nlink: 2 } : null),
                readdir: () => ["fresh"],
            },
        });
        expect(await readdir(mountpoint)).toEqual(["fresh"]);
        await volume.unmount(true);
    });
});
