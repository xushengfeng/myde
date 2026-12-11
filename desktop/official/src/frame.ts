/**
 * frame 的内容层与替换核心：内容换入换出（`setFrameContent`）、跟盒方式（拉伸/重排）、
 * ghost 快照与淡化协作、外框盒读写、标题栏 chrome。
 *
 * 全套替换（启动 mask↔本地内容↔待拉取 mask↔远端 mask↔自绘内容）都走同一条
 * content 换入换出，跟盒方式随内容声明。桌面副作用经 `FrameHost` 注入
 * （回流阻断、内容快照、手动 resize 状态、圆角），虚拟司机 + 假 host 即可 DOM 级单测。
 */
import { type ElType, ele, pack, txt, view } from "dkh-ui";
import type { WinHandle } from "../../../src/desktop-api";
import { ContentFadeTransition, type GhostFadeLayer } from "./content_transition";
import { type FrameBoxPhase, FrameBoxSource, StretchLayer } from "./frame_box";
import { gTextStyle } from "./ui";
import type { ClientFrameContent, ClientWindowFrame, WindowBox, WindowFrame } from "./window_frame";

/** 标题栏高度（视觉 px，界面缩放前） */
export const CLIENT_TITLEBAR_HEIGHT = 38;
/** 标题栏按钮的视觉尺寸（缩放前） */
export const CLIENT_CONTROL_VISUAL_SIZE = 22;

export const CLIENT_FRAME_TITLEBAR_STYLE: Parameters<ElType<HTMLElement>["style"]>[0] = {
    height: `${CLIENT_TITLEBAR_HEIGHT}px`,
    padding: "0 14px",
    flexShrink: "0",
    borderBottom: "1px solid #00000012",
    background: "rgba(245, 245, 245, 0.97)",
    backdropFilter: "blur(18px)",
    fontFamily: "sans-serif",
    minWidth: "0",
};

export const CLIENT_FRAME_TITLE_STYLE: Parameters<ElType<HTMLElement>["style"]>[0] = {
    ...gTextStyle.subtitle,
    flex: "1",
    minWidth: "0",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: gTextStyle.color.primary,
    userSelect: "none",
};

/** 桌面副作用面 */
export type FrameHost = {
    /** mask 替换后本地 frame 的位置/尺寸由 mask 自己写：客户端回流不进 */
    isBackflowBlocked(handle: WinHandle): boolean;
    /** 手动 resize 中/待收尾：内容拉伸收尾跳过重算 */
    isResizing(handle: WinHandle): boolean;
    /** 当前内容快照（ghost / 淡化 alpha 采样） */
    previewContent(handle: WinHandle): OffscreenCanvas | undefined;
    /** 窗口圆角（标题栏按钮与圆角对齐用） */
    windowRadius(): number;
};

let host!: FrameHost;

/** 生产在桌面初始化时接入真实副作用；测试接假 host */
export function initFrame(h: FrameHost): void {
    host = h;
}

/** 内容的跟盒方式：像素内容非等比拉伸、mask 重排 */
export type ContentFollow = "stretch" | "mask";

/**
 * 替换 frame 的内容；旧内容从 DOM 摘掉但不销毁，便于远端 mask 之后恢复。
 * 全套替换（启动 mask/本地/待拉取/远端/自绘）都走这里换入换出。
 */
export function setFrameContent(
    frame: ClientWindowFrame,
    content: ClientFrameContent,
    keepOld = false,
    follow: ContentFollow = "stretch",
): void {
    // 进行中的图像过渡属于旧内容：ghost 挂在旧内容的 decor 里、淡化 var 写在旧 body 上，
    // 换内容前先取消，避免状态残留和淡化打到新内容上
    frame.fade.cancel();
    if (!keepOld) frame.content.el.remove();
    frame.content = content;
    frame.popupHost = content.popupHost;
    frame.body = content.body;
    frame.header = content.header ?? view();
    frame.icon = content.icon ?? view();
    frame.title = content.title ?? txt("");
    frame.controls = content.controls ?? [];
    frame.maximizeIcon = content.maximizeIcon ?? view();
    frame.restoreIcon = content.restoreIcon ?? view();
    // 装饰归属跟随内容（缺省用应用声明），换内容时同步进窗口语义
    frame.semantic.contentDecorated = content.decorated;
    frame.el.add(content.el);
    // 跟盒方式属于内容：换内容就换订阅，旧内容不再被盒动画拉伸
    if (follow === "mask") useMaskContent(frame);
    else useStretchContent(frame);
    applyClientFrameChrome(frame);
}

/** 像素内容的跟盒方式：按已画尺寸非等比拉伸（StretchLayer） */
export function useStretchContent(frame: ClientWindowFrame) {
    frame.relayoutSub?.();
    frame.relayoutSub = undefined;
    if (frame.stretchSub) return;
    frame.stretchSub = frame.boxSource.subscribe(frame.stretch.apply);
}

/**
 * mask 内容的跟盒方式：按桌面请求的内容尺寸重排 body，不拉伸（文字/卡片保持清晰不变形）。
 * body 顶边同样来自内容几何（服务器标题栏之下）。
 */
export function useMaskContent(frame: ClientWindowFrame) {
    frame.stretchSub?.();
    frame.stretchSub = undefined;
    frame.relayoutSub?.();
    frame.relayoutSub = frame.boxSource.subscribe((box) => {
        const area = frame.semantic.contentArea(box);
        pack(frame.body).style({
            left: "0px",
            top: `${area.top}px`,
            width: `${Math.round(frame.surfaceWidth)}px`,
            height: `${Math.round(frame.surfaceHeight)}px`,
        });
    });
}

/** 从元素当前内联样式读外框；没有完整写入时返回 undefined */
export function currentWindowBox(el: HTMLElement): WindowBox | undefined {
    const style = el.style;
    const left = Number.parseFloat(style.left);
    const top = Number.parseFloat(style.top);
    const width = Number.parseFloat(style.width);
    const height = Number.parseFloat(style.height);
    if (![left, top, width, height].every((value) => Number.isFinite(value))) return undefined;
    return { left, top, width, height };
}

export function currentFrameBox(frame: WindowFrame): WindowBox | undefined {
    return currentWindowBox(frame.el.el);
}

/**
 * 外框几何轴的写入口：写 frame 的外框盒并广播给内容适配器。
 * 内容怎么跟盒（像素内容非等比拉伸 / mask 重排）由各内容适配器自己决定，
 * 这里只写几何、不碰透明度；模糊层跟着内容层一起拉伸（允许）。
 */
export function writeFrameBox(
    frame: WindowFrame,
    left: number,
    top: number,
    width: number,
    height: number,
    phase: FrameBoxPhase = "settled",
) {
    // mask 替换后，正在跑的盒动画也不能继续写本地 frame
    if (host.isBackflowBlocked(frame.handle)) return;
    frame.boxSource.write({ left, top, width: Math.max(1, width), height: Math.max(1, height) }, phase);
}

/**
 * 只写外框尺寸、保持位置：出生契约保证外框盒完整（`createClientWindowFrame` 必带位置+大小），
 * 位置始终有属主（定位/居中），尺寸更新不抢写它。
 */
export function writeFrameBoxSize(frame: ClientWindowFrame, width: number, height: number) {
    const box = currentFrameBox(frame);
    if (box) writeFrameBox(frame, box.left, box.top, width, height);
}

/** 内容尺寸/盒变化后按当前盒重算一次拉伸；手动 resize 中不抢 */
export function settleFrameContentStretch(frame: ClientWindowFrame) {
    if (frame.pending || frame.launching) return;
    if (host.isResizing(frame.handle)) return;
    const box = currentFrameBox(frame);
    if (!box) return;
    // 盒动画中：新 buffer 刚到，立刻按当前盒重算缩放，不等下一次动画回调，
    // 否则会有一帧拿新画布配旧缩放。
    writeFrameBox(frame, box.left, box.top, box.width, box.height);
}

/** 从 preview 中心区域取一个代表性 alpha：避开圆角/半透明阴影，中位数抗少量透明像素 */
export function estimatePreviewAlpha(preview: OffscreenCanvas): number {
    try {
        const sample = document.createElement("canvas");
        sample.width = 32;
        sample.height = 32;
        const ctx = sample.getContext("2d");
        if (!ctx) return 1;
        const insetX = preview.width * 0.2;
        const insetY = preview.height * 0.2;
        const sourceWidth = Math.max(1, preview.width * 0.6);
        const sourceHeight = Math.max(1, preview.height * 0.6);
        ctx.drawImage(preview, insetX, insetY, sourceWidth, sourceHeight, 0, 0, 32, 32);
        const data = ctx.getImageData(0, 0, 32, 32).data;
        const alphas: number[] = [];
        for (let i = 3; i < data.length; i += 4) alphas.push(data[i]);
        alphas.sort((a, b) => a - b);
        return (alphas[Math.floor(alphas.length / 2)] ?? 255) / 255;
    } catch {
        return 1;
    }
}

/** 渲染器为 surface 准备了背景模糊层（桌面 DOM，不在 contentOnly 快照里） */
export function frameHasBackgroundBlur(frame: ClientWindowFrame): boolean {
    return frame.body.querySelector("[data-background-blur]") !== null;
}

/**
 * 截一张当前内容快照，作为自动 resize 交叉淡出的旧层；没画过就跳过淡化。
 * 快照是一个独立的内容层：按自己的自然尺寸跟随外框拉伸，透明度由过渡协调器驱动。
 */
export function captureFrameGhost(frame: ClientWindowFrame): GhostFadeLayer | undefined {
    // 背景模糊层不在快照里，ghost 盖上去会让模糊消失/变透明；
    // 这类窗口直接拉伸实时内容，模糊半径跟着外框拉伸（允许）。
    if (frameHasBackgroundBlur(frame)) return undefined;
    // 只要窗口内容：Firefox 的根 surface 还带着 shadow，整张缩略图塞进内容区会把旧画面缩小
    const preview = host.previewContent(frame.handle);
    const size = frameContentDisplaySize(frame);
    if (!preview || size.width <= 1 || size.height <= 1) return undefined;
    const el = ele("canvas")
        .attr({ width: preview.width, height: preview.height })
        .style({
            position: "absolute",
            left: "0",
            top: "0",
            width: `${size.width}px`,
            height: `${size.height}px`,
            pointerEvents: "none",
            zIndex: "5",
            transformOrigin: "0 0",
            opacity: "1",
        });
    const ctx = el.el.getContext("2d");
    if (!ctx) {
        el.remove();
        return undefined;
    }
    ctx.drawImage(preview, 0, 0);
    // 装饰层存在时 ghost 也要被同一个圆角裁；客户端自绘装饰时直接放内容根。
    const decorated = frame.semantic.serverDecorated;
    (decorated ? frame.content.decor : frame.content.el).add(el);
    // ghost 是独立的像素内容层：和内容体各自按自然尺寸拉伸到同一个内容区，
    // 顶边也由内容几何统一摆放（服务器标题栏之下）
    const layer = new StretchLayer(
        () => [el.el],
        () => ({ width: size.width, height: size.height }),
        (box) => frame.semantic.contentArea(box),
    );
    const unsubscribe = frame.boxSource.subscribe(layer.apply);
    return {
        alpha: estimatePreviewAlpha(preview),
        setOpacity: (opacity) => el.style({ opacity: `${opacity}` }),
        remove: () => {
            unsubscribe();
            el.remove();
        },
    };
}

export function createFrameFade(getFrame: () => ClientWindowFrame): ContentFadeTransition {
    return new ContentFadeTransition({
        targetSize: () => ({ width: getFrame().surfaceWidth, height: getFrame().surfaceHeight }),
        paintedAtTarget: (target) => {
            if (target.width <= 1 || target.height <= 1) return false;
            const painted = getFrame().semantic.paintedSize;
            return Math.abs(painted.width - target.width) <= 1.5 && Math.abs(painted.height - target.height) <= 1.5;
        },
        previewAlpha: () => {
            const preview = host.previewContent(getFrame().handle);
            return preview && preview.width > 1 && preview.height > 1 ? estimatePreviewAlpha(preview) : undefined;
        },
        setContentFade: (opacity, fading) => {
            const body = getFrame().body;
            if (fading) {
                body.style.setProperty("--content-fade-opacity", `${opacity}`);
                body.setAttribute("data-content-fade", "");
            } else {
                body.style.removeProperty("--content-fade-opacity");
                body.removeAttribute("data-content-fade");
            }
        },
        onFinish: () => settleFrameContentStretch(getFrame()),
    });
}

/**
 * frame 的几何轴和内容层。几何轴写外框 DOM 并广播；像素内容的拉伸适配器
 * 按 `semantic.paintedSize` 拉伸 body/popup 层。内容换进 frame 时再决定订阅哪种跟盒方式
 * （像素内容订阅拉伸、mask 订阅重排、内部窗口内容订阅重排铺满）。
 */
export function createFrameGeometry(
    getFrame: () => ClientWindowFrame,
): Pick<ClientWindowFrame, "boxSource" | "stretch" | "fade"> {
    return {
        boxSource: new FrameBoxSource(
            (box) =>
                getFrame().el.style({
                    left: `${box.left}px`,
                    top: `${box.top}px`,
                    width: `${box.width}px`,
                    height: `${box.height}px`,
                }),
            () => currentWindowBox(getFrame().el.el),
        ),
        stretch: new StretchLayer(
            () => [getFrame().body, getFrame().popupHost?.el],
            () => framePaintedContentSize(getFrame()),
            (box) => getFrame().semantic.contentArea(box),
        ),
        fade: createFrameFade(getFrame),
    };
}

/** 内部 xdg surface DOM 的显示尺寸；渲染层写进去的 CSS 尺寸带小数，比 offset 更准 */
export function frameContentDisplaySize(frame: ClientWindowFrame) {
    const styleWidth = Number.parseFloat(frame.body.style.width);
    const styleHeight = Number.parseFloat(frame.body.style.height);
    return {
        width: styleWidth > 0 ? styleWidth : frame.body.offsetWidth,
        height: styleHeight > 0 ? styleHeight : frame.body.offsetHeight,
    };
}

/** 拉伸内容时用的真实尺寸：优先已经画出来的内容，没有时才退回目标/布局尺寸 */
export function framePaintedContentSize(frame: ClientWindowFrame) {
    const painted = frame.semantic.paintedSize;
    if (painted.width > 1 && painted.height > 1) {
        return { width: painted.width, height: painted.height };
    }
    const fallback = frameContentDisplaySize(frame);
    return {
        width: Math.max(1, fallback.width || frame.surfaceWidth),
        height: Math.max(1, fallback.height || frame.surfaceHeight),
    };
}

function clientFrameControlHitSize(frame: ClientWindowFrame) {
    return frame.semantic.maximized ? CLIENT_TITLEBAR_HEIGHT : CLIENT_CONTROL_VISUAL_SIZE;
}

/**
 * 标题栏按钮与外框圆角对齐：视觉按钮圆心落在圆角圆心上
 * （距右边 = 圆角半径），内外留白因此随圆角设置变化。
 */
export function updateClientFrameControls(frame: ClientWindowFrame) {
    const hitSize = clientFrameControlHitSize(frame);
    for (const control of frame.controls) control.style({ width: `${hitSize}px`, height: `${hitSize}px` });
    const inset = frame.semantic.maximized
        ? 0
        : Math.max(4, Math.round(host.windowRadius() - CLIENT_CONTROL_VISUAL_SIZE / 2));
    frame.header.style({ paddingRight: `${inset}px` });
}

export function syncClientFrameMaximized(frame: ClientWindowFrame, maximized: boolean) {
    frame.semantic.maximized = maximized;
    frame.el.el.toggleAttribute("data-maximized", maximized);
    // 装饰属于 content：最大化时由 content 自己收掉圆角/阴影，远端窗口也走同一条规则
    frame.content.el.el.toggleAttribute("data-maximized", maximized && !frame.semantic.fullscreen);
    frame.maximizeIcon.style({ display: maximized ? "none" : "flex" });
    frame.restoreIcon.style({ display: maximized ? "flex" : "none" });
    updateClientFrameControls(frame);
}

export function applyClientFrameChrome(frame: ClientWindowFrame) {
    // 服务端装饰属于 content：阴影/圆角/裁剪都挂在装饰层上，不挂在 frame 外壳上
    const decorated = frame.semantic.serverDecorated;
    const root = frame.content.el;
    const decor = frame.content.decor;
    if (decor !== root) {
        // 服务端装饰时标题栏和主体进装饰层；客户端自绘装饰时直接放在 content 下。
        if (decorated && decor.el.parentElement !== root.el) root.add(decor);
        const target = decorated ? decor : root;
        if (frame.header.el.parentElement !== target.el) target.add(frame.header);
        if (frame.body.parentElement !== target.el) target.add(frame.body);
        if (!decorated && decor.el.parentElement === root.el) decor.remove();
    }
    root.el.toggleAttribute("data-decorated", decorated && !frame.semantic.fullscreen);
    root.el.toggleAttribute("data-maximized", frame.semantic.maximized && !frame.semantic.fullscreen);
    frame.el.el.toggleAttribute("data-fullscreen", frame.semantic.fullscreen);
    // 内容区顶边（服务器标题栏之下）由跟盒层按内容几何统一摆放；
    // 装饰/状态变化后栏高可能变，让订阅者按当前盒重摆一次
    frame.boxSource.replay();
}
