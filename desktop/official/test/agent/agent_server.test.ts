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
import { createUserKeyMapper, type UserKeyMapper } from "../../src/user_registry_keys";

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
    store: Registry<RegistrySchema>;
    hub: Hub;
    mapper: UserKeyMapper;
    server: AgentServer;
}

const cleanups: Array<() => Promise<void>> = [];

async function createFixture(options: { batchWindowMs?: number } = {}): Promise<Fixture> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "myde-agent-test-"));
    const raw = new Registry<RegistrySchema>();
    const user = new Registry<UserRegistrySchema>();
    const store = new Registry<RegistrySchema>();
    const mapper = createUserKeyMapper("devA");
    const hub = createHub({
        raw,
        user,
        store,
        userCompat: {
            toUserKey: mapper.toUserKey,
            fromUserKey: mapper.fromUserKey,
            mirrorRaw: { keys: ["power.profile", "wifi.enabled"], lists: [] },
        },
    });
    const host = createAgentHost({ deviceId: "devA", dir });
    const server = createAgentServer({
        host,
        hub,
        user,
        deviceId: "devA",
        keyMapper: mapper,
        batchWindowMs: options.batchWindowMs ?? 16,
    });
    cleanups.push(async () => {
        await server.close();
        hub.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    await server.start();
    return { dir, raw, user, store, hub, mapper, server };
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

    it("hub.get 读取经过镜像和 store 覆盖的有效值", async () => {
        const fixture = await createFixture();
        fixture.raw.setData("power.profile", "balanced");
        const { client } = await connect(fixture);
        await expect(client.hubGet("power.profile.devA")).resolves.toEqual({
            exists: true,
            value: "balanced",
        });

        const policy = fixture.hub.scope("policy.test", { writes: ["store.power.profile"] });
        policy.set("power.profile", "power-saver");
        expect(policy).toBeDefined();
        await expect(client.hubGet("power.profile.devA")).resolves.toEqual({
            exists: true,
            value: "power-saver",
        });
        policy.dispose();
    });

    it("hub.get 不存在的 key 返回 exists:false", async () => {
        const fixture = await createFixture();
        const { client } = await connect(fixture);
        await expect(client.hubGet("notification.*.set")).resolves.toEqual({ exists: false });
    });

    it("hub.set 调动作，事件里操作与结果分开到达且不带 opId", async () => {
        const fixture = await createFixture();
        const calls: unknown[] = [];
        fixture.user.setSetCallback("app.devA.refresh" as never, async (value) => {
            calls.push(value);
        });
        const { client, queue } = await connect(fixture);

        const accepted = await client.hubSet("app.devA.refresh", true);
        expect(accepted).toEqual({ accepted: true });

        const batch = await queue.next();
        expect(calls).toEqual([true]);
        expect(batch.events.map((event) => event.kind)).toEqual(["operation", "result"]);
        expect(batch.events[0]).toMatchObject({
            kind: "operation",
            actor: "ai",
            key: "app.devA.refresh",
            value: true,
        });
        expect(batch.events[1]).toMatchObject({
            kind: "result",
            actor: "ai",
            key: "app.devA.refresh",
            ok: true,
        });
        expect(batch.events.some((event) => "opId" in event)).toBe(false);
    });

    it("动作失败时 result.ok=false，带错误文本", async () => {
        const fixture = await createFixture();
        fixture.user.setSetCallback("clipboard.devA.clear" as never, async () => {
            throw new Error("dbus 失败");
        });
        const { client, queue } = await connect(fixture);

        await client.hubSet("clipboard.devA.clear", "clipboard");
        const batch = await queue.next();
        expect(batch.events[1]).toMatchObject({
            kind: "result",
            actor: "ai",
            key: "clipboard.devA.clear",
            ok: false,
            error: "dbus 失败",
        });
    });

    it("用户动作和通配 key 动作也进入同一事件流", async () => {
        const fixture = await createFixture();
        const deleted: unknown[] = [];
        const key = "notification.devA.set.devA/1.delete" as never;
        fixture.user.setSetCallback(key, async (value) => {
            deleted.push(value);
        });
        const { client, queue } = await connect(fixture);

        await fixture.user.get(key).set?.(true as never);
        const userBatch = await queue.next();
        expect(userBatch.events).toMatchObject([
            { kind: "operation", actor: "user", key },
            { kind: "result", actor: "user", key, ok: true },
        ]);

        await client.hubSet("notification.*.set.devA/1.delete", false);
        const aiBatch = await queue.next();
        expect(aiBatch.events).toMatchObject([
            { kind: "operation", actor: "ai", key },
            { kind: "result", actor: "ai", key, ok: true },
        ]);
        expect(deleted).toEqual([true, false]);
    });

    it("hub.set 拒绝观测值/不存在动作的 key", async () => {
        const fixture = await createFixture();
        const { client } = await connect(fixture);
        await expect(client.hubSet("time.devA.hour", 1)).rejects.toThrow(/no action/);
    });

    it("状态订阅支持通配聚合，窗口内状态合并为最终值并去重", async () => {
        const fixture = await createFixture({ batchWindowMs: 30 });
        fixture.user.setData("notification.devA.set" as never, ["devA/1"] as never);
        fixture.user.setData(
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

        fixture.user.setData("notification.devB.set" as never, ["devB/2"] as never);
        fixture.user.setData("notification.devB.set" as never, ["devB/3"] as never);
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
        fixture.user.setData("notification.devB.set" as never, ["devB/3"] as never);
        await expect(queue.next(80)).rejects.toThrow(/超时/);

        // 删除回到初始以外的状态会推送最终值
        fixture.user.deleteData("notification.devB.set" as never);
        const deleted = await queue.next();
        expect(deleted.events[0]).toMatchObject({
            kind: "state",
            key: "notification.*.set",
            exists: true,
            value: ["devA/1"],
        });

        // 退订后不再推送
        await client.hubUnsubscribe(sub.subscriptionId);
        fixture.user.setData("notification.devB.set" as never, ["devB/4"] as never);
        await expect(queue.next(80)).rejects.toThrow(/超时/);
    });

    it("订阅缺失 key，之后出现和消失都按最终值推送", async () => {
        const fixture = await createFixture({ batchWindowMs: 20 });
        const { client, queue } = await connect(fixture);
        const sub = await client.hubGetAndSubscribe("wifi.devA.enabled");
        expect(sub.exists).toBe(false);

        fixture.user.setData("wifi.devA.enabled" as never, true as never);
        const appeared = await queue.next();
        expect(appeared.events[0]).toMatchObject({
            kind: "state",
            key: "wifi.devA.enabled",
            exists: true,
            value: true,
        });

        fixture.user.deleteData("wifi.devA.enabled" as never);
        const removed = await queue.next();
        expect(removed.events[0]).toMatchObject({ kind: "state", key: "wifi.devA.enabled", exists: false });
        expect(removed.events[0].kind === "state" && "value" in removed.events[0]).toBe(false);
    });

    it("窗口内状态回到上次发送值时抵消，不推送", async () => {
        const fixture = await createFixture({ batchWindowMs: 30 });
        fixture.user.setData("wifi.devA.enabled" as never, true as never);
        const { client, queue } = await connect(fixture);
        const sub = await client.hubGetAndSubscribe("wifi.devA.enabled");
        expect(sub.exists).toBe(true);

        fixture.user.setData("wifi.devA.enabled" as never, false as never);
        fixture.user.setData("wifi.devA.enabled" as never, true as never);
        await expect(queue.next(100)).rejects.toThrow(/超时/);
    });

    it("自动化文本事件和状态合并共用同一批次，操作/结果不合并", async () => {
        const fixture = await createFixture({ batchWindowMs: 40 });
        fixture.user.setSetCallback("app.devA.refresh" as never, async () => {});
        fixture.user.setData("wifi.devA.enabled" as never, true as never);
        const { client, queue } = await connect(fixture);
        await client.hubGetAndSubscribe("wifi.devA.enabled");

        fixture.server.emitAutomation("合盖电源策略运行：切换性能模式到 power-saver");
        await client.hubSet("app.devA.refresh", true);
        fixture.user.setData("wifi.devA.enabled" as never, false as never);
        fixture.user.setData("wifi.devA.enabled" as never, true as never);

        const batch = await queue.next();
        const kinds = batch.events.map((event) => event.kind);
        expect(kinds).toContain("automation");
        expect(kinds).toContain("operation");
        expect(kinds).toContain("result");
        expect(kinds).not.toContain("state");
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
        fixture.user.setData("wifi.devA.enabled" as never, true as never);
        await expect(second.queue.next(80)).rejects.toThrow(/超时/);
        await expect(second.client.hubGet("wifi.devA.enabled")).resolves.toMatchObject({ exists: true, value: true });
    });
});
