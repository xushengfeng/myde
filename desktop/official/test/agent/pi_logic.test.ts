import { afterEach, describe, expect, it, vi } from "vitest";
import { AutomationGate } from "../../agent/pi/automation_gate";
import { isStateSettingAction, resolveActionWatchKeys } from "../../src/agent_action_watch";
import type { AgentAutomationEvent } from "../../src/agent_protocol";

function automation(text: string, keys: string[], at: number): AgentAutomationEvent {
    return { kind: "automation", text, keys, seq: 1, at };
}

afterEach(() => {
    vi.useRealTimers();
});

describe("action watch matching", () => {
    it("maps scattered actions to related state keys", () => {
        expect(resolveActionWatchKeys("fingerprint.devA.verify.request")).toEqual(["fingerprint.devA.verify"]);
        expect(resolveActionWatchKeys("volume.devA.outputs.sink1.volume")).toEqual([
            "volume.devA.outputs.sink1.volume",
        ]);
        expect(resolveActionWatchKeys("volume.devA.output.default.muted")).toEqual([
            "volume.devA.output.default.muted",
        ]);
        expect(resolveActionWatchKeys("notification.devA.set.devA/1.delete")).toEqual([
            "notification.devA.set.devA/1",
            "notification.devA.set",
        ]);
        expect(resolveActionWatchKeys("display.devA.screens.0.mode")).toEqual([
            "display.devA.screens.0.mode",
            "display.devA.screens.0.refreshRate",
        ]);
        expect(resolveActionWatchKeys("display.devA.screens.0.refreshRate")).toEqual([
            "display.devA.screens.0.refreshRate",
        ]);
        expect(resolveActionWatchKeys("desktop.devA.windows.devA%2F1.focus")).toEqual(["desktop.devA.state"]);
        expect(resolveActionWatchKeys("desktop.devA.idleTime")).toEqual(["desktop.devA.idle"]);
        expect(resolveActionWatchKeys("search.devA.select")).toEqual(["search.devA.selection"]);
        expect(resolveActionWatchKeys("search.devA.provider.devA%2Fp.results.devA%2Fr.invoke")).toEqual([]);
        expect(resolveActionWatchKeys("system.devA.refresh")).toEqual([
            "system.devA.cpu",
            "system.devA.memory",
            "system.devA.processes",
            "system.devA.topology",
        ]);
        expect(resolveActionWatchKeys("system.devA.processes.42-100.inspect")).toEqual([
            "system.devA.processes.42-100.detail",
        ]);
        expect(resolveActionWatchKeys("system.devA.processes.42-100.kill")).toEqual([
            "system.devA.processes.42-100",
            "system.devA.processes.42-100.detail",
            "system.devA.processes",
        ]);
        expect(resolveActionWatchKeys("system.devA.processes.42-100.killTree")).toEqual([
            "system.devA.processes.42-100",
            "system.devA.processes.42-100.detail",
            "system.devA.processes",
        ]);
        expect(resolveActionWatchKeys("system.devA.processes.42-100.priority")).toEqual([
            "system.devA.processes.42-100",
            "system.devA.processes.42-100.detail",
        ]);
        expect(resolveActionWatchKeys("system.devA.processes.42-100.affinity")).toEqual([
            "system.devA.processes.42-100",
            "system.devA.processes.42-100.detail",
        ]);
        expect(isStateSettingAction("system.devA.processes.42-100.priority")).toBe(true);
        expect(isStateSettingAction("system.devA.processes.42-100.affinity")).toBe(true);
        expect(isStateSettingAction("system.devA.processes.42-100.kill")).toBe(false);
        expect(resolveActionWatchKeys("time.devA.hour")).toEqual([]);
    });
});

describe("automation gate", () => {
    it("releases automation after a recent value release for any key", () => {
        vi.useFakeTimers();
        const released: AgentAutomationEvent[] = [];
        const gate = new AutomationGate({
            windowMs: 1000,
            now: () => Date.now(),
            onRelease: (event) => released.push(event),
        });

        gate.recordRelease(["a", "b"], 10_000);
        gate.handleAutomation(automation("after", ["x", "b"], 10_500));
        expect(released.map((event) => event.text)).toEqual(["after"]);
    });

    it("buffers automation that arrives before the value release", () => {
        vi.useFakeTimers();
        const released: AgentAutomationEvent[] = [];
        const gate = new AutomationGate({
            windowMs: 1000,
            now: () => Date.now(),
            onRelease: (event) => released.push(event),
        });

        gate.handleAutomation(automation("before", ["a"], 10_000));
        expect(released).toHaveLength(0);
        gate.recordRelease(["a"], 10_500);
        expect(released.map((event) => event.text)).toEqual(["before"]);
    });

    it("drops automation if no related value is released within the window", () => {
        vi.useFakeTimers();
        const released: AgentAutomationEvent[] = [];
        const gate = new AutomationGate({
            windowMs: 1000,
            now: () => Date.now(),
            onRelease: (event) => released.push(event),
        });

        gate.handleAutomation(automation("late", ["a"], 10_000));
        vi.advanceTimersByTime(1001);
        gate.recordRelease(["a"], 11_500);
        expect(released).toHaveLength(0);
    });

    it("clear removes pending automations", () => {
        vi.useFakeTimers();
        const released: AgentAutomationEvent[] = [];
        const gate = new AutomationGate({
            windowMs: 1000,
            now: () => Date.now(),
            onRelease: (event) => released.push(event),
        });

        gate.handleAutomation(automation("pending", ["a"], 10_000));
        gate.clear();
        gate.recordRelease(["a"], 10_100);
        expect(released).toHaveLength(0);
    });
});
