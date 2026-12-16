import { describe, expect, it } from "vitest";
import { createHub } from "../../src/hub";
import { createLidPowerPolicy } from "../../src/policies";
import { Registry } from "../../src/registry";

type State = {
    [key: string]: unknown;
};

const LID = "power.devA.lidClosed";
const PROFILE = "power.profile.devA";

function setup(initial: { lidClosed?: boolean; profile?: string } = {}, options: { applyToRaw?: boolean } = {}) {
    const raw = new Registry<State>();
    const view = new Registry<State>();
    raw.setData(LID, initial.lidClosed ?? false);
    if (initial.profile !== undefined) raw.setData(PROFILE, initial.profile);
    const hub = createHub({ raw, view, actions: view });
    const ops: unknown[] = [];
    const runs: Array<{ text: string; keys: string[] }> = [];
    const applyToRaw = options.applyToRaw ?? true;
    view.setSetCallback(PROFILE as never, async (value: unknown) => {
        ops.push(value);
        if (applyToRaw) raw.setData(PROFILE, value);
    });
    const lid = createLidPowerPolicy(hub, {
        deviceId: "devA",
        onRun: (text, keys) => runs.push({ text, keys }),
    });
    return { raw, view, hub, lid, ops, runs };
}

describe("lid power policy", () => {
    it("合盖发出切到 power-saver 的操作，开盖发出恢复操作", async () => {
        const { raw, view, hub, ops, runs } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver"]);
        expect(raw.peek(PROFILE)).toBe("power-saver");
        expect(view.peek(PROFILE)).toBe("power-saver");
        expect(hub.get(PROFILE)).toBe("power-saver");
        expect(runs).toEqual([{ text: "合盖电源策略运行：切换性能模式到 power-saver", keys: [PROFILE] }]);

        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "balanced"]);
        expect(hub.get(PROFILE)).toBe("balanced");
        expect(runs.at(-1)).toEqual({
            text: "开盖电源策略运行：恢复性能模式 balanced",
            keys: [PROFILE],
        });
    });

    it("合盖期间本机 UI/AI 的覆盖操作取消生命周期，开盖不恢复", async () => {
        const { raw, hub, ops, runs } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        await Promise.resolve();
        await hub.operate(PROFILE, "performance", { kind: "ai" });

        expect(hub.get(PROFILE)).toBe("performance");
        const closeRuns = runs.length;

        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "performance"]);
        expect(hub.get(PROFILE)).toBe("performance");
        expect(runs).toHaveLength(closeRuns);
    });

    it("合盖期间远端来源的操作同样取消生命周期", async () => {
        const { raw, view, hub, ops } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        await Promise.resolve();
        await view.invokeAction(PROFILE as never, "performance", "remote", { from: "devB" });

        expect(hub.get(PROFILE)).toBe("performance");
        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "performance"]);
        expect(hub.get(PROFILE)).toBe("performance");
    });

    it("覆盖操作即使执行失败也取消生命周期", async () => {
        const { raw, view, hub, ops } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        await Promise.resolve();
        view.setSetCallback(PROFILE as never, async () => {
            throw new Error("设置失败");
        });
        await expect(hub.operate(PROFILE, "performance", { kind: "ui" })).resolves.toBe(false);
        expect(raw.peek(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver"]);
        expect(raw.peek(PROFILE)).toBe("power-saver");
    });

    it("等待 profile 上报期间被覆盖，之后 profile 到达也不接管", async () => {
        const { raw, view, hub, ops } = setup({ lidClosed: true }, { applyToRaw: false });

        expect(ops).toEqual([]);
        view.setSetCallback(PROFILE as never, async () => {
            throw new Error("设置失败");
        });
        await expect(hub.operate(PROFILE, "performance", { kind: "ui" })).resolves.toBe(false);

        raw.setData(PROFILE, "balanced");
        await Promise.resolve();
        expect(ops).toEqual([]);

        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual([]);
    });

    it("等待 profile 就绪后再接管并恢复", async () => {
        const { raw, ops } = setup();

        raw.setData(LID, true);
        await Promise.resolve();
        expect(ops).toEqual([]);

        raw.setData(PROFILE, "balanced");
        await Promise.resolve();
        expect(ops).toEqual(["power-saver"]);
        expect(raw.peek(PROFILE)).toBe("power-saver");

        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "balanced"]);
        expect(raw.peek(PROFILE)).toBe("balanced");
    });

    it("启动时合盖已关闭也会接管，空 profile 等待首次有效观测", async () => {
        const setupClosed = setup({ lidClosed: true, profile: "balanced" });
        expect(setupClosed.ops).toEqual(["power-saver"]);
        expect(setupClosed.raw.peek(PROFILE)).toBe("power-saver");

        const { raw, ops } = setup();
        raw.setData(PROFILE, "");
        raw.setData(LID, true);
        await Promise.resolve();
        expect(ops).toEqual([]);
        raw.setData(PROFILE, "balanced");
        await Promise.resolve();
        expect(ops).toEqual(["power-saver"]);
    });

    it("取消后下一次合盖是新生命周期，会重新接管", async () => {
        const { raw, hub, ops } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        await Promise.resolve();
        await hub.operate(PROFILE, "performance", { kind: "ui" });
        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "performance"]);

        raw.setData(LID, true);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "performance", "power-saver"]);
        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "performance", "power-saver", "performance"]);
        expect(raw.peek(PROFILE)).toBe("performance");
    });

    it("重复合盖/开盖观测幂等，策略记忆不写入共享视图", async () => {
        const { raw, view, ops } = setup({ profile: "balanced" });

        raw.setData(LID, true);
        raw.setData(LID, true);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver"]);

        raw.setData(LID, false);
        raw.setData(LID, false);
        await Promise.resolve();
        expect(ops).toEqual(["power-saver", "balanced"]);

        expect(view.keys().some((key) => key.includes("lid.power"))).toBe(false);
        expect(view.keys().some((key) => key.includes(".mem"))).toBe(false);
    });
});
