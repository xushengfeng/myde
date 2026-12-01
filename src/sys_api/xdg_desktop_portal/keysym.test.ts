import { describe, expect, it } from "vitest";
import { InputEventCodes as Key } from "../../input_codes/types";
import { keysymToKey } from "./keysym";

describe("keysymToKey", () => {
    it("maps unshifted ASCII", () => {
        expect(keysymToKey("a".charCodeAt(0))).toEqual({ keycode: Key.KEY_A, shift: false });
        expect(keysymToKey("1".charCodeAt(0))).toEqual({ keycode: Key.KEY_1, shift: false });
        expect(keysymToKey(";".charCodeAt(0))).toEqual({ keycode: Key.KEY_SEMICOLON, shift: false });
        expect(keysymToKey(" ".charCodeAt(0))).toEqual({ keycode: Key.KEY_SPACE, shift: false });
    });

    it("marks uppercase and shifted symbols", () => {
        expect(keysymToKey("A".charCodeAt(0))).toEqual({ keycode: Key.KEY_A, shift: true });
        expect(keysymToKey("!".charCodeAt(0))).toEqual({ keycode: Key.KEY_1, shift: true });
        expect(keysymToKey("?".charCodeAt(0))).toEqual({ keycode: Key.KEY_SLASH, shift: true });
        expect(keysymToKey("~".charCodeAt(0))).toEqual({ keycode: Key.KEY_GRAVE, shift: true });
    });

    it("maps special keysyms", () => {
        expect(keysymToKey(0xff0d)).toEqual({ keycode: Key.KEY_ENTER, shift: false });
        expect(keysymToKey(0xff08)).toEqual({ keycode: Key.KEY_BACKSPACE, shift: false });
        expect(keysymToKey(0xff51)).toEqual({ keycode: Key.KEY_LEFT, shift: false });
        expect(keysymToKey(0xffbe)).toEqual({ keycode: Key.KEY_F1, shift: false });
        expect(keysymToKey(0xffe3)).toEqual({ keycode: Key.KEY_LEFTCTRL, shift: false });
    });

    it("returns undefined for unknown keysyms", () => {
        expect(keysymToKey(0x123456)).toBeUndefined();
    });
});
