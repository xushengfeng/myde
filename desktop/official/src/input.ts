import { type ElType, ele } from "dkh-ui";

/**
 * 桌面输入框组件：自己维护文本、光标、选区、预编辑和滚动。
 *
 * 原生 `<input>` 依赖浏览器默认行为，而桌面把键鼠事件统一转成合成事件后再派发给 DOM，
 * 原生输入框拿不到光标移动、选区、输入法合成等默认行为（原生模式走 evdev 时尤其明显）。
 * 这里用可聚焦的容器画文本/光标/选区，真正的焦点落在一个透明代理输入框上：
 * - 代理输入框只用于承接 CDP/测试的 insertText、剪贴板、无障碍和输入法目标；
 * - 键盘编辑全部由组件按 keydown 处理；
 * - 输入法接入由桌面注入 InputImeBridge，走 fcitx5 上下文，候选窗贴到组件光标。
 */

export interface InputImeTarget {
    /** 显示内联预编辑（空串清除） */
    setPreedit(text: string): void;
    /** 提交上屏文本；替换当前选区/预编辑位置 */
    commit(text: string): void;
    /** 光标矩形，视口视觉坐标；候选窗据此摆放 */
    caretRect(): { x: number; y: number; w: number; h: number } | null;
    /** 输入法没有消费的按键交回输入框自己处理 */
    fallbackKey(e: KeyboardEvent): void;
    /** 是否允许输入法接管这个输入框（密码框等可关掉） */
    imeEnabled(): boolean;
}

export interface InputImeBridge {
    focus(target: InputImeTarget): void;
    blur(target: InputImeTarget): void;
    /** handled=由输入法接管；composing=正在合成，按键不再冒泡给外层 UI */
    keyDown(e: KeyboardEvent, target: InputImeTarget): { handled: boolean; composing: boolean };
    keyUp(e: KeyboardEvent, target: InputImeTarget): boolean;
    /** 输入框内点击移动光标时重置合成 */
    pointerDown?(target: InputImeTarget): void;
    isComposing?(target: InputImeTarget): boolean;
}

let imeBridge: InputImeBridge | undefined;

/** 桌面主文件在创建 ImeController 后把输入法桥接注入组件 */
export function setInputImeBridge(bridge: InputImeBridge | undefined) {
    imeBridge = bridge;
}

export interface InputOptions {
    value?: string;
    placeholder?: string;
    multiline?: boolean;
    maxLength?: number;
    disabled?: boolean;
    /** false 时输入框不经过桌面输入法（例如纯密码框） */
    ime?: boolean;
}

export type UInput = ElType<HTMLDivElement> & {
    focus(options?: FocusOptions): void;
    blur(): void;
    insertText(text: string): void;
    isComposing(): boolean;
    isFocused(): boolean;
    /** 已经聚焦时重新声明一次输入法焦点（桌面重新接管键盘后调用） */
    refreshImeFocus(): void;
};

const inputControls = new WeakMap<Element, { isComposing(): boolean }>();

/** 外层 UI 判断按键是否正处在输入法合成中（Enter/Esc 等交给输入法，不触发搜索/关闭） */
export function isInputEventComposing(e: Event): boolean {
    if ((e as KeyboardEvent).isComposing) return true;
    const target = e.target;
    if (!(target instanceof Element)) return false;
    const root = target.closest("[data-desktop-input]");
    return root ? (inputControls.get(root)?.isComposing() ?? false) : false;
}

let blinkStyleInstalled = false;
function installBlinkStyle() {
    if (blinkStyleInstalled || typeof document === "undefined") return;
    blinkStyleInstalled = true;
    if (document.getElementById("desktop-input-blink-style")) return;
    const style = document.createElement("style");
    style.id = "desktop-input-blink-style";
    style.textContent = `
@keyframes desktop-input-blink {
    0%, 49% { opacity: 1; }
    50%, 100% { opacity: 0; }
}
[data-desktop-input] .desktop-input-caret {
    animation: desktop-input-blink 1.1s steps(1) infinite;
}
[data-desktop-input][data-disabled] {
    cursor: default;
    opacity: 0.5;
}
`;
    document.head.appendChild(style);
}

function isHighSurrogate(code: number) {
    return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number) {
    return code >= 0xdc00 && code <= 0xdfff;
}

function isWordChar(ch: string) {
    return /[\p{L}\p{N}_]/u.test(ch);
}

export function uInput(op: InputOptions = {}): UInput {
    installBlinkStyle();
    const multiline = op.multiline === true;
    let value = op.value ?? "";
    const disabled = op.disabled === true;
    let focused = false;
    /** 是否已经向桌面登记过输入法焦点；原生模式下窗口没有系统焦点时 focus 事件可能不派发 */
    let imeFocusRegistered = false;
    let preedit = "";
    /** 合成开始时的选区，提交时用它替换原文 */
    let preeditStart = 0;
    let preeditEnd = 0;
    /** 选区的锚点和焦点；光标在焦点端 */
    let selAnchor = value.length;
    let selFocus = value.length;
    let valueAtFocus = value;
    let internalInputEvent = false;
    let dragging = false;
    let dragPointerId: number | undefined;
    let lastClickTime = 0;
    let lastClickX = 0;
    let lastClickY = 0;
    let markerEl: HTMLElement | undefined;
    let caretEl: HTMLElement | undefined;
    const charEls: { start: number; end: number; el: HTMLElement }[] = [];

    const root = ele("div")
        .style({
            position: "relative",
            display: "block",
            width: "100%",
            height: "1.4em",
            minWidth: "0",
            boxSizing: "border-box",
            overflow: "hidden",
            cursor: "text",
            userSelect: "none",
            verticalAlign: "middle",
        })
        .data({ "desktop-input": "" });

    const viewport = ele("div").style({
        position: "relative",
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        overflow: multiline ? "auto" : "hidden",
        display: "flex",
        alignItems: multiline ? "flex-start" : "center",
        scrollbarWidth: "none",
    });

    const content = ele("div").style({
        position: "relative",
        display: "block",
        whiteSpace: multiline ? "pre-wrap" : "pre",
        overflowWrap: multiline ? "anywhere" : "normal",
        wordBreak: multiline ? "break-word" : "normal",
        lineHeight: "inherit",
        minHeight: "1.2em",
        width: multiline ? "100%" : "max-content",
        minWidth: multiline ? "100%" : "0",
        flexShrink: "0",
        pointerEvents: "none",
    });

    const placeholderEl = ele("div").style({
        position: "absolute",
        left: "0",
        right: "0",
        top: multiline ? "0" : "50%",
        transform: multiline ? "none" : "translateY(-50%)",
        color: "#999999",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
        userSelect: "none",
    });

    const hidden = document.createElement(multiline ? "textarea" : "input");
    if (hidden instanceof HTMLInputElement) hidden.type = "text";
    hidden.setAttribute("autocomplete", "off");
    hidden.setAttribute("autocapitalize", "off");
    hidden.setAttribute("spellcheck", "false");
    hidden.setAttribute("aria-label", "text input");
    hidden.dataset.desktopInputProxy = "";
    hidden.style.cssText = `
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        border: 0;
        outline: none;
        opacity: 0;
        background: transparent;
        color: transparent;
        caret-color: transparent;
        resize: none;
        overflow: hidden;
        z-index: 2;
        cursor: text;
    `;
    if (hidden instanceof HTMLTextAreaElement) hidden.rows = 1;
    if (op.maxLength !== undefined) hidden.maxLength = op.maxLength;

    root.add([viewport.add([content, placeholderEl]), hidden]);
    // root 本身让 dkh-ui 的 style/on 等链式调用作用在容器上；焦点统一转到代理输入框
    root.el.tabIndex = -1;
    root.el.focus = ((options?: FocusOptions) => {
        if (disabled) return;
        hidden.focus(options);
        syncFocusFromDom();
    }) as typeof root.el.focus;
    root.el.blur = () => {
        hidden.blur();
        syncFocusFromDom();
    };

    const target: InputImeTarget = {
        setPreedit(text: string) {
            if (text === preedit) return;
            if (text && !preedit) {
                preeditStart = selStart();
                preeditEnd = selEnd();
            }
            preedit = text;
            render();
        },
        commit(text: string) {
            const start = preedit ? preeditStart : selStart();
            const end = preedit ? preeditEnd : selEnd();
            replaceRange(start, end, sanitize(text), true);
        },
        caretRect() {
            if (!markerEl) return null;
            const markerRect = markerEl.getBoundingClientRect();
            if (markerRect.width === 0 && markerRect.height === 0) return null;
            const scale = visualScale();
            return {
                x: markerRect.left,
                y: markerRect.top,
                w: 1,
                h: markerRect.height || 16 * scale,
            };
        },
        fallbackKey(e: KeyboardEvent) {
            if (!isActive() || disabled) return;
            applyKey(e);
        },
        imeEnabled() {
            return op.ime !== false && !disabled;
        },
    };
    inputControls.set(root.el, {
        isComposing: () => preedit.length > 0 || (imeBridge?.isComposing?.(target) ?? false),
    });

    function isDomActive() {
        return document.activeElement === hidden;
    }

    function isActive() {
        return focused || isDomActive();
    }

    function announceImeFocus() {
        if (imeFocusRegistered || !imeBridge) return;
        imeFocusRegistered = true;
        imeBridge.focus(target);
    }

    function clearImeFocus() {
        if (!imeFocusRegistered) return;
        imeFocusRegistered = false;
        imeBridge?.blur(target);
    }

    function handleFocus() {
        if (focused) {
            forceImeFocusRefresh();
            return;
        }
        focused = true;
        valueAtFocus = value;
        announceImeFocus();
        render();
        resetBlink();
    }

    function handleBlur() {
        if (!focused && !imeFocusRegistered) return;
        const wasFocused = focused;
        focused = false;
        dragging = false;
        removeDragListeners();
        if (wasFocused) emitChange();
        clearImeFocus();
        render();
    }

    /**
     * 以 DOM 的实际焦点为准补齐 focus/blur 状态。
     *
     * 原生模式（myde-wrap）下 Electron 窗口没有系统键盘焦点（myde-wrap 不转发键盘），
     * Chromium 对 `input.focus()` 只更新 activeElement，不会派发 focus/blur 事件；
     * 这时只靠事件监听会导致组件收不到焦点，按键走原生编辑但输入法永远不接管。
     */
    function syncFocusFromDom() {
        const active = isDomActive();
        if (active && !focused) handleFocus();
        else if (active) announceImeFocus();
        else if (focused) handleBlur();
    }

    function forceImeFocusRefresh() {
        if (!isActive() || !imeBridge) return;
        imeFocusRegistered = true;
        imeBridge.focus(target);
    }

    function selStart() {
        return Math.min(selAnchor, selFocus);
    }

    function selEnd() {
        return Math.max(selAnchor, selFocus);
    }

    function visualScale() {
        const rect = root.el.getBoundingClientRect();
        const width = root.el.offsetWidth;
        if (width > 0 && rect.width > 0) return rect.width / width;
        return 1;
    }

    function sanitize(text: string) {
        return multiline ? text.replace(/\r\n?/g, "\n") : text.replace(/[\r\n]+/g, " ");
    }

    function clampIndex(index: number) {
        return Math.max(0, Math.min(value.length, index));
    }

    function setSelection(anchor: number, focus: number, renderNow = true) {
        selAnchor = clampIndex(anchor);
        selFocus = clampIndex(focus);
        if (renderNow) render();
    }

    function syncHiddenSelection() {
        const start = selStart();
        const end = selEnd();
        const direction = selAnchor > selFocus ? "backward" : "forward";
        try {
            hidden.setSelectionRange(start, end, direction);
        } catch {
            // 某些类型不支持 selection API；组件自己的状态仍然有效
        }
    }

    function syncHidden() {
        if (hidden.value !== value) hidden.value = value;
        hidden.disabled = disabled;
        hidden.readOnly = disabled;
        syncHiddenSelection();
    }

    function syncFromHidden(event: Event) {
        const inputEvent = event as InputEvent;
        if (inputEvent.isComposing || inputEvent.inputType?.startsWith("insertComposition")) {
            // 宿主浏览器自带的输入法合成不应写进模型；输入法统一走桌面桥接
            syncHidden();
            return;
        }
        let next = sanitize(hidden.value);
        if (op.maxLength !== undefined && next.length > op.maxLength) {
            next = next.slice(0, op.maxLength);
        }
        value = next;
        const start = clampIndex(hidden.selectionStart ?? next.length);
        const end = clampIndex(hidden.selectionEnd ?? next.length);
        const backward =
            hidden instanceof HTMLInputElement || hidden instanceof HTMLTextAreaElement
                ? hidden.selectionDirection === "backward"
                : false;
        if (backward) {
            selAnchor = Math.max(start, end);
            selFocus = Math.min(start, end);
        } else {
            selAnchor = Math.min(start, end);
            selFocus = Math.max(start, end);
        }
        preedit = "";
        render();
    }

    function emitInput() {
        syncHidden();
        internalInputEvent = true;
        try {
            hidden.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        } finally {
            internalInputEvent = false;
        }
    }

    function emitChange() {
        if (value === valueAtFocus) return;
        valueAtFocus = value;
        hidden.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }

    function replaceRange(start: number, end: number, text: string, notify: boolean) {
        let insert = sanitize(text);
        if (op.maxLength !== undefined) {
            const available = op.maxLength - (value.length - (end - start));
            if (available <= 0) {
                if (start === end) {
                    if (preedit) {
                        preedit = "";
                        render();
                    }
                    return;
                }
                insert = "";
            } else if (insert.length > available) {
                insert = insert.slice(0, available);
                if (insert.length > 0 && isHighSurrogate(insert.charCodeAt(insert.length - 1))) {
                    insert = insert.slice(0, -1);
                }
            }
        }
        value = value.slice(0, start) + insert + value.slice(end);
        const caret = start + insert.length;
        selAnchor = caret;
        selFocus = caret;
        preedit = "";
        render();
        if (notify) emitInput();
        resetBlink();
    }

    function prevIndex(index: number) {
        if (index <= 0) return 0;
        if (isLowSurrogate(value.charCodeAt(index - 1)) && index >= 2 && isHighSurrogate(value.charCodeAt(index - 2))) {
            return index - 2;
        }
        return index - 1;
    }

    function nextIndex(index: number) {
        if (index >= value.length) return value.length;
        if (
            isHighSurrogate(value.charCodeAt(index)) &&
            index + 1 < value.length &&
            isLowSurrogate(value.charCodeAt(index + 1))
        ) {
            return index + 2;
        }
        return index + 1;
    }

    function wordLeft(index: number) {
        let i = index;
        while (i > 0) {
            const prev = prevIndex(i);
            if (isWordChar(value.slice(prev, i))) break;
            i = prev;
        }
        while (i > 0) {
            const prev = prevIndex(i);
            if (!isWordChar(value.slice(prev, i))) break;
            i = prev;
        }
        return i;
    }

    function wordRight(index: number) {
        let i = index;
        while (i < value.length) {
            const next = nextIndex(i);
            if (isWordChar(value.slice(i, next))) break;
            i = next;
        }
        while (i < value.length) {
            const next = nextIndex(i);
            if (!isWordChar(value.slice(i, next))) break;
            i = next;
        }
        return i;
    }

    function deleteSelectionOr(dir: -1 | 1, word: boolean) {
        let start = selStart();
        let end = selEnd();
        if (start === end) {
            if (dir === -1) {
                start = word ? wordLeft(start) : prevIndex(start);
            } else {
                end = word ? wordRight(end) : nextIndex(end);
            }
        }
        if (start === end) return false;
        replaceRange(start, end, "", true);
        return true;
    }

    function copyText(text: string) {
        syncHiddenSelection();
        try {
            if (document.execCommand("copy")) return;
        } catch {
            // 忽略，走 async clipboard
        }
        const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard;
        void clipboard?.writeText?.(text).catch(() => {});
    }

    function copySelection(cut: boolean) {
        const start = selStart();
        const end = selEnd();
        if (start === end) return false;
        copyText(value.slice(start, end));
        if (cut) replaceRange(start, end, "", true);
        return true;
    }

    function pasteText(text: string) {
        if (!isActive() || disabled) return;
        const start = selStart();
        const end = selEnd();
        replaceRange(start, end, text, true);
    }

    function pasteSelection() {
        const clipboard = (navigator as Navigator & { clipboard?: Clipboard }).clipboard;
        if (clipboard?.readText) {
            void clipboard
                .readText()
                .then((text) => pasteText(text))
                .catch(() => fallbackPaste());
            return true;
        }
        fallbackPaste();
        return true;
    }

    function fallbackPaste() {
        syncHiddenSelection();
        try {
            document.execCommand("paste");
        } catch {
            // 剪贴板不可用；不打断输入
        }
    }

    function wordRangeAt(index: number) {
        let start = index;
        let end = index;
        if (start >= value.length && start > 0) start = prevIndex(start);
        if (start >= value.length) return { start, end };
        const ch = value.slice(start, nextIndex(start));
        if (isWordChar(ch)) {
            end = nextIndex(start);
            while (start > 0 && isWordChar(value.slice(prevIndex(start), start))) start = prevIndex(start);
            while (end < value.length && isWordChar(value.slice(end, nextIndex(end)))) end = nextIndex(end);
            return { start, end };
        }
        // 非单词字符：选中连续的非空白标点/空白段
        if (/\s/.test(ch)) return { start, end: start };
        end = nextIndex(start);
        while (start > 0 && !/\s/.test(value.slice(prevIndex(start), start))) start = prevIndex(start);
        while (end < value.length && !/\s/.test(value.slice(end, nextIndex(end)))) end = nextIndex(end);
        return { start, end };
    }

    function hitIndex(clientX: number, clientY: number) {
        if (charEls.length === 0) return 0;
        const entries = charEls.map((item) => ({ item, rect: item.el.getBoundingClientRect() }));
        let minVert = Number.POSITIVE_INFINITY;
        for (const entry of entries) {
            const r = entry.rect;
            const vert = clientY < r.top ? r.top - clientY : clientY > r.bottom ? clientY - r.bottom : 0;
            if (vert < minVert) minVert = vert;
        }
        let bestDist = Number.POSITIVE_INFINITY;
        let bestIndex = clientX < entries[0].rect.left ? 0 : value.length;
        for (const { item, rect } of entries) {
            const vert = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
            if (vert > minVert + 2) continue;
            for (const [boundary, x] of [
                [item.start, rect.left],
                [item.end, rect.right],
            ] as const) {
                const dist = Math.abs(clientX - x);
                if (dist < bestDist) {
                    bestDist = dist;
                    bestIndex = boundary;
                }
            }
        }
        return clampIndex(bestIndex);
    }

    function lineEdgeIndex(edge: "start" | "end") {
        if (!multiline) return edge === "start" ? 0 : value.length;
        // 用当前光标所在视觉行定位首尾：按字符矩形的纵向范围找同一行
        const markerRect = markerEl?.getBoundingClientRect();
        const contentRect = content.el.getBoundingClientRect();
        const scale = visualScale();
        const y = markerRect ? (markerRect.top + markerRect.bottom) / 2 : contentRect.top + contentRect.height / 2;
        if (edge === "start") {
            // 行首是当前行最左边；找同一行并取内容左边缘的最近边界
            return hitIndex(contentRect.left - 1, y);
        }
        return hitIndex(contentRect.right + 1000 * scale, y);
    }

    function moveCaret(targetIndex: number, extend: boolean) {
        const next = clampIndex(targetIndex);
        if (extend) {
            selFocus = next;
        } else {
            selAnchor = next;
            selFocus = next;
        }
        render();
        resetBlink();
    }

    function applyKey(e: KeyboardEvent): boolean {
        if (disabled) return false;
        if (e.isComposing) return false;
        const mod = e.ctrlKey || e.metaKey;
        const shift = e.shiftKey;
        const alt = e.altKey;
        const code = e.code;
        const key = e.key;

        if (mod && !alt) {
            if (code === "KeyA") {
                setSelection(0, value.length);
                resetBlink();
                return true;
            }
            if (code === "KeyC") return copySelection(false);
            if (code === "KeyX") return copySelection(true);
            if (code === "KeyV") return pasteSelection();
        }

        if (code === "Backspace" || key === "Backspace") {
            deleteSelectionOr(-1, mod);
            return true;
        }
        if (code === "Delete" || key === "Delete") {
            deleteSelectionOr(1, mod);
            return true;
        }
        if (code === "ArrowLeft" || key === "ArrowLeft") {
            moveCaret(mod ? wordLeft(selFocus) : prevIndex(selFocus), shift);
            return true;
        }
        if (code === "ArrowRight" || key === "ArrowRight") {
            moveCaret(mod ? wordRight(selFocus) : nextIndex(selFocus), shift);
            return true;
        }
        if (code === "Home" || key === "Home") {
            if (mod) moveCaret(0, shift);
            else moveCaret(lineEdgeIndex("start"), shift);
            return true;
        }
        if (code === "End" || key === "End") {
            if (mod) moveCaret(value.length, shift);
            else moveCaret(lineEdgeIndex("end"), shift);
            return true;
        }
        if (code === "ArrowUp" || key === "ArrowUp" || code === "ArrowDown" || key === "ArrowDown") {
            if (!multiline) return false;
            const markerRect = markerEl?.getBoundingClientRect();
            const rect = root.el.getBoundingClientRect();
            if (!markerRect) return true;
            const lineHeight =
                parseFloat(getComputedStyle(content.el).lineHeight || "") ||
                Math.max(markerRect.height, rect.height || 16) ||
                16;
            const y =
                code === "ArrowUp" || key === "ArrowUp"
                    ? markerRect.top - lineHeight / 2
                    : markerRect.bottom + lineHeight / 2;
            const idx = hitIndex(markerRect.left, y);
            moveCaret(idx, shift);
            return true;
        }
        if (code === "Enter" || key === "Enter" || code === "NumpadEnter") {
            if (!multiline) {
                commitChangeOnEnter();
                return false;
            }
            replaceRange(selStart(), selEnd(), "\n", true);
            return true;
        }
        if (code === "Tab" || key === "Tab" || code === "Escape" || key === "Escape") return false;
        if (mod || alt) return false;
        if (typeof key === "string" && [...key].length === 1) {
            replaceRange(selStart(), selEnd(), key, true);
            return true;
        }
        return false;
    }

    function commitChangeOnEnter() {
        if (value !== valueAtFocus) {
            valueAtFocus = value;
            hidden.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        }
    }

    function resetBlink() {
        if (!caretEl || !focused) return;
        caretEl.style.animation = "none";
        // 强制回流以重新开始闪烁
        void caretEl.offsetWidth;
        caretEl.style.animation = "";
    }

    function render() {
        const selStartValue = selStart();
        const selEndValue = selEnd();
        charEls.length = 0;
        content.el.textContent = "";
        const caretTarget = preedit ? preeditStart : selFocus;
        let markerPlaced = false;
        let preeditPlaced = false;
        const appendMarker = () => {
            const marker = document.createElement("span");
            marker.style.cssText =
                "display:inline-block;width:0;height:1em;vertical-align:text-bottom;pointer-events:none;";
            markerEl = marker;
            content.el.appendChild(marker);
            markerPlaced = true;
        };
        const appendPreedit = () => {
            if (!preedit) return;
            const span = document.createElement("span");
            span.textContent = preedit;
            span.style.textDecoration = "underline";
            span.style.textDecorationThickness = "1px";
            span.style.pointerEvents = "none";
            content.el.appendChild(span);
            preeditPlaced = true;
        };

        let index = 0;
        const appendSegment = (start: number, end: number) => {
            const selected = start < selEndValue && end > selStartValue;
            const span = document.createElement("span");
            span.textContent = value.slice(start, end);
            if (selected) {
                span.style.background = "rgba(59, 130, 246, 0.28)";
            }
            content.el.appendChild(span);
            charEls.push({ start, end, el: span });
        };

        while (index < value.length) {
            if (preedit && !preeditPlaced && index === preeditStart) {
                appendPreedit();
                appendMarker();
            }
            if (!preedit && !markerPlaced && index === caretTarget) appendMarker();
            const next = nextIndex(index);
            appendSegment(index, next);
            index = next;
        }
        if (preedit && !preeditPlaced) appendPreedit();
        if (preedit && !markerPlaced) appendMarker();
        if (!preedit && !markerPlaced) appendMarker();

        // 光标元素放在 content 内，随滚动一起移动
        if (!caretEl) {
            caretEl = document.createElement("div");
            caretEl.className = "desktop-input-caret";
            caretEl.style.cssText =
                "position:absolute;left:0;top:0;width:1.5px;min-height:1em;background:currentColor;pointer-events:none;z-index:1;border-radius:1px;";
        }
        content.el.appendChild(caretEl);

        placeholderEl.el.textContent = op.placeholder ?? "";
        placeholderEl.style({ display: value.length === 0 && !preedit ? "block" : "none" });
        root.el.toggleAttribute("data-disabled", disabled);
        hidden.disabled = disabled;
        hidden.readOnly = disabled;
        syncHidden();
        updateCaret();
        // 输入法预编辑位置变了，候选窗由 ImeController 在 setPreedit 返回后重新锚定
    }

    function updateCaret() {
        if (!caretEl || !markerEl) return;
        const show = isActive() && !disabled;
        caretEl.style.display = show ? "block" : "none";
        if (!show) return;
        const markerRect = markerEl.getBoundingClientRect();
        const contentRect = content.el.getBoundingClientRect();
        const scale = visualScale();
        caretEl.style.left = `${(markerRect.left - contentRect.left) / scale}px`;
        caretEl.style.top = `${(markerRect.top - contentRect.top) / scale}px`;
        const height = markerRect.height > 0 ? markerRect.height / scale : 16;
        caretEl.style.height = `${height}px`;
        ensureCaretVisible();
    }

    function ensureCaretVisible() {
        if (!markerEl) return;
        const viewportRect = viewport.el.getBoundingClientRect();
        const markerRect = markerEl.getBoundingClientRect();
        const scale = visualScale();
        if (multiline) {
            if (markerRect.top < viewportRect.top) {
                viewport.el.scrollTop -= (viewportRect.top - markerRect.top) / scale;
            } else if (markerRect.bottom > viewportRect.bottom) {
                viewport.el.scrollTop += (markerRect.bottom - viewportRect.bottom) / scale;
            }
        } else {
            if (markerRect.left < viewportRect.left) {
                viewport.el.scrollLeft -= (viewportRect.left - markerRect.left) / scale;
            } else if (markerRect.right > viewportRect.right) {
                viewport.el.scrollLeft += (markerRect.right - viewportRect.right) / scale;
            }
        }
    }

    hidden.addEventListener("input", (event: Event) => {
        if (internalInputEvent) return;
        syncFromHidden(event);
    });
    hidden.addEventListener("paste", (e: Event) => {
        const text = (e as ClipboardEvent).clipboardData?.getData("text/plain");
        if (text === undefined) return;
        e.preventDefault();
        pasteText(text);
    });
    hidden.addEventListener("keydown", (e: Event) => {
        const keyEvent = e as KeyboardEvent;
        if (disabled) {
            keyEvent.preventDefault();
            return;
        }
        if (isDomActive()) syncFocusFromDom();
        const bridge = imeBridge;
        if (bridge) {
            const result = bridge.keyDown(keyEvent, target);
            if (result.handled) {
                keyEvent.preventDefault();
                if (result.composing) keyEvent.stopPropagation();
                return;
            }
        }
        if (applyKey(keyEvent)) keyEvent.preventDefault();
    });
    hidden.addEventListener("keyup", (e: Event) => {
        const keyEvent = e as KeyboardEvent;
        if (disabled) return;
        if (isDomActive()) syncFocusFromDom();
        const bridge = imeBridge;
        if (bridge?.keyUp(keyEvent, target)) keyEvent.preventDefault();
    });
    hidden.addEventListener("focus", () => handleFocus());
    hidden.addEventListener("blur", () => handleBlur());

    const onDragMove = (e: PointerEvent) => {
        if (!dragging) return;
        if (dragPointerId !== undefined && e.pointerId !== undefined && e.pointerId !== dragPointerId) return;
        const idx = hitIndex(e.clientX, e.clientY);
        setSelection(selAnchor, idx);
        resetBlink();
    };
    const onDragEnd = (e: PointerEvent) => {
        if (!dragging) return;
        if (dragPointerId !== undefined && e.pointerId !== undefined && e.pointerId !== dragPointerId) return;
        dragging = false;
        removeDragListeners();
        onDragMove(e);
    };
    function removeDragListeners() {
        window.removeEventListener("pointermove", onDragMove);
        window.removeEventListener("pointerup", onDragEnd);
        window.removeEventListener("pointercancel", onDragEnd);
    }

    root.el.addEventListener("pointerdown", (e) => {
        if (disabled) return;
        if (e.button !== 0) return;
        e.preventDefault();
        hidden.focus({ preventScroll: true });
        syncFocusFromDom();
        const now = performance.now();
        const isDouble = now - lastClickTime < 400 && Math.hypot(e.clientX - lastClickX, e.clientY - lastClickY) < 6;
        lastClickTime = now;
        lastClickX = e.clientX;
        lastClickY = e.clientY;
        imeBridge?.pointerDown?.(target);
        if (isDouble) {
            const range = wordRangeAt(hitIndex(e.clientX, e.clientY));
            setSelection(range.start, range.end);
            resetBlink();
            return;
        }
        const idx = hitIndex(e.clientX, e.clientY);
        if (e.shiftKey) {
            setSelection(selAnchor, idx);
        } else {
            setSelection(idx, idx);
        }
        resetBlink();
        dragging = true;
        dragPointerId = e.pointerId;
        removeDragListeners();
        window.addEventListener("pointermove", onDragMove);
        window.addEventListener("pointerup", onDragEnd);
        window.addEventListener("pointercancel", onDragEnd);
    });

    root.el.addEventListener("keydown", (e: Event) => {
        // 事件一般由内部的代理输入框收到；直接聚焦 root 时也要处理
        if (e.target === root.el) hidden.dispatchEvent(new KeyboardEvent(e.type, e as KeyboardEvent));
    });

    render();

    const bound = root
        .bindSet((v: string) => {
            const next = sanitize(v ?? "");
            value = next;
            selAnchor = next.length;
            selFocus = next.length;
            preedit = "";
            render();
        })
        .bindGet(() => value) as UInput;

    return Object.assign(bound, {
        focus(options?: FocusOptions) {
            if (disabled) return;
            hidden.focus(options);
            syncFocusFromDom();
        },
        blur() {
            hidden.blur();
            syncFocusFromDom();
        },
        insertText(text: string) {
            if (disabled) return;
            replaceRange(selStart(), selEnd(), text, true);
        },
        isComposing() {
            return preedit.length > 0 || (imeBridge?.isComposing?.(target) ?? false);
        },
        isFocused() {
            return isActive();
        },
        refreshImeFocus() {
            forceImeFocusRefresh();
        },
    });
}
