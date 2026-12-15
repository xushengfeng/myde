import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";
import { type AgentClient, connectAgentClient } from "../src/agent_client";
import type { AgentEndpoint, AgentEventsBatch } from "../src/agent_protocol";

const entry = path.join(__dirname, "../dist/index.js");
const hasBuild = fs.existsSync(entry);
const run = hasBuild ? it : it.skip;

let desktop: DesktopRunner;
let client: AgentClient | undefined;
const batchQueue: AgentEventsBatch[] = [];
const batchWaiters: Array<(batch: AgentEventsBatch) => void> = [];

function nextBatch(): Promise<AgentEventsBatch> {
    const buffered = batchQueue.shift();
    if (buffered) return Promise.resolve(buffered);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("等待 agent events.batch 超时")), 5000);
        batchWaiters.push((batch) => {
            clearTimeout(timer);
            resolve(batch);
        });
    });
}

describe("官方桌面 agent 接入", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: "desktop/official", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopReady === '1'", 60000);
    });

    afterAll(async () => {
        client?.close();
        if (desktop) await desktop.close();
    });

    run("启动 agent socket 并支持统一 key 读写和动作事件", { timeout: 60000 }, async () => {
        await desktop.waitFor("__mydeTest.agent?.endpoint()?.socketPath !== undefined", 10000);
        const endpoint = await desktop.evaluate<AgentEndpoint>("__mydeTest.agent.endpoint()");
        const deviceId = await desktop.evaluate<string>("__mydeTest.deviceId");
        client = await connectAgentClient({ endpoint, adapter: { name: "fake-desktop-test" } });
        client.onEventsBatch((batch) => {
            const waiter = batchWaiters.shift();
            if (waiter) waiter(batch);
            else batchQueue.push(batch);
        });

        await desktop.waitFor(`__mydeTest.userRegistry.peek('connect.${deviceId}.enabled') !== undefined`, 10000);
        const value = await client.hubGet(`connect.${deviceId}.enabled`);
        expect(value.exists).toBe(true);

        const inputs: unknown[] = [];
        client.onInputUser((input) => inputs.push(input));
        const submitted = await desktop.evaluate<boolean>(`__mydeTest.agent.submitInput("你好", "search")`);
        expect(submitted).toBe(true);
        await desktop.waitFor(`__mydeTest.agent.inputs().some((item) => item.text === "你好")`, 5000);
        expect(inputs).toMatchObject([{ text: "你好", surface: "search" }]);

        client.message({ kind: "reply", text: "测试回复" });
        await desktop.waitFor("__mydeTest.agent.messages().some((item) => item.text === '测试回复')", 5000);

        const aiButton = `document.querySelector('[data-ai-tool="1"]')`;
        await desktop.waitFor(`${aiButton} !== null`, 5000);
        await desktop.evaluate(`(${aiButton})?.click()`);
        const aiPanel = `document.querySelector('[data-ai-panel="1"]')`;
        await desktop.waitFor(`${aiPanel}?.innerText.includes("空闲")`, 5000);
        await desktop.waitFor(`${aiPanel}?.innerText.includes("你好")`, 5000);
        await desktop.waitFor(`${aiPanel}?.innerText.includes("测试回复")`, 5000);
        await desktop.evaluate(`(${aiButton})?.click()`);

        const actionBatch = nextBatch();
        await client.hubSet(`clipboard.${deviceId}.clear`, "clipboard");
        const batch = await actionBatch;
        expect(batch.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    kind: "operation",
                    actor: "ai",
                    key: `clipboard.${deviceId}.clear`,
                }),
                expect.objectContaining({
                    kind: "result",
                    actor: "ai",
                    key: `clipboard.${deviceId}.clear`,
                    ok: true,
                }),
            ]),
        );

        const userBatch = nextBatch();
        await desktop.evaluate(`__mydeTest.userRegistry.get('app.${deviceId}.refresh').set?.(true)`);
        const userEvents = await userBatch;
        expect(userEvents.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ kind: "operation", actor: "user", key: `app.${deviceId}.refresh` }),
                expect.objectContaining({ kind: "result", actor: "user", key: `app.${deviceId}.refresh` }),
            ]),
        );

        const automationBatch = nextBatch();
        await desktop.evaluate(`__mydeTest.agent.emitAutomation("测试自动化运行")`);
        const automation = await automationBatch;
        expect(automation.events).toEqual(
            expect.arrayContaining([expect.objectContaining({ kind: "automation", text: "测试自动化运行" })]),
        );

        await desktop.evaluate("__mydeTest.openSettings()");
        await desktop.waitFor(`document.querySelector("[data-internal-window='internal:settings']") !== null`, 10000);
        const clicked = await desktop.evaluate<boolean>(`
            (() => {
                const win = document.querySelector("[data-internal-window='internal:settings']");
                const items = [...(win?.querySelectorAll("div") ?? [])];
                const item = items.find((el) => el.textContent?.trim() === "AI" && el.childElementCount <= 1);
                if (!item) return false;
                item.click();
                return true;
            })()
        `);
        expect(clicked).toBe(true);
        const settingsText = `document.querySelector("[data-internal-window='internal:settings']")?.innerText ?? ""`;
        await desktop.waitFor(`${settingsText}.includes("空闲")`, 5000);
        client.status("busy");
        await desktop.waitFor(`${settingsText}.includes("忙碌")`, 5000);
        client.status("idle");
        await desktop.waitFor(`${settingsText}.includes("空闲")`, 5000);
        client.close();
        await desktop.waitFor(`${settingsText}.includes("未连接")`, 5000);
    });
});
