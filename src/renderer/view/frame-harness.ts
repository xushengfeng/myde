/**
 * frame 视觉 harness：裸页面（不注入 myde/dbus/wayland/系统 api），
 * 只挂 frame 机器（desktop/official/src/frame）+ 真渲染层（renderToolsHtmlEl）+ mock 窗口。
 *
 * 由 `startDesktopRunner({ desktop: ":frame-harness" })` 经 CDP 驱动本页：
 * 虚拟司机（desktop/official/src/clock）逐帧步进把动画时刻定死，截图做像素断言。
 * mock 只切在「窗口事件/内容源」——MockBuffer 的图案画进 OffscreenCanvas 后照常走
 * renderTools 的 renderCanvas，buffer→canvas→CSS 的渲染管线保真。
 */
import { addStyle, initDKH, view } from "dkh-ui";
import { installVirtualClock } from "../../../desktop/official/src/clock";
import {
    captureFrameGhost,
    createFrameGeometry,
    currentFrameBox,
    initFrame,
    setFrameContent,
    writeFrameBox,
} from "../../../desktop/official/src/frame";
import { createLocalFrameContent, type LocalFrameContentDeps } from "../../../desktop/official/src/frame_content";
import type { ClientWindowFrame } from "../../../desktop/official/src/window_frame";
import { WindowSemantic } from "../../../desktop/official/src/window_management";
import {
    type MockBufferPattern,
    type MockToplevel,
    MockWindowSource,
} from "../../../desktop/official/test/mock_window";
import { renderToolsHtmlEl } from "../../wayland/render_tools_el";

/** 与桌面 CLIENT_TITLEBAR_HEIGHT 一致 */
const TITLEBAR = 38;
const DT = 1000 / 120;

initDKH({ pureStyle: true });
// 淡化只作用于 surface 像素（与桌面 main.ts 的规则一致）
addStyle({
    "[data-content-fade] canvas": { opacity: "var(--content-fade-opacity, 1)" },
});
document.body.style.margin = "0";
document.body.style.background = "#303030";

const clock = installVirtualClock(0);
const render = new renderToolsHtmlEl();
const source = new MockWindowSource();
/** handle → 最近一次提交的 buffer canvas（ghost 快照源，替代 windows.preview） */
const previews = new Map<string, OffscreenCanvas | undefined>();

initFrame({
    isBackflowBlocked: () => false,
    isResizing: () => false,
    previewContent: (handle) => previews.get(handle),
    windowRadius: () => 18,
});

type HarnessWindow = {
    id: number;
    handle: string;
    renderId: string;
    canvasId: string;
    frame: ClientWindowFrame;
    toplevel: MockToplevel;
    committed: number;
};

const windows = new Map<number, HarnessWindow>();
let nextId = 1;

/** 建窗口（mask 阶段）：出生契约位置+大小一次写全；width/height 是内容（surface）尺寸 */
function createWindow(op: { x: number; y: number; width: number; height: number }): number {
    const id = nextId++;
    const handle = `harness-win-${id}`;
    const renderId = `harness-xdg-${id}`;
    const canvasId = `harness-canvas-${id}`;
    // 渲染接线与协议层一致：bindCanvas → createXdgSurfaceEle → asToplevel，commit 时 renderCanvas
    render.bindCanvas(canvasId);
    render.createXdgSurfaceEle(renderId, canvasId);
    render.asToplevel(renderId);
    const toplevel = source.create({ width: op.width, height: op.height, appid: "harness.app" });

    const el = view().style({
        position: "absolute",
        overflow: "hidden",
        borderRadius: "18px",
        background: "#ffffff",
        zIndex: "0",
        left: `${op.x}px`,
        top: `${op.y}px`,
        width: `${op.width}px`,
        height: `${op.height + TITLEBAR}px`,
    });
    const semantic = new WindowSemantic(() => TITLEBAR);
    semantic.appDecorated = true;
    const body = document.createElement("div");
    let frame!: ClientWindowFrame;
    frame = {
        handle,
        el,
        body,
        semantic,
        surfaceWidth: 1,
        surfaceHeight: 1,
        header: view(),
        icon: view(),
        title: view(),
        content: { el: view(), decor: view(), body },
        controls: [],
        maximizeIcon: view(),
        restoreIcon: view(),
        appid: "harness.app",
        renderId,
        box: { centered: false, pausedCentering: false },
        pending: true,
        ...createFrameGeometry(() => frame),
    };
    // 启动 mask：白底 + 居中灰图标（与真实 pending frame 同构的最简版）
    const mask = view().data({ "harness-mask": "" }).style({
        position: "absolute",
        left: "0px",
        top: "0px",
        right: "0px",
        bottom: "0px",
        background: "#ffffff",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
    });
    mask.add(
        view().style({
            width: "48px",
            height: "48px",
            borderRadius: "10px",
            background: "#d9d9d9",
        }),
    );
    frame.mask = mask;
    frame.maskSetIcon = () => {};
    frame.killBtn = view();
    frame.closeBtn = view();
    el.add(mask);
    document.body.appendChild(el.el);

    windows.set(id, { id, handle, renderId, canvasId, frame, toplevel, committed: 0 });
    return id;
}

/** 内容构建器的桌面行为假件：视觉 harness 不需要聚焦/拖动，popup 宿主仍走真渲染层 */
const harnessContentDeps: LocalFrameContentDeps = {
    toggleMaximize: () => {},
    close: () => {},
    consumeTitlebarClick: () => false,
    beginMove: () => {},
    setPopupHost: (renderId, host) => render.setPopupHost(renderId, host),
};

/** mask → 内容替换（生产 attachWindowToLaunch 的最小版）；mask 淡出由启动收尾负责，这里直接摘 */
function revealContent(w: HarnessWindow, width: number, height: number): void {
    const frame = w.frame;
    frame.pending = false;
    frame.surfaceWidth = width;
    frame.surfaceHeight = height;
    // 真内容构建器（chrome/装饰层/popup 宿主），桌面行为用假 deps
    const surface = render.getXdgSurfaceEle(w.renderId) as HTMLElement;
    setFrameContent(frame, createLocalFrameContent(frame, w.handle, surface, harnessContentDeps));
    frame.semantic.paintedSize = { width, height };
    frame.mask?.remove();
    frame.mask = undefined;
}

function drawBuffer(w: HarnessWindow, pattern: MockBufferPattern | undefined): { width: number; height: number } {
    const buffer = w.toplevel.commit(pattern ?? "checker");
    const canvas = new OffscreenCanvas(buffer.width, buffer.height);
    buffer.draw({ getContext: () => canvas.getContext("2d") });
    previews.set(w.handle, canvas);
    const logicalWidth = buffer.width / (w.toplevel.info.scale || 1);
    const logicalHeight = buffer.height / (w.toplevel.info.scale || 1);
    // xdg window geometry（协议层在 commit 时给）：xdg 根元素的显示尺寸来源
    render.setXdgSurfaceGeo(w.renderId, logicalWidth, logicalHeight, 0, 0);
    render.renderCanvas(canvas, w.canvasId, { logicalWidth, logicalHeight });
    return { width: buffer.width, height: buffer.height };
}

/** 提交一帧 buffer；第一次提交触发 mask→内容替换 */
function commit(id: number, pattern?: MockBufferPattern): void {
    const w = windows.get(id);
    if (!w) throw new Error(`没有窗口 ${id}`);
    const size = drawBuffer(w, pattern);
    w.committed++;
    if (w.committed === 1) {
        revealContent(w, size.width, size.height);
        return;
    }
    w.frame.surfaceWidth = size.width;
    w.frame.surfaceHeight = size.height;
    w.frame.semantic.paintedSize = { width: size.width, height: size.height };
    w.frame.fade.notifyPainted();
}

/**
 * 客户端 resize：ghost 旧内容快照 → 盒动画 + 新 buffer 交叉淡化
 * （生产 applyFrameSurfaceSize/startFrameLayoutTransition 的最小时序）。
 * width/height 是新的内容（surface）尺寸。
 */
function resize(id: number, width: number, height: number, pattern?: MockBufferPattern): void {
    const w = windows.get(id);
    if (!w) throw new Error(`没有窗口 ${id}`);
    const frame = w.frame;
    const ghost = captureFrameGhost(frame);
    frame.surfaceWidth = width;
    frame.surfaceHeight = height;
    if (ghost) frame.fade.start(ghost);
    const box = currentFrameBox(frame);
    writeFrameBox(frame, box?.left ?? 0, box?.top ?? 0, width, height + TITLEBAR, "transition");
    w.toplevel.configure(width, height);
    commit(id, pattern);
}

/** 跟盒改外框（拉伸场景） */
function setBox(id: number, left: number, top: number, width: number, height: number): void {
    const w = windows.get(id);
    if (!w) throw new Error(`没有窗口 ${id}`);
    writeFrameBox(w.frame, left, top, width, height);
}

/** 过虚拟帧：动画时刻完全确定 */
function step(ms: number): void {
    for (let done = 0; done < ms; done += DT) clock.stepFrame(DT);
}

type Rect = { x: number; y: number; width: number; height: number };

function rectOf(el: Element | null | undefined): Rect | null {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function state(id: number) {
    const w = windows.get(id);
    if (!w) throw new Error(`没有窗口 ${id}`);
    return {
        frameRect: rectOf(w.frame.el.el),
        bodyRect: rectOf(w.frame.body),
        maskVisible: w.frame.el.el.querySelector("[data-harness-mask]") !== null,
        fadeActive: w.frame.fade.active,
        committed: w.committed,
    };
}

function viewport() {
    return { width: window.innerWidth, height: window.innerHeight };
}

(window as unknown as { __frameHarness: unknown }).__frameHarness = {
    createWindow,
    commit,
    resize,
    setBox,
    step,
    state,
    viewport,
};
document.documentElement.dataset.harnessReady = "1";
