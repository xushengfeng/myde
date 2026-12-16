import { describe, expect, it } from "vitest";
import { createHub, type ObservationEvent, type OperationIntent } from "../../src/hub";
import { Registry } from "../../src/registry";

function setup() {
    const raw = new Registry<any>();
    const view = new Registry<any>();
    raw.setData("power.profile.devA", "balanced");
    const hub = createHub({ raw, view, actions: view });
    return { raw, view, hub };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((res) => {
        resolve = res;
    });
    return { promise, resolve };
}

async function flushMicrotasks() {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

describe("观测层与统一视图", () => {
    it("本地 raw 观测镜像到视图，删除也同步", () => {
        const { raw, view, hub } = setup();

        expect(view.peek("power.profile.devA")).toBe("balanced");
        expect(hub.get("power.profile.devA")).toBe("balanced");
        expect(hub.read("power.profile.devA")).toEqual({ exists: true, value: "balanced" });
        expect(hub.raw.get("power.profile.devA")).toBe("balanced");

        raw.setData("wifi.devA.enabled", true);
        expect(view.peek("wifi.devA.enabled")).toBe(true);
        expect(hub.read("wifi.devA.enabled")).toEqual({ exists: true, value: true });

        raw.deleteData("wifi.devA.enabled");
        expect(view.has("wifi.devA.enabled")).toBe(false);
        expect(hub.read("wifi.devA.enabled")).toEqual({ exists: false });
    });

    it("远端观测只写视图，不进 raw，并发出 remote 观测事件", () => {
        const { raw, hub, view } = setup();
        const observations: ObservationEvent[] = [];
        hub.onObservation("power.profile.devB", (event) => observations.push(event));

        hub.applyRemote("power.profile.devB", "power-saver");

        expect(view.peek("power.profile.devB")).toBe("power-saver");
        expect(raw.has("power.profile.devB")).toBe(false);
        expect(hub.raw.has("power.profile.devB")).toBe(false);
        expect(hub.read("power.profile.devB")).toEqual({ exists: true, value: "power-saver" });
        expect(observations).toMatchObject([{ key: "power.profile.devB", value: "power-saver", source: "remote" }]);

        hub.applyRemote("power.profile.devB", undefined, false);
        expect(view.has("power.profile.devB")).toBe(false);
        expect(hub.read("power.profile.devB")).toEqual({ exists: false });
        expect(observations.at(-1)).toMatchObject({ exists: false, source: "remote" });
    });

    it("直接写视图作为本地视图观测，不回写 raw", () => {
        const { raw, hub, view } = setup();
        const observations: ObservationEvent[] = [];
        hub.onObservation("desktop.devA.state", (event) => observations.push(event));

        view.setData("desktop.devA.state", { currentScreen: "devA/0", focusedWindow: null });

        expect(raw.has("desktop.devA.state")).toBe(false);
        expect(hub.read("desktop.devA.state")).toEqual({
            exists: true,
            value: { currentScreen: "devA/0", focusedWindow: null },
        });
        expect(observations).toMatchObject([{ key: "desktop.devA.state", source: "view", exists: true }]);
    });

    it("通配读取聚合本地观测与远端副本", () => {
        const { raw, hub, view } = setup();
        raw.setData("notification.devA.set", ["devA/1"]);
        hub.applyRemote("notification.devB.set", ["devB/2"]);

        const read = hub.read("notification.*.set");
        expect(read.exists).toBe(true);
        expect([...(read.value as string[])].sort()).toEqual(["devA/1", "devB/2"]);
        expect(view.has("notification.*.set")).toBe(true);
    });

    it("相同观测值不重复通知", () => {
        const { raw, hub } = setup();
        let count = 0;
        hub.onRaw("power.profile.devA", () => count++);

        raw.setData("power.profile.devA", "performance");
        raw.setData("power.profile.devA", "performance");

        expect(count).toBe(1);
    });

    it("只在 raw 观测上广播，视图镜像不重复触发 raw 订阅", () => {
        const { raw, hub } = setup();
        const rawEvents: unknown[] = [];
        const allEvents: ObservationEvent[] = [];
        hub.onRaw("power.profile.devA", (event) => rawEvents.push(event.value));
        hub.onObservation("power.profile.devA", (event) => allEvents.push(event));

        raw.setData("power.profile.devA", "performance");
        hub.applyRemote("power.profile.devA", "power-saver");
        hub.applyRemote("power.profile.devA", "balanced");

        expect(rawEvents).toEqual(["performance"]);
        expect(allEvents).toMatchObject([
            { value: "performance", source: "raw" },
            { value: "power-saver", source: "remote" },
            { value: "balanced", source: "remote" },
        ]);
    });
});

describe("操作意图边界", () => {
    it("本地动作在执行前发布意图，并带出关联 state key", async () => {
        const { view, hub } = setup();
        const order: string[] = [];
        const intents: OperationIntent[] = [];
        const actionKey = "volume.devA.outputs.sink1.setVolume";
        const stateKey = "volume.devA.outputs.sink1";

        view.setSetCallback(actionKey, async (value: unknown) => {
            order.push(`run:${value}`);
        });
        hub.onIntent(actionKey, (intent) => {
            order.push("intent");
            intents.push(intent);
        });

        await view.invokeAction(actionKey, 0.5, "user");

        expect(order).toEqual(["intent", "run:0.5"]);
        expect(intents).toHaveLength(1);
        expect(intents[0]).toMatchObject({
            key: actionKey,
            value: 0.5,
            origin: { kind: "ui" },
        });
        expect(intents[0].affectedKeys).toEqual(expect.arrayContaining([stateKey]));

        const matched: OperationIntent[] = [];
        hub.onIntent(stateKey, (intent) => matched.push(intent));
        await view.invokeAction(actionKey, 0.25, "user");
        expect(matched).toHaveLength(1);
        expect(matched[0].key).toBe(actionKey);
    });

    it("状态设置操作同 key 后来者覆盖挂起操作，串行执行且意图都发布", async () => {
        const { view, hub } = setup();
        const gates = [deferred<void>(), deferred<void>()];
        const calls: unknown[] = [];
        const intents: OperationIntent[] = [];
        let index = 0;
        const actionKey = "volume.devA.outputs.sink1.setVolume";
        view.setSetCallback(actionKey, async (value: unknown) => {
            calls.push(value);
            await gates[index++].promise;
        });
        hub.onIntent(actionKey, (intent) => intents.push(intent));

        const p1 = view.invokeAction(actionKey, 0.1, "user");
        const p2 = view.invokeAction(actionKey, 0.2, "user");
        const p3 = view.invokeAction(actionKey, 0.3, "user");
        expect(calls).toEqual([0.1]);
        expect(intents.map((intent) => intent.value)).toEqual([0.1, 0.2, 0.3]);

        gates[0].resolve();
        await expect(p1).resolves.toBe(true);
        await expect(p2).resolves.toBe(true);
        await flushMicrotasks();
        expect(calls).toEqual([0.1, 0.3]);

        gates[1].resolve();
        await expect(p3).resolves.toBe(true);
    });

    it("一次性命令按序执行，不合并", async () => {
        const { view } = setup();
        const gates = [deferred<void>(), deferred<void>()];
        const order: string[] = [];
        let index = 0;
        const actionKey = "media.devA.set.spotify.next";
        view.setSetCallback(actionKey, async () => {
            const current = index++;
            order.push(`start:${current}`);
            await gates[current].promise;
            order.push(`end:${current}`);
        });

        const p1 = view.invokeAction(actionKey, true, "user");
        const p2 = view.invokeAction(actionKey, true, "user");
        expect(order).toEqual(["start:0"]);

        gates[0].resolve();
        await flushMicrotasks();
        expect(order).toEqual(["start:0", "end:0", "start:1"]);

        gates[1].resolve();
        await expect(Promise.all([p1, p2])).resolves.toEqual([true, true]);
        expect(order).toEqual(["start:0", "end:0", "start:1", "end:1"]);
    });

    it("origin 能区分 ui / ai / remote / policy", async () => {
        const { view, hub } = setup();
        const intents: OperationIntent[] = [];
        hub.onIntent("test.act", (intent) => intents.push(intent));
        view.setSetCallback("test.act", async () => {});

        await view.invokeAction("test.act", 1, "user");
        await view.invokeAction("test.act", 2, "ai");
        await view.invokeAction("test.act", 3, "remote", { from: "devB" });
        await hub.operate("test.act", 4, { kind: "policy", id: "lid.power" });

        expect(intents.map((intent) => intent.origin)).toEqual([
            { kind: "ui" },
            { kind: "ai" },
            { kind: "remote", from: "devB" },
            { kind: "policy", id: "lid.power" },
        ]);
        expect(intents.map((intent) => intent.value)).toEqual([1, 2, 3, 4]);
        expect(intents.map((intent) => intent.seq)).toEqual([1, 2, 3, 4]);
    });

    it("动作路由转发到远端时不发布本机意图，由属主边界接收操作时发布", async () => {
        const { view, hub } = setup();
        const intents: OperationIntent[] = [];
        const routed: unknown[] = [];
        hub.onIntent("desktop.devB.windows.devB%2F1.focus", (intent) => intents.push(intent));
        view.setActionRouter((pattern) =>
            pattern === "desktop.devB.windows.devB%2F1.focus"
                ? {
                      key: pattern,
                      callback: async (value: unknown) => {
                          routed.push(value);
                      },
                  }
                : undefined,
        );

        const accepted = await view.invokeAction("desktop.devB.windows.devB%2F1.focus", true, "user");

        expect(accepted).toBe(true);
        expect(routed).toEqual([true]);
        expect(intents).toEqual([]);
    });

    it("未知动作不发布意图，返回 false", async () => {
        const { hub } = setup();
        const intents: OperationIntent[] = [];
        hub.onIntent("*", (intent) => intents.push(intent));

        await expect(hub.operate("missing.act", 1, { kind: "ui" })).resolves.toBe(false);
        expect(intents).toEqual([]);
    });

    it("resolveActionKey 解析通配和路由动作，供 AI 建临时订阅前校验", () => {
        const { view, hub } = setup();
        view.setSetCallback("notification.devA.set.devA/1.delete", async () => {});
        view.setActionRouter((pattern) =>
            pattern === "app.devB.set.devB%2Ffoo.launch"
                ? {
                      key: pattern,
                      callback: async () => {},
                  }
                : undefined,
        );

        expect(hub.resolveActionKey("notification.*.set.devA/1.delete")).toBe("notification.devA.set.devA/1.delete");
        expect(hub.resolveActionKey("app.devB.set.devB%2Ffoo.launch")).toBe("app.devB.set.devB%2Ffoo.launch");
        expect(hub.resolveActionKey("power.profile.devA")).toBeUndefined();
    });

    it("dispose 停止观测和意图通知", async () => {
        const { raw, view, hub } = setup();
        const observations: ObservationEvent[] = [];
        const intents: OperationIntent[] = [];
        hub.onObservation("*", (event) => observations.push(event));
        hub.onIntent("*", (intent) => intents.push(intent));
        view.setSetCallback("test.act", async () => {});

        hub.dispose();
        raw.setData("power.profile.devA", "performance");
        await view.invokeAction("test.act", 1, "user");

        expect(observations).toEqual([]);
        expect(intents).toEqual([]);
    });
});
