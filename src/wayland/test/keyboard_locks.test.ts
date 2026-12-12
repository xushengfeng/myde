import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { collectAppLogs } from "../../test_runner/applog";
import { testRunnerApp } from "../../test_runner/test_runner";

/**
 * CapsLock/NumLock 的锁定位要真的进 `wl_keyboard.modifiers.mods_locked`：
 * 客户端按 Lock 位得到大写、按 Mod2 位在数字键盘的数字/导航键之间切换。
 */
describe("keyboard locks", () => {
    it("CapsLock / NumLock 影响客户端按键", { timeout: 20000 }, async () => {
        const appJs = `
module.exports = ({ createWindow }) => {
    createWindow({ js: __filename, width: 640, height: 480 });
};
if (typeof document !== "undefined") {
    document.title = "myde-keyboard-locks-test";
    document.body.innerHTML = '<input id="box" style="font-size:24px;padding:8px">';
    const log = (o) => console.log(JSON.stringify(o));
    const box = document.getElementById("box");
    box.addEventListener("keydown", (e) => log({ type: "keydown", key: e.key, code: e.code }));
    box.addEventListener("input", () => log({ type: "input", value: box.value }));
    box.focus();
    log({ type: "ready" });
}
`;
        const tmpfile = `/tmp/myde_keyboard_locks_test_${Date.now()}.js`;
        fs.writeFileSync(tmpfile, appJs);

        const { waitExit } = testRunnerApp(`test/electron_app/start.js ${tmpfile}`, async ({ server, runner }) => {
            const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
            server.on("window.created", (info) => {
                void (async () => {
                    try {
                        server.notify("window.focus", info.handle);
                        for (let i = 0; i < 200 && (server.windows.preview(info.handle)?.width ?? 0) <= 1; i++)
                            await sleep(50);
                        // 指针移入才会给键盘焦点
                        server.notify("input.pointer", info.handle, { type: "move", x: 60, y: 40, button: 0 });
                        await sleep(400);
                        const key = async (code: number) => {
                            server.notify("input.key", info.handle, code, "pressed");
                            server.notify("input.key", info.handle, code, "released");
                            await sleep(120);
                        };
                        // A / KP7：KEY_A=30，KEY_KP7=71
                        server.setKeyboardLocks({ capsLock: false, numLock: false });
                        await key(30);
                        server.setKeyboardLocks({ capsLock: true, numLock: false });
                        await key(30);
                        server.setKeyboardLocks({ capsLock: false, numLock: true });
                        await key(71);
                        server.setKeyboardLocks({ capsLock: false, numLock: false });
                        await key(71);
                        runner.sendData({ ok: true });
                    } catch (e) {
                        runner.sendData({ error: String(e) });
                    } finally {
                        runner.kill();
                    }
                })();
            });
        });

        const raw = (await waitExit()) as { applog?: string; error?: string; ok?: boolean }[];
        expect(
            raw.find((r) => r.error),
            `脚本异常: ${JSON.stringify(raw).slice(0, 800)}`,
        ).toBeUndefined();
        expect(
            raw.find((r) => r.ok),
            `没拿到完成标记: ${JSON.stringify(raw).slice(0, 800)}`,
        ).toBeDefined();

        const logs = collectAppLogs(raw);
        const keydowns = logs.filter(
            (l): l is { type: "keydown"; key: string; code: string } =>
                typeof l === "object" && l !== null && (l as { type?: string }).type === "keydown",
        );
        const keys = keydowns.map((k) => k.key);
        const dump = () => `logs=${JSON.stringify(logs).slice(0, 1200)}`;
        // 未锁定：小写 a；CapsLock：大写 A；NumLock 开：KP7 是 7；关：KP7 是 Home
        expect(keys, dump()).toEqual(["a", "A", "7", "Home"]);

        const inputs = logs.filter(
            (l): l is { type: "input"; value: string } =>
                typeof l === "object" && l !== null && (l as { type?: string }).type === "input",
        );
        expect(
            inputs.some((i) => i.value === "aA7"),
            `编辑框没按锁定位输入，${dump()}`,
        ).toBe(true);
    });
});
