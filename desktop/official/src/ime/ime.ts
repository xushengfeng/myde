import type { TextInputState, WinHandle } from "../../../../src/desktop-api";
import type {
    ImComposeState,
    ImEntry,
    ImGroupInfo,
    ImState,
    inputMethod,
    inputMethodContext,
} from "../../../../src/sys_api/input_method";
import type { InputImeTarget } from "../input";
import { imeCandidatePopup } from "../ui";
import type { VkbComposeState } from "../virtual_keyboard/keyboard";
import { keyEventToIme } from "./keysym";
import {
    DEFAULT_IME_BINDINGS,
    type ImeBindings,
    type ImeModifier,
    matchBindings,
    matchModifierBinding,
    modifierOfCode,
    normalizeBindings,
} from "./shortcut";

/** 窗口元素在视口中的位置，以及 surface 局部坐标 → 视口坐标需要的缩放/几何偏移 */
export interface ImeWindowFrame {
    left: number;
    top: number;
    width: number;
    height: number;
    scale: number;
    offsetX: number;
    offsetY: number;
}

export type PanelPreeditMode = "auto" | "always" | "never";

export interface ImeDeps {
    im: inputMethod | undefined;
    /** 候选窗挂载点（桌面覆盖层） */
    overlay: HTMLElement;
    isNormal(): boolean;
    getFocus(): WinHandle | undefined;
    sendKey(handle: WinHandle, code: number, type: "pressed" | "released"): void;
    sendText(handle: WinHandle, text: string, preedit: boolean): void;
    queryTextInput(handle: WinHandle): Promise<TextInputState>;
    windowFrame(handle: WinHandle): ImeWindowFrame | undefined;
    getPointer(): { x: number; y: number };
    getBindings(): Partial<ImeBindings>;
    /** 候选窗是否重复显示 fcitx 已经发给客户端的预编辑 */
    getPanelPreedit(): PanelPreeditMode;
}

export interface ImeStatus {
    available: boolean;
    state: ImState;
    /** 托盘显示的短标签：中/英/关 */
    label: string;
    current: ImEntry | undefined;
    group: ImGroupInfo | undefined;
    error: string | undefined;
}

type KeyKind = "ime" | "client" | "shortcut";

/** 纯修饰键组合松开时执行的动作 */
type ModifierChord = { action: "toggle" } | { action: "step"; dir: 1 | -1 };

/** 输入法当前服务的焦点目标：Wayland 客户端窗口或桌面输入框组件 */
type ImeFocusTarget = { kind: "wayland"; handle: WinHandle } | { kind: "dom"; dom: InputImeTarget };

const EMPTY_TEXT_INPUT: TextInputState = { supported: false, enabled: false, cursorRect: null };

/** 按键热路径上缓存状态的最长使用时间；超过后先从 fcitx 同步一次 */
const STATE_SYNC_INTERVAL = 1000;

/**
 * 焦点后等客户端把 text-input 启用起来的上限。
 *
 * 客户端的 enable 要等它处理完 `zwp_text_input_v3.enter` 才到，窗口刚获得焦点时
 * 查询到的还是 `enabled: false`；这期间把按键当普通按键转发，输入法就会漏掉第一个字母。
 */
const TEXT_INPUT_ENABLE_TIMEOUT = 150;
const TEXT_INPUT_ENABLE_POLL = 8;

/**
 * 决定预编辑显示在哪：
 * - `inline` 只有在 fcitx 确实发了客户端预编辑时才下发；
 * - `panel` 在 `auto` 下避免和内联重复，fcitx 没发内联时作为兜底。
 */
export function resolveImePreedit(state: ImComposeState, mode: PanelPreeditMode): { inline: string; panel: string } {
    const inline = state.clientPreeditEnabled ? state.clientPreedit : "";
    let panel = "";
    if (mode === "always") {
        panel = state.panelPreedit;
    } else if (mode === "auto") {
        panel = state.clientPreeditEnabled && state.clientPreedit ? "" : state.panelPreedit;
    }
    return { inline, panel };
}

/**
 * 官方桌面的输入法控制层。
 *
 * 桌面是 fcitx5 的输入上下文客户端（不是 compositor 的 input-method-v2）：
 * 按键在转发给 Wayland 客户端之前先经过这里，被输入法消费的按下/抬起都不下发；
 * 提交文本和预编辑走 `input.text`。客户端不实现 text-input 时不拦截按键。
 */
export class ImeController {
    private readonly deps: ImeDeps;
    private readonly candidate: ReturnType<typeof imeCandidatePopup>;
    private readonly listeners = new Set<(status: ImeStatus) => void>();
    private readonly composeListeners = new Set<(state: VkbComposeState | undefined) => void>();
    /** 最近一次合成状态；候选栏和浮动候选窗共用 */
    private lastCompose: ImComposeState | undefined;
    /** 虚拟键盘显示候选栏时，浮动候选窗不再弹出 */
    private candidatesInKeyboard = false;

    private readonly im: inputMethod | undefined;
    private ctx: inputMethodContext | undefined;
    private available = false;
    private error: string | undefined;

    private focusHandle: WinHandle | undefined;
    private domTarget: InputImeTarget | undefined;
    /** 已请求聚焦、还没在队列里处理完的桌面输入框；同一 tick 里随后 blur 会把它作废 */
    private requestedDomTarget: InputImeTarget | undefined;
    private state: ImState = 0;
    private current: ImEntry | undefined;
    private group: ImGroupInfo | undefined;

    private textInput: TextInputState = EMPTY_TEXT_INPUT;
    private textInputHandle: WinHandle | undefined;
    private textInputAt = 0;
    /** 刚聚焦、客户端还没启用 text-input 的窗口：第一个按键先等它启用 */
    private awaitTextInputEnable: WinHandle | undefined;

    /** 本次按下交给谁，抬起时按它决定吞掉还是转发 */
    private readonly pressKinds = new Map<string, KeyKind>();
    /** 纯修饰键组合（如 Ctrl+Shift）：按住的修饰键和是否已被其他按键打断 */
    private readonly heldModifiers = new Set<ImeModifier>();
    private modifierChord: ModifierChord | undefined;
    private modifierChordUsed = false;
    private lastPreedit = "";
    private caretSeq = 0;
    private queue: Promise<void> = Promise.resolve();
    /** 最近一次从 fcitx 同步 state/current 的时间；缓存可能被外部改掉 */
    private stateSyncedAt = 0;

    private bindings: ImeBindings = DEFAULT_IME_BINDINGS;

    constructor(deps: ImeDeps) {
        this.deps = deps;
        this.im = deps.im;
        this.candidate = imeCandidatePopup({
            select: (i) => void this.selectCandidate(i),
            nextPage: () => void this.pageCandidates(true),
            prevPage: () => void this.pageCandidates(false),
        });
        deps.overlay.appendChild(this.candidate.el.el);
        this.readBindings();
    }

    /** 桌面 UI 缩放：候选窗尺寸和锚点位置都按视觉坐标换算 */
    setUiScale(scale: number) {
        this.candidate.setScale(scale);
    }

    async init(): Promise<boolean> {
        if (!this.im) {
            this.emitStatus();
            return false;
        }
        let ok = false;
        // 和按键串行：初始化里的 FocusIn 完成前不能把按键送进 fcitx
        await this.enqueue(async () => {
            try {
                await this.openContext();
                this.available = true;
                await this.refresh();
                this.emitStatus();
                // 初始化期间可能已经有窗口/输入框获得焦点，补一次 FocusIn
                const domTarget = this.domTarget;
                if (domTarget !== undefined) await this.doFocusDom(domTarget);
                else {
                    const handle = this.deps.getFocus();
                    if (handle !== undefined) await this.doFocus(handle);
                }
                ok = true;
            } catch (e) {
                this.error = e instanceof Error ? e.message : String(e);
                this.available = false;
                this.emitStatus();
            }
        });
        return ok;
    }

    /** 新建一个 fcitx 输入上下文（初始化、以及输入法重启后重建时使用） */
    private async openContext(): Promise<inputMethodContext> {
        if (!this.im) throw new Error("input_method: 未初始化或 fcitx5 不可用");
        const ctx = await this.im.createContext("myde-desktop");
        ctx.on("update", (s) => this.onUpdate(s));
        ctx.on("commit", (text) => this.onCommit(text));
        ctx.on("im", () => void this.refresh());
        this.ctx = ctx;
        return ctx;
    }

    /**
     * 重建上下文：fcitx5 重启/退出后旧 InputContext 会失效，所有调用都报 UnknownObject。
     * 重启输入法时也重新探测一次服务，避免继续用旧的服务名绑定。
     */
    private async recreateContext(): Promise<boolean> {
        const old = this.ctx;
        this.ctx = undefined;
        try {
            await old?.destroy();
        } catch {
            // 旧对象可能已经随 fcitx 一起没了
        }
        try {
            await this.im?.init();
            const ctx = await this.openContext();
            if (this.domTarget !== undefined) {
                await ctx.focus();
            } else {
                const handle = this.focusHandle ?? this.deps.getFocus();
                if (handle !== undefined) {
                    this.focusHandle = handle;
                    await ctx.focus();
                }
            }
            this.available = true;
            this.invalidateTextInput();
            await this.refresh();
            this.emitStatus();
            return true;
        } catch (e) {
            this.available = false;
            this.setError(e);
            return false;
        }
    }

    getBindings(): ImeBindings {
        return this.bindings;
    }

    getStatus(): ImeStatus {
        return {
            available: this.available,
            state: this.state,
            label: this.label(),
            current: this.current,
            group: this.group,
            error: this.error,
        };
    }

    onStatus(cb: (status: ImeStatus) => void): () => void {
        this.listeners.add(cb);
        cb(this.getStatus());
        return () => this.listeners.delete(cb);
    }

    /** 合成状态（预编辑 + 候选）；虚拟键盘的候选栏据此更新 */
    onCompose(cb: (state: VkbComposeState | undefined) => void): () => void {
        this.composeListeners.add(cb);
        cb(this.snapshot());
        return () => this.composeListeners.delete(cb);
    }

    /** 键盘里显示候选时隐藏浮动候选窗，关闭后再恢复 */
    setCandidatesInKeyboard(on: boolean) {
        if (this.candidatesInKeyboard === on) return;
        this.candidatesInKeyboard = on;
        if (on) {
            this.candidate.hide();
            return;
        }
        const state = this.lastCompose;
        if (!state || !this.hasFocusTarget()) return;
        const { panel } = this.splitPreedit(state);
        this.candidate.setAnchor(this.anchorForCurrent());
        this.candidate.update({ ...state, preedit: panel });
    }

    private snapshot(): VkbComposeState | undefined {
        const state = this.lastCompose;
        if (!state) return undefined;
        if (!state.preedit.trim() && state.candidates.length === 0 && !state.auxiliary.trim()) return undefined;
        return {
            preedit: state.preedit,
            auxiliary: state.auxiliary,
            candidates: state.candidates,
            candidateLabels: state.candidateLabels,
            candidateCursor: state.candidateCursor,
            hasPrev: state.hasPrev,
            hasNext: state.hasNext,
        };
    }

    private setCompose(state: ImComposeState | undefined) {
        this.lastCompose = state;
        const snapshot = this.snapshot();
        for (const cb of this.composeListeners) cb(snapshot);
    }

    /** 外部（fcitx-remote、托盘）可能改过状态，打开弹层时同步一次 */
    async sync() {
        await this.refresh();
    }

    // ───────────── 焦点与生命周期 ─────────────

    /**
     * 焦点切换、reset、按键都必须按事件顺序作用于 fcitx。
     *
     * 之前 focus 不在这条队列里：新窗口获得焦点后的第一个按键可能排在 FocusIn 之前送到 fcitx，
     * 输入法要么忽略它、要么在随后的 FocusIn 里丢掉刚组好的第一个字母。
     */
    private enqueue(task: () => Promise<void>): Promise<void> {
        const run = this.queue.then(task).catch((e) => {
            console.warn("[ime] 输入法操作失败:", e);
        });
        this.queue = run;
        return run;
    }

    private hasFocusTarget() {
        return this.focusHandle !== undefined || this.domTarget !== undefined;
    }

    /** 窗口获得焦点；和按键串行，返回时 fcitx 已经切好焦点 */
    async focus(handle: WinHandle) {
        this.requestedDomTarget = undefined;
        await this.enqueue(() => this.doFocus(handle));
    }

    private async doFocus(handle: WinHandle) {
        if (!this.available) return;
        if (!this.deps.isNormal()) {
            await this.doBlur();
            return;
        }
        if (this.focusHandle === handle && this.domTarget === undefined && this.ctx) {
            // 同一窗口再次聚焦也可能已经被别的输入法客户端/配置重载抢走焦点：
            // 不重置合成，只重新声明一次焦点并同步状态，否则会一直发不出合成
            await this.reassertFocus();
            return;
        }
        this.clearPreedit();
        this.domTarget = undefined;
        this.focusHandle = handle;
        this.awaitTextInputEnable = undefined;
        await this.restartFocus();
        await this.queryFocusTextInput(handle);
        await this.refresh();
    }

    /** 桌面输入框组件获得焦点（原生模式也经过同一个 fcitx 上下文） */
    async focusDom(target: InputImeTarget) {
        this.requestedDomTarget = target;
        await this.enqueue(() => this.doFocusDom(target));
    }

    private async doFocusDom(target: InputImeTarget) {
        if (this.requestedDomTarget !== target) return;
        if (!this.deps.isNormal()) {
            await this.doBlurDom(target);
            return;
        }
        if (!this.available) {
            // 输入法还在初始化：先记住目标，init 完成后会补 FocusIn
            this.focusHandle = undefined;
            this.domTarget = target;
            return;
        }
        if (this.domTarget === target && this.focusHandle === undefined && this.ctx) {
            if (!(await this.reassertFocus())) return;
            return;
        }
        this.clearPreedit();
        this.focusHandle = undefined;
        this.domTarget = target;
        this.awaitTextInputEnable = undefined;
        this.invalidateTextInput();
        await this.restartFocus();
        await this.refresh();
    }

    /** 清空按键/合成状态并重新声明 fcitx 焦点；失败时重建上下文 */
    private async restartFocus() {
        this.pressKinds.clear();
        this.resetModifierChord();
        this.candidate.hide();
        this.setCompose(undefined);
        this.invalidateTextInput();
        try {
            await this.ctx?.reset();
            await this.ctx?.focus();
        } catch (e) {
            if (!(await this.recreateContext())) {
                this.setError(e);
                await this.refresh();
            }
        }
    }

    /**
     * 把 fcitx 焦点重新拿回来并同步状态。
     *
     * fcitx 只能让一个上下文成为“最近聚焦”，其他程序（X11 应用的输入法模块、
     * fcitx 自己的托盘/快捷键、rime 重新部署）都可能把焦点或输入法状态改走；
     * 这里失败时重建上下文，成功返回 true。
     */
    private async reassertFocus(): Promise<boolean> {
        try {
            await this.ctx?.focus();
        } catch (e) {
            if (await this.recreateContext()) return true;
            this.setError(e);
            return false;
        }
        await this.refresh();
        return true;
    }

    async blur() {
        this.requestedDomTarget = undefined;
        await this.enqueue(() => this.doBlur());
    }

    async blurDom(target: InputImeTarget) {
        if (this.requestedDomTarget === target) this.requestedDomTarget = undefined;
        await this.enqueue(() => this.doBlurDom(target));
    }

    private async doBlurDom(target: InputImeTarget) {
        if (this.domTarget !== target) return;
        await this.doBlur();
    }

    private async doBlur() {
        this.clearPreedit();
        this.focusHandle = undefined;
        this.domTarget = undefined;
        this.pressKinds.clear();
        this.resetModifierChord();
        this.candidate.hide();
        this.setCompose(undefined);
        this.invalidateTextInput();
        this.awaitTextInputEnable = undefined;
        try {
            await this.ctx?.reset();
            await this.ctx?.blur();
        } catch (e) {
            this.setError(e);
        }
        this.emitStatus();
    }

    /** 锁屏结束等场景：窗口焦点没有变，但上下文被 blur 过 */
    async resume() {
        await this.enqueue(() => this.doResume());
    }

    private async doResume() {
        if (!this.available) return;
        if (this.domTarget === undefined) {
            const handle = this.deps.getFocus();
            if (handle === undefined) return;
            this.focusHandle = handle;
        }
        try {
            await this.ctx?.focus();
        } catch (e) {
            if (!(await this.recreateContext())) this.setError(e);
        }
        await this.refresh();
    }

    invalidateTextInput() {
        this.textInput = EMPTY_TEXT_INPUT;
        this.textInputHandle = undefined;
        this.textInputAt = 0;
    }

    /** 直接插入 emoji / unicode 前，把当前合成上屏，避免半截拼音留在客户端 */
    async commitComposition() {
        if (!this.available || !this.ctx) return;
        try {
            await this.ctx.commit();
        } catch (e) {
            this.setError(e);
            return;
        }
        this.lastPreedit = "";
        this.candidate.hide();
        this.setCompose(undefined);
    }

    /** 窗口里点了鼠标：光标位置和文本焦点都可能变了，下一次按键重新查询 */
    pointerDown() {
        // reset 也要和按键排队：点击后紧接的按键不能被它把刚组好的第一个字母清掉
        void this.enqueue(async () => {
            this.clearPreedit();
            this.invalidateTextInput();
            this.candidate.hide();
            this.setCompose(undefined);
            this.pressKinds.clear();
            this.resetModifierChord();
            await this.ctx?.reset().catch(() => {});
        });
    }

    pointerDownDom(target: InputImeTarget) {
        void this.enqueue(async () => {
            if (this.domTarget !== target) return;
            this.clearPreedit();
            this.invalidateTextInput();
            this.candidate.hide();
            this.setCompose(undefined);
            this.pressKinds.clear();
            this.resetModifierChord();
            await this.ctx?.reset().catch(() => {});
        });
    }

    /** 主动清掉客户端里的内联预编辑；切换焦点/失焦/点击时不能留下半截拼音 */
    private clearPreedit() {
        if (this.lastPreedit) {
            if (this.domTarget !== undefined) this.domTarget.setPreedit("");
            else if (this.focusHandle !== undefined) this.deps.sendText(this.focusHandle, "", true);
        }
        this.lastPreedit = "";
    }

    // ───────────── 按键 ─────────────

    /** 返回 true 表示这次按下由输入法接管（无论最终是喂给 fcitx 还是原样转发） */
    handleKeyDown(e: KeyboardEvent): boolean {
        if (!this.available || !this.deps.isNormal()) return false;
        if (isEditableTarget(e.target)) return false;
        const handle = this.deps.getFocus();
        if (handle === undefined) return false;
        this.enqueue(() => this.onKeyDown(e, { kind: "wayland", handle }));
        return true;
    }

    handleKeyUp(e: KeyboardEvent): boolean {
        if (!this.available || !this.deps.isNormal()) return false;
        if (isEditableTarget(e.target)) return false;
        const handle = this.deps.getFocus();
        if (handle === undefined) return false;
        this.enqueue(() => this.onKeyUp(e, { kind: "wayland", handle }));
        return true;
    }

    /**
     * 桌面输入框组件的按键入口。返回 composing 让组件在合成中吞掉冒泡，
     * 避免 Enter/Esc 同时触发搜索、关闭对话框等外层快捷键。
     */
    handleDomKeyDown(e: KeyboardEvent, target: InputImeTarget): { handled: boolean; composing: boolean } {
        if (
            !this.available ||
            !this.deps.isNormal() ||
            !target.imeEnabled() ||
            (this.domTarget !== target && this.requestedDomTarget !== target)
        ) {
            return { handled: false, composing: false };
        }
        const composing = this.isComposingDom(target);
        this.enqueue(() => this.onKeyDown(e, { kind: "dom", dom: target }));
        return { handled: true, composing };
    }

    handleDomKeyUp(e: KeyboardEvent, target: InputImeTarget): boolean {
        if (
            !this.available ||
            !this.deps.isNormal() ||
            !target.imeEnabled() ||
            (this.domTarget !== target && this.requestedDomTarget !== target)
        ) {
            return false;
        }
        this.enqueue(() => this.onKeyUp(e, { kind: "dom", dom: target }));
        return true;
    }

    isComposingDom(target: InputImeTarget): boolean {
        if (this.domTarget !== target) return false;
        const state = this.lastCompose;
        return !!state && (state.preedit.length > 0 || state.candidates.length > 0 || state.auxiliary.length > 0);
    }

    private async onKeyDown(e: KeyboardEvent, target: ImeFocusTarget) {
        const repeat = e.repeat;
        const prev = this.pressKinds.get(e.code);

        if (repeat) {
            if (prev === "shortcut") return;
            if (prev === "client") {
                this.forward(e, target);
                return;
            }
            if (prev === "ime") {
                await this.feedKey(e, target);
                return;
            }
        }

        const ti: TextInputState =
            target.kind === "wayland"
                ? await this.ensureTextInput(target.handle)
                : { supported: true, enabled: target.dom.imeEnabled(), cursorRect: null };
        if (!ti.supported) {
            // 客户端没有 text-input：不启用输入法，按键完全按旧路径走
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
            return;
        }

        this.trackModifierDown(e);

        const bindings = this.bindings;
        if (matchBindings(e, bindings.toggle)) {
            this.pressKinds.set(e.code, "shortcut");
            await this.toggle();
            return;
        }
        if (matchBindings(e, bindings.nextIM)) {
            this.pressKinds.set(e.code, "shortcut");
            await this.stepIM(1);
            return;
        }
        if (matchBindings(e, bindings.prevIM)) {
            this.pressKinds.set(e.code, "shortcut");
            await this.stepIM(-1);
            return;
        }

        // keyboard-us / 停用状态：直接走客户端，不经过 fcitx，行为与 KDE 的键盘布局一致
        if (!ti.enabled) {
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
            return;
        }
        // 缓存的状态可能被外部改掉（fcitx 托盘/快捷键、别的程序、rime 重新部署），
        // 停下一段时间后的第一个按键先同步一次，避免一直按旧状态转发
        if (!(await this.composingActive())) {
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
            return;
        }

        const key = keyEventToIme(e);
        if (!key) {
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
            return;
        }

        this.pressKinds.set(e.code, "ime");
        const opt = { state: key.state, keycode: key.keycode, settleMs: 0 };
        try {
            let r = await this.ctx?.keyEvent(key.keysym, opt);
            // fcitx 什么都没做、但缓存说应该在合成：多半是焦点/状态被外部改掉了。
            // 重新聚焦并刷新状态，确认仍在合成后重送一次（上一次没被消费，不会重复输入）
            if (!r?.handled && !r?.committed && !r?.preedit && (r?.candidates.length ?? 0) === 0) {
                if ((await this.reassertFocus()) && (await this.composingActive())) {
                    const retry = await this.ctx?.keyEvent(key.keysym, opt);
                    if (retry) r = retry;
                }
            }
            if (!r?.handled) this.pressKinds.set(e.code, "client");
            if (!r?.handled) this.forward(e, target);
        } catch (err) {
            // 输入法进程重启后旧上下文失效：重建后重送一次
            if (isContextGone(err) && (await this.recreateContext())) {
                try {
                    const retry = await this.ctx?.keyEvent(key.keysym, opt);
                    if (retry?.handled) return;
                } catch (again) {
                    this.setError(again);
                }
            } else {
                this.setError(err);
            }
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
        }
    }

    /** 缓存的输入法状态是否表示“正在合成”；过期时先从 fcitx 同步 */
    private async composingActive(): Promise<boolean> {
        if (performance.now() - this.stateSyncedAt > STATE_SYNC_INTERVAL) await this.syncActiveState();
        return this.state === 2 && this.current?.uniqueName !== "keyboard-us";
    }

    /** 只同步决定按键去向的状态（比 refresh 少一次组信息查询），用于按键热路径 */
    private async syncActiveState() {
        const im = this.im;
        if (!im) return;
        try {
            this.state = await im.getState();
        } catch (e) {
            this.setError(e);
            return;
        }
        try {
            this.current = await im.getCurrentIM();
        } catch {
            // 没有聚焦上下文时可能取不到，保留上一次
        }
        this.stateSyncedAt = performance.now();
        this.emitStatus();
    }

    private async onKeyUp(e: KeyboardEvent, target: ImeFocusTarget) {
        const kind = this.pressKinds.get(e.code);
        this.pressKinds.delete(e.code);

        const chord = this.trackModifierUp(e);
        if (chord?.action === "toggle") await this.toggle();
        else if (chord) await this.stepIM(chord.dir);

        if (kind === "shortcut") return;
        if (kind === "ime") {
            const key = keyEventToIme(e);
            if (key) {
                await this.ctx
                    ?.keyEvent(key.keysym, {
                        isRelease: true,
                        state: key.state,
                        keycode: key.keycode,
                        settleMs: 0,
                    })
                    .catch((err) => this.setError(err));
            }
            return;
        }
        // DOM 输入框只需要按下事件编辑；抬起不转发
        if (target.kind === "dom") return;
        // kind === "client" 或没有记录：抬起照旧转发
        this.forward(e, target);
    }

    private resetModifierChord() {
        this.heldModifiers.clear();
        this.modifierChord = undefined;
        this.modifierChordUsed = false;
    }

    /** 维护纯修饰键组合：按住的键正好匹配才算数，中途按了别的键就作废 */
    private trackModifierDown(e: KeyboardEvent) {
        const mod = modifierOfCode(e.code);
        if (!mod) {
            if (this.heldModifiers.size > 0) {
                this.modifierChord = undefined;
                this.modifierChordUsed = true;
            }
            return;
        }
        if (this.heldModifiers.size === 0) this.modifierChordUsed = false;
        this.heldModifiers.add(mod);
        if (this.modifierChordUsed) {
            this.modifierChord = undefined;
            return;
        }
        if (matchModifierBinding(this.heldModifiers, this.bindings.toggle)) {
            this.modifierChord = { action: "toggle" };
            return;
        }
        const next = matchModifierBinding(this.heldModifiers, this.bindings.nextIM);
        const prev = next ? undefined : matchModifierBinding(this.heldModifiers, this.bindings.prevIM);
        if (next || prev) {
            this.modifierChord = { action: "step", dir: next ? 1 : -1 };
            return;
        }
        // 多按了别的修饰键，这一轮不再触发
        if (this.modifierChord) this.modifierChordUsed = true;
        this.modifierChord = undefined;
    }

    private trackModifierUp(e: KeyboardEvent): ModifierChord | undefined {
        const mod = modifierOfCode(e.code);
        if (!mod) return undefined;
        const chord = this.modifierChord;
        this.heldModifiers.delete(mod);
        let fired: ModifierChord | undefined;
        if (chord && !this.modifierChordUsed) {
            fired = chord;
            this.modifierChord = undefined;
            // 剩下那半个别再触发一次
            this.modifierChordUsed = true;
        }
        if (this.heldModifiers.size === 0) this.resetModifierChord();
        return fired;
    }

    private async feedKey(e: KeyboardEvent, target: ImeFocusTarget) {
        const key = keyEventToIme(e);
        if (!key) return;
        try {
            const r = await this.ctx?.keyEvent(key.keysym, {
                state: key.state,
                keycode: key.keycode,
                settleMs: 0,
            });
            if (!r?.handled) {
                this.pressKinds.set(e.code, "client");
                this.forward(e, target);
            }
        } catch (err) {
            this.setError(err);
            this.pressKinds.set(e.code, "client");
            this.forward(e, target);
        }
    }

    private forward(e: KeyboardEvent, target: ImeFocusTarget) {
        if (target.kind === "dom") {
            if (e.type === "keydown") target.dom.fallbackKey(e);
            return;
        }
        this.deps.sendKey(
            target.handle,
            myde.MInputMap.mapKeyCode(e.code),
            e.type === "keydown" ? "pressed" : "released",
        );
    }

    // ───────────── 合成状态 ─────────────

    private onUpdate(state: ImComposeState) {
        if (!this.hasFocusTarget() || !this.deps.isNormal()) {
            this.candidate.hide();
            this.setCompose(undefined);
            return;
        }

        const composing = state.preedit.length > 0 || state.candidates.length > 0 || state.auxiliary.length > 0;
        if (!composing) {
            this.candidate.hide();
            this.setCompose(undefined);
            this.sendPreeditCurrent("");
            return;
        }

        const { inline, panel } = this.splitPreedit(state);
        if (inline !== this.lastPreedit) this.sendPreeditCurrent(inline);
        this.setCompose(state);

        const seq = ++this.caretSeq;
        if (this.candidatesInKeyboard) {
            this.candidate.hide();
        } else {
            this.candidate.setAnchor(this.anchorForCurrent());
            this.candidate.update({ ...state, preedit: panel });
        }

        if (this.domTarget !== undefined) return;
        const handle = this.focusHandle;
        if (handle === undefined) return;
        // 光标可能刚移动，异步刷新后再校正一次位置；旧请求不覆盖新状态
        void this.queryTextInput(handle)
            .then(() => {
                if (seq === this.caretSeq) this.candidate.setAnchor(this.anchorForCurrent());
            })
            .catch(() => {});
    }

    /**
     * 决定预编辑去哪儿：
     * - `inline` 只有在 fcitx 确实在发客户端预编辑时才下发（应用在 NO_PREEDIT_APPS 或被关掉时为空）；
     * - `panel` 默认在已经内联显示时不重复，应用不画或 fcitx 没开内联时作为兜底。
     */
    private splitPreedit(state: ImComposeState): { inline: string; panel: string } {
        return resolveImePreedit(state, this.deps.getPanelPreedit());
    }

    private onCommit(text: string) {
        if (!this.hasFocusTarget()) return;
        this.lastPreedit = "";
        this.setCompose(undefined);
        if (this.domTarget !== undefined) {
            this.domTarget.commit(text);
            return;
        }
        if (this.focusHandle !== undefined) this.deps.sendText(this.focusHandle, text, false);
    }

    private sendPreeditCurrent(text: string) {
        if (text === this.lastPreedit) return;
        this.lastPreedit = text;
        if (this.domTarget !== undefined) {
            this.domTarget.setPreedit(text);
            return;
        }
        if (this.focusHandle !== undefined) this.deps.sendText(this.focusHandle, text, true);
    }

    private anchorForCurrent() {
        if (this.domTarget !== undefined) {
            const rect = this.domTarget.caretRect();
            if (rect) return rect;
        } else if (this.focusHandle !== undefined) {
            return this.anchorFor(this.focusHandle);
        }
        const p = this.deps.getPointer();
        return { x: p.x, y: p.y, w: 0, h: 0 };
    }

    private anchorFor(handle: WinHandle) {
        const caret = this.textInput.cursorRect;
        const frame = this.deps.windowFrame(handle);
        if (caret && frame) {
            const scale = frame.scale || 1;
            return {
                x: frame.left + (caret.x - frame.offsetX) * scale,
                y: frame.top + (caret.y - frame.offsetY) * scale,
                w: caret.w * scale,
                h: caret.h * scale,
            };
        }
        const p = this.deps.getPointer();
        return { x: p.x, y: p.y, w: 0, h: 0 };
    }

    async selectCandidate(index: number) {
        try {
            const r = await this.ctx?.selectCandidate(index);
            if (r) this.applyState(r);
        } catch (e) {
            this.setError(e);
        }
    }

    async pageCandidates(next: boolean) {
        try {
            const s = next ? await this.ctx?.nextPage() : await this.ctx?.prevPage();
            if (s) this.applyState(s);
        } catch (e) {
            this.setError(e);
        }
    }

    private applyState(s: ImComposeState) {
        if (!this.hasFocusTarget()) return;
        const { inline, panel } = this.splitPreedit(s);
        if (inline !== this.lastPreedit) this.sendPreeditCurrent(inline);
        this.setCompose(s);
        if (this.candidatesInKeyboard) {
            this.candidate.hide();
            return;
        }
        this.candidate.setAnchor(this.anchorForCurrent());
        if (panel || s.candidates.length > 0 || s.auxiliary) this.candidate.update({ ...s, preedit: panel });
        else this.candidate.hide();
    }

    // ───────────── 开关与切换 ─────────────

    async toggle() {
        if (!this.im) return;
        try {
            await this.im.toggle();
            this.candidate.hide();
            this.setCompose(undefined);
            this.clearPreedit();
            await this.refresh();
        } catch (e) {
            this.setError(e);
        }
    }

    async setCurrentIM(uniqueName: string) {
        if (!this.im) return;
        try {
            await this.im.setCurrentIM(uniqueName);
            this.candidate.hide();
            this.setCompose(undefined);
            this.clearPreedit();
            await this.refresh();
        } catch (e) {
            this.setError(e);
        }
    }

    async stepIM(dir: 1 | -1) {
        const list = this.group?.inputMethods;
        if (!list || list.length === 0) return;
        const cur = this.current?.uniqueName ?? "";
        const found = list.findIndex((e) => e.uniqueName === cur);
        const index = found >= 0 ? found : dir === 1 ? -1 : 0;
        const next = list[(index + dir + list.length) % list.length];
        if (next) await this.setCurrentIM(next.uniqueName);
    }

    private async refresh() {
        if (!this.im) return;
        this.error = undefined;
        try {
            this.state = await this.im.getState();
        } catch (e) {
            this.setError(e);
        }
        try {
            this.current = await this.im.getCurrentIM();
        } catch {
            // 没有聚焦上下文时可能取不到，保留上一次
        }
        try {
            this.group = await this.im.getGroupInfo();
        } catch {
            // 组信息失败不影响输入
        }
        this.stateSyncedAt = performance.now();
        this.emitStatus();
    }

    // ───────────── 文本焦点缓存 ─────────────

    private async ensureTextInput(handle: WinHandle): Promise<TextInputState> {
        const now = performance.now();
        let state: TextInputState;
        if (this.textInputHandle === handle && this.textInput && now - this.textInputAt < 250) state = this.textInput;
        else state = await this.queryTextInput(handle);
        // 刚聚焦时客户端还没处理完 enter/enable，先等一小会再判定，否则第一个字母会被当普通按键转发。
        // 只有输入法正在合成才值得等：英文直通本来就不经过 fcitx。
        if (this.awaitTextInputEnable === handle) {
            if (state.enabled) this.awaitTextInputEnable = undefined;
            else if (await this.composingActive()) state = await this.waitTextInputEnabled(handle);
            else this.awaitTextInputEnable = undefined;
        }
        return state;
    }

    /** 轮询到客户端启用 text-input，或窗口本来就没有文本框（超时后按普通按键处理） */
    private async waitTextInputEnabled(handle: WinHandle): Promise<TextInputState> {
        const deadline = performance.now() + TEXT_INPUT_ENABLE_TIMEOUT;
        let state = this.textInput;
        while (state.supported && !state.enabled && performance.now() < deadline) {
            await new Promise((r) => setTimeout(r, TEXT_INPUT_ENABLE_POLL));
            state = await this.queryTextInput(handle);
        }
        this.awaitTextInputEnable = undefined;
        return state;
    }

    private async queryTextInput(handle: WinHandle): Promise<TextInputState> {
        try {
            this.textInput = await this.deps.queryTextInput(handle);
        } catch {
            this.textInput = EMPTY_TEXT_INPUT;
        }
        this.textInputHandle = handle;
        this.textInputAt = performance.now();
        return this.textInput;
    }

    /** 聚焦后查一次文本焦点；客户端还没启用 text-input 时记下来，等第一个按键来再等它 */
    private async queryFocusTextInput(handle: WinHandle) {
        const { supported, enabled } = await this.queryTextInput(handle);
        if (supported && !enabled) this.awaitTextInputEnable = handle;
    }

    // ───────────── 状态输出 ─────────────

    private readBindings() {
        const b = this.deps.getBindings();
        this.bindings = {
            toggle: normalizeBindings(b.toggle, DEFAULT_IME_BINDINGS.toggle),
            nextIM: normalizeBindings(b.nextIM, DEFAULT_IME_BINDINGS.nextIM),
            prevIM: normalizeBindings(b.prevIM, DEFAULT_IME_BINDINGS.prevIM),
        };
    }

    private label(): string {
        if (!this.available) return "—";
        if (this.current?.uniqueName === "keyboard-us") return "关";
        if (this.state === 2) return this.current?.label?.trim() || this.current?.name?.slice(0, 1) || "中";
        if (this.state === 1) return this.current?.label?.trim() || "英";
        return "关";
    }

    private setError(e: unknown) {
        this.error = e instanceof Error ? e.message : String(e);
        this.emitStatus();
    }

    private emitStatus() {
        const s = this.getStatus();
        for (const cb of this.listeners) cb(s);
    }
}

function isEditableTarget(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || typeof el.closest !== "function") return false;
    // 桌面输入框组件自己通过 InputImeBridge 接管输入法，代理输入框不算原生可编辑目标
    if (el.closest("[data-desktop-input]")) return false;
    return !!el.closest("input, textarea, select, [contenteditable='true']");
}

/** fcitx 重启后旧 InputContext 对象的调用错误；这类错误靠重建上下文恢复 */
function isContextGone(e: unknown): boolean {
    const message = e instanceof Error ? e.message : String(e);
    return /UnknownObject|UnknownMethod|UnknownInterface|ServiceUnknown|NoReply|不存在|未初始化|已销毁/.test(message);
}
