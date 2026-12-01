import { InputEventCodes as Key } from "../../input_codes/types";

/**
 * X11 keysym → Linux evdev keycode。
 *
 * RemoteDesktop 的 `NotifyKeyboardKeysym` 只给 keysym；RustDesk 在 portal 输入模式下
 * 对 ASCII 可打印字符正是走 keysym。Wayland 的 `input.key` 只认 evdev keycode，
 * 所以在这里按服务端默认的 US 布局换算。大写和符号需要额外的 Shift。
 */
export interface KeysymStroke {
    keycode: number;
    shift: boolean;
}

const STROKES: Record<number, KeysymStroke> = {};

function add(char: string, keycode: number, shift = false): void {
    STROKES[char.charCodeAt(0)] = { keycode, shift };
}

// 小写字母
for (let i = 0; i < 26; i += 1) add(String.fromCharCode(97 + i), Key.KEY_A + i);
// 大写字母
for (let i = 0; i < 26; i += 1) add(String.fromCharCode(65 + i), Key.KEY_A + i, true);

// 数字
for (let i = 1; i <= 9; i += 1) add(String(i), Key.KEY_1 + (i - 1));
add("0", Key.KEY_0);
add(")", Key.KEY_0, true);
add("!", Key.KEY_1, true);
add("@", Key.KEY_2, true);
add("#", Key.KEY_3, true);
add("$", Key.KEY_4, true);
add("%", Key.KEY_5, true);
add("^", Key.KEY_6, true);
add("&", Key.KEY_7, true);
add("*", Key.KEY_8, true);
add("(", Key.KEY_9, true);

// 符号键
add("-", Key.KEY_MINUS);
add("_", Key.KEY_MINUS, true);
add("=", Key.KEY_EQUAL);
add("+", Key.KEY_EQUAL, true);
add("[", Key.KEY_LEFTBRACE);
add("{", Key.KEY_LEFTBRACE, true);
add("]", Key.KEY_RIGHTBRACE);
add("}", Key.KEY_RIGHTBRACE, true);
add("\\", Key.KEY_BACKSLASH);
add("|", Key.KEY_BACKSLASH, true);
add(";", Key.KEY_SEMICOLON);
add(":", Key.KEY_SEMICOLON, true);
add("'", Key.KEY_APOSTROPHE);
add('"', Key.KEY_APOSTROPHE, true);
add("`", Key.KEY_GRAVE);
add("~", Key.KEY_GRAVE, true);
add(",", Key.KEY_COMMA);
add("<", Key.KEY_COMMA, true);
add(".", Key.KEY_DOT);
add(">", Key.KEY_DOT, true);
add("/", Key.KEY_SLASH);
add("?", Key.KEY_SLASH, true);
add(" ", Key.KEY_SPACE);

const SPECIAL: Record<number, KeysymStroke> = {
    65288: { keycode: Key.KEY_BACKSPACE, shift: false },
    65289: { keycode: Key.KEY_TAB, shift: false },
    65293: { keycode: Key.KEY_ENTER, shift: false },
    65307: { keycode: Key.KEY_ESC, shift: false },
    65535: { keycode: Key.KEY_DELETE, shift: false },
    65360: { keycode: Key.KEY_HOME, shift: false },
    65361: { keycode: Key.KEY_LEFT, shift: false },
    65362: { keycode: Key.KEY_UP, shift: false },
    65363: { keycode: Key.KEY_RIGHT, shift: false },
    65364: { keycode: Key.KEY_DOWN, shift: false },
    65365: { keycode: Key.KEY_PAGEUP, shift: false },
    65366: { keycode: Key.KEY_PAGEDOWN, shift: false },
    65367: { keycode: Key.KEY_END, shift: false },
    65379: { keycode: Key.KEY_INSERT, shift: false },
    65505: { keycode: Key.KEY_LEFTSHIFT, shift: false },
    65506: { keycode: Key.KEY_RIGHTSHIFT, shift: false },
    65507: { keycode: Key.KEY_LEFTCTRL, shift: false },
    65508: { keycode: Key.KEY_RIGHTCTRL, shift: false },
    65509: { keycode: Key.KEY_CAPSLOCK, shift: false },
    65511: { keycode: Key.KEY_LEFTMETA, shift: false },
    65512: { keycode: Key.KEY_RIGHTMETA, shift: false },
    65513: { keycode: Key.KEY_LEFTALT, shift: false },
    65514: { keycode: Key.KEY_RIGHTALT, shift: false },
    65515: { keycode: Key.KEY_LEFTMETA, shift: false },
    65516: { keycode: Key.KEY_RIGHTMETA, shift: false },
    65027: { keycode: Key.KEY_RIGHTALT, shift: false },
    65407: { keycode: Key.KEY_NUMLOCK, shift: false },
    65300: { keycode: Key.KEY_SCROLLLOCK, shift: false },
    65299: { keycode: Key.KEY_PAUSE, shift: false },
    65377: { keycode: Key.KEY_SYSRQ, shift: false },
    65383: { keycode: Key.KEY_MENU, shift: false },
    65421: { keycode: Key.KEY_KPENTER, shift: false },
    65450: { keycode: Key.KEY_KPASTERISK, shift: false },
    65451: { keycode: Key.KEY_KPPLUS, shift: false },
    65452: { keycode: Key.KEY_KPCOMMA ?? Key.KEY_KPDOT, shift: false },
    65453: { keycode: Key.KEY_KPMINUS, shift: false },
    65454: { keycode: Key.KEY_KPDOT, shift: false },
    65455: { keycode: Key.KEY_KPSLASH, shift: false },
    65456: { keycode: Key.KEY_KP0, shift: false },
    65457: { keycode: Key.KEY_KP1, shift: false },
    65458: { keycode: Key.KEY_KP2, shift: false },
    65459: { keycode: Key.KEY_KP3, shift: false },
    65460: { keycode: Key.KEY_KP4, shift: false },
    65461: { keycode: Key.KEY_KP5, shift: false },
    65462: { keycode: Key.KEY_KP6, shift: false },
    65463: { keycode: Key.KEY_KP7, shift: false },
    65464: { keycode: Key.KEY_KP8, shift: false },
    65465: { keycode: Key.KEY_KP9, shift: false },
    65469: { keycode: Key.KEY_KPEQUAL, shift: false },
};

for (let i = 0; i < 12; i += 1) {
    SPECIAL[0xffbe + i] = { keycode: Key.KEY_F1 + i, shift: false };
}

export function keysymToKey(keysym: number): KeysymStroke | undefined {
    return STROKES[keysym] ?? SPECIAL[keysym];
}
