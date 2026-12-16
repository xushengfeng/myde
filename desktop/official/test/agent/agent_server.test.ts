import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentHost } from "../../../../src/sys_api/agent_host";
import { type AgentClient, connectAgentClient } from "../../src/agent_client";
import type { AgentEventsBatch } from "../../src/agent_protocol";
import { type AgentServer, createAgentServer } from "../../src/agent_server";
import { createHub, type Hub } from "../../src/hub";
import { Registry } from "../../src/registry";
import type { RegistrySchema, UserRegistrySchema } from "../../src/registry_schema";

interface BatchWaiter {
    resolve: (batch: AgentEventsBatch) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

class BatchQueue {
    readonly batches: AgentEventsBatch[] = [];
    private waiters: BatchWaiter[] = [];
    private readonly unsubscribe: () => void;

    constructor(client: AgentClient) {
        this.unsubscribe = client.onEventsBatch((batch) => this.push(batch));
    }

    private push(batch: AgentEventsBatch) {
        const waiter = this.waiters.shift();
        if (waiter) {
            clearTimeout(waiter.timer);
            waiter.resolve(batch);
        } else {
            this.batches.push(batch);
        }
    }

    next(timeout = 1000): Promise<AgentEventsBatch> {
        const buffered = this.batches.shift();
        if (buffered) return Promise.resolve(buffered);
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const index = this.waiters.findIndex((item) => item.timer === timer);
                if (index >= 0) this.waiters.splice(index, 1);
                reject(new Error("等待 events.batch 超时"));
            }, timeout);
            this.waiters.push({ resolve, reject, timer });
        });
    }

    dispose() {
        this.unsubscribe();
    }
}

interface Fixture {
    dir: string;
    raw: Registry<RegistrySchema>;
    user: Registry<UserRegistrySchema>;
    hub: Hub;
    server: AgentServer;
}

const cleanups: Array<() => Promise<void>> = [];

async function createFixture(
    options: {
        batchWindowMs?: number;
        temporarySubscription?: Parameters<typeof createAgentServer>[0]["temporarySubscription"];
    } = {},
): Promise<Fixture> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "myde-agent-test-"));
    const raw = new Registry<RegistrySchema>();
    const user = new Registry<UserRegistrySchema>();
    const hub = createHub({ raw, view: user, actions: user });
    const host = createAgentHost({ deviceId: "devA", dir });
    const server = createAgentServer({
        host,
        hub,
        deviceId: "devA",
        batchWindowMs: options.batchWindowMs ?? 16,
        ...(options.temporarySubscription ? { temporarySubscription: options.temporarySubscription } : {}),
    });
    cleanups.push(async () => {
        await server.close();
        hub.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await server.start();
    return { dir, raw, user, hub, server };
}

async function connect(fixture: Fixture, name = "fake"): Promise<{ client: AgentClient; queue: BatchQueue }> {
    const client = await connectAgentClient({
        endpoint: fixture.server.endpoint(),
        adapter: { name, version: "0.0.1" },
    });
    const queue = new BatchQueue(client);
    cleanups.push(async () => {
        queue.dispose();
        client.close();
    });
    return { client, queue };
}

afterEach(async () => {
    while (cleanups.length > 0) {
        const cleanup = cleanups.pop();
        await cleanup?.();
    }
});

describe("agent server", () => {
    it("握手、单连接 busy、token 校验", async () => {
        const fixture = await createFixture();
        const endpoint = fixture.server.endpoint();
        expect(endpoint).toBeDefined();
        if (!endpoint) return;
        expect(fs.existsSync(endpoint.socketPath)).toBe(true);
        const fileEndpoint = JSON.parse(fs.readFileSync(path.join(fixture.dir, "endpoint.json"), "utf8"));
        expect(fileEndpoint.token).toBe(endpoint.token);
        expect(fs.statSync(path.join(fixture.dir, "endpoint.json")).mode & 0o777).toBe(0o600);

        const { client } = await connect(fixture);
        expect(client.registration.desktop.deviceId).toBe("devA");
        expect(fixture.server.isConnected()).toBe(true);

        await expect(connect(fixture, "second")).rejects.toThrow(/busy|closed/);

        client.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fixture.server.isConnected()).toBe(false);

        const bad = await connectAgentClient({
            endpoint: { ...endpoint, token: "wrong" },
            adapter: { name: "bad" },
        }).catch((error) => error as Error);
        expect(bad).toBeInstanceOf(Error);
        expect(String(bad)).toContain("invalid token");
    });

    it("hub.get 读取统一观测视图：本地 raw 镜像与远端副本", async () => {
        const fixture = await createFixture();
        fixture.raw.setData("power.profile.devA", "balanced");
        fixture.hub.applyRemote("power.profile.devB", "power-saver");
        const { client } = await connect(fixture);
        await expect(client.hubGet("power.profile.devA")).resolves.toEqual({
            exists: true,
            value: "balanced",
        });
        await expect(client.hubGet("power.profile.devB")).resolves.toEqual({
            exists: true,
            value: "power-saver",
        });
        expect(fixture.raw.has("power.profile.devB")).toBe(false);
    });

    it("hub.set 的操作意图 origin 为 ai，且先于动作执行", async () => {
        const fixture = await createFixture();
        const order: string[] = [];
        const intents: Array<{ key: string; origin: unknown }> = [];
        fixture.raw.setData("wifi.devA.enabled", true);
        fixture.user.setSetCallback("wifi.devA.enabled" as never, async () => {
            order.push("run");
        });
        fixture.hub.onIntent("wifi.devA.enabled", (intent) => {
            order.push("intent");
            intents.push({ key: intent.key, origin: intent.origin });
        });
        const { client } = await connect(fixture);

        await client.hubSet("wifi.devA.enabled", false);

        expect(order).toEqual(["intent", "run"]);
        expect(intents).toEqual([{ key: "wifi.devA.enabled", origin: { kind: "ai" } }]);
    });

    it("hub.get 不存在的 key 返回 exists:false", async () => {
        const fixture = await createFixture();
        const { client } = await connect(fixture);
        await expect(client.hubGet("notification.*.set")).resolves.toEqual({ exists: false });
    });

    it("hub.set 成功不产生操作事件，只为关联 state 建立短期临时订阅", async () => {
        const fixture = await createFixture();
        const calls: unknown[] = [];
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        fixture.user.setSetCallback("wifi.devA.enabled" as never, async (value) => {
            calls.push(value);
            fixture.raw.setData("wifi.devA.enabled" as never, value as never);
        });
        const { client, queue } = await connect(fixture);

        const accepted = await client.hubSet("wifi.devA.enabled", false);
        expect(accepted).toEqual({ accepted: true });

        const batch = await queue.next();
        expect(calls).toEqual([false]);
        expect(batch.events).toMatchObject([
            {
                kind: "state",
                key: "wifi.devA.enabled",
                exists: true,
                value: false,
                temporary: true,
            },
        ]);
        expect(batch.events.some((event) => event.kind === "operation" || event.kind === "result")).toBe(false);
        expect(batch.events.some((event) => "opId" in event)).toBe(false);
    });

    it("动作异步失败和用户动作都不再产生事件", async () => {
        const fixture = await createFixture();
        fixture.raw.setData("clipboard.devA.set" as never, [] as never);
        fixture.user.setSetCallback("clipboard.devA.clear" as never, async () => {
            throw new Error("dbus 失败");
        });
        const { client, queue } = await connect(fixture);

        await client.hubSet("clipboard.devA.clear", "clipboard");
        await expect(queue.next(80)).rejects.toThrow(/超时/);

        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        await fixture.user.get("wifi.devA.enabled" as never).set?.(false as never);
        await expect(queue.next(80)).rejects.toThrow(/超时/);
    });

    it("通配 key 动作按解析后的具体动作建立关联状态临时订阅", async () => {
        const fixture = await createFixture();
        const key = "notification.devA.set.devA/1" as never;
        const deleteKey = "notification.devA.set.devA/1.delete" as never;
        fixture.raw.setData("notification.devA.set" as never, ["devA/1"] as never);
        fixture.raw.setData(key, {
            id: "devA/1",
            title: "a",
            content: "",
            appName: "test",
            appIcon: "",
            actions: [],
            hints: {},
            expireTimeout: 0,
            replacesId: 0,
            closed: false,
            reason: 0,
            time: 1,
        } as never);
        const deleted: unknown[] = [];
        fixture.user.setSetCallback(deleteKey, async (value) => {
            deleted.push(value);
            fixture.raw.deleteData(key);
        });
        const { client, queue } = await connect(fixture);

        await client.hubSet("notification.*.set.devA/1.delete", false);
        const batch = await queue.next();
        expect(deleted).toEqual([false]);
        expect(batch.events).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    kind: "state",
                    key: "notification.devA.set.devA/1",
                    exists: false,
                    temporary: true,
                }),
            ]),
        );
    });

    it("hub.set 拒绝观测值/不存在动作的 key", async () => {
        const fixture = await createFixture();
        const { client } = await connect(fixture);
        await expect(client.hubSet("time.devA.hour", 1)).rejects.toThrow(/no action/);
    });

    it("状态订阅支持通配聚合，窗口内状态合并为最终值并去重", async () => {
        const fixture = await createFixture({ batchWindowMs: 30 });
        fixture.raw.setData("notification.devA.set" as never, ["devA/1"] as never);
        fixture.raw.setData(
            "notification.devA.set.devA/1" as never,
            {
                id: "devA/1",
                title: "a",
                content: "",
                appName: "test",
                appIcon: "",
                actions: [],
                hints: {},
                expireTimeout: 0,
                replacesId: 0,
                closed: false,
                reason: 0,
                time: 1,
            } as never,
        );

        const { client, queue } = await connect(fixture);
        const sub = await client.hubGetAndSubscribe("notification.*.set");
        expect(sub.exists).toBe(true);
        expect(sub.value).toEqual(["devA/1"]);

        fixture.raw.setData("notification.devB.set" as never, ["devB/2"] as never);
        fixture.raw.setData("notification.devB.set" as never, ["devB/3"] as never);
        const batch = await queue.next();
        const stateEvents = batch.events.filter((event) => event.kind === "state");
        expect(stateEvents).toHaveLength(1);
        expect(stateEvents[0]).toMatchObject({
            kind: "state",
            subscriptionId: sub.subscriptionId,
            key: "notification.*.set",
            exists: true,
            value: ["devA/1", "devB/3"],
        });
        expect(batch.events.some((event) => "opId" in event)).toBe(false);

        // 相同值不再推送
        fixture.raw.setData("notification.devB.set" as never, ["devB/3"] as never);
        await expect(queue.next(80)).rejects.toThrow(/超时/);

        // 删除回到初始以外的状态会推送最终值
        fixture.raw.deleteData("notification.devB.set" as never);
        const deleted = await queue.next();
        expect(deleted.events[0]).toMatchObject({
            kind: "state",
            key: "notification.*.set",
            exists: true,
            value: ["devA/1"],
        });

        // 退订后不再推送
        await client.hubUnsubscribe(sub.subscriptionId);
        fixture.raw.setData("notification.devB.set" as never, ["devB/4"] as never);
        await expect(queue.next(80)).rejects.toThrow(/超时/);
    });

    it("订阅缺失 key，之后出现和消失都按最终值推送", async () => {
        const fixture = await createFixture({ batchWindowMs: 20 });
        const { client, queue } = await connect(fixture);
        const sub = await client.hubGetAndSubscribe("wifi.devA.enabled");
        expect(sub.exists).toBe(false);

        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        const appeared = await queue.next();
        expect(appeared.events[0]).toMatchObject({
            kind: "state",
            key: "wifi.devA.enabled",
            exists: true,
            value: true,
        });

        fixture.raw.deleteData("wifi.devA.enabled" as never);
        const removed = await queue.next();
        expect(removed.events[0]).toMatchObject({ kind: "state", key: "wifi.devA.enabled", exists: false });
        expect(removed.events[0].kind === "state" && "value" in removed.events[0]).toBe(false);
    });

    it("窗口内状态回到上次发送值时抵消，不推送", async () => {
        const fixture = await createFixture({ batchWindowMs: 30 });
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        const { client, queue } = await connect(fixture);
        const sub = await client.hubGetAndSubscribe("wifi.devA.enabled");
        expect(sub.exists).toBe(true);

        fixture.raw.setData("wifi.devA.enabled" as never, false as never);
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);
    });

    it("automation 携带 key，只在命中订阅时推送，临时订阅也算订阅", async () => {
        const fixture = await createFixture({ batchWindowMs: 20 });
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        fixture.raw.setData("blue.devA.power" as never, true as never);
        fixture.user.setSetCallback("blue.devA.power" as never, async () => {});
        const { client, queue } = await connect(fixture);

        await client.hubGetAndSubscribe("wifi.devA.enabled");
        fixture.server.emitAutomation("无关自动化", ["blue.devA.power"]);
        await expect(queue.next(80)).rejects.toThrow(/超时/);

        fixture.server.emitAutomation("相关自动化", ["wifi.devA.enabled"]);
        const batch = await queue.next();
        expect(batch.events).toMatchObject([{ kind: "automation", text: "相关自动化", keys: ["wifi.devA.enabled"] }]);

        // 只有临时订阅时也会推送 automation
        await client.hubSet("blue.devA.power", false);
        await expect(queue.next(80)).rejects.toThrow(/超时/);
        fixture.server.emitAutomation("临时订阅自动化", ["blue.devA.power"]);
        const tempBatch = await queue.next();
        expect(tempBatch.events).toMatchObject([
            { kind: "automation", text: "临时订阅自动化", keys: ["blue.devA.power"] },
        ]);
    });

    it("临时订阅受时间、单次次数和按 key 滑动窗口限制", async () => {
        const fixture = await createFixture({
            temporarySubscription: {
                ttlMs: 80,
                maxEventsPerSubscription: 2,
                windowMs: 5000,
                maxEventsPerWindow: 3,
                maxSubscriptionsPerWindow: 1,
            },
        });
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        fixture.user.setSetCallback("wifi.devA.enabled" as never, async () => {});
        const { client, queue } = await connect(fixture);

        await client.hubSet("wifi.devA.enabled", false);
        fixture.raw.setData("wifi.devA.enabled" as never, false as never);
        const first = await queue.next();
        expect(first.events[0]).toMatchObject({ kind: "state", temporary: true, value: false });
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        const second = await queue.next();
        expect(second.events[0]).toMatchObject({ kind: "state", temporary: true, value: true });

        // 达到单次订阅 2 次后停止
        fixture.raw.setData("wifi.devA.enabled" as never, false as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);

        // 滑动窗口内额度已用完，再次动作不再建立临时订阅
        await client.hubSet("wifi.devA.enabled", true);
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);
    });

    it("临时订阅 TTL 到期后停止推送", async () => {
        const fixture = await createFixture({ temporarySubscription: { ttlMs: 50 } });
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        fixture.user.setSetCallback("wifi.devA.enabled" as never, async () => {});
        const { client, queue } = await connect(fixture);
        await client.hubSet("wifi.devA.enabled", false);
        await new Promise((resolve) => setTimeout(resolve, 90));
        fixture.raw.setData("wifi.devA.enabled" as never, false as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);
    });

    it("没有匹配或目标 key 不存在的动作不建立临时订阅，已有订阅不重复建立", async () => {
        const fixture = await createFixture();
        fixture.user.setSetCallback("fingerprint.devA.verify.request" as never, async () => {});
        fixture.user.setSetCallback("search.devA.provider.devA/p.results.devA/r.invoke" as never, async () => {});
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        fixture.user.setSetCallback("wifi.devA.enabled" as never, async (value) => {
            fixture.raw.setData("wifi.devA.enabled" as never, value as never);
        });
        const { client, queue } = await connect(fixture);

        // 动作无匹配
        await client.hubSet("search.devA.provider.devA/p.results.devA/r.invoke", true);
        // 动作有匹配但目标 verify 不存在
        await client.hubSet("fingerprint.devA.verify.request", "lock");
        fixture.raw.setData("fingerprint.devA.verify" as never, { state: "verifying" } as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);

        // 已有显式订阅时不新建临时订阅，事件不带临时标记
        await client.hubGetAndSubscribe("wifi.devA.enabled");
        await client.hubSet("wifi.devA.enabled", false);
        const batch = await queue.next();
        expect(batch.events[0]).toMatchObject({ kind: "state", key: "wifi.devA.enabled", value: false });
        expect(batch.events[0].kind === "state" && batch.events[0].temporary).not.toBe(true);
    });

    it("input.user、message、status 通道", async () => {
        const fixture = await createFixture();
        const { client } = await connect(fixture);
        const inputs: unknown[] = [];
        client.onInputUser((input) => inputs.push(input));

        client.status("busy");
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fixture.server.status()).toBe("busy");

        expect(fixture.server.submitUserInput("你好", "search")).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(inputs).toHaveLength(1);
        expect(inputs[0]).toMatchObject({ text: "你好", surface: "search" });

        client.message({ kind: "reply", text: "处理完了" });
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fixture.server.messages()).toMatchObject([
            {
                kind: "reply",
                text: "处理完了",
                format: "markdown",
            },
        ]);

        client.status("idle");
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(fixture.server.status()).toBe("idle");

        client.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(fixture.server.status()).toBe("offline");
        expect(fixture.server.submitUserInput("离线")).toBe(false);
    });

    it("断线清理订阅，可重新连接", async () => {
        const fixture = await createFixture({ batchWindowMs: 10 });
        const first = await connect(fixture, "first");
        const sub = await first.client.hubGetAndSubscribe("wifi.devA.enabled");
        expect(sub.exists).toBe(false);
        first.client.close();
        await new Promise((resolve) => setTimeout(resolve, 20));

        const second = await connect(fixture, "second");
        fixture.raw.setData("wifi.devA.enabled" as never, true as never);
        await expect(second.queue.next(80)).rejects.toThrow(/超时/);
        await expect(second.client.hubGet("wifi.devA.enabled")).resolves.toMatchObject({ exists: true, value: true });
    });
});
