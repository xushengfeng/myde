/**
 * 启动链确定性测试挂具：fake frame、DOM 版 LaunchHost（记录一切副作用）、可控行 ScreenPort。
 * 配合 `src/clock.ts` 的虚拟司机和 `mock_window.ts` 的假窗口，脱离桌面驱动
 * `LaunchController` 的 press→flying→embedded→收尾全链。
 */
import { view } from "dkh-ui";
import type { WinHandle } from "../../../src/desktop-api";
import { createFrameGeometry, type FrameHost, initFrame } from "../src/frame";
import type { LaunchChild, LaunchHost, LaunchPanelHandle } from "../src/launch_controller";
import type { ScreenId, ScreenPort, ScreenTransform } from "../src/screen_port";
import type { ClientWindowFrame, WindowBox } from "../src/window_frame";
import { WindowSemantic } from "../src/window_management";

/** fake frame：真实语义包装器 + 真实几何轴/拉伸/淡化（createFrameGeometry），DOM 是 happy-dom 元素 */
export function makeFakeFrame(handle: WinHandle = "fake-win-0"): ClientWindowFrame {
    const el = view();
    const body = document.createElement("div");
    const semantic = new WindowSemantic(() => 38);
    const frame: ClientWindowFrame = {
        handle,
        el,
        body,
        semantic,
        boxSource: undefined as unknown as ClientWindowFrame["boxSource"],
        stretch: undefined as unknown as ClientWindowFrame["stretch"],
        fade: undefined as unknown as ClientWindowFrame["fade"],
        surfaceWidth: 1,
        surfaceHeight: 1,
        header: view(),
        icon: view(),
        title: view(),
        content: { el: view(), decor: view(), body },
        controls: [],
        maximizeIcon: view(),
        restoreIcon: view(),
        appid: "",
        renderId: "fake-render-0",
        box: { centered: false, pausedCentering: false },
        pending: true,
    };
    Object.assign(
        frame,
        createFrameGeometry(() => frame),
    );
    // 启动 mask：白底 + kill/close 按钮（和真实 pending frame 同构，替换时淡出）
    const mask = view();
    const killBtn = view();
    const closeBtn = view();
    frame.mask = mask;
    frame.maskSetIcon = () => {};
    frame.killBtn = killBtn;
    frame.closeBtn = closeBtn;
    el.add(mask);
    return frame;
}

/** 替换/几何测试的 fake FrameHost：内容快照可注入，其余副作用只记录 */
export function initFakeFrameHost(): {
    previewCanvas: { value: OffscreenCanvas | undefined };
    blocked: Set<WinHandle>;
} {
    const previewCanvas = { value: undefined as OffscreenCanvas | undefined };
    const blocked = new Set<WinHandle>();
    const host: FrameHost = {
        isBackflowBlocked: (handle) => blocked.has(handle),
        isResizing: () => false,
        previewContent: () => previewCanvas.value,
        windowRadius: () => 18,
    };
    initFrame(host);
    return { previewCanvas, blocked };
}

export type LaunchHostRecords = {
    boxes: Array<WindowBox & { phase?: string; frame: unknown }>;
    focused: WinHandle[];
    closed: WinHandle[];
    killedPids: number[];
    panels: Array<{ name: string; panel: ReturnType<typeof view> }>;
    slotTransforms: number[];
    layoutRenders: number;
    child: LaunchChild & { triggerError(): void; triggerExit(): void };
};

/** DOM 版 LaunchHost：副作用全部记录，槽/层是真实元素 */
export function createDomLaunchHost(workArea: LaunchRectLike = { left: 0, top: 0, width: 1280, height: 800 }) {
    const listeners: Record<string, Array<() => void>> = { error: [], exit: [] };

    function makeFakeChild(): LaunchChild & { triggerError(): void; triggerExit(): void } {
        const child = {
            pid: 4242,
            kill: () => {},
            once: (event: "error" | "exit", listener: () => void) => {
                listeners[event].push(listener);
            },
            triggerError: () => listeners.error.forEach((fn) => fn()),
            triggerExit: () => listeners.exit.forEach((fn) => fn()),
        };
        return child;
    }

    const records: LaunchHostRecords = {
        boxes: [],
        focused: [],
        closed: [],
        killedPids: [],
        panels: [],
        slotTransforms: [],
        layoutRenders: 0,
        child: makeFakeChild(),
    };
    const boxesByFrame = new Map<unknown, WindowBox>();

    const host: LaunchHost = {
        writeFrameBox: (frame, left, top, width, height, phase) => {
            const box = { left, top, width, height };
            boxesByFrame.set(frame, box);
            records.boxes.push({ ...box, phase, frame });
            frame.el.style({
                left: `${left}px`,
                top: `${top}px`,
                width: `${width}px`,
                height: `${height}px`,
            });
        },
        currentFrameBox: (frame) => boxesByFrame.get(frame),
        retimeFrameBox: () => {},
        releaseFrameBox: () => {},
        cancelFrameLayoutTransition: () => {},
        measureContent: () => ({ width: 640, height: 480 }),
        hasClientFrame: () => true,
        windowSlot: (el) => {
            const slot = view().style({ position: "absolute" });
            slot.el.appendChild(el);
            document.body.appendChild(slot.el);
            return slot;
        },
        removeWindowSlot: (el) => el.remove(),
        launchLayer: () => {
            const layer = view();
            document.body.appendChild(layer.el);
            return layer;
        },
        applySlotTransform: (_slot, transform: ScreenTransform) => {
            records.slotTransforms.push(transform.x);
        },
        renderWindowSlots: () => {
            records.layoutRenders++;
        },
        pinnedWindowRects: () => [],
        focusWindow: (winid) => records.focused.push(winid),
        createLaunchPanel: (name): LaunchPanelHandle => {
            const panel = view();
            records.panels.push({ name, panel });
            return { panel, setIcon: () => {} };
        },
        startProcess: async () => records.child,
        killProcessTree: async (pid) => {
            records.killedPids.push(pid);
        },
        closeWindow: (winid) => records.closed.push(winid),
        workArea: () => ({ ...workArea }),
        centeredPosition: (width, height) => ({
            left: Math.round(workArea.left + (workArea.width - width) / 2),
            top: Math.round(workArea.top + (workArea.height - height) / 2),
        }),
        screenTransitionMs: 320,
    };
    return { host, records };
}

type LaunchRectLike = { left: number; top: number; width: number; height: number };

export type FakeScreens = {
    port: ScreenPort;
    /** 直接改屏的落点/当前变换（接管检测用） */
    setTransform(id: ScreenId, transform: ScreenTransform): void;
    setSettled(settled: boolean): void;
    setTakeover(active: boolean): void;
    /** 窗口 → 屏映射（screenIdOf） */
    setWindowScreen(winid: WinHandle, screenId: ScreenId | undefined): void;
    createdScreens: ScreenId[];
    discards: ScreenId[];
};

/** 可控行为的 ScreenPort：单屏族、固定变换、停稳/接管显式开关 */
export function createFakeScreens(firstScreen: ScreenId = "fake-screen-1"): FakeScreens {
    const transforms = new Map<ScreenId, ScreenTransform>();
    const winScreens = new Map<WinHandle, ScreenId>();
    const createdScreens: ScreenId[] = [firstScreen];
    const discards: ScreenId[] = [];
    let settled = true;
    let takeover = false;
    let seq = 1;
    const identity: ScreenTransform = { x: 0, y: 0, scale: 1, opacity: 1, blur: 0 };
    transforms.set(firstScreen, identity);

    const port: ScreenPort = {
        screenIdOf: (winid) => winScreens.get(winid),
        committedTransform: (id) => transforms.get(id),
        layoutTarget: (id) => transforms.get(id),
        visualTransform: (id) => transforms.get(id),
        isScreenSettled: () => settled,
        viewTakeoverActive: () => takeover,
        addPendingAppScreen: () => {
            const id = `fake-screen-${++seq}`;
            transforms.set(id, { ...identity });
            createdScreens.push(id);
            return id;
        },
        attachWindowToScreen: () => {},
        setCurrentScreen: () => {},
        isCurrentScreen: () => true,
        discardPendingScreen: (id) => {
            discards.push(id);
        },
    };
    return {
        port,
        setTransform: (id, transform) => transforms.set(id, transform),
        setSettled: (value) => {
            settled = value;
        },
        setTakeover: (value) => {
            takeover = value;
        },
        setWindowScreen: (winid, screenId) => {
            if (screenId) winScreens.set(winid, screenId);
            else winScreens.delete(winid);
        },
        createdScreens,
        discards,
    };
}
