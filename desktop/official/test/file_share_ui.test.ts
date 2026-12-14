import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fuse } from "../../../src/sys_api/fuse";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

const environment = new fuse({}).checkEnvironment();
const hasBuild = existsSync(join(__dirname, "../dist/index.js"));
const run = hasBuild ? it : it.skip;

let desktop: DesktopRunner | undefined;
let base = "";
let mountpoint = "";

describe("设置 · 文件共享", () => {
    beforeAll(async () => {
        if (!hasBuild) return;
        base = await mkdtemp(join(tmpdir(), "myde-file-share-ui-"));
        mountpoint = join(base, "devices");
        desktop = await startDesktopRunner({
            desktop: "desktop/official",
            timeout: 90000,
            env: { MYDE_FILE_SHARE_DIR: mountpoint },
        });
    }, 120000);

    afterAll(async () => {
        if (desktop) await desktop.close();
        if (mountpoint) {
            await new Promise<void>((resolve) => {
                execFile("fusermount3", ["-uz", mountpoint], () => resolve());
            });
            await rm(base, { recursive: true, force: true });
        }
    });

    run(
        "在互联分区显示文件共享和挂载点",
        async () => {
            await desktop.waitFor("!!window.__mydeTest", 60000);
            await desktop.evaluate("window.__mydeTest.openSettings()");
            await desktop.waitFor("document.body.innerText.includes('互联')");

            const clicked = await desktop.evaluate<boolean>(`(() => {
            const el = [...document.querySelectorAll("*")].find(
                (node) => node.textContent === "互联",
            );
            if (el instanceof HTMLElement) { el.click(); return true; }
            return false;
        })()`);
            expect(clicked).toBe(true);

            await desktop.waitFor("document.body.innerText.includes('共享挂载点')");
            const text = await desktop.evaluate<string>("document.body.innerText");
            expect(text).toContain("文件共享");
            expect(text).toContain("共享目录");
            expect(text).toContain("共享挂载点");
            expect(text).toContain(mountpoint);

            if (environment.available) {
                const mounted = async () => (await readFile("/proc/self/mountinfo", "utf8")).includes(mountpoint);
                const deadline = Date.now() + 10_000;
                while (!(await mounted()) && Date.now() < deadline) {
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
                expect(await mounted()).toBe(true);
                const names = await Promise.race([
                    readdir(mountpoint),
                    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("readdir timeout")), 5000)),
                ]);
                expect(names).toEqual([]);
            }
        },
        60000,
    );
});
