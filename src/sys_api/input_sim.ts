// 统一输入事件 → 模拟 DOM 事件
//
// 桌面主文件把 DOM 原生事件与 input api（evdev）聚合（区分来源、融合坐标/帧/按键）成统一输入事件后传入本 api，
// 当前行为是模拟对应的 DOM 事件（Pointer/Wheel/Mouse/Keyboard），
// UI 组件与 wayland 窗口转发照旧消费 DOM 事件
//
// 合成事件没有浏览器默认行为，这里补齐常用默认行为：
// - 左键抬起合成 click 并补齐聚焦（最近的 input/textarea/select/[tabindex]）
// - 按键派发后未被 preventDefault 时补齐文本输入（插入/Backspace/Delete）
// - 滚轮派发后未被 preventDefault 时滚动最近的可滚动祖先（原生滚轮能滚原生 overflow 容器）
// - 原生滚轮的序列开始/结束、设备类型和鼠标格数作为自定义属性挂在合成 WheelEvent 上
//
// DOM 操作通过可注入的宿主接口 InputSimHost 访问，默认实现 domInputSimHost 操作真实 DOM，
// 纯 node 环境可 new inputSim(host) 注入自定义宿主
import { mapKeyCode } from "../input_map/web2x";

/** 输入来源，聚合层用于区分/去重 */
export type InputSource = "dom" | "evdev";

/** 统一指针事件 */
export interface UniPointerEvent {
    kind: "pointer";
    type: "move" | "down" | "up" | "wheel";
    /** 视口坐标 */
    x: number;
    y: number;
    /** down/up 的 DOM 按键（0左 1中 2右） */
    button?: number;
    pointerType?: "mouse" | "touch" | "pen";
    pointerId?: number;
    /** 同一指针类型中的主指针（缺省 true；多指触摸只有第一根为 true） */
    isPrimary?: boolean;
    /** wheel 滚动量 */
    deltaX?: number;
    deltaY?: number;
    /** wheel 单位（0像素 1行 2页），默认像素 */
    deltaMode?: number;
    /** wheel 来源：滚轮带离散步进，触摸板等为连续滚动；缺省按滚轮 */
    wheelSource?: "wheel" | "finger" | "continuous";
    /** DOM wheel 的 Ctrl 状态；window 模式下宿主把触摸板 pinch 合成成 Ctrl+wheel */
    ctrlKey?: boolean;
    /** wheel 的 Meta 状态；窗口模式由 DOM 带入，evdev 由桌面按当前修饰键填入 */
    metaKey?: boolean;
    /** 高精度滚轮的离散步数（1/120 格），不随窗口 scale 变化；缺省按 delta 换算 */
    value120X?: number;
    value120Y?: number;
    /** 滚轮序列开始；只有原生 evdev 能给出，窗口模式（DOM wheel）不设置 */
    wheelStart?: boolean;
    /** 滚轮序列结束；触摸板抬手或鼠标滚轮停顿后发出，窗口模式不设置 */
    wheelEnd?: boolean;
    /** 滚轮设备类型；只有原生 evdev 能区分，窗口模式缺省 */
    wheelDevice?: "mouse" | "touchpad";
    /** 产生本帧滚动的设备使用自然滚动；缺省用桌面全局设置，转发给客户端时作为 axis_relative_direction */
    naturalScroll?: boolean;
    /** 本帧鼠标滚轮格数（1 格 = 120 value120）；触摸板不设置，按 delta 像素算 */
    wheelStepsX?: number;
    wheelStepsY?: number;
    /** 指定派发目标，缺省按坐标命中测试 */
    target?: unknown;
}

/** 统一键盘事件 */
export interface UniKeyEvent {
    kind: "key";
    type: "down" | "up";
    /** evdev 键码 */
    code: number;
    /** DOM KeyboardEvent.code，缺省由 evdev 码反查 */
    webCode?: string;
    /** DOM KeyboardEvent.key，缺省由 evdev 码 + 修饰键推导 */
    key?: string;
    repeat?: boolean;
    /** 指定派发目标，缺省为当前聚焦元素 */
    target?: unknown;
}

export type UniInputEvent = (UniPointerEvent | UniKeyEvent) & { source: InputSource };

/** 合成 DOM WheelEvent 上附带的原生滚轮语义，窗口模式只有 delta 等标准字段 */
export interface WheelEventSemantics {
    wheelSource?: "wheel" | "finger" | "continuous";
    wheelStart?: boolean;
    wheelEnd?: boolean;
    wheelDevice?: "mouse" | "touchpad";
    wheelStepsX?: number;
    wheelStepsY?: number;
    value120X?: number;
    value120Y?: number;
}

/** 可像普通 wheel 一样监听，同时能读到 evdev 滚轮序列信息 */
export type SemanticWheelEvent = WheelEvent & WheelEventSemantics;

/** 合成事件描述，由宿主映射为具体 DOM 事件 */
export type SimEventInit =
    | {
          kind: "pointer";
          type: "down" | "up" | "move" | "over" | "out" | "enter" | "leave";
          x: number;
          y: number;
          button: number;
          buttons: number;
          pointerType: string;
          pointerId: number;
          isPrimary?: boolean;
          relatedTarget?: unknown;
      }
    | {
          kind: "mouse";
          type: "click" | "over" | "out" | "enter" | "leave";
          x: number;
          y: number;
          button: number;
          buttons: number;
          relatedTarget?: unknown;
      }
    | {
          kind: "wheel";
          type: "wheel";
          x: number;
          y: number;
          deltaX: number;
          deltaY: number;
          deltaMode: number;
          /** wheel 时的 Meta 状态 */
          metaKey?: boolean;
          wheelSource?: "wheel" | "finger" | "continuous";
          wheelStart?: boolean;
          wheelEnd?: boolean;
          wheelDevice?: "mouse" | "touchpad";
          wheelStepsX?: number;
          wheelStepsY?: number;
          value120X?: number;
          value120Y?: number;
      }
    | {
          kind: "key";
          type: "down" | "up";
          code: string;
          key: string;
          repeat: boolean;
          shiftKey: boolean;
          ctrlKey: boolean;
          altKey: boolean;
          metaKey: boolean;
          capsLock: boolean;
          numLock: boolean;
      };

/** 键盘锁定状态（CapsLock / NumLock） */
export interface InputLocks {
    capsLock: boolean;
    numLock: boolean;
}

/** 宿主实现的 DOM 操作，便于纯 node 环境注入替换 */
export interface InputSimHost {
    /** 命中测试视口坐标下的目标（DOM 实现：document.elementFromPoint） */
    targetAt(x: number, y: number): unknown;
    /** 目标的父级（hover 链用；DOM 实现：parentElement），无父级返回 null/undefined */
    parentOf?(target: unknown): unknown;
    /** 当前聚焦目标（DOM 实现：document.activeElement） */
    activeTarget(): unknown;
    /** 聚焦目标或其最近的可聚焦元素 */
    focus(target: unknown): void;
    /** 构造并派发合成事件，返回合成事件（可读 defaultPrevented） */
    dispatch(target: unknown, e: SimEventInit): { defaultPrevented: boolean };
}

// DOM buttons 位掩码（1=左 2=右 4=中）
const BUTTONS_BIT = [1, 4, 2];

/** 单个指针的按键状态：多指触摸时各指针互不影响 */
interface PointerState {
    buttons: number;
    downButtons: Set<number>;
}

export class inputSim {
    private host: InputSimHost | null;
    // 指针按键状态按 pointerType + pointerId 分开维护，多指同时按下时位掩码不会互相清除
    private pointers = new Map<string, PointerState>();
    // 当前按下的触摸指针，以及这一轮接触是否出现过多指（多指手势不合成 click）
    private activeTouches = new Set<number>();
    private multiTouch = false;
    private shift = false;
    private capsLock = false;
    private numLock = false;
    private readonly lockListeners = new Set<(locks: InputLocks) => void>();
    private ctrl = false;
    private alt = false;
    private meta = false;
    // pointerId → 当前 hover 命中的目标；目标变化时补发 over/out/enter/leave
    private hoverTargets = new Map<number, unknown>();

    constructor(host?: InputSimHost) {
        this.host = host ?? null;
    }

    // DOM 宿主惰性创建，便于纯 node 环境构造本类
    private getHost(): InputSimHost {
        if (!this.host) this.host = domInputSimHost();
        return this.host;
    }

    /** 当前 CapsLock / NumLock 状态（桌面用它同步给 Wayland 客户端） */
    getLocks(): InputLocks {
        return { capsLock: this.capsLock, numLock: this.numLock };
    }

    /** 锁定状态变化；返回取消订阅函数 */
    onLockChange(cb: (locks: InputLocks) => void): () => void {
        this.lockListeners.add(cb);
        return () => this.lockListeners.delete(cb);
    }

    private emitLockChange() {
        const locks = this.getLocks();
        for (const cb of this.lockListeners) {
            try {
                cb(locks);
            } catch (e) {
                console.warn("[inputSim] 锁定状态监听器失败:", e);
            }
        }
    }

    /**
     * 非 DOM 派发来源（虚拟键盘送客户端）的 CapsLock / NumLock：只更新桌面锁定状态，
     * 不生成 DOM 事件。返回是否是锁定键。
     */
    handleLockKey(code: string): boolean {
        if (code === "CapsLock") this.capsLock = !this.capsLock;
        else if (code === "NumLock") this.numLock = !this.numLock;
        else return false;
        this.emitLockChange();
        return true;
    }

    private pointerState(pointerType: string, pointerId: number): PointerState {
        const key = `${pointerType}:${pointerId}`;
        let state = this.pointers.get(key);
        if (!state) {
            state = { buttons: 0, downButtons: new Set() };
            this.pointers.set(key, state);
        }
        return state;
    }

    /** 传入统一输入事件，当前行为为模拟对应 DOM 事件 */
    emit(e: UniInputEvent): void {
        if (e.kind === "pointer") this.emitPointer(e, e.source);
        else this.emitKey(e);
    }

    private emitPointer(e: UniPointerEvent, source: InputSource) {
        const host = this.getHost();
        const target = e.target ?? host.targetAt(e.x, e.y);
        const pointerType = e.pointerType ?? "mouse";
        const pointerId = e.pointerId ?? 1;
        const isPrimary = e.isPrimary ?? true;

        if (e.type === "wheel") {
            host.dispatch(target, {
                kind: "wheel",
                type: "wheel",
                x: e.x,
                y: e.y,
                deltaX: e.deltaX ?? 0,
                deltaY: e.deltaY ?? 0,
                deltaMode: e.deltaMode ?? 0,
                metaKey: e.metaKey ?? false,
                wheelSource: e.wheelSource,
                wheelStart: e.wheelStart,
                wheelEnd: e.wheelEnd,
                wheelDevice: e.wheelDevice,
                wheelStepsX: e.wheelStepsX,
                wheelStepsY: e.wheelStepsY,
                value120X: e.value120X,
                value120Y: e.value120Y,
            });
            return;
        }

        const state = this.pointerState(pointerType, pointerId);
        // DOM 来源已经有浏览器生成的 hover 事件，只有 evdev 等合成输入需要补齐
        if (source !== "dom") this.updateHover(host, pointerId, target, e.x, e.y, pointerType, state.buttons);

        const button = e.button ?? 0;
        const bit = BUTTONS_BIT[button] ?? 0;
        if (e.type === "move") {
            host.dispatch(target, {
                kind: "pointer",
                type: "move",
                x: e.x,
                y: e.y,
                button: -1,
                buttons: state.buttons,
                pointerType,
                pointerId,
                isPrimary,
            });
            return;
        }
        if (e.type === "down") {
            state.buttons |= bit;
            state.downButtons.add(button);
            if (pointerType === "touch") {
                if (this.activeTouches.size > 0) this.multiTouch = true;
                this.activeTouches.add(pointerId);
            }
            host.dispatch(target, {
                kind: "pointer",
                type: "down",
                x: e.x,
                y: e.y,
                button,
                buttons: state.buttons,
                pointerType,
                pointerId,
                isPrimary,
            });
            return;
        }
        state.buttons &= ~bit;
        const pressed = state.downButtons.delete(button);
        if (pointerType === "touch") this.activeTouches.delete(pointerId);
        host.dispatch(target, {
            kind: "pointer",
            type: "up",
            x: e.x,
            y: e.y,
            button,
            buttons: state.buttons,
            pointerType,
            pointerId,
            isPrimary,
        });
        // 多指手势（长按、双指缩放等）交给交互层，这一轮接触出现过两指以上就不合成 click
        const touchClick = pointerType !== "touch" || (isPrimary && this.activeTouches.size === 0 && !this.multiTouch);
        if (pointerType === "touch" && this.activeTouches.size === 0) this.multiTouch = false;
        // 合成的 click 不会触发聚焦，手动补齐，保证锁屏密码框等可输入
        if (pressed && button === 0 && touchClick) {
            host.focus(target);
            host.dispatch(target, {
                kind: "mouse",
                type: "click",
                x: e.x,
                y: e.y,
                button: 0,
                buttons: state.buttons,
            });
        }
        if (state.buttons === 0 && state.downButtons.size === 0) {
            this.pointers.delete(`${pointerType}:${pointerId}`);
            // 触摸的 pointerId 每次接触都不同，hover 记录要跟着清掉，避免越积越多
            if (pointerType === "touch") this.hoverTargets.delete(pointerId);
        }
    }

    /**
     * hover 目标变化时补齐 over/out/enter/leave（合成事件不会让浏览器自己产生这些事件）。
     * over/out 冒泡、只在旧/新目标上派发；enter/leave 不冒泡，按祖先链逐级派发。
     */
    private updateHover(
        host: InputSimHost,
        pointerId: number,
        target: unknown,
        x: number,
        y: number,
        pointerType: string,
        buttons: number,
    ) {
        const prev = this.hoverTargets.get(pointerId);
        if (prev === target) return;
        const oldChain = this.chainOf(host, prev);
        const newChain = this.chainOf(host, target);
        const oldSet = new Set(oldChain);
        // 新链上第一个仍在旧链里的元素就是共同祖先，只对两侧的差集补事件
        const common = newChain.find((el) => oldSet.has(el));
        const oldIndex = common === undefined ? -1 : oldChain.indexOf(common);
        const newIndex = common === undefined ? -1 : newChain.indexOf(common);
        const outChain = common === undefined ? oldChain : oldChain.slice(0, oldIndex);
        const inChain = (common === undefined ? newChain : newChain.slice(0, newIndex)).slice().reverse();

        const emit = (kind: "pointer" | "mouse", type: "over" | "out" | "enter" | "leave", t: unknown) => {
            const relatedTarget = type === "out" || type === "leave" ? target : prev;
            if (kind === "pointer") {
                host.dispatch(t, {
                    kind,
                    type,
                    x,
                    y,
                    button: -1,
                    buttons,
                    pointerType,
                    pointerId,
                    relatedTarget,
                });
            } else {
                host.dispatch(t, { kind, type, x, y, button: -1, buttons, relatedTarget });
            }
        };

        if (prev !== undefined && oldChain.length > 0) {
            emit("pointer", "out", prev);
            for (const el of outChain) emit("pointer", "leave", el);
            emit("mouse", "out", prev);
            for (const el of outChain) emit("mouse", "leave", el);
        }
        if (target !== undefined && target !== null && newChain.length > 0) {
            emit("pointer", "over", target);
            for (const el of inChain) emit("pointer", "enter", el);
            emit("mouse", "over", target);
            for (const el of inChain) emit("mouse", "enter", el);
        }
        this.hoverTargets.set(pointerId, target);
    }

    /** 目标的祖先链（含自身，由内到外）；宿主没有 parentOf 时退回 DOM parentElement */
    private chainOf(host: InputSimHost, target: unknown): unknown[] {
        const chain: unknown[] = [];
        let el = target;
        while (el !== undefined && el !== null) {
            chain.push(el);
            el = host.parentOf ? host.parentOf(el) : ((el as Element).parentElement ?? null);
        }
        return chain;
    }

    private emitKey(e: UniKeyEvent) {
        const host = this.getHost();
        const web = e.webCode ?? evdevToWebCode(e.code);
        const down = e.type === "down";
        const repeat = e.repeat ?? false;
        if (web === "ShiftLeft" || web === "ShiftRight") this.shift = down;
        else if (web === "ControlLeft" || web === "ControlRight") this.ctrl = down;
        else if (web === "AltLeft" || web === "AltRight") this.alt = down;
        else if (web === "MetaLeft" || web === "MetaRight") this.meta = down;
        // 锁定键只在真正按下时翻转；长按 repeat 不能连续切换
        // 事件上的 Lock 位用「按下前」的状态（Linux/X11 约定，Rime 的 ascii_composer
        // 按它判断 CapsLock 是开大写还是切中英）；翻转后的状态留给后续按键。
        let capsEvent = this.capsLock;
        let numEvent = this.numLock;
        if (web === "CapsLock" && down && !repeat) {
            capsEvent = this.capsLock;
            this.capsLock = !this.capsLock;
            this.emitLockChange();
        } else if (web === "NumLock" && down && !repeat) {
            numEvent = this.numLock;
            this.numLock = !this.numLock;
            this.emitLockChange();
        }
        const key = e.key ?? evdevToKey(web, this.shift, this.capsLock, this.numLock);
        const target = e.target ?? host.activeTarget();
        host.dispatch(target, {
            kind: "key",
            type: e.type,
            code: web,
            key,
            repeat,
            shiftKey: this.shift,
            ctrlKey: this.ctrl,
            altKey: this.alt,
            metaKey: this.meta,
            capsLock: capsEvent,
            numLock: numEvent,
        });
    }
}

/** 默认宿主：操作真实 DOM */
export function domInputSimHost(): InputSimHost {
    return {
        targetAt: (x, y) => document.elementFromPoint(x, y) ?? document.body,
        parentOf: (target) => (target as Element | null)?.parentElement ?? null,
        activeTarget: () => document.activeElement ?? document.body,
        focus: (target) => {
            const el = target as Element | null;
            const focusable = el?.closest("input, textarea, select, [tabindex]") as HTMLElement | null;
            focusable?.focus();
        },
        dispatch: (target, e) => {
            const t = target as Element;
            const event = makeDomEvent(e);
            t.dispatchEvent(event);
            // 合成事件没有默认行为，键入文本、滚轮等常用默认行为在未被 preventDefault 时补齐
            if (e.kind === "key" && e.type === "down" && !event.defaultPrevented) {
                applyTextDefault(t, e.key);
            }
            if (e.kind === "wheel" && !event.defaultPrevented && t instanceof Element) {
                applyWheelDefault(t, e.deltaX, e.deltaY, e.deltaMode);
            }
            return event;
        },
    };
}

function makeDomEvent(e: SimEventInit): Event {
    switch (e.kind) {
        case "pointer":
            return new PointerEvent(`pointer${e.type}`, {
                view: window,
                bubbles: true,
                cancelable: true,
                composed: true,
                clientX: e.x,
                clientY: e.y,
                button: e.button,
                buttons: e.buttons,
                pointerId: e.pointerId,
                pointerType: e.pointerType,
                isPrimary: e.isPrimary ?? true,
                relatedTarget: (e.relatedTarget as EventTarget | null | undefined) ?? null,
            });
        case "mouse":
            return new MouseEvent(e.type, {
                view: window,
                bubbles: true,
                cancelable: true,
                composed: true,
                clientX: e.x,
                clientY: e.y,
                button: e.button,
                buttons: e.buttons,
                relatedTarget: (e.relatedTarget as EventTarget | null | undefined) ?? null,
            });
        case "wheel": {
            const event = new WheelEvent(e.type, {
                view: window,
                bubbles: true,
                cancelable: true,
                composed: true,
                clientX: e.x,
                clientY: e.y,
                deltaX: e.deltaX,
                deltaY: e.deltaY,
                deltaMode: e.deltaMode,
                metaKey: e.metaKey,
            });
            // 自定义语义挂在 DOM 事件上，UI 可以只监听 wheel 就拿到序列/设备/格数。
            // 只挂有值的字段：窗口模式没有原生序列信息，事件上就不会出现这些属性。
            const semantics: WheelEventSemantics = {
                wheelSource: e.wheelSource,
                wheelStart: e.wheelStart,
                wheelEnd: e.wheelEnd,
                wheelDevice: e.wheelDevice,
                wheelStepsX: e.wheelStepsX,
                wheelStepsY: e.wheelStepsY,
                value120X: e.value120X,
                value120Y: e.value120Y,
            };
            for (const key of Object.keys(semantics) as (keyof WheelEventSemantics)[]) {
                const value = semantics[key];
                if (value === undefined) continue;
                Object.defineProperty(event, key, { value, configurable: true, enumerable: true, writable: true });
            }
            return event;
        }
        case "key":
            return new KeyboardEvent(e.type === "down" ? "keydown" : "keyup", {
                view: window,
                bubbles: true,
                cancelable: true,
                composed: true,
                code: e.code,
                key: e.key,
                repeat: e.repeat,
                shiftKey: e.shiftKey,
                ctrlKey: e.ctrlKey,
                altKey: e.altKey,
                metaKey: e.metaKey,
                modifierCapsLock: e.capsLock,
                modifierNumLock: e.numLock,
            });
    }
}

// 可编辑元素（input/textarea/contenteditable）的文本输入默认行为补齐
function applyTextDefault(target: Element, key: string) {
    const editable = target.closest("input, textarea, [contenteditable]") as
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLElement
        | null;
    if (!editable) return;
    if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
        if (key.length === 1) {
            insertText(editable, key);
        } else if (key === "Backspace") {
            deleteText(editable, -1);
        } else if (key === "Delete") {
            deleteText(editable, 1);
        } else {
            return;
        }
        editable.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        return;
    }
    if (editable.isContentEditable) {
        if (key.length === 1) document.execCommand("insertText", false, key);
        else if (key === "Backspace") document.execCommand("delete");
        else if (key === "Delete") document.execCommand("forwardDelete");
    }
}

// 滚轮默认行为：从命中元素向上找能滚的祖先并滚动，把剩余量交给下一层（类似原生滚动链）。
// 合成 WheelEvent 不会触发浏览器默认滚动，原生 overflow:auto/scroll 的 UI 需要这里兜底。
function applyWheelDefault(target: Element, deltaX: number, deltaY: number, deltaMode: number) {
    if (deltaX === 0 && deltaY === 0) return;
    // 行/页模式换算成像素，与常见桌面浏览器的滚轮步长一致
    const unit = deltaMode === 1 ? 40 : deltaMode === 2 ? window.innerHeight : 1;
    let restX = deltaX * unit;
    let restY = deltaY * unit;

    let el: Element | null = target;
    while (el) {
        const style = getComputedStyle(el);
        const canX = isScrollable(style.overflowX) && el.scrollWidth > el.clientWidth;
        const canY = isScrollable(style.overflowY) && el.scrollHeight > el.clientHeight;
        if (canX || canY) {
            const beforeLeft = el.scrollLeft;
            const beforeTop = el.scrollTop;
            // 直接赋值而不用 scrollBy：避免受 CSS scroll-behavior: smooth 影响而不同步
            if (canX) el.scrollLeft = beforeLeft + restX;
            if (canY) el.scrollTop = beforeTop + restY;
            restX -= el.scrollLeft - beforeLeft;
            restY -= el.scrollTop - beforeTop;
            if (Math.abs(restX) < 1 && Math.abs(restY) < 1) return;
        }
        el = el.parentElement;
    }

    // 根滚动元素（html）不一定在 parentElement 链上按预期表现，单独兜底。
    // 只滚真正的 overflow:auto/scroll 容器；桌面本身（html/body overflow:hidden）
    // 不能因为滚轮被程序化滚动。
    const root = document.scrollingElement;
    if (root) {
        const rootStyle = getComputedStyle(root);
        if (isScrollable(rootStyle.overflowY) && root.scrollHeight > root.clientHeight) {
            root.scrollTop += restY;
        }
        if (isScrollable(rootStyle.overflowX) && root.scrollWidth > root.clientWidth) {
            root.scrollLeft += restX;
        }
    }
}

function isScrollable(overflow: string) {
    return overflow === "auto" || overflow === "scroll" || overflow === "overlay";
}

function insertText(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
    try {
        const start = el.selectionStart ?? el.value.length;
        const end = el.selectionEnd ?? el.value.length;
        el.value = el.value.slice(0, start) + text + el.value.slice(end);
        el.setSelectionRange(start + text.length, start + text.length);
    } catch {
        // 部分 input 类型（如 number）不支持光标操作
        el.value += text;
    }
}

function deleteText(el: HTMLInputElement | HTMLTextAreaElement, dir: -1 | 1) {
    try {
        const start = el.selectionStart ?? el.value.length;
        const end = el.selectionEnd ?? el.value.length;
        if (start !== end) {
            el.value = el.value.slice(0, start) + el.value.slice(end);
            el.setSelectionRange(start, start);
            return;
        }
        const from = dir === -1 ? start - 1 : start;
        const to = dir === -1 ? start : start + 1;
        if (from < 0 || to > el.value.length) return;
        el.value = el.value.slice(0, from) + el.value.slice(to);
        el.setSelectionRange(from, from);
    } catch {
        // 忽略不支持光标操作的 input 类型
    }
}

// evdev 键码 → DOM KeyboardEvent.code 反查表（由 mapKeyCode 的映射反转得到，保证 sendKey(mapKeyCode(code)) 往返一致）
const evdevToWebMap: Map<number, string> = (() => {
    const list = [
        "Space",
        "Enter",
        "Backspace",
        "Tab",
        "Escape",
        "ShiftLeft",
        "ShiftRight",
        "ControlLeft",
        "ControlRight",
        "AltLeft",
        "AltRight",
        "MetaLeft",
        "MetaRight",
        "Minus",
        "Equal",
        "BracketLeft",
        "BracketRight",
        "Backslash",
        "Semicolon",
        "Quote",
        "Backquote",
        "Comma",
        "Period",
        "Slash",
        "CapsLock",
        "Delete",
        "End",
        "Home",
        "Insert",
        "PageDown",
        "PageUp",
        "ScrollLock",
        "Pause",
        "PrintScreen",
        "NumLock",
        ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").map((c) => `Key${c}`),
        ..."0123456789".split("").map((c) => `Digit${c}`),
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        ..."0123456789".split("").map((c) => `Numpad${c}`),
        "NumpadAdd",
        "NumpadSubtract",
        "NumpadMultiply",
        "NumpadDivide",
        "NumpadDecimal",
        "NumpadEnter",
        ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
    ];
    const m = new Map<number, string>();
    for (const web of list) {
        const code = mapKeyCode(web);
        if (code && !m.has(code)) m.set(code, web);
    }
    return m;
})();

function evdevToWebCode(code: number): string {
    return evdevToWebMap.get(code) ?? "Unidentified";
}

/** NumLock 关闭时数字键盘的导航键（美式布局） */
const NUMPAD_NAV: Record<string, string> = {
    Numpad0: "Insert",
    Numpad1: "End",
    Numpad2: "ArrowDown",
    Numpad3: "PageDown",
    Numpad4: "ArrowLeft",
    Numpad5: "Clear",
    Numpad6: "ArrowRight",
    Numpad7: "Home",
    Numpad8: "ArrowUp",
    Numpad9: "PageUp",
    NumpadDecimal: "Delete",
};

// 可打印字符：[普通, 上档]（美式布局）
const SHIFT_CHARS: Record<string, [string, string]> = {
    Space: [" ", " "],
    Digit1: ["1", "!"],
    Digit2: ["2", "@"],
    Digit3: ["3", "#"],
    Digit4: ["4", "$"],
    Digit5: ["5", "%"],
    Digit6: ["6", "^"],
    Digit7: ["7", "&"],
    Digit8: ["8", "*"],
    Digit9: ["9", "("],
    Digit0: ["0", ")"],
    Minus: ["-", "_"],
    Equal: ["=", "+"],
    BracketLeft: ["[", "{"],
    BracketRight: ["]", "}"],
    Backslash: ["\\", "|"],
    Semicolon: [";", ":"],
    Quote: ["'", '"'],
    Backquote: ["`", "~"],
    Comma: [",", "<"],
    Period: [".", ">"],
    Slash: ["/", "?"],
    Numpad0: ["0", "0"],
    Numpad1: ["1", "1"],
    Numpad2: ["2", "2"],
    Numpad3: ["3", "3"],
    Numpad4: ["4", "4"],
    Numpad5: ["5", "5"],
    Numpad6: ["6", "6"],
    Numpad7: ["7", "7"],
    Numpad8: ["8", "8"],
    Numpad9: ["9", "9"],
    NumpadAdd: ["+", "+"],
    NumpadSubtract: ["-", "-"],
    NumpadMultiply: ["*", "*"],
    NumpadDivide: ["/", "/"],
    NumpadDecimal: [".", "."],
};

// 命名键（不可打印）：DOM KeyboardEvent.key
const NAMED_KEYS: Record<string, string> = {
    Enter: "Enter",
    NumpadEnter: "Enter",
    Backspace: "Backspace",
    Tab: "Tab",
    Escape: "Escape",
    Delete: "Delete",
    End: "End",
    Home: "Home",
    Insert: "Insert",
    PageDown: "PageDown",
    PageUp: "PageUp",
    ScrollLock: "ScrollLock",
    Pause: "Pause",
    PrintScreen: "PrintScreen",
    NumLock: "NumLock",
    CapsLock: "CapsLock",
    ShiftLeft: "Shift",
    ShiftRight: "Shift",
    ControlLeft: "Control",
    ControlRight: "Control",
    AltLeft: "Alt",
    AltRight: "Alt",
    MetaLeft: "Meta",
    MetaRight: "Meta",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
};

// DOM KeyboardEvent.code → KeyboardEvent.key（美式布局，CapsLock 与 Shift 对字母取异或）
function evdevToKey(web: string, shift: boolean, capsLock: boolean, numLock: boolean): string {
    // NumLock 关闭时数字键盘输出导航键；加减乘除不受影响
    if (!numLock) {
        const nav = NUMPAD_NAV[web];
        if (nav !== undefined) return nav;
    }
    const chars = SHIFT_CHARS[web];
    if (chars) return shift ? chars[1] : chars[0];
    if (/^Key[A-Z]$/.test(web)) {
        const c = web.slice(3).toLowerCase();
        return capsLock !== shift ? c.toUpperCase() : c;
    }
    const named = NAMED_KEYS[web];
    if (named) return named;
    if (/^F\d+$/.test(web)) return web;
    return "Unidentified";
}
