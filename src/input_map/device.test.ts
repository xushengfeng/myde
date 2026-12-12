import { describe, expect, it } from "vitest";
import type { DeviceInfo } from "../../packages/myde-input/src/types";
import { InputEventCodes } from "../input_codes/types";
import { canPoint, inputDeviceKey, inputDeviceKind, isTouchpad } from "./device";

function makeDevice(patch: {
    type?: DeviceInfo["type"];
    rel?: number[];
    abs?: number[];
    keys?: number[];
    hasMouse?: boolean;
    hasTouchpad?: boolean;
    hasTouchscreen?: boolean;
    phys?: string;
    name?: string;
}): DeviceInfo {
    const abs = patch.abs ?? [];
    return {
        path: "/dev/input/event3",
        name: patch.name ?? "Test Device",
        type: patch.type ?? "mouse",
        phys: patch.phys ?? "usb-0000:00:14.0-1/input0",
        vendor: 0x1234,
        product: 0x5678,
        version: 1,
        capabilities: {
            eventTypes: [],
            keyCodes: patch.keys ?? [],
            relAxes: patch.rel ?? [],
            absAxes: abs,
            hasKeyboard: false,
            hasMouse: patch.hasMouse ?? false,
            hasTouchpad: patch.hasTouchpad ?? false,
            hasTouchscreen: patch.hasTouchscreen ?? false,
        },
        absInfo: Object.fromEntries(abs.map((code) => [code, { min: 0, max: 32767, fuzz: 0, flat: 0, resolution: 0 }])),
        errors: [],
    };
}

describe("input device kind", () => {
    it("treats a relative mouse as a mouse", () => {
        const info = makeDevice({
            rel: [InputEventCodes.REL_X, InputEventCodes.REL_Y],
            hasMouse: true,
        });
        expect(inputDeviceKind(info)).toBe("mouse");
    });

    it("treats a vbox-style absolute pointer as absolute, not as a relative mouse", () => {
        const info = makeDevice({
            name: "VirtualBox USB Tablet",
            abs: [InputEventCodes.ABS_X, InputEventCodes.ABS_Y],
            keys: [InputEventCodes.BTN_LEFT, InputEventCodes.BTN_RIGHT],
            hasMouse: true,
            hasTouchpad: true,
        });
        expect(canPoint(info)).toBe(true);
        expect(isTouchpad(info)).toBe(false);
        expect(inputDeviceKind(info)).toBe("absolute");
    });

    it("keeps a touchpad without contact signals as a touchpad", () => {
        const info = makeDevice({
            name: "AlpsPS/2 Touchpad",
            abs: [InputEventCodes.ABS_X, InputEventCodes.ABS_Y],
            keys: [InputEventCodes.BTN_LEFT],
            hasMouse: true,
            hasTouchpad: true,
        });
        expect(isTouchpad(info)).toBe(true);
        expect(inputDeviceKind(info)).toBe("touchpad");
    });

    it("treats a touchpad's absolute axes as a touchpad", () => {
        const info = makeDevice({
            abs: [
                InputEventCodes.ABS_MT_POSITION_X,
                InputEventCodes.ABS_MT_POSITION_Y,
                InputEventCodes.ABS_MT_TRACKING_ID,
            ],
            hasTouchpad: true,
        });
        expect(isTouchpad(info)).toBe(true);
        expect(inputDeviceKind(info)).toBe("touchpad");
    });

    it("keeps a touchscreen separate from absolute pointing devices", () => {
        const info = makeDevice({
            abs: [InputEventCodes.ABS_X, InputEventCodes.ABS_Y],
            hasTouchscreen: true,
        });
        expect(inputDeviceKind(info)).toBe("touchscreen");
    });

    it("classifies an absolute tablet as absolute", () => {
        const info = makeDevice({
            type: "tablet",
            abs: [InputEventCodes.ABS_X, InputEventCodes.ABS_Y],
        });
        expect(inputDeviceKind(info)).toBe("absolute");
    });
});

describe("input device identity", () => {
    it("uses phys to keep two same-model devices apart", () => {
        const first = makeDevice({ phys: "usb-0000:00:14.0-1/input0" });
        const second = makeDevice({ phys: "usb-0000:00:14.0-2/input0" });
        expect(inputDeviceKey(first)).not.toBe(inputDeviceKey(second));
    });

    it("falls back to name and usb id without phys", () => {
        const info = makeDevice({ phys: "" });
        expect(inputDeviceKey(info)).toBe("Test Device|1234:5678");
    });
});
