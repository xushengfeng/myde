// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { mapKeyCode } from "../../../src/input_map/web2x";
import type { ImComposeState, ImKeyResult, inputMethod } from "../../../src/sys_api/input_method";
import { ImeController } from "../src/ime/ime";
import { setInputImeBridge, uInput } from "../src/input";

(globalThis as unknown as { myde: unknown }).myde = {
    MInputMap: { mapKeyCode },
};

const emptyCompose = (): ImComposeState => ({
    preedit: "",
    preeditCursor: 0,
    panelPreedit: "",
    clientPreedit: "",
    clientPreeditEnabled: true,
    auxiliary: "",
    candidates: [],
    candidateLabels: [],
    candidateCursor: -1,
    candidateLayout: 0,
    hasPrev: false,
    hasNext: false,
});

class FakeContext {
    private listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    keyEvents: number[] = [];
    focused = 0;
    resetCount = 0;
    private preedit = "";

    on(event: string, cb: (...args: unknown[]) => void) {
        const set = this.listeners.get(event) ?? new Set();
        this.listeners.set(event, set);
        set.add(cb);
        return () => set.delete(cb);
    }

    emit(event: string, ...args: unknown[]) {
        for (const cb of this.listeners.get(event) ?? []) cb(...args);
        if (event === "update") this.preedit = (args[0] as ImComposeState).preedit;
    }

    async focus() {
        this.focused++;
    }
    async blur() {}
    async reset() {
        this.resetCount++;
        this.preedit = "";
        this.emit("update", emptyCompose());
    }
    async keyEvent(keysym: number): Promise<ImKeyResult> {
        this.keyEvents.push(keysym);
        if (keysym === 0xff0d) {
            if (this.preedit) {
                const committed = this.preedit === "n" ? "你" : this.preedit;
                this.preedit = "";
                this.emit("commit", committed);
                this.emit("update", emptyCompose());
                return { ...emptyCompose(), handled: true, committed };
            }
            return { ...emptyCompose(), handled: false, committed: "" };
        }
        if (keysym === 0x6e || keysym === 0x61) {
            const preedit = keysym === 0x6e ? "n" : "a";
            const state: ImComposeState = {
                ...emptyCompose(),
                preedit,
                clientPreedit: preedit,
                panelPreedit: preedit,
                candidates: ["你"],
            };
            this.preedit = preedit;
            this.emit("update", state);
            return { ...state, handled: true, committed: "" };
        }
        return { ...emptyCompose(), handled: false, committed: "" };
    }
    async selectCandidate(index: number): Promise<ImKeyResult> {
        return { ...emptyCompose(), handled: true, committed: index === 0 ? "你" : "" };
    }
    async nextPage(): Promise<ImComposeState> {
        return emptyCompose();
    }
    async prevPage(): Promise<ImComposeState> {
        return emptyCompose();
    }
    async commit(): Promise<ImKeyResult> {
        return { ...emptyCompose(), handled: true, committed: "" };
    }
    async destroy() {}
}

function createFakeInputMethod() {
    let state: 0 | 1 | 2 = 1;
    let currentName = "keyboard-us";
    const ctx = new FakeContext();
    const calls = { toggle: 0, setCurrentIM: [] as string[] };
    const rime = {
        uniqueName: "rime",
        name: "中州韵",
        nativeName: "Rime",
        icon: "rime",
        label: "中",
        languageCode: "zh",
        addon: "rime",
        layout: "",
        isConfigurable: true,
    };
    const keyboard = {
        ...rime,
        uniqueName: "keyboard-us",
        name: "英语",
        label: "英",
        languageCode: "en",
    };
    const im = {
        async init() {
            return true;
        },
        async createContext() {
            return ctx;
        },
        async getState() {
            return state;
        },
        async getCurrentIM() {
            return currentName === "keyboard-us" ? keyboard : rime;
        },
        async getGroupInfo() {
            return {
                name: "default",
                defaultInputMethod: "rime",
                defaultLayout: "us",
                inputMethods: [keyboard, rime],
            };
        },
        async toggle() {
            calls.toggle++;
            state = state === 2 ? 1 : 2;
            currentName = state === 2 ? "rime" : "keyboard-us";
        },
        async setCurrentIM(name: string) {
            calls.setCurrentIM.push(name);
            currentName = name;
            state = name === "keyboard-us" ? 1 : 2;
        },
        async getCurrentGroup() {
            return "default";
        },
        async listInputMethods() {
            return [keyboard, rime];
        },
        async listGroups() {
            return ["default"];
        },
    } as unknown as inputMethod;
    return {
        im,
        ctx,
        calls,
        setState: (next: 0 | 1 | 2) => {
            state = next;
            currentName = next === 2 ? "rime" : "keyboard-us";
        },
    };
}

const flush = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));
};

function press(target: HTMLElement, key: string, code: string, op: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key,
        code,
        ...op,
    });
    target.dispatchEvent(event);
    return event;
}

function release(target: HTMLElement, key: string, code: string, op: KeyboardEventInit = {}) {
    const event = new KeyboardEvent("keyup", {
        bubbles: true,
        cancelable: true,
        key,
        code,
        ...op,
    });
    target.dispatchEvent(event);
    return event;
}

describe("桌面输入框与输入法控制器", () => {
    beforeEach(() => {
        document.body.innerHTML = "";
        setInputImeBridge(undefined);
    });

    it("输入法合成、上屏、切换快捷键，并让外层不处理合成中的 Enter", async () => {
        const fake = createFakeInputMethod();
        const overlay = document.createElement("div");
        document.body.appendChild(overlay);
        const ime = new ImeController({
            im: fake.im,
            overlay,
            isNormal: () => true,
            getFocus: () => undefined,
            sendKey: () => {},
            sendText: () => {},
            queryTextInput: async () => ({ supported: false, enabled: false, cursorRect: null }),
            windowFrame: () => undefined,
            getPointer: () => ({ x: 0, y: 0 }),
            getBindings: () => ({
                toggle: [{ ctrl: true, shift: true }],
                nextIM: [{ code: "Space", meta: true }],
                prevIM: [{ code: "Space", meta: true, shift: true }],
            }),
            getPanelPreedit: () => "auto",
        });
        setInputImeBridge({
            focus: (target) => void ime.focusDom(target),
            blur: (target) => void ime.blurDom(target),
            keyDown: (e, target) => ime.handleDomKeyDown(e, target),
            keyUp: (e, target) => ime.handleDomKeyUp(e, target),
            pointerDown: (target) => ime.pointerDownDom(target),
            isComposing: (target) => ime.isComposingDom(target),
        });
        expect(await ime.init()).toBe(true);

        const input = uInput();
        document.body.appendChild(input.el);
        const proxy = input.el.querySelector<HTMLElement>("[data-desktop-input-proxy]");
        if (!proxy) throw new Error("missing proxy");
        proxy.dispatchEvent(new FocusEvent("focus"));
        await flush();

        // 输入法停用（英文）：按键通过 fallbackKey 直接写入输入框
        press(proxy, "b", "KeyB");
        await flush();
        expect(input.gv).toBe("b");

        // Ctrl+Shift 松开切换输入法激活状态
        press(proxy, "Control", "ControlLeft", { ctrlKey: true });
        press(proxy, "Shift", "ShiftLeft", { ctrlKey: true, shiftKey: true });
        release(proxy, "Shift", "ShiftLeft", { ctrlKey: true, shiftKey: false });
        release(proxy, "Control", "ControlLeft");
        await flush();
        expect(fake.calls.toggle).toBe(1);

        // 激活后字母交给 fcitx，组件显示内联预编辑
        press(proxy, "n", "KeyN");
        await flush();
        expect(fake.ctx.keyEvents).toContain(0x6e);
        expect(input.gv).toBe("b");
        expect(input.isComposing()).toBe(true);
        expect(input.el.textContent).toContain("n");

        // 合成中 Enter 由输入法上屏，不冒泡给外层
        let outerEnter = 0;
        input.el.addEventListener("keydown", (e) => {
            if (e.code === "Enter") outerEnter++;
        });
        const enter = press(proxy, "Enter", "Enter");
        expect(enter.defaultPrevented).toBe(true);
        await flush();
        expect(input.gv).toBe("b你");
        expect(input.isComposing()).toBe(false);
        expect(outerEnter).toBe(0);

        // Super+Space 切换下一个输入法
        press(proxy, "Meta", "MetaLeft", { metaKey: true });
        press(proxy, " ", "Space", { metaKey: true });
        release(proxy, " ", "Space", { metaKey: true });
        release(proxy, "Meta", "MetaLeft");
        await flush();
        expect(fake.calls.setCurrentIM).toContain("keyboard-us");
    });

    it("同一轮里先 blur 再聚焦仍能合成；聚焦后被 blur 作废时至少退回组件直接编辑", async () => {
        const fake = createFakeInputMethod();
        fake.setState(2);
        const overlay = document.createElement("div");
        document.body.appendChild(overlay);
        const ime = new ImeController({
            im: fake.im,
            overlay,
            isNormal: () => true,
            getFocus: () => undefined,
            sendKey: () => {},
            sendText: () => {},
            queryTextInput: async () => ({ supported: false, enabled: false, cursorRect: null }),
            windowFrame: () => undefined,
            getPointer: () => ({ x: 0, y: 0 }),
            getBindings: () => ({
                toggle: [{ ctrl: true, shift: true }],
                nextIM: [{ code: "Space", meta: true }],
                prevIM: [{ code: "Space", meta: true, shift: true }],
            }),
            getPanelPreedit: () => "auto",
        });
        setInputImeBridge({
            focus: (target) => void ime.focusDom(target),
            blur: (target) => void ime.blurDom(target),
            keyDown: (e, target) => ime.handleDomKeyDown(e, target),
            keyUp: (e, target) => ime.handleDomKeyUp(e, target),
            pointerDown: (target) => ime.pointerDownDom(target),
            isComposing: (target) => ime.isComposingDom(target),
        });
        expect(await ime.init()).toBe(true);

        const input = uInput();
        document.body.appendChild(input.el);
        const proxy = input.el.querySelector<HTMLElement>("[data-desktop-input-proxy]");
        if (!proxy) throw new Error("missing proxy");

        // 同一 tick 里先失焦旧目标再聚焦输入框（搜索栏打开的顺序）：输入法焦点要落到输入框
        void ime.blur();
        proxy.dispatchEvent(new FocusEvent("focus"));
        await flush();
        press(proxy, "n", "KeyN");
        await flush();
        expect(input.isComposing()).toBe(true);
        expect(fake.ctx.keyEvents).toContain(0x6e);

        // 如果聚焦后又被 blur 作废，输入法不能把按键吞掉而什么都不做
        await ime.blur();
        await flush();
        const event = press(proxy, "x", "KeyX");
        expect(event.defaultPrevented).toBe(true);
        expect(input.gv).toContain("x");

        // 重新登记焦点后恢复合成
        proxy.dispatchEvent(new FocusEvent("focus"));
        await flush();
        press(proxy, "n", "KeyN");
        await flush();
        expect(input.isComposing()).toBe(true);
    });
});
