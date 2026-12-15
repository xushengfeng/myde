// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type InputImeTarget, setInputImeBridge, uInput } from "../src/input";

function mountInput(options: Parameters<typeof uInput>[0] = {}) {
    const input = uInput(options);
    document.body.appendChild(input.el);
    const proxy = input.el.querySelector<HTMLInputElement | HTMLTextAreaElement>("[data-desktop-input-proxy]");
    if (!proxy) throw new Error("missing proxy input");
    proxy.dispatchEvent(new FocusEvent("focus"));
    return { input, proxy };
}

function press(target: HTMLElement, key: string, code?: string, op: KeyboardEventInit = {}): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        code: code ?? key,
        ...op,
    });
    target.dispatchEvent(event);
    return event;
}

describe("桌面输入框组件", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        setInputImeBridge(undefined);
    });

    afterEach(() => {
        setInputImeBridge(undefined);
    });

    it("键入文本并派发 input 事件", () => {
        const { input, proxy } = mountInput();
        const onInput = vi.fn();
        input.el.addEventListener("input", onInput);
        press(proxy, "a", "KeyA");
        press(proxy, "b", "KeyB");
        expect(input.gv).toBe("ab");
        expect(proxy.value).toBe("ab");
        expect(onInput).toHaveBeenCalledTimes(2);
    });

    it("方向键移动光标，Shift 选择，Backspace/Delete 删除选区", () => {
        const { input, proxy } = mountInput({ value: "abcd" });
        press(proxy, "ArrowLeft", "ArrowLeft");
        press(proxy, "ArrowLeft", "ArrowLeft");
        press(proxy, "b", "KeyB");
        expect(input.gv).toBe("abbcd");

        // 光标在第二个 b 后，Shift+左选 "b"
        press(proxy, "ArrowLeft", "ArrowLeft", { shiftKey: true });
        press(proxy, "Backspace", "Backspace");
        expect(input.gv).toBe("abcd");

        // Delete 删右侧
        press(proxy, "ArrowLeft", "ArrowLeft");
        press(proxy, "ArrowLeft", "ArrowLeft");
        press(proxy, "Delete", "Delete");
        expect(input.gv).toBe("bcd");
    });

    it("Home/End、Ctrl+A 和 Backspace 选择替换", () => {
        const { input, proxy } = mountInput({ value: "abc" });
        press(proxy, "Home", "Home");
        press(proxy, "x", "KeyX");
        expect(input.gv).toBe("xabc");
        press(proxy, "End", "End");
        press(proxy, "y", "KeyY");
        expect(input.gv).toBe("xabcy");
        press(proxy, "a", "KeyA", { ctrlKey: true });
        press(proxy, "z", "KeyZ");
        expect(input.gv).toBe("z");
    });

    it("maxLength、程序赋值和外部 insertText 同步", () => {
        const { input, proxy } = mountInput({ maxLength: 3 });
        press(proxy, "a", "KeyA");
        press(proxy, "b", "KeyB");
        press(proxy, "c", "KeyC");
        press(proxy, "d", "KeyD");
        expect(input.gv).toBe("abc");
        input.sv("hello");
        expect(input.gv).toBe("hello");
        expect(proxy.value).toBe("hello");
        // 程序赋值绕过 maxLength 后，用户继续输入也不应再增加
        press(proxy, "!", "Digit1", { shiftKey: true });
        expect(input.gv).toBe("hello");

        document.body.innerHTML = "";
        const plain = mountInput();
        plain.input.sv("hello");
        expect(plain.input.gv).toBe("hello");
        expect(plain.proxy.value).toBe("hello");
        plain.input.insertText("!");
        expect(plain.input.gv).toBe("hello!");
    });

    it("多行输入 Enter 插入换行", () => {
        const { input, proxy } = mountInput({ multiline: true });
        press(proxy, "a", "KeyA");
        press(proxy, "Enter", "Enter");
        press(proxy, "b", "KeyB");
        expect(input.gv).toBe("a\nb");
    });

    it("窗口没有焦点事件时仍按 activeElement 登记输入法焦点", () => {
        let target: InputImeTarget | undefined;
        setInputImeBridge({
            focus(t) {
                target = t;
            },
            blur() {},
            keyDown() {
                return { handled: true, composing: false };
            },
            keyUp() {
                return true;
            },
        });
        const input = uInput();
        document.body.appendChild(input.el);
        const proxy = input.el.querySelector<HTMLElement>("[data-desktop-input-proxy]");
        if (!proxy) throw new Error("missing proxy");
        const ownDescriptor = Object.getOwnPropertyDescriptor(document, "activeElement");
        Object.defineProperty(document, "activeElement", { configurable: true, get: () => proxy });
        try {
            // 原生模式下窗口没有系统焦点：只更新 activeElement，不派发 focus 事件
            const event = press(proxy, "n", "KeyN");
            expect(event.defaultPrevented).toBe(true);
            expect(target).toBeTruthy();
            target?.setPreedit("ni");
            expect(input.gv).toBe("");
            expect(input.isComposing()).toBe(true);
            target?.commit("你");
            expect(input.gv).toBe("你");
            expect(input.isComposing()).toBe(false);
        } finally {
            if (ownDescriptor) Object.defineProperty(document, "activeElement", ownDescriptor);
            else delete (document as unknown as { activeElement?: unknown }).activeElement;
        }
    });

    it("输入法桥接：预编辑、上屏、合成标记和未消费按键回调", () => {
        const events: string[] = [];
        let target: InputImeTarget | undefined;
        const handled = true;
        let composing = true;
        setInputImeBridge({
            focus(t) {
                target = t;
                events.push("focus");
            },
            blur() {
                events.push("blur");
            },
            keyDown() {
                events.push("keydown");
                return { handled, composing };
            },
            keyUp() {
                return true;
            },
            isComposing() {
                return composing;
            },
        });
        const { input, proxy } = mountInput();
        const onInput = vi.fn();
        input.el.addEventListener("input", onInput);

        const event = press(proxy, "n", "KeyN");
        expect(event.defaultPrevented).toBe(true);
        expect(target).toBeTruthy();
        target?.setPreedit("ni");
        expect(input.gv).toBe("");
        expect(input.isComposing()).toBe(true);
        expect(input.el.textContent).toContain("ni");
        composing = false;
        target?.commit("你");
        expect(input.gv).toBe("你");
        expect(input.isComposing()).toBe(false);
        expect(input.el.textContent).not.toContain("ni");
        expect(onInput).toHaveBeenCalledTimes(1);

        // 输入法未消费：通过 fallbackKey 交回组件编辑，且不会重复上屏
        composing = false;
        const fallbackEvent = press(proxy, "b", "KeyB");
        expect(fallbackEvent.defaultPrevented).toBe(true);
        target?.fallbackKey(fallbackEvent);
        expect(input.gv).toBe("你b");
    });
});
