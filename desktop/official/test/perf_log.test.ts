import { describe, expect, it } from "vitest";
import { computeBatteryReport, type PerfBattery, type PerfRecord, type PerfState, stateAt } from "../src/perf_log";

const BASE = 1_700_000_000_000;
const HOUR = 60 * 60 * 1000;

function state(battery: PerfBattery | null, fg: PerfState["fg"] = null): PerfState {
    return {
        battery,
        lid: false,
        wifi: null,
        bt: [],
        screen: { refresh: 120, on: true },
        profile: "balanced",
        fg,
    };
}

function sample(t: number, battery: PerfBattery): PerfRecord {
    return {
        kind: "sample",
        t,
        cpu: { all: 10, cores: [10, 20] },
        mem: 1024,
        st: state(battery),
    };
}

describe("perf_log", () => {
    it("replays events from the latest checkpoint", () => {
        const records: PerfRecord[] = [
            { kind: "checkpoint", t: BASE, st: state({ percent: 80, charging: false }, null) },
            {
                kind: "event",
                t: BASE + 10,
                field: "fg",
                value: { handle: "w1", appid: "firefox", title: "A" },
            },
            {
                kind: "event",
                t: BASE + 20,
                field: "fg",
                value: { handle: "w2", appid: "terminal", title: "B" },
            },
        ];
        expect(stateAt(records, BASE + 5)?.fg).toBeNull();
        expect(stateAt(records, BASE + 15)?.fg?.handle).toBe("w1");
        expect(stateAt(records, BASE + 20)?.fg?.handle).toBe("w2");
    });

    it("calculates discharge prediction", () => {
        const records: PerfRecord[] = [
            { kind: "checkpoint", t: BASE, st: state({ percent: 100, charging: false }) },
            sample(BASE + HOUR, { percent: 95, charging: false }),
            sample(BASE + HOUR * 2, { percent: 90, charging: false }),
            sample(BASE + HOUR * 3, { percent: 85, charging: false }),
        ];
        const report = computeBatteryReport(records, BASE + HOUR * 3.5);
        expect(report.current).toEqual({ percent: 85, charging: false });
        expect(report.lastFullAt).toBe(BASE);
        expect(report.prediction?.kind).toBe("discharging");
        if (report.prediction?.kind === "discharging") {
            expect(report.prediction.remainingMs / HOUR).toBeCloseTo(17, 5);
        }
        expect(report.points.length).toBe(4);
    });

    it("calculates usage after a full charge", () => {
        const fiveMinutes = 5 * 60 * 1000;
        const records: PerfRecord[] = [{ kind: "checkpoint", t: BASE, st: state({ percent: 100, charging: false }) }];
        for (let index = 1; index <= 6; index++) {
            records.push(sample(BASE + fiveMinutes * index, { percent: 90, charging: false }));
        }
        const report = computeBatteryReport(records, BASE + fiveMinutes * 6);
        expect(report.lastFullAt).toBe(BASE);
        expect(report.usedSinceFullMs).toBe(fiveMinutes * 5);
    });

    it("calculates charging prediction", () => {
        const records: PerfRecord[] = [
            { kind: "checkpoint", t: BASE, st: state({ percent: 50, charging: true }) },
            sample(BASE + HOUR, { percent: 60, charging: true }),
            sample(BASE + HOUR * 2, { percent: 70, charging: true }),
        ];
        const report = computeBatteryReport(records, BASE + HOUR * 2.5);
        expect(report.current).toEqual({ percent: 70, charging: true });
        expect(report.lastFullAt).toBeNull();
        expect(report.usedSinceFullMs).toBeNull();
        expect(report.prediction?.kind).toBe("charging");
        if (report.prediction?.kind === "charging") {
            expect(report.prediction.remainingMs / HOUR).toBeCloseTo(3, 5);
        }
    });
});
