import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../../src/test_runner/desktop_runner";

const entry = path.join(__dirname, "../../dist/index.js");
const hasBuild = fs.existsSync(entry);
const run = hasBuild ? it : it.skip;

let desktop: DesktopRunner;

describe("registry 列表", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    run("display.screens 写入 registry", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.waitFor(`__mydeTest.rawRegistry.peek('display.${dev}.screens')?.length === 1`, 10000);
        const screen = await desktop.evaluate<{ id?: string; primary?: boolean }>(
            `__mydeTest.rawRegistry.peek('display.${dev}.screens.0')`,
        );
        expect(screen.id).toBe("0");
        expect(screen.primary).toBe(true);
    });

    run("app.set 随测试应用列表刷新", { timeout: 60000 }, async () => {
        const apps = [
            {
                name: "Test App",
                nameLocal: "Test App",
                comment: "",
                commentLocal: "",
                icon: "",
                exec: "true",
                desktopFile: "test-app",
            },
            {
                name: "Second App",
                nameLocal: "Second App",
                comment: "",
                commentLocal: "",
                icon: "",
                exec: "true",
                desktopFile: "second-app",
            },
        ];
        await desktop.evaluate(`__mydeTest.setApps(${JSON.stringify(apps)})`);
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.waitFor(`__mydeTest.rawRegistry.peek('app.${dev}.set')?.length === 2`, 10000);
        const app = await desktop.evaluate<{ id?: string; name?: string }>(
            `__mydeTest.rawRegistry.peek('app.${dev}.set.${dev}/test-app')`,
        );
        expect(app.id).toBe(`${dev}/test-app`);
        expect(app.name).toBe("Test App");
        await desktop.waitFor(
            `__mydeTest.userRegistry.peek('app.${dev}.set.${dev}/test-app')?.id === '${dev}/test-app'`,
            10000,
        );
    });

    run("clipboard.set 是数组，fingerprint.verify 有初始状态", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        const clipboard = await desktop.evaluate<unknown>(`__mydeTest.rawRegistry.peek('clipboard.${dev}.set')`);
        expect(Array.isArray(clipboard)).toBe(true);
        const verify = await desktop.evaluate<{ state?: string; match?: boolean }>(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')`,
        );
        expect(typeof verify.state).toBe("string");
        expect(verify.match).toBe(false);
    });

    run("同步 collection 从 raw 镜像到 user", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.waitFor("__mydeTest.userRegistry.peek('clipboard.*.set') !== undefined", 10000);
        const clipboard = await desktop.evaluate<unknown>("__mydeTest.userRegistry.peek('clipboard.*.set')");
        expect(Array.isArray(clipboard)).toBe(true);
        expect(await desktop.evaluate("__mydeTest.userRegistry.peek('clipboard.*.set').length")).toBe(
            await desktop.evaluate(`__mydeTest.rawRegistry.peek('clipboard.${dev}.set').length`),
        );
    });

    run("UI 本地键从 raw 镜像到 user", { timeout: 60000 }, async () => {
        await desktop.waitFor("typeof __mydeTest.deviceId === 'string'", 10000);
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.waitFor(
            `__mydeTest.userRegistry.peek('time.${dev}.hour') === __mydeTest.rawRegistry.peek('time.${dev}.hour')`,
            10000,
        );
        expect(await desktop.evaluate(`__mydeTest.userRegistry.peek('connect.${dev}.enabled')`)).toBe(
            await desktop.evaluate(`__mydeTest.rawRegistry.peek('connect.${dev}.enabled')`),
        );
    });

    run("user 动作通过 setSetCallback 执行", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.evaluate(`__mydeTest.userRegistry.get('app.${dev}.refresh').set?.(true)`);
        await desktop.evaluate(`__mydeTest.userRegistry.get('display.${dev}.screens.0.refreshRate').set?.(60)`);
        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.request').set?.('test')`);
        await desktop.waitFor(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.owners?.includes('test') === true`,
            5000,
        );
        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.stop').set?.('test')`);
        await desktop.waitFor(`__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.active === false`, 5000);
    });

    run("fingerprint request/stop 按命名空间隔离", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.request').set?.('a')`);
        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.request').set?.('b')`);
        await desktop.waitFor(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.owners?.join(',') === 'a,b'`,
            5000,
        );

        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.stop').set?.('a')`);
        await desktop.waitFor(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.owners?.join(',') === 'b'`,
            5000,
        );
        expect(await desktop.evaluate(`__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify').active`)).toBe(true);

        await desktop.evaluate(`__mydeTest.userRegistry.get('fingerprint.${dev}.verify.stop').set?.('b')`);
        await desktop.waitFor(`__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.active === false`, 5000);
    });

    run("fingerprint 命名空间租约超时后发布 timeout", { timeout: 60000 }, async () => {
        const dev = await desktop.evaluate<string>("__mydeTest.deviceId");
        await desktop.evaluate("__mydeTest.fingerprintLease(50)");
        await desktop.evaluate(
            `__mydeTest.userRegistry.get('fingerprint.${dev}.verify.request').set?.('timeout-test')`,
        );
        await desktop.waitFor(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.owners?.includes('timeout-test') === true`,
            5000,
        );
        await desktop.waitFor(
            `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.reason === 'timeout' && ` +
                `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.endedOwner === 'timeout-test' && ` +
                `__mydeTest.rawRegistry.peek('fingerprint.${dev}.verify')?.active === false`,
            5000,
        );
    });
});
