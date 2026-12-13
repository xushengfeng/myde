/**
 * frame 的内容构建器：标题栏 chrome、客户端样式的内容组装、本地窗口内容。
 * 只做 DOM 组装和内容侧策略（双击最大化、拖动、popup 宿主），桌面行为经
 * `LocalFrameContentDeps` 注入——frame 视觉 harness 用假 deps 就能构建真内容。
 */
import { button, type ElType, txt, view } from "dkh-ui";
import type { WinHandle } from "../../../src/desktop-api";
import { CLIENT_CONTROL_VISUAL_SIZE, CLIENT_FRAME_TITLE_STYLE, CLIENT_FRAME_TITLEBAR_STYLE } from "./frame";
import { getIconXEl } from "./icon";
import type { ClientFrameContent, ClientWindowFrame } from "./window_frame";

/** 本地窗口内容的桌面行为注入：聚焦/最大化、关闭、双击判定、拖动、popup 宿主 */
export type LocalFrameContentDeps = {
    /** 标题栏按钮/双击的最大化切换（含聚焦） */
    toggleMaximize(handle: WinHandle): void;
    /** 关闭窗口 */
    close(handle: WinHandle): void;
    /** 判断这次标题栏按下是否构成双击；顺带消费（清掉）上一次单击记录 */
    consumeTitlebarClick(handle: WinHandle, x: number, y: number): boolean;
    /** 开始拖动窗口 */
    beginMove(frame: ClientWindowFrame, handle: WinHandle, e: PointerEvent): void;
    /** popup 宿主挂到渲染层（在装饰层外面） */
    setPopupHost(renderId: string, host: HTMLElement | undefined): void;
};

function createMaximizeGlyph() {
    return view()
        .style({ width: "12px", height: "12px", display: "flex", alignItems: "center", justifyContent: "center" })
        .add(
            view().style({
                width: "10px",
                height: "10px",
                border: "1.5px solid #111",
                borderRadius: "2px",
                boxSizing: "border-box",
            }),
        );
}

function createRestoreGlyph() {
    const glyph = view().style({ position: "relative", width: "12px", height: "12px" });
    const back = view().style({
        position: "absolute",
        top: "0",
        right: "0",
        width: "9px",
        height: "9px",
        border: "1.5px solid #111",
        borderRadius: "2px",
        boxSizing: "border-box",
    });
    const front = view().style({
        position: "absolute",
        left: "0",
        bottom: "0",
        width: "9px",
        height: "9px",
        border: "1.5px solid #111",
        borderRadius: "2px",
        boxSizing: "border-box",
        // 盖住背后方框穿过来的边，形成两个叠放的窗口
        background: "#f5f5f5",
    });
    glyph.add([back, front]);
    return glyph;
}

/** 标题栏按钮：外层是透明命中区，内层是 22px 圆底和图标 */
function createTitlebarControl(content: ElType<HTMLElement> | { el: HTMLElement }, onClick: () => void) {
    const visual = view()
        .style({
            width: `${CLIENT_CONTROL_VISUAL_SIZE}px`,
            height: `${CLIENT_CONTROL_VISUAL_SIZE}px`,
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(255, 255, 255, 0.92)",
            boxShadow: "0 1px 4px #00000055",
        })
        .add(content);
    const btn = button(visual)
        .style({
            width: `${CLIENT_CONTROL_VISUAL_SIZE}px`,
            height: `${CLIENT_CONTROL_VISUAL_SIZE}px`,
            padding: "0",
            border: "none",
            background: "transparent",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
            zIndex: "10",
            flexShrink: "0",
        })
        .data({ "desktop-ui": "window-control" });
    btn.on("click", (e) => {
        e.stopPropagation();
        onClick();
    });
    return btn;
}

export type ClientTitlebarParts = {
    header: ElType<HTMLDivElement>;
    title: ElType<HTMLElement>;
    maximize: ElType<HTMLElement>;
    close: ElType<HTMLElement>;
    maximizeIcon: ElType<HTMLElement>;
    restoreIcon: ElType<HTMLElement>;
    setMaximized(maximized: boolean): void;
};

/**
 * 客户端样式的标题栏：图标 + 标题 + 最大化/恢复 + 关闭。
 * 真实客户端窗口和远端镜像共用；拖动和双击策略由调用方接在 header 上。
 */
export function createClientTitlebar(op: {
    title: string;
    icon?: HTMLElement | { el: HTMLElement };
    headerStyle: Parameters<ElType<HTMLElement>["style"]>[0];
    titleStyle: Parameters<ElType<HTMLElement>["style"]>[0];
    onToggleMaximize(): void;
    onClose(): void;
    /** 是否绘制最大化/关闭按钮；待拉取 mask 只显示标题 */
    controls?: boolean;
    /** 是否绘制最大化按钮；子窗口的远程遮罩只保留关闭（接管） */
    maximizeControl?: boolean;
}): ClientTitlebarParts {
    const title = txt(op.title).style(op.titleStyle);
    const close = createTitlebarControl(getIconXEl("cross", { size: 12 }), op.onClose).data({
        "client-titlebar-close": "",
        "client-control": "close",
    });
    const maximizeIcon = createMaximizeGlyph();
    const restoreIcon = createRestoreGlyph();
    restoreIcon.style({ display: "none" });
    const maximize = createTitlebarControl(
        view()
            .style({ display: "flex", alignItems: "center", justifyContent: "center" })
            .add([maximizeIcon, restoreIcon]),
        op.onToggleMaximize,
    ).data({ "client-control": "maximize" });
    const header = view("x")
        .data({ "client-titlebar": "" })
        .style({ alignItems: "center", gap: "6px", boxSizing: "border-box", cursor: "default", ...op.headerStyle })
        .add([...(op.icon ? [op.icon] : []), title]);
    if (op.controls !== false) header.add([...(op.maximizeControl === false ? [] : [maximize]), close]);
    return {
        header,
        title,
        maximize,
        close,
        maximizeIcon,
        restoreIcon,
        setMaximized: (maximized) => {
            maximizeIcon.style({ display: maximized ? "none" : "flex" });
            restoreIcon.style({ display: maximized ? "flex" : "none" });
        },
    };
}

export type ClientFrameContentParts = ClientFrameContent & {
    titlebar: ElType<HTMLElement>;
    header: ElType<HTMLElement>;
    icon: ElType<HTMLElement>;
    title: ElType<HTMLElement>;
    controls: ElType<HTMLElement>[];
    maximizeIcon: ElType<HTMLElement>;
    restoreIcon: ElType<HTMLElement>;
};

/**
 * 客户端样式的内容：标题栏 + 阴影/圆角 + 主体。本地 xdg 和远端 canvas 共用，
 * 区别只在布局：本地是浮层（正文自己定位），远端是标题栏和 canvas 的纵向排列。
 * `decorated` 为空时由 frame 的装饰状态决定，本地窗口在切换 content 时仍能跟随。
 */
export function createClientFrameContent(op: {
    title: string;
    icon: ElType<HTMLElement>;
    body: HTMLElement;
    layout: "overlay" | "column";
    decorated?: boolean;
    /** 创建时先用它决定 body 放装饰层还是 content 下；本地内容之后跟随窗口语义（serverDecorated） */
    initialDecorated?: boolean;
    /**
     * 内容是否在带 `zoom` 的子树里（内部窗口）。overlay 布局默认按未缩放的视觉 px
     * 排版，再由标题栏自己 scale；已经在 zoom 里时改用逻辑 px，避免二次缩放。
     */
    zoomed?: boolean;
    /** 是否给客户端 popup 留一层（本地窗口用；popup 不能被装饰层裁剪） */
    popups?: boolean;
    /** 是否绘制最大化和关闭按钮，默认是 */
    controls?: boolean;
    /** 是否绘制最大化按钮；子窗口的远程遮罩只保留关闭（接管） */
    maximizeControl?: boolean;
    onToggleMaximize(): void;
    onClose(): void;
    onTitlebarPointerDown?(e: PointerEvent): void;
}): ClientFrameContentParts {
    const bar = createClientTitlebar({
        title: op.title,
        icon: op.icon,
        headerStyle:
            op.layout === "overlay"
                ? op.zoomed
                    ? {
                          ...CLIENT_FRAME_TITLEBAR_STYLE,
                          position: "absolute",
                          left: "0",
                          top: "0",
                          width: "100%",
                          zIndex: "6",
                      }
                    : {
                          ...CLIENT_FRAME_TITLEBAR_STYLE,
                          position: "absolute",
                          left: "0",
                          top: "0",
                          // 用 transform 而不是 zoom：zoom 下百分比宽度/命中区的视觉尺寸会缩水，
                          // 高缩放时标题栏按钮会整体向左偏移。宽度先除回缩放倍率，再整体放大。
                          width: "calc(100% / var(--desktop-ui-scale, 1))",
                          transform: "scale(var(--desktop-ui-scale, 1))",
                          transformOrigin: "top left",
                          zIndex: "6",
                      }
                : CLIENT_FRAME_TITLEBAR_STYLE,
        titleStyle: CLIENT_FRAME_TITLE_STYLE,
        onToggleMaximize: op.onToggleMaximize,
        onClose: op.onClose,
        controls: op.controls,
        maximizeControl: op.maximizeControl,
    });
    bar.header.data({ "desktop-ui": "client-titlebar" });
    op.onTitlebarPointerDown && bar.header.on("pointerdown", op.onTitlebarPointerDown);

    op.body.setAttribute("data-frame-body", "");
    const root = view("y").data({ "frame-content": "" });
    if (op.layout === "overlay") {
        root.style({
            position: "absolute",
            left: "0",
            top: "0",
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
        });
    } else {
        root.style({
            position: "relative",
            width: "100%",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            boxSizing: "border-box",
        });
    }
    // 标题栏和主体放进同一个装饰层：圆角、阴影、裁剪都由它负责。
    const decor = view("y")
        .data({ "frame-decor": "" })
        .style(
            op.layout === "overlay"
                ? {
                      position: "absolute",
                      left: "0",
                      top: "0",
                      width: "100%",
                      height: "100%",
                      boxSizing: "border-box",
                  }
                : {
                      position: "relative",
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      boxSizing: "border-box",
                  },
        );
    if (op.decorated) root.el.toggleAttribute("data-decorated", true);
    const serverDecorated = op.decorated ?? op.initialDecorated ?? false;
    // 服务端装饰的圆角按内容坐标系写：column（远端）和 zoomed overlay（待拉取 mask）
    // 在 zoom 子树里用逻辑值，overlay（本地/mask）不在 zoom 里用视觉值。装饰层和阴影读同一个值。
    root.el.style.setProperty(
        "--frame-radius",
        op.layout === "column" || op.zoomed
            ? "var(--window-radius, 18px)"
            : "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))",
    );
    if (serverDecorated) {
        decor.add([bar.header, op.body]);
        root.add(decor);
    } else {
        // 没有服务端装饰（包括客户端自绘装饰）：主体直接放在 content 下，
        // 装饰层不参与布局，也不影响客户端自己画的阴影/圆角。
        root.add([bar.header, op.body]);
    }
    // popup 层和装饰层同级：标题栏/主体被圆角裁剪，菜单/提示仍能超出窗口。
    let popupHost: ElType<HTMLElement> | undefined;
    if (op.popups) {
        popupHost = view().data({ "frame-popup-host": "" }).style({
            position: "absolute",
            left: "0px",
            top: "0px",
            width: "0px",
            height: "0px",
            overflow: "visible",
            zIndex: "7",
        });
        root.add(popupHost);
    }
    return {
        el: root,
        decor,
        popupHost,
        body: op.body,
        titlebar: bar.header,
        header: bar.header,
        icon: op.icon,
        title: bar.title,
        controls: op.controls === false ? [] : [bar.maximize, bar.close],
        maximizeIcon: bar.maximizeIcon,
        restoreIcon: bar.restoreIcon,
        decorated: op.decorated,
    };
}

/**
 * 本地窗口内容：服务端装饰（标题栏/阴影/圆角）和 xdg surface 拼成一个 content。
 * 无服务端装饰时标题栏仍存在但由样式表隐藏，主体铺满整个 content。
 */
export function createLocalFrameContent(
    frame: ClientWindowFrame,
    handle: WinHandle,
    body: HTMLElement,
    deps: LocalFrameContentDeps,
): ClientFrameContent {
    // 根 xdg surface 只放客户端内容；popup 会被渲染层迁到装饰层外面的 popupHost。
    // 服务端装饰时这里裁掉 buffer 自带的阴影，圆角由外面统一装饰层负责。
    body.setAttribute("data-client-surface", "");
    const icon = view().style({
        width: "18px",
        height: "18px",
        flexShrink: "0",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
    });
    const content = createClientFrameContent({
        title: "",
        icon,
        body,
        layout: "overlay",
        popups: true,
        initialDecorated: frame.semantic.serverDecorated,
        onToggleMaximize: () => deps.toggleMaximize(handle),
        onClose: () => deps.close(handle),
        onTitlebarPointerDown: (e) => {
            if (e.button !== 0) return;
            const doubleClick = deps.consumeTitlebarClick(handle, e.clientX, e.clientY);
            if ((e.target as HTMLElement).closest("button, input, select, textarea")) return;
            e.stopPropagation();
            if (doubleClick) {
                deps.toggleMaximize(handle);
                return;
            }
            deps.beginMove(frame, handle, e);
        },
    });
    // 客户端 popup 挂到装饰层外面，不被窗口圆角/overflow 裁剪。
    if (content.popupHost) deps.setPopupHost(frame.renderId, content.popupHost.el);
    return content;
}
