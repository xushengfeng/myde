import { describe, expect, it } from "vitest";
import { type InputLocks, type InputSimHost, inputSim, type SimEventInit } from "./input_sim";

/** 只收集派发事件的宿主 */
function fakeHost(events: SimEventInit[]): InputSimHost {
    return {
        targetAt: () => null,
        activeTarget: () => null,
        focus: () => {},
        dispatch: (_target, event) => {
            events.push(event);
            return { defaultPrevented: false };
        },
    };
}

function keyEvent(webCode: string, type: "down" | "up" = "down", repeat = false) {
    return { kind: "key" as const, type, code: 0, webCode, repeat, source: "evdev" as const };
}

describe("inputSim locks", () => {
    it("CapsLock / NumLock 按下翻转，repeat 和抬起不重复翻转", () => {
        const events: SimEventInit[] = [];
        const sim = new inputSim(fakeHost(events));
        const changes: InputLocks[] = [];
        sim.onLockChange((locks) => changes.push(locks));

        sim.emit(keyEvent("CapsLock"));
        expect(sim.getLocks()).toEqual({ capsLock: true, numLock: false });
        // 事件本身带按下前的 Lock 状态（Rime/CapsLock 切换约定）
        const capsEvent = events.at(-1);
        expect(capsEvent?.kind === "key" && capsEvent.capsLock).toBe(false);
        sim.emit(keyEvent("CapsLock", "down", true));
        sim.emit(keyEvent("CapsLock", "up"));
        expect(sim.getLocks().capsLock).toBe(true);

        sim.emit(keyEvent("NumLock"));
        expect(sim.getLocks()).toEqual({ capsLock: true, numLock: true });
        sim.emit(keyEvent("NumLock", "down", true));
        sim.emit(keyEvent("NumLock", "up"));
        expect(sim.getLocks().numLock).toBe(true);
        expect(changes).toEqual([
            { capsLock: true, numLock: false },
            { capsLock: true, numLock: true },
        ]);
    });

    it("字母按 CapsLock 大小写，数字键盘按 NumLock 在数字和导航键之间切换", () => {
        const events: SimEventInit[] = [];
        const sim = new inputSim(fakeHost(events));
        const lastKey = () => {
            const event = events.at(-1);
            return event?.kind === "key" ? event : undefined;
        };

        sim.emit(keyEvent("KeyA"));
        expect(lastKey()).toMatchObject({ key: "a", capsLock: false, numLock: false });

        sim.emit(keyEvent("CapsLock"));
        sim.emit(keyEvent("KeyA"));
        expect(lastKey()).toMatchObject({ key: "A", capsLock: true, numLock: false });

        // NumLock 默认关：小键盘是导航键
        sim.emit(keyEvent("Numpad7"));
        expect(lastKey()).toMatchObject({ key: "Home", numLock: false });
        sim.emit(keyEvent("NumpadDecimal"));
        expect(lastKey()).toMatchObject({ key: "Delete" });

        sim.emit(keyEvent("NumLock"));
        sim.emit(keyEvent("Numpad7"));
        expect(lastKey()).toMatchObject({ key: "7", numLock: true });
        sim.emit(keyEvent("NumpadDecimal"));
        expect(lastKey()).toMatchObject({ key: "." });
        // 加减乘除不受 NumLock 影响
        sim.emit(keyEvent("NumpadAdd"));
        expect(lastKey()).toMatchObject({ key: "+" });
    });
});
