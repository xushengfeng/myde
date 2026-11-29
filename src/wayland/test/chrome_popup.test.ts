import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { testRunnerApp } from "../../test_runner/test_runner";

/**
 * Chromium 系客户端点击弹层（`<select>` 下拉、菜单）的首帧回归。
 *
 * Chromium 在点击后先 `attach(nil)` 再发初始 commit，两次 commit 可能落在同一批请求里。
 * 提交状态的合成/导入是异步的，第二次 commit 会在前一次 drain 期间入队，xdg 的 configure
 * 因而在批次之后才由 commit 钩子发出。`ctx.send` 只在批次结束时 flush 的旧实现会把这种
 * 异步消息丢掉，Chromium 收不到 configure，popup 就永远不 map（DOM 里只有 0×0 的画布）。
 *
 * 没有安装 Chrome 的环境直接跳过。
 */
const CHROME_CANDIDATES = [
    process.env.MYDE_CHROME,
    "/usr/bin/google-chrome-stable",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
].filter((p): p is string => typeof p === "string" && p !== "");
const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

describe.skipIf(CHROME === undefined)("Chromium 点击弹层", () => {
    it("select 点击后 popup 提交首帧像素", { timeout: 60000 }, async () => {
        const { waitExit } = testRunnerApp("/bin/true", ({ server, render, runner, serverX }) => {
            const fsNode = require("node:fs");
            const os = require("node:os");
            const path = require("node:path");

            const logs: string[] = [];
            let finished = false;
            let proc: ReturnType<typeof serverX.runApp> | undefined;
            const log = (s: string) => {
                logs.push(s);
                if (logs.length > 200) logs.shift();
            };
            const finish = (result: unknown) => {
                if (finished) return;
                finished = true;
                runner.sendData({ result, logs });
                try {
                    proc?.kill("SIGKILL");
                } catch {}
                setTimeout(() => runner.kill(), 300);
            };
            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

            const dir = fsNode.mkdtempSync(path.join(os.tmpdir(), "myde-chrome-popup-"));
            const page = path.join(dir, "popup.html");
            fsNode.writeFileSync(
                page,
                `<!doctype html><meta charset="utf-8">
<style>html,body{margin:0;padding:0;background:#fff}
select{position:absolute;left:100px;width:200px;height:32px}</style>
<select style="top:100px"><option>one</option><option>two</option><option>three</option></select>
<select style="top:200px"><option>one</option><option>two</option><option>three</option></select>
<select style="top:300px"><option>one</option><option>two</option><option>three</option></select>
<script>document.addEventListener("mousedown",(e)=>{document.title="DOWN "+e.clientX+","+e.clientY},true)</script>`,
            );
            const profile = path.join(dir, "profile");

            const chrome =
                [
                    process.env.MYDE_CHROME,
                    "/usr/bin/google-chrome-stable",
                    "/usr/bin/google-chrome",
                    "/usr/bin/chromium",
                    "/usr/bin/chromium-browser",
                ]
                    .filter((p): p is string => typeof p === "string" && p !== "")
                    .find((p) => fsNode.existsSync(p)) ?? "";
            if (!chrome) {
                finish({ error: "chrome not found" });
                return;
            }
            proc = serverX.runApp(
                `${chrome} --no-sandbox --ozone-platform=wayland --user-data-dir=${profile} --no-first-run --no-default-browser-check --disable-dev-shm-usage --window-size=800,600 --app=file://${page}`,
            );
            proc.stderr?.on("data", (d: Buffer) => log(`stderr: ${d.toString().slice(-1000)}`));
            proc.on("error", (e: Error) => log(`spawn error: ${String(e)}`));

            /** 取 toplevel 元素下直挂的 popup：带 id、且内含 canvas（自身 canvas 的包裹 div 没有 id） */
            const readPopups = (renderId: string) => {
                const root = render.getXdgSurfaceEle(renderId) as HTMLElement | null | undefined;
                if (!root) return [];
                const out: { id: string; w: number; h: number; nonEmpty: number }[] = [];
                for (const child of Array.from(root.children)) {
                    if (!(child instanceof HTMLElement) || child.id === "" || child.id === renderId) continue;
                    const canvas = child.querySelector("canvas") as HTMLCanvasElement | null;
                    if (!canvas) continue;
                    let nonEmpty = 0;
                    if (canvas.width > 0 && canvas.height > 0) {
                        const ctx = canvas.getContext("2d");
                        if (ctx) {
                            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                            for (let i = 3; i < data.length; i += 4 * 13) if (data[i] !== 0) nonEmpty++;
                        }
                    }
                    out.push({
                        id: child.id,
                        w: Number.parseFloat(child.style.width) || canvas.width,
                        h: Number.parseFloat(child.style.height) || canvas.height,
                        nonEmpty,
                    });
                }
                return out;
            };

            void (async () => {
                try {
                    let info: ReturnType<typeof server.windows.list>[number] | undefined;
                    for (let i = 0; i < 150; i++) {
                        info = server.windows.list()[0];
                        if (info?.rect.w) break;
                        await sleep(100);
                    }
                    if (!info) {
                        finish({ error: "window not created" });
                        return;
                    }
                    server.notify("window.focus", info.handle);
                    for (let i = 0; i < 300; i++) {
                        if ((server.windows.preview(info.handle)?.width ?? 0) > 1) break;
                        await sleep(50);
                    }
                    await sleep(300);

                    // 应用窗口的页面区域相对窗口可能有偏移（视窗/装饰），先点页面空白处读 clientY 校准
                    server.notify("input.pointer", info.handle, { type: "move", x: 400, y: 400, button: 0 });
                    await sleep(100);
                    server.notify("input.pointer", info.handle, { type: "down", x: 400, y: 400, button: 0 });
                    await sleep(100);
                    server.notify("input.pointer", info.handle, { type: "up", x: 400, y: 400, button: 0 });
                    await sleep(300);
                    const title = server.windows.get(info.handle)?.title ?? "";
                    const m = /DOWN (-?\d+),(-?\d+)/.exec(title);
                    const offsetX = m ? 400 - Number(m[1]) : 0;
                    const offsetY = m ? 400 - Number(m[2]) : 0;
                    log(`title=${title} offset=${offsetX},${offsetY}`);

                    // 每次点一个 select，记录该次新出现的 popup 是否有像素；点空白处关闭后继续
                    const attempts: { pageY: number; popups: ReturnType<typeof readPopups> }[] = [];
                    for (const pageY of [116, 216, 316]) {
                        const before = new Set(readPopups(info.renderId).map((p) => p.id));
                        const pt = { x: offsetX + 150, y: offsetY + pageY };
                        server.notify("input.pointer", info.handle, { type: "move", x: pt.x, y: pt.y, button: 0 });
                        await sleep(100);
                        server.notify("input.pointer", info.handle, { type: "down", x: pt.x, y: pt.y, button: 0 });
                        await sleep(100);
                        server.notify("input.pointer", info.handle, { type: "up", x: pt.x, y: pt.y, button: 0 });

                        // configure 丢失时 popup 元素会一直在，但画布没有首帧；等像素而不是等固定时间
                        const fresh = () => readPopups(info.renderId).filter((p) => !before.has(p.id));
                        for (let i = 0; i < 60 && !fresh().some((p) => p.nonEmpty > 0); i++) await sleep(50);
                        attempts.push({ pageY, popups: fresh() });

                        // 点空白处关掉这个 popup（grab 会收到 popup_done），再点下一个
                        server.notify("input.pointer", info.handle, {
                            type: "down",
                            x: offsetX + 500,
                            y: offsetY + 450,
                            button: 0,
                        });
                        await sleep(50);
                        server.notify("input.pointer", info.handle, {
                            type: "up",
                            x: offsetX + 500,
                            y: offsetY + 450,
                            button: 0,
                        });
                        await sleep(300);
                    }
                    finish({ attempts });
                } catch (e) {
                    finish({ error: String((e as Error)?.stack ?? e) });
                } finally {
                    fsNode.rmSync(dir, { recursive: true, force: true });
                }
            })();
        });
        const data = await waitExit();
        const payload = data.find((d) => (d as { result?: unknown }).result !== undefined) as
            | {
                  result: { attempts?: { pageY: number; popups: { nonEmpty: number }[] }[]; error?: string };
                  logs?: string[];
              }
            | undefined;
        const result = payload?.result;
        expect(result?.error, result?.error).toBeUndefined();
        expect(result?.attempts?.length).toBe(3);
        for (const attempt of result?.attempts ?? []) {
            expect(
                attempt.popups.some((p) => p.nonEmpty > 0),
                JSON.stringify(attempt),
            ).toBe(true);
        }
    });
});
