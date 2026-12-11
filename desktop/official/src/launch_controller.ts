/**
 * 启动编排：PendingLaunch 状态机（press→flying→embedded→replaced）与启动动画。
 *
 * 依赖注入三件：Clock（`./clock` 的齿轮/延迟）、`ScreenPort`（屏幕语义）、`LaunchHost`
 *（桌面副作用：frame 盒写入、舞台槽、进程、面板、落点缺省）。虚拟时钟 + 假 host
 * 即可脱离桌面驱动整条启动链逐帧断言（测试方案见 test/readme.md）。
 */
import { type ElType, view } from "dkh-ui";
import { type AnimationGear, timingFunction } from "myde-ui";
import type { WinHandle } from "../../../src/desktop-api";
import type { WindowInfo } from "../../../src/wayland";
import { createAnimationGear, nextFrame, now } from "./clock";
import type { FrameBoxPhase } from "./frame_box";
import {
    boxAroundCenter,
    canDominate,
    isFlightTakenOver,
    type LaunchPositioning,
    type LaunchRect,
    lerpCenter,
    localRectOf,
    rectCenter,
    resolveLaunchTarget,
    screenRectOf,
} from "./launch_animation";
import type { ScreenId, ScreenPort, ScreenTransform } from "./screen_port";
import type { ClientWindowFrame, WindowBox, WindowFrame } from "./window_frame";

// ── 启动动画时序常量 ──
export const LAUNCH_PRESS_IN = { duration: 130, map: timingFunction.easeIn };
export const LAUNCH_PRESS_OUT = { duration: 180, map: timingFunction.easeOut };
/** 面板飞入按真实屏幕的终点走直线；快进慢停，不跟虚拟屏自己的滑动曲线 */
export const LAUNCH_FLIGHT = { duration: 240, map: timingFunction.cubicBezier(0.16, 1, 0.3, 1) };
/** 首帧到达：盒 resize 和 mask 替换共用的时长 */
export const LAUNCH_REVEAL = { duration: 180, map: timingFunction.easeInOut };
/** 换层过渡的模糊量（px） */
export const LAUNCH_LAYER_BLUR = 8;
const LAUNCH_LAYER_BLUR_IN = { duration: 100, map: timingFunction.easeOut };
const LAUNCH_LAYER_BLUR_OUT = { duration: 180, map: timingFunction.easeInOut };
/** 启动槽在飞行/换层期间的层叠高度：压过所有屏 */
export const LAUNCH_FLIGHT_SLOT_Z = 5000;
const LAUNCH_CANCEL_FADE = { duration: 220, map: timingFunction.easeOut };
export const CLOSE_FADE = { duration: 220, map: timingFunction.easeOut };

export type LaunchPhase = "press" | "flying" | "embedded" | "replaced";

/** 启动的子进程（server.runApp 的句柄） */
export type LaunchChild = {
    pid?: number;
    kill(signal?: string): void;
    once(event: "error" | "exit", listener: () => void): void;
};

/** intro/启动 mask 面板句柄 */
export type LaunchPanelHandle = {
    panel: ElType<HTMLElement>;
    setIcon(src: string | undefined): void;
};

/** 启动槽交给屏布局的投影 */
export type LaunchSlotView = {
    slot: ElType<HTMLElement>;
    screenId: ScreenId;
    /** 跟屏写 transform（已嵌入或接管后） */
    followsView: boolean;
    /** 仍留在飞入层（未嵌入 / 换层模糊中） */
    flightLayer: boolean;
};

/** 桌面副作用面：frame 盒、舞台槽、进程、面板、落点缺省 */
export type LaunchHost = {
    /** 外框盒写入（几何轴 + 回流阻断检查在桌面侧） */
    writeFrameBox(
        frame: WindowFrame,
        left: number,
        top: number,
        width: number,
        height: number,
        phase?: FrameBoxPhase,
    ): void;
    currentFrameBox(frame: WindowFrame): WindowBox | undefined;
    /** 把在跑的盒动画重新瞄准（尺寸变化时） */
    retimeFrameBox(frame: WindowFrame, duration?: number): void;
    /** 收尾盒动画，交还真实尺寸 */
    releaseFrameBox(frame: WindowFrame): void;
    /** 取消外框整框过渡 */
    cancelFrameLayoutTransition(frame: WindowFrame): void;
    /** 内容显示尺寸（DOM 测量） */
    measureContent(frame: ClientWindowFrame): { width: number; height: number };
    /** 这个客户端窗口还活着（盒动画回调的存活检查） */
    hasClientFrame(handle: WinHandle): boolean;
    /** 舞台槽与启动层 */
    windowSlot(el: HTMLElement): ElType<HTMLElement>;
    removeWindowSlot(el: HTMLElement): void;
    launchLayer(): ElType<HTMLElement>;
    /** 槽 transform 写入（屏视觉） */
    applySlotTransform(slot: ElType<HTMLElement>, transform: ScreenTransform): void;
    /** 屏重排窗口槽（换层恢复） */
    renderWindowSlots(): void;
    /** 置顶窗口的视口矩形（换层可见性判断） */
    pinnedWindowRects(): Array<{ left: number; right: number; top: number; bottom: number }>;
    /** 聚焦窗口（收尾激活） */
    focusWindow(winid: WinHandle): void;
    /** intro/mask 面板 */
    createLaunchPanel(
        name: string,
        iconSrc: string | undefined,
        onKill: () => void,
        onClose: () => void,
    ): LaunchPanelHandle;
    /** 启动进程（含 Xwayland 准备） */
    startProcess(exec: string, env?: Record<string, string>): Promise<LaunchChild>;
    /** 强杀进程树（还没有窗口的阶段） */
    killProcessTree(pid: number): Promise<void>;
    /** 已有窗口的取消走窗口关闭 */
    closeWindow(winid: WinHandle): void;
    /** 落点缺省：工作区与居中锚点 */
    workArea(): LaunchRect;
    centeredPosition(width: number, height: number): { left: number; top: number };
    /** 屏过渡时长（接管追平用它，手势中也有界） */
    readonly screenTransitionMs: number;
};

export type PendingLaunch = {
    exec: string;
    appid?: string;
    child?: LaunchChild;
    /** 从启动第一帧就存在的 frame；窗口创建后只填 content/handle，元素不换 */
    frame: WindowFrame;
    /** 启动阶段由 launch 驱动的舞台槽；支配后由 view 写 */
    slot: ElType<HTMLElement>;
    /** 支配后由 view 的屏 transform 接管 */
    slotFollowsView: boolean;
    /** 还没有窗口时的取消按钮：结束进程树 */
    killBtn: ElType<HTMLElement>;
    /** intro 面板：图标在来源矩形下压回弹，播完移除，启动动画这时才出现 */
    intro?: ElType<HTMLElement>;
    introSetIcon?: (src: string | undefined) => void;
    startRect: LaunchRect;
    phase: LaunchPhase;
    screen?: ScreenId;
    /** 飞入默认固定在视口坐标；屏幕被其他操作接管后才改为跟随屏 */
    trackScreen: boolean;
    /** 接管瞬间的局部中心与进度，之后继续插值到目标中心 */
    trackFrom?: { p: number; centerX: number; centerY: number };
    flightTarget?: { x: number; y: number; scale: number };
    flightProgress: number;
    /** 当前盒尺寸（渲染轴）；起飞时是图标大小，之后由 resize 独立驱动 */
    flightSize: { width: number; height: number };
    /** 当前盒矩形；固定阶段是视口坐标，接管后是屏内坐标 */
    currentRect?: LaunchRect;
    winHandle?: WinHandle;
    /** 默认窗口尺寸（已乘输出缩放）；窗口出现后换成真实尺寸 */
    targetWidth: number;
    targetHeight: number;
    /** 从 WindowInfo 先算出的窗口外框尺寸（显示 px，含服务端装饰标题栏） */
    windowWidth?: number;
    windowHeight?: number;
    /** 启动定位（launchApp 逐次指定）；缺省图标起飞、居中落点 */
    position?: LaunchPositioning;
    replacing: boolean;
    revealed: boolean;
    claimed: boolean;
    closing: boolean;
    arrivedAt: number;
    /** 取消按钮是否已经开始淡入 */
    cancelShown: boolean;
    flightGear?: AnimationGear<{ p: number }>;
    sizeGear?: AnimationGear<{ width: number; height: number }>;
    /** 接管后的追平进度：从当前局部中心走到目标中心 */
    catchGear?: AnimationGear<{ p: number }>;
    catchProgress: number;
    /** 每帧推进：接管检测 + 支配判定（下一次 rAF 已排） */
    tickPending: boolean;
};

export class LaunchController {
    private readonly pending = new Set<PendingLaunch>();
    /** 换层过渡期间保持在飞入层的窗口 */
    private readonly layerHeld = new Set<WinHandle>();

    constructor(
        private readonly screens: ScreenPort,
        private readonly host: LaunchHost,
    ) {}

    /** 换层过渡中（飞入层）的窗口 */
    isLayerHeld(winid: WinHandle): boolean {
        return this.layerHeld.has(winid);
    }

    /** 屏布局要投影的启动槽 */
    slotViews(): LaunchSlotView[] {
        const views: LaunchSlotView[] = [];
        for (const state of this.pending) {
            if (!state.screen) continue;
            const followsView = state.slotFollowsView || state.phase === "embedded";
            const flightLayer = !(
                state.phase === "embedded" &&
                !state.frame.layerHold &&
                !this.layerHeld.has(state.frame.handle)
            );
            views.push({ slot: state.slot, screenId: state.screen, followsView, flightLayer });
        }
        return views;
    }

    /** 按 frame 反查启动状态（尺寸回调重新瞄准用） */
    stateForFrame(frame: WindowFrame): PendingLaunch | undefined {
        for (const state of this.pending) {
            if (state.frame === frame) return state;
        }
        return undefined;
    }

    /** 全部启动状态（快照/查询用） */
    states(): PendingLaunch[] {
        return [...this.pending];
    }

    /**
     * 启动入口的编排部分：创建启动状态，frame 先按来源矩形放进槽里但不可见。
     * intro 播完后由启动动画显示并接管。
     */
    begin(
        frame: WindowFrame,
        name: string,
        initialIcon: string | undefined,
        rect: LaunchRect,
        exec: string,
        appid: string | undefined,
        targetWidth: number,
        targetHeight: number,
        position?: LaunchPositioning,
    ): PendingLaunch {
        const intro = this.host.createLaunchPanel(
            name,
            initialIcon,
            () => {},
            () => {},
        );
        const slot = this.host.windowSlot(frame.el.el);
        slot.style({ zIndex: `${LAUNCH_FLIGHT_SLOT_Z}` });
        // 启动从视口坐标开始；内部窗口已经挂在虚拟屏上，先把屏的滑动 transform 摘掉
        this.host.applySlotTransform(slot, { x: 0, y: 0, scale: 1, opacity: 1, blur: 0 });
        slot.add(frame.el.el);
        frame.el.style({
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
        });
        const state: PendingLaunch = {
            exec,
            appid,
            frame,
            slot,
            slotFollowsView: false,
            killBtn: frame.killBtn ?? view(),
            intro: intro.panel,
            introSetIcon: intro.setIcon,
            startRect: rect,
            position,
            phase: "press",
            trackScreen: false,
            flightProgress: 0,
            catchProgress: 0,
            flightSize: { width: rect.width, height: rect.height },
            currentRect: rect,
            targetWidth,
            targetHeight,
            replacing: false,
            revealed: false,
            claimed: false,
            closing: false,
            arrivedAt: now(),
            cancelShown: false,
            tickPending: false,
        };
        this.pending.add(state);
        this.host.launchLayer().add(intro.panel);
        this.setPanelRect(intro.panel, rect);
        this.playLaunchIntro(state);
        return state;
    }

    /** 启动进程；启动失败/提前退出：没有窗口就保留占位面板，并立即露出取消按钮 */
    async spawn(state: PendingLaunch, exec: string, env?: Record<string, string>): Promise<void> {
        try {
            const child = await this.host.startProcess(exec, env);
            state.child = child;
            child.once("error", () => this.showLaunchCancel(state));
            child.once("exit", () => this.showLaunchCancel(state));
        } catch (error) {
            console.warn(`[launch] 启动 ${exec} 失败:`, error);
            this.showLaunchCancel(state);
        }
    }

    /** 强制退出所有启动项（测试/会话清理） */
    forceQuitAll(): void {
        for (const state of [...this.pending]) this.forceQuitLaunch(state);
    }

    /** 图标异步到达 */
    setIcon(state: PendingLaunch, src: string | undefined): void {
        if (!src || !this.pending.has(state)) return;
        state.frame.maskSetIcon?.(src);
        state.introSetIcon?.(src);
    }

    /** 窗口创建时匹配到这次启动 */
    claim(info: WindowInfo): PendingLaunch | undefined {
        const appid = info.appid.toLowerCase().replace(/\.desktop$/, "");
        const pending = [...this.pending].filter(
            (state) => !state.claimed && !state.frame.internal && state.phase !== "replaced",
        );
        // 更早的启动项当作占位（例如只出托盘的应用）：没有明确 appid/exec 匹配时让新启动优先，
        // 避免旧占位把新窗口抢到自己的虚拟屏上；旧占位自己后来弹出的窗口仍可用明确匹配认领
        const newest = pending.reduce<PendingLaunch | undefined>(
            (latest, state) => (!latest || state.arrivedAt >= latest.arrivedAt ? state : latest),
            undefined,
        );
        const scored: { state: PendingLaunch; score: number; placeholder: boolean }[] = [];
        for (const state of pending) {
            const age = now() - state.arrivedAt;
            let score = appid ? 5 : 10;
            const target = state.appid?.toLowerCase().replace(/\.desktop$/, "");
            if (target && appid) {
                if (appid === target) score = 100;
                else if (appid.endsWith(target) || target.endsWith(appid)) score = 80;
                // 两边都有 appid 却完全对不上：不要用“只剩一个待启动”兜底认领
                else score = -10;
            }
            const execName = state.exec.trim().split(/\s+/)[0]?.split("/").pop()?.toLowerCase();
            if (appid && execName) {
                if (appid === execName) score = Math.max(score, 70);
                else if (appid.includes(execName) || execName.includes(appid)) score = Math.max(score, 60);
            }
            // 两分钟后只有明确 appid/exec 匹配还能认领；托盘面板之后弹出的本应用窗口仍会替换它
            if (age > 120000 && score < 40) continue;
            scored.push({ state, score, placeholder: state !== newest });
        }
        if (scored.length === 0) return undefined;
        // 明确匹配优先；同分时新启动优先于旧占位，再按到达时间取最新的一次启动
        scored.sort(
            (a, b) =>
                b.score - a.score ||
                Number(a.placeholder) - Number(b.placeholder) ||
                b.state.arrivedAt - a.state.arrivedAt,
        );
        const best = scored[0];
        const fresh = scored.filter((item) => !item.placeholder).length;
        // 只剩一个候选时允许按时间兜底：新启动只数新启动项；旧占位仍是唯一的启动项才兜底
        const fallback = best.placeholder ? scored.length === 1 : fresh === 1;
        // 有明确匹配才在多任务并发时认领；只剩一个待启动项时允许按时间兜底
        if (best.score >= 40 || (fallback && best.score > 0)) {
            best.state.claimed = true;
            return best.state;
        }
        return undefined;
    }

    /** 首帧尺寸回调：更新真实外框并启动 mask 替换；尺寸归 resize，独立重新瞄准 */
    notifySized(frame: ClientWindowFrame): void {
        const state = this.stateForFrame(frame);
        if (!state) return;
        if (frame.surfaceWidth <= 1 || frame.surfaceHeight <= 1) return;
        const firstFrame = !frame.painted;
        // 首帧到了就撤掉启动过渡白底；即使窗口还没有从外壳接管槽也要清，
        // 否则 attach 之后不会再有尺寸回调，白底会一直留着
        frame.painted = true;
        frame.el.el.style.background = "";
        frame.el.el.style.borderRadius = "";
        const outer = this.frameOuterSize(frame, state);
        state.windowWidth = outer.width;
        state.windowHeight = outer.height;
        // 首帧：mask 替换和盒 resize 同时开始、用同一段时长、同时结束
        if (firstFrame && !state.replacing) {
            this.revealLaunch(state);
            return;
        }
        // 后续尺寸变化：位置完全不受影响，盒围绕目标中心重新瞄准
        if (frame.boxGear) this.host.retimeFrameBox(frame);
        else this.retimeLaunchSize(state);
    }

    /** 窗口关闭：撤掉还没收尾的启动状态 */
    notifyClosed(winid: WinHandle): void {
        for (const state of this.pending) {
            if (state.winHandle !== winid) continue;
            state.intro?.remove();
            state.intro = undefined;
            this.host.cancelFrameLayoutTransition(state.frame);
            const target = state.frame.el;
            this.host.removeWindowSlot(target.el);
            target.remove();
            this.pending.delete(state);
            return;
        }
    }

    /** 内部窗口在启动途中被关闭：只撤启动状态，DOM/屏由内部窗口自己的关闭流程回收 */
    dropInternal(winid: WinHandle): void {
        for (const state of [...this.pending]) {
            if (state.frame.handle !== winid || !state.frame.internal) continue;
            state.intro?.remove();
            state.intro = undefined;
            state.tickPending = false;
            this.layerHeld.delete(winid);
            state.frame.el.style({ filter: "none" });
            this.pending.delete(state);
        }
    }

    /** 取消启动：窗口还没出现就结束进程树，已经出现就发 close，不杀进程 */
    cancel(state: PendingLaunch): void {
        const frame = state.frame;
        // 已经有客户端窗口就发 close，不杀进程；还没有才 kill
        if (!frame.pending) {
            this.host.closeWindow(frame.handle);
            return;
        }
        this.forceQuitLaunch(state);
    }

    /** 首帧到达：盒 resize 和 mask 替换用同一段时长，同时开始、同时结束 */
    revealLaunch(state: PendingLaunch): void {
        const duration = LAUNCH_REVEAL.duration;
        this.resizeLaunchBox(state, duration);
        this.beginLaunchReplacement(state, duration);
    }

    /**
     * 把在跑的飞入尺寸齿轮交给 frame 的盒动画继续写盒（窗口晚到/接管后）。
     * 没有在跑的齿轮返回 false，由调用方收尾盒。
     */
    adoptBoxGear(state: PendingLaunch, frame: WindowFrame): boolean {
        const gear = state.sizeGear;
        if (!gear?.getRunningAnimation().isRunning) return false;
        frame.boxGear = gear;
        gear.setUpdateCallback((value) => {
            if (frame.boxGear !== gear || (!frame.internal && !this.host.hasClientFrame(frame.handle))) return;
            // 中心每帧按当前可用区重取：视口 resize 后动画仍落在居中位置
            const center = this.launchCenterLocal(state);
            this.host.writeFrameBox(
                frame,
                center.x - value.width / 2,
                center.y - value.height / 2,
                value.width,
                value.height,
                "transition",
            );
        });
        this.host.retimeFrameBox(frame);
        return true;
    }

    /** 目标尺寸变化只重新瞄准盒尺寸；用剩余时间，不拉长结束时刻 */
    retimeSizeForFrame(frame: WindowFrame): void {
        const state = this.stateForFrame(frame);
        if (state) this.retimeLaunchSize(state);
    }

    // ── 内部：状态机 ──

    private setPanelRect(panel: ElType<HTMLElement>, rect: LaunchRect): void {
        panel.style({
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${rect.width}px`,
            height: `${rect.height}px`,
        });
    }

    private setLaunchVisual(state: PendingLaunch, rect: LaunchRect, phase: FrameBoxPhase = "settled"): void {
        state.currentRect = rect;
        this.host.writeFrameBox(state.frame, rect.left, rect.top, rect.width, rect.height, phase);
    }

    private frameOuterSize(frame: ClientWindowFrame, state?: PendingLaunch) {
        const content = this.host.measureContent(frame);
        const fallbackWidth = state?.windowWidth || frame.surfaceWidth || 1;
        const fallbackHeight = state?.windowHeight || frame.surfaceHeight + frame.semantic.bar || 1;
        return {
            width: Math.max(1, content.width || fallbackWidth),
            height: Math.max(1, content.height > 0 ? content.height + frame.semantic.bar : fallbackHeight),
        };
    }

    /** 面板在虚拟屏里的目标矩形：真实窗口出现后贴住窗口，否则居中 800×600（乘输出缩放） */
    private launchTargetLocalRect(state: PendingLaunch): LaunchRect {
        const frame = state.frame;
        if (!frame.pending) {
            // 盒动画期间不能读 offsetWidth（那是动画中的值）；用真实目标外框
            const target = frame.boxTarget ?? {
                width: frame.surfaceWidth,
                height: frame.surfaceHeight + frame.semantic.bar,
            };
            const width = Math.max(1, target.width);
            const height = Math.max(1, target.height);
            const position = this.host.centeredPosition(width, height);
            return resolveLaunchTarget(state.position, { width, height }, position);
        }
        const area = this.host.workArea();
        const width = Math.max(1, state.windowWidth ?? state.targetWidth);
        const height = Math.max(1, state.windowHeight ?? state.targetHeight);
        return resolveLaunchTarget(
            state.position,
            { width, height },
            {
                left: Math.round(area.left + (area.width - width) / 2),
                top: Math.round(area.top + (area.height - height) / 2),
            },
        );
    }

    /** 启动盒的中心（屏内坐标）：窗口最终位置的中心 */
    private launchCenterLocal(state: PendingLaunch): { x: number; y: number } {
        return rectCenter(this.launchTargetLocalRect(state));
    }

    /** intro：图标在来源矩形下压回弹。播完移除 intro，启动动画这时才出现 */
    private playLaunchIntro(state: PendingLaunch): void {
        const intro = state.intro;
        if (!intro) {
            this.startLaunchAnimation(state);
            return;
        }
        const press = createAnimationGear({ p: 0 }, { transition: LAUNCH_PRESS_IN });
        press.setUpdateCallback(({ p }) => {
            intro.style({ transform: `scale(${1 - 0.14 * p})` });
        });
        press.moveTo({ p: 1 }, LAUNCH_PRESS_IN, () => {
            if (!this.pending.has(state) || state.closing) return;
            const back = createAnimationGear({ p: 0 }, { transition: LAUNCH_PRESS_OUT });
            back.setUpdateCallback(({ p }) => {
                intro.style({ transform: `scale(${0.86 + 0.14 * p})` });
            });
            back.moveTo({ p: 1 }, LAUNCH_PRESS_OUT, () => {
                if (!this.pending.has(state) || state.closing) return;
                intro.remove();
                state.intro = undefined;
                state.introSetIcon = undefined;
                this.startLaunchAnimation(state);
            });
        });
    }

    /** 创屏滑动以外的操作（手势、总览、切屏按钮等）接管了虚拟屏时，面板才改为跟屏 */
    private launchScreenTakenOver(state: PendingLaunch): boolean {
        if (this.screens.viewTakeoverActive()) return true;
        const target = state.screen ? this.screens.committedTransform(state.screen) : undefined;
        return isFlightTakenOver(target, state.flightTarget);
    }

    /**
     * 启动动画：intro 结束后 frame 在来源矩形立即出现，随后飞向目标并放大。
     * 按下与回弹由 playLaunchIntro 负责。
     */
    private startLaunchAnimation(state: PendingLaunch): void {
        if (!this.pending.has(state)) return;
        state.phase = "flying";
        state.frame.el.style({ opacity: "1", transform: "none", transformOrigin: "" });
        // 首帧提前到达时 mask 可能已经在淡出，不要把它拉回不透明
        if (!state.replacing) state.frame.mask?.style({ opacity: "1" });
        // intro 播放期间先不切屏。窗口已经创建就用它自己的屏，否则补一个占位应用屏。
        let screen = state.screen;
        if (!screen) {
            screen = this.screens.addPendingAppScreen();
            state.screen = screen;
        } else if (!this.screens.isCurrentScreen(screen)) {
            this.screens.setCurrentScreen(screen, true);
        }

        state.trackScreen = false;
        state.trackFrom = undefined;
        state.flightProgress = 0;
        state.catchProgress = 0;
        state.catchGear = undefined;
        // 目标是屏停稳后的位置，不能读创屏滑动中的 target；落点缺时退到布局落点缓存
        const committed = this.screens.committedTransform(screen) ?? this.screens.layoutTarget(screen);
        state.flightTarget = committed ? { x: committed.x, y: committed.y, scale: committed.scale } : undefined;

        // 飞行默认固定在视口坐标：盒从图标本身的矩形开始，槽保持恒等，屏在后面滑。
        // 盒不必保持目标比例：内容会非等比拉伸填满，mask 里的图标由 DOM 居中。
        const targetLocal = this.launchTargetLocalRect(state);
        state.flightSize = {
            width: Math.max(1, state.startRect.width),
            height: Math.max(1, state.startRect.height),
        };
        this.setLaunchVisual(state, {
            left: state.startRect.left + (state.startRect.width - state.flightSize.width) / 2,
            top: state.startRect.top + (state.startRect.height - state.flightSize.height) / 2,
            width: state.flightSize.width,
            height: state.flightSize.height,
        });
        state.slotFollowsView = false;
        this.host.applySlotTransform(state.slot, { x: 0, y: 0, scale: 1, opacity: 1, blur: 0 });
        state.slot.style({ zIndex: `${LAUNCH_FLIGHT_SLOT_Z}` });

        const gear = createAnimationGear({ p: 0 }, { transition: LAUNCH_FLIGHT });
        state.flightGear = gear;
        gear.setUpdateCallback(({ p }) => {
            state.flightProgress = p;
        });
        const sizeGear = createAnimationGear(
            { width: state.flightSize.width, height: state.flightSize.height },
            { transition: LAUNCH_FLIGHT },
        );
        state.sizeGear = sizeGear;
        sizeGear.setUpdateCallback((value) => {
            if (!this.pending.has(state)) return;
            state.flightSize = value;
        });
        sizeGear.moveTo(
            { width: targetLocal.width, height: targetLocal.height },
            { ...LAUNCH_FLIGHT, onComplete: () => this.finishLaunchIfReady(state) },
        );
        gear.moveTo({ p: 1 }, LAUNCH_FLIGHT);
        this.startLaunchTick(state);
    }

    /** 中心来自飞入（固定或接管后追平），尺寸来自独立的 resize；这里只组合出盒矩形 */
    private renderLaunchGeometry(state: PendingLaunch): void {
        const screen = state.screen;
        if (!screen || !this.pending.has(state)) return;
        const size = state.flightSize;
        let center: { x: number; y: number };
        if (state.trackScreen && state.trackFrom) {
            const target = this.launchCenterLocal(state);
            const t = Math.min(1, Math.max(0, state.catchProgress));
            center = lerpCenter({ x: state.trackFrom.centerX, y: state.trackFrom.centerY }, target, t);
        } else {
            const targetLocal = this.launchTargetLocalRect(state);
            const targetViewport = screenRectOf(
                state.flightTarget ?? this.screens.layoutTarget(screen) ?? { x: 0, y: 0, scale: 1 },
                targetLocal,
            );
            center = lerpCenter(rectCenter(state.startRect), rectCenter(targetViewport), state.flightProgress);
        }
        this.setLaunchVisual(state, boxAroundCenter(center, size), "transition");
    }

    /** 屏幕被手势/总览/切屏接管：把位置从「视口固定」切到「跟随屏幕」，之后屏幕自己带着盒子走 */
    private trackScreenChange(state: PendingLaunch): void {
        const screen = state.screen;
        const rect = state.currentRect;
        if (!screen || !rect || state.trackScreen) return;
        const visual = this.screens.visualTransform(screen);
        if (!visual) return;
        // 视口矩形 -> 屏内矩形：切换这一瞬间视觉位置不变
        const local = localRectOf(visual, rect);
        state.trackScreen = true;
        state.flightSize = { width: local.width, height: local.height };
        state.currentRect = local;
        state.trackFrom = {
            p: 0,
            centerX: local.left + local.width / 2,
            centerY: local.top + local.height / 2,
        };
        state.catchProgress = 0;
        this.host.applySlotTransform(state.slot, visual);

        // 飞行还没结束就沿用它的剩余时间，已经结束就用理论追平时长；手势中也有界
        const catchUp = { duration: this.host.screenTransitionMs, map: timingFunction.easeOut };
        const running = state.flightGear?.getRunningAnimation();
        const duration = running?.isRunning ? Math.max(1, running.remainingTime) : catchUp.duration;
        const catchGear = createAnimationGear({ p: 0 }, { transition: { duration, map: catchUp.map } });
        state.catchGear = catchGear;
        catchGear.setUpdateCallback(({ p }) => {
            state.catchProgress = p;
        });
        catchGear.moveTo({ p: 1 }, { duration, map: catchUp.map });

        // 尺寸也换到屏内单位；旧的尺寸齿轮停写，新的从当前值瞄准最终盒
        state.sizeGear?.setUpdateCallback(() => {});
        const target = this.launchTargetLocalRect(state);
        const sizeGear = createAnimationGear(
            { width: local.width, height: local.height },
            { transition: { duration, map: LAUNCH_FLIGHT.map } },
        );
        state.sizeGear = sizeGear;
        sizeGear.setUpdateCallback((value) => {
            if (!this.pending.has(state)) return;
            state.flightSize = value;
        });
        sizeGear.moveTo(
            { width: target.width, height: target.height },
            { duration, map: LAUNCH_FLIGHT.map, onComplete: () => this.finishLaunchIfReady(state) },
        );
    }

    /** 支配条件：飞行结束；固定坐标阶段还要等屏停稳（停稳后固定位置和屏幕位置重合） */
    private launchCanDominate(state: PendingLaunch): boolean {
        const gear = state.trackScreen ? state.catchGear : state.flightGear;
        return canDominate({
            phase: state.phase,
            trackScreen: state.trackScreen,
            gearRunning: gear?.getRunningAnimation().isRunning === true,
            // 没有屏就没有「停稳」约束（占位 frame 等窗口时直接支配）
            screenSettled: state.screen ? this.screens.isScreenSettled(state.screen) : true,
        });
    }

    /** 每帧推进：检测接管、写盒、判定支配 */
    private startLaunchTick(state: PendingLaunch): void {
        if (state.tickPending) return;
        state.tickPending = true;
        const step = () => {
            state.tickPending = false;
            if (!this.pending.has(state) || state.closing) return;
            if (state.phase !== "flying") return;
            const screen = state.screen;
            if (!screen) return;
            if (!state.trackScreen && this.launchScreenTakenOver(state)) this.trackScreenChange(state);
            this.renderLaunchGeometry(state);
            if (this.launchCanDominate(state)) {
                this.dominateLaunch(state);
                return;
            }
            this.startLaunchTick(state);
        };
        nextFrame(step);
    }

    /** 启动槽和置顶窗口在屏幕上是否有重叠：换层会看得见 */
    private launchOverlapsPinnedWindow(state: PendingLaunch): boolean {
        const box = state.frame.el.el.getBoundingClientRect();
        if (box.width < 1 || box.height < 1) return false;
        for (const rect of this.host.pinnedWindowRects()) {
            if (box.left < rect.right && box.right > rect.left && box.top < rect.bottom && box.bottom > rect.top) {
                return true;
            }
        }
        return false;
    }

    /**
     * 接管换层过渡：先模糊到顶，在模糊中把槽落到屏内层叠，再恢复清晰。
     * 和置顶窗口重叠时，直接换层会被看见。
     */
    private blurLaunchLayer(state: PendingLaunch): void {
        const frame = state.frame;
        frame.layerHold = true;
        this.layerHeld.add(frame.handle);
        const el = frame.el;
        const applyBlur = (blur: number) => el.style({ filter: blur > 0.01 ? `blur(${blur}px)` : "none" });
        const rise = createAnimationGear({ blur: 0 }, { transition: LAUNCH_LAYER_BLUR_IN });
        rise.setUpdateCallback(({ blur }) => applyBlur(blur));
        rise.moveTo({ blur: LAUNCH_LAYER_BLUR }, LAUNCH_LAYER_BLUR_IN, () => {
            frame.layerHold = false;
            this.layerHeld.delete(frame.handle);
            this.host.renderWindowSlots();
            const fall = createAnimationGear({ blur: LAUNCH_LAYER_BLUR }, { transition: LAUNCH_LAYER_BLUR_OUT });
            fall.setUpdateCallback(({ blur }) => applyBlur(blur));
            fall.moveTo({ blur: 0 }, LAUNCH_LAYER_BLUR_OUT);
        });
    }

    /** 支配：槽交给屏幕，盒保持当前值；resize 若没结束就继续挂在 frame 上跑 */
    private dominateLaunch(state: PendingLaunch): void {
        const frame = state.frame;
        // 启动过程中窗口可能已经被移到别的屏（全屏/手势）；以它当前的屏为准
        const screen = (frame ? this.screens.screenIdOf(frame.handle) : undefined) ?? state.screen;
        if (!screen || !this.pending.has(state)) return;
        state.screen = screen;
        state.phase = "embedded";
        state.flightGear = undefined;
        state.catchGear = undefined;
        state.flightProgress = 1;
        state.catchProgress = 1;
        state.tickPending = false;
        if (!state.trackScreen) {
            // 停稳的当前屏 transform 是恒等，视口坐标就是屏内坐标；写一次保证之后不跳
            state.trackScreen = true;
            const visual = this.screens.visualTransform(screen);
            const rect = state.currentRect;
            if (visual && rect) {
                const local = localRectOf(visual, rect);
                state.flightSize = { width: local.width, height: local.height };
                this.setLaunchVisual(state, local);
            }
        }
        state.slot.data({ "window-screen": screen });
        const visual = this.screens.visualTransform(screen);
        if (visual) this.host.applySlotTransform(state.slot, visual);
        if (frame.pending) {
            // 还没有客户端窗口：mask 留在槽里，后续由 view 的屏 transform 接管
            state.slotFollowsView = true;
            this.showLaunchCancel(state);
        } else if (state.revealed) {
            // mask 已经替换完：正常把窗口交给屏幕
            state.slotFollowsView = false;
            frame.launching = false;
            // resize 独立：支配后继续由它写盒，和 view 的槽互不冲突
            if (!this.adoptBoxGear(state, frame)) this.host.releaseFrameBox(frame);
        } else {
            // 首帧还没出来：mask 继续盖着，盒也留给首帧的 resize；
            // 槽由 pending 循环带着跟随屏，等替换完成后再交给窗口。
            // 首帧的 resize 可能已经起跑但飞入已结束，这里把它交给 frame 继续写盒。
            state.slotFollowsView = true;
            this.adoptBoxGear(state, frame);
        }
        // 内部窗口内容一开始就完整：接管后立刻开始 mask 替换，不等客户端首帧
        if (frame.internal && !state.revealed && !state.replacing) this.revealLaunch(state);
        // 接管后立刻落回屏的层叠，不等下一次布局：置顶窗口始终在所有窗口之上。
        // 和置顶窗口有重叠时直接换层会被看见，先用模糊盖住
        if (this.launchOverlapsPinnedWindow(state)) this.blurLaunchLayer(state);
        this.host.renderWindowSlots();
        this.finishLaunchIfReady(state);
    }

    /** 空槽（还没有窗口）落地后露出取消按钮，不必等超时 */
    private showLaunchCancel(state: PendingLaunch): void {
        if (!this.pending.has(state) || state.replacing || state.closing) return;
        if (state.phase !== "embedded") return;
        this.revealLaunchCancel(state);
    }

    private revealLaunchCancel(state: PendingLaunch): void {
        if (!this.pending.has(state) || state.cancelShown || state.replacing || state.closing) return;
        state.cancelShown = true;
        state.killBtn.style({
            display: "flex",
            opacity: "0",
            filter: "blur(4px)",
            pointerEvents: "none",
        });
        const gear = createAnimationGear({ p: 0 }, { transition: LAUNCH_CANCEL_FADE });
        gear.setUpdateCallback(({ p }) => {
            if (!this.pending.has(state) || state.replacing || state.closing) return;
            state.killBtn.style({ opacity: `${p}`, filter: p >= 1 ? "none" : `blur(${(1 - p) * 4}px)` });
        });
        gear.moveTo({ p: 1 }, LAUNCH_CANCEL_FADE, () => {
            if (!this.pending.has(state) || state.replacing || state.closing) return;
            state.killBtn.style({ pointerEvents: "auto", filter: "none" });
        });
    }

    /** 外壳/真实窗口的封面淡出，窗口本身已经在槽里；时长与首帧 resize 相同 */
    private beginLaunchReplacement(state: PendingLaunch, duration: number): void {
        const frame = state.frame;
        if (!frame || frame.pending || !this.pending.has(state) || state.replacing || state.closing) return;
        state.replacing = true;
        state.killBtn.style({ display: "none", pointerEvents: "none" });
        frame.el.style({ pointerEvents: "none" });

        const mask = frame.mask;
        const transition = { duration, map: LAUNCH_REVEAL.map };
        const gear = createAnimationGear({ fade: 0 }, { transition });
        gear.setUpdateCallback(({ fade }) => {
            if (!this.pending.has(state) || !mask) return;
            mask.style({ opacity: `${1 - fade}` });
        });
        gear.moveTo({ fade: 1 }, transition, () => {
            if (!this.pending.has(state)) return;
            mask?.remove();
            frame.mask = undefined;
            // 内容已经露出来，关闭交给窗口自己的标题栏或应用 UI
            frame.closeBtn?.style({ display: "none", pointerEvents: "none" });
            state.revealed = true;
            this.finishLaunchIfReady(state);
        });
    }

    /** 支配并且封面淡完后收尾：撤掉启动状态，焦点交给窗口 */
    private finishLaunchIfReady(state: PendingLaunch): void {
        if (!this.pending.has(state)) return;
        if (state.phase !== "embedded" || !state.revealed) return;
        const frame = state.frame;
        // 还没有客户端窗口：占位 frame 留在槽里等窗口或取消
        if (frame.pending) return;
        // 启动过程中窗口可能已经被移到别的屏（全屏/最大化）；以它当前的屏为准
        const screen = this.screens.screenIdOf(frame.handle) ?? state.screen;
        if (screen) {
            state.slot.data({ "window-screen": screen });
            const visual = this.screens.visualTransform(screen);
            if (visual) this.host.applySlotTransform(state.slot, visual);
        }
        frame.launching = false;
        // 没有在跑的 resize 就把预览还回真实尺寸；在跑的话由它自己结束
        if (!frame.boxGear?.getRunningAnimation().isRunning) this.host.releaseFrameBox(frame);
        // pointer-events 交给样式表按层/预览状态控制；这里清掉启动期间的内联 none
        frame.el.el.style.removeProperty("pointer-events");
        frame.el.style({ opacity: "1", transform: "none", transformOrigin: "" });
        frame.closeBtn?.style({ display: "none", pointerEvents: "none" });
        // 内部窗口在收尾后补缩放热区等；只执行一次
        const finishHook = frame.onLaunchFinish;
        frame.onLaunchFinish = undefined;
        finishHook?.();
        // 窗口这时才真正接管屏幕；到这里再激活，客户端已经完成初始化，不会丢掉焦点事件
        this.host.focusWindow(frame.handle);
        state.tickPending = false;
        this.pending.delete(state);
        this.host.renderWindowSlots();
    }

    private retimeLaunchSize(state: PendingLaunch, duration?: number): void {
        const gear = state.sizeGear;
        if (!gear) return;
        const target = this.launchTargetLocalRect(state);
        const running = gear.getRunningAnimation();
        const time = duration ?? (running.isRunning ? Math.max(1, running.remainingTime) : LAUNCH_FLIGHT.duration);
        gear.moveTo(
            { width: target.width, height: target.height },
            { duration: time, map: LAUNCH_FLIGHT.map, onComplete: () => this.finishLaunchIfReady(state) },
        );
    }

    /**
     * 首帧到达时把盒 resize 到真实目标，时长和 mask 替换一致。
     * 飞行中仍由飞入的尺寸齿轮写盒；支配后尺寸齿轮已经停写，改用 frame 自己的盒齿轮。
     */
    private resizeLaunchBox(state: PendingLaunch, duration: number): void {
        const frame = state.frame;
        // intro 还没播完：飞入的尺寸齿轮马上会从图标直接长到真实目标
        if (state.phase === "press") return;
        const target = this.launchTargetLocalRect(state);
        if (state.phase === "flying" && !frame.boxGear) {
            this.retimeLaunchSize(state, duration);
            return;
        }
        if (frame.boxGear) {
            this.host.retimeFrameBox(frame, duration);
            return;
        }
        const current = this.host.currentFrameBox(frame) ?? {
            left: 0,
            top: 0,
            width: Math.max(1, frame.surfaceWidth),
            height: Math.max(1, frame.surfaceHeight + frame.semantic.bar),
        };
        // 立即按当前盒重算一次拉伸，替换期间内容不会以自然尺寸溢出
        this.host.writeFrameBox(frame, current.left, current.top, current.width, current.height);
        const transition = { duration, map: LAUNCH_FLIGHT.map };
        const gear = createAnimationGear({ width: current.width, height: current.height }, { transition });
        frame.boxGear = gear;
        gear.setUpdateCallback((value) => {
            if (frame.boxGear !== gear || (!frame.internal && !this.host.hasClientFrame(frame.handle))) return;
            // 中心每帧按当前可用区重取：视口 resize 后动画仍落在居中位置
            const center = this.launchCenterLocal(state);
            this.host.writeFrameBox(
                frame,
                center.x - value.width / 2,
                center.y - value.height / 2,
                value.width,
                value.height,
                "transition",
            );
        });
        gear.moveTo(
            { width: target.width, height: target.height },
            {
                ...transition,
                onComplete: () => {
                    if (frame.boxGear !== gear) return;
                    if (frame.launching) return;
                    this.host.releaseFrameBox(frame);
                },
            },
        );
    }

    /** 强制退出启动出来的进程树（只用于还没有窗口的阶段） */
    private forceQuitLaunch(state: PendingLaunch): void {
        if (!this.pending.has(state) || state.closing) return;
        state.closing = true;
        state.intro?.remove();
        state.intro = undefined;
        state.killBtn.style({ display: "none" });
        state.frame.el.style({ pointerEvents: "none" });

        const pid = state.child?.pid;
        if (pid !== undefined) {
            void this.host.killProcessTree(pid).finally(() => {
                try {
                    state.child?.kill("SIGKILL");
                } catch {
                    /* 已经退出 */
                }
            });
        }

        const target = state.frame.el;
        const gear = createAnimationGear({ opacity: 1 }, { transition: CLOSE_FADE });
        gear.setUpdateCallback(({ opacity }) => target.style({ opacity: `${opacity}` }));
        gear.moveTo({ opacity: 0 }, CLOSE_FADE, () => {
            if (!this.pending.has(state)) return;
            this.host.removeWindowSlot(target.el);
            target.remove();
            this.pending.delete(state);
            if (state.screen) this.screens.discardPendingScreen(state.screen);
        });
    }
}
