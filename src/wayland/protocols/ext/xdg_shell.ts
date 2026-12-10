import {
    type DataOf,
    defineModule,
    type HitTestResult,
    type ModuleCtx,
    type ObjectApi,
    type SubSurfaceApi,
    type SurfaceId,
    type WaylandObjectId2,
    type WaylandWinId,
    type WindowRecord,
} from "../../module";
import type { renderTools } from "../../render_tools";
import { getEnumValue, waylandObjectId } from "../../utils/wayland-proto";
import { getRectKeyPoint } from "../../utils/xdg";
import {
    preferredBufferScaleFactor,
    preferredFractionalScaleValue,
    surfaceScale,
    type wlSurfaceData,
} from "../core/wayland";

/**
 * xdg-shell
 *
 * 由 server.ts 的 newOp() 迁出；handler 只认 ctx，不接触 WaylandClient。
 */
// 状态类型归本模块声明（P3）
declare module "../../module" {
    interface WaylandDataRegistry {
        xdg_wm_base: { pingSerials: Map<number, () => void> };
        xdg_positioner: {
            size: { width: number; height: number };
            anchor_rect: { x: number; y: number; width: number; height: number };
            anchor: number;
            gravity: number;
            constraint_adjustment: number;
            offset: { x: number; y: number };
            reactive: boolean;
            parent_size: { parent_width: number; parent_height: number };
            /** `set_parent_configure` 记录的父 configure serial（当前只保存，不参与定位） */
            parent_configure?: number;
        };
    }
    /** `ctx.domain.xdgSurface` 这个 key 归本模块所有（提供者见下方 `domain`） */
    interface WaylandDomainRegistry {
        xdgSurface: XdgSurfaceApi;
        /** 连接级 xdg 状态（原 `ClientState.xdg_wm_base` / `appid`） */
        xdg: {
            /** 已绑定的 `xdg_wm_base` 对象；host 的 `ping()` 遍历它 */
            wmBase: Set<WaylandObjectId2<"xdg_wm_base">>;
            /**
             * 最近一次 `set_app_id` 的副本。窗口身份以每个 toplevel 的 `WindowRecord.appid` 为准
             *（xwayland-satellite 的所有 X11 窗口共用一个连接，app_id 各不相同）；
             * 这里只给剪贴板/拖拽这类没有窗口上下文的出口兜底。
             */
            appid?: string;
        };
        /** 窗口记录（`WindowsStore` 在本文件旁边的 `windows_store.ts`），`window.*` 的 fan-in 单写入点 */
        windows: WindowsApi;
    }
}

/**
 * 窗口几何下发：先发 `xdg_toplevel.configure`（states 按记录算），
 * 再发配套的 `xdg_surface.configure`（xdg_surface 要求一一对应）。
 */
/**
 * 键盘焦点挂在哪把 seat 上：`window.focus`/`window.blur` 没有 seat 参数，暂恒为 seat0
 * （B 批广播 seat1 之后这里要跟着桌面语义重新决策）。
 */
const FOCUS_SEAT = "seat0";

// ───────────── xdg_positioner：锚点/重力/约束 ─────────────

type KeyPoint = Parameters<typeof getRectKeyPoint>[1];

/** anchor 枚举 → anchor_rect 上被取的点 */
const ANCHOR_POINT: Record<number, KeyPoint> = {
    [getEnumValue("xdg_positioner.anchor", "none")]: "none",
    [getEnumValue("xdg_positioner.anchor", "top")]: "top",
    [getEnumValue("xdg_positioner.anchor", "bottom")]: "bottom",
    [getEnumValue("xdg_positioner.anchor", "left")]: "left",
    [getEnumValue("xdg_positioner.anchor", "right")]: "right",
    [getEnumValue("xdg_positioner.anchor", "top_left")]: "top_left",
    [getEnumValue("xdg_positioner.anchor", "top_right")]: "top_right",
    [getEnumValue("xdg_positioner.anchor", "bottom_left")]: "bottom_left",
    [getEnumValue("xdg_positioner.anchor", "bottom_right")]: "bottom_right",
};

/** gravity 指子 surface 相对锚点朝哪个方向摆，换成本 surface 上被对齐的那个点 */
const GRAVITY_POINT: Record<number, KeyPoint> = {
    [getEnumValue("xdg_positioner.gravity", "none")]: "none",
    [getEnumValue("xdg_positioner.gravity", "top")]: "bottom",
    [getEnumValue("xdg_positioner.gravity", "bottom")]: "top",
    [getEnumValue("xdg_positioner.gravity", "left")]: "right",
    [getEnumValue("xdg_positioner.gravity", "right")]: "left",
    [getEnumValue("xdg_positioner.gravity", "top_left")]: "bottom_right",
    [getEnumValue("xdg_positioner.gravity", "top_right")]: "bottom_left",
    [getEnumValue("xdg_positioner.gravity", "bottom_left")]: "top_right",
    [getEnumValue("xdg_positioner.gravity", "bottom_right")]: "top_left",
};

/** 绕轴翻转一个点（用于 constraint_adjustment 的 flip_x / flip_y） */
function flipPoint(p: KeyPoint, axis: "x" | "y"): KeyPoint {
    if (axis === "x") {
        if (p === "left") return "right";
        if (p === "right") return "left";
        if (p === "top_left") return "top_right";
        if (p === "top_right") return "top_left";
        if (p === "bottom_left") return "bottom_right";
        if (p === "bottom_right") return "bottom_left";
    } else {
        if (p === "top") return "bottom";
        if (p === "bottom") return "top";
        if (p === "top_left") return "bottom_left";
        if (p === "bottom_left") return "top_left";
        if (p === "top_right") return "bottom_right";
        if (p === "bottom_right") return "top_right";
    }
    return p;
}

/** xdg_positioner.constraint_adjustment 的位；resize_x/resize_y 未实现（保持原尺寸） */
const ADJ_SLIDE_X = 1;
const ADJ_SLIDE_Y = 2;
const ADJ_FLIP_X = 4;
const ADJ_FLIP_Y = 8;

/** 该 toplevel 的主 wl_surface —— 键盘焦点落在它上面；已解体的窗口返回 null */
function mainSurface(ctx: ModuleCtx, winId: WaylandWinId): SurfaceId | null {
    const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByToplevel(winId);
    if (xdgSurfaceId === undefined) return null;
    return ctx.domain.xdgSurface.getXdgSurface(xdgSurfaceId).surface;
}

/** 该 wl_surface 是否属于这个 toplevel（主 surface、subsurface 或它的 popup）。 */
function surfaceInToplevel(ctx: ModuleCtx, surface: SurfaceId, winId: WaylandWinId): boolean {
    const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByWlSurface(surface);
    if (xdgSurfaceId === undefined) return false;
    const root = ctx.domain.xdgSurface.rootXdgSurface(xdgSurfaceId);
    return ctx.domain.xdgSurface.getXdgSurfaceByToplevel(winId) === root;
}

/** 该 surface 所属的顶层窗口；popup/subsurface 会沿 root 找到 toplevel。 */
function toplevelOfSurface(ctx: ModuleCtx, surface: SurfaceId): WaylandWinId | undefined {
    let rootSurface = surface;
    for (;;) {
        const parent = ctx.core.subsurface.getParent(rootSurface);
        if (parent === undefined) break;
        rootSurface = parent;
    }
    const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByWlSurface(rootSurface);
    if (xdgSurfaceId === undefined) return undefined;
    const rootId = ctx.domain.xdgSurface.rootXdgSurface(xdgSurfaceId);
    const role = ctx.domain.xdgSurface.getXdgSurface(rootId).xdg_role;
    if (role === undefined) return undefined;
    return ctx.objects.get(role).protocol.name === "xdg_toplevel" ? (role as WaylandWinId) : undefined;
}

/**
 * 把窗口的帧率上限同步到它自己的 xdg surface（主 surface + 全部 popup）。
 * wl_subsurface 没有 xdg_surface，由 core 在回 frame callback 时沿父链继承。
 */
function applyWindowFrameRate(ctx: ModuleCtx, winId: WaylandWinId): void {
    const win = ctx.domain.windows.get(winId);
    const root = ctx.domain.xdgSurface.getXdgSurfaceByToplevel(winId);
    if (win === undefined || root === undefined) return;
    const pacing = ctx.domain.commitPacing;
    const apply = (xdgSurfaceId: WaylandObjectId2<"xdg_surface">) => {
        const surface = ctx.domain.xdgSurface.getXdgSurface(xdgSurfaceId).surface;
        if (win.frameRate === undefined) pacing.limits.delete(surface);
        else pacing.limits.set(surface, win.frameRate);
    };
    apply(root);
    for (const popup of ctx.domain.xdgSurface.getChildenDeepOnlyPopup(root)) apply(popup.id);
}

/**
 * 未 ack 的 configure serial 上限：正常客户端只会留最后一个；客户端长期不 ack 时丢掉最旧的，
 * 避免无界增长（被丢掉的旧 serial 再 ack 会按 invalid_serial 处理）。
 */
const MAX_PENDING_CONFIGURE_SERIALS = 16;

/**
 * 下发一次完整的 configure：先 role 事件（xdg_toplevel/xdg_popup.configure），
 * 再以唯一 serial 收尾 xdg_surface.configure。
 *
 * 客户端完成初始 commit 之前只记 pending、不发包——这是 xdg-shell 的硬性顺序，
 * 也是 Qt/KDE 客户端能正常 map popup 的前提（它们会丢弃初始 commit 前 / serial 0 的 configure）。
 * `now`：桌面命令用 sendNow（非请求上下文），commit 钩子里用 send（本批请求结束后统一 flush）。
 */
function sendConfigure(ctx: ModuleCtx, xdgSurfaceId: WaylandObjectId2<"xdg_surface">, now: boolean): void {
    const xdg = ctx.domain.xdgSurface;
    const s = xdg.getXdgSurface(xdgSurfaceId);
    if (s === undefined || s.xdg_role === undefined) return;
    if (!s.initialCommitDone) {
        s.configurePending = true;
        return;
    }
    const send: ModuleCtx["send"] = now ? ctx.sendNow : ctx.send;
    const role = s.xdg_role;
    if (ctx.objects.get(role).protocol.name === "xdg_popup") {
        const p = s.popupConfigure;
        if (p === undefined) return;
        // repositioned 必须在随后的 configure 序列之前发出；多次 reposition 只保证最后一次
        if (s.repositionToken !== undefined) {
            send(role as WaylandObjectId2<"xdg_popup">, "xdg_popup.repositioned", { token: s.repositionToken });
            s.repositionToken = undefined;
        }
        send(role as WaylandObjectId2<"xdg_popup">, "xdg_popup.configure", {
            x: p.x,
            y: p.y,
            width: p.width,
            height: p.height,
        });
    } else {
        const toplevelId = role as WaylandObjectId2<"xdg_toplevel">;
        const win = ctx.domain.windows.get(toplevelId);
        if (win === undefined) return;
        // 装饰模式是随 xdg configure 一起交付的状态：先发 decoration.configure，
        // 再由下面的 xdg_surface.configure 提供同一个 ack serial。
        const decoration = ctx.domain.decoration.takeConfigure(toplevelId);
        if (decoration !== undefined) {
            send(decoration.decoration, "zxdg_toplevel_decoration_v1.configure", { mode: decoration.mode });
        }
        const states: number[] = [];
        if (win.actived) states.push(getEnumValue("xdg_toplevel.state", "activated"));
        if (win.maximized) states.push(getEnumValue("xdg_toplevel.state", "maximized"));
        if (win.fullscreen) states.push(getEnumValue("xdg_toplevel.state", "fullscreen"));
        send(role as WaylandObjectId2<"xdg_toplevel">, "xdg_toplevel.configure", {
            width: win.box.width,
            height: win.box.height,
            states: new Uint32Array(states),
        });
    }
    const serial = xdg.nextConfigureSerial();
    s.pendingConfigureSerials.push(serial);
    if (s.pendingConfigureSerials.length > MAX_PENDING_CONFIGURE_SERIALS) s.pendingConfigureSerials.shift();
    send(xdgSurfaceId, "xdg_surface.configure", { serial });
    s.configurePending = false;
}

/** 窗口状态变化（focus/size/maximize…）后请求一次 configure；初始 commit 前会转成 pending */
function configureWin(ctx: ModuleCtx, winId: WaylandWinId): void {
    const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByToplevel(winId);
    if (xdgSurfaceId === undefined) return;
    sendConfigure(ctx, xdgSurfaceId, true);
}

/**
 * 按 positioner 算出 popup 相对父 xdg_surface 的位置（含 constraint_adjustment）。
 *
 * `get_popup` 与 `reposition` 共用：reposition 会丢弃旧 positioner 的参数，
 * 所以两条路径必须用同一套算法，否则重新定位后的位置会和首次弹出不一致。
 * 约束范围取根窗口（嵌套 popup 的可用区域是顶层窗口，不是父菜单本身）。
 */
function computePopupPosition(
    ctx: ModuleCtx,
    positionerData: DataOf<"xdg_positioner">,
    parentXdgSurfaceId: WaylandObjectId2<"xdg_surface">,
): { x: number; y: number; width: number; height: number } {
    const { width, height } = positionerData.size;

    const position = (anchorPointName: KeyPoint, popupPointName: KeyPoint) => {
        const anchorPoint = getRectKeyPoint(positionerData.anchor_rect, anchorPointName);
        const popupPoint = getRectKeyPoint({ x: 0, y: 0, width, height }, popupPointName);
        return {
            x: anchorPoint.x - popupPoint.x + positionerData.offset.x,
            y: anchorPoint.y - popupPoint.y + positionerData.offset.y,
        };
    };

    const anchorName = ANCHOR_POINT[positionerData.anchor] ?? "none";
    const gravityName = GRAVITY_POINT[positionerData.gravity] ?? "none";
    let pos = position(anchorName, gravityName);

    const parentAbs = ctx.domain.xdgSurface.absoluteOffset(parentXdgSurfaceId);
    const rootId = ctx.domain.xdgSurface.rootXdgSurface(parentXdgSurfaceId);
    const bounds = ctx.domain.xdgSurface.getReRect(rootId);
    const outsideX = (x: number) => x < 0 || x + width > bounds.w;
    const outsideY = (y: number) => y < 0 || y + height > bounds.h;

    const adj = positionerData.constraint_adjustment;
    // 优先级按协议：flip → slide → resize
    if (outsideX(parentAbs.x + pos.x) && adj & ADJ_FLIP_X) {
        const flipped = position(flipPoint(anchorName, "x"), flipPoint(gravityName, "x"));
        if (!outsideX(parentAbs.x + flipped.x)) pos = { ...pos, x: flipped.x };
    }
    if (outsideY(parentAbs.y + pos.y) && adj & ADJ_FLIP_Y) {
        const flipped = position(flipPoint(anchorName, "y"), flipPoint(gravityName, "y"));
        if (!outsideY(parentAbs.y + flipped.y)) pos = { ...pos, y: flipped.y };
    }
    if (adj & ADJ_SLIDE_X) {
        const absX = parentAbs.x + pos.x;
        pos.x = Math.min(Math.max(absX, 0), Math.max(0, bounds.w - width)) - parentAbs.x;
    }
    if (adj & ADJ_SLIDE_Y) {
        const absY = parentAbs.y + pos.y;
        pos.y = Math.min(Math.max(absY, 0), Math.max(0, bounds.h - height)) - parentAbs.y;
    }

    return { x: pos.x, y: pos.y, width, height };
}

/**
 * 初始 commit（无 buffer）后才允许 map：此时回一份 configure。
 * 之后的 commit 只在桌面改了状态（configurePending）时补发，避免同一状态反复 configure。
 */
function onSurfaceCommit(ctx: ModuleCtx, surfaceId: SurfaceId): void {
    const xdg = ctx.domain.xdgSurface;
    const xdgSurfaceId = xdg.getXdgSurfaceByWlSurface(surfaceId);
    if (xdgSurfaceId === undefined) return;
    const s = xdg.getXdgSurface(xdgSurfaceId);
    if (s.xdg_role === undefined) return;
    // popup 可能在窗口被限速之后才创建：它的首次 commit 也按根窗口的上限走，
    // 否则这个 popup 会按刷新率一直重绘。
    const rootRole = xdg.getXdgSurface(xdg.rootXdgSurface(xdgSurfaceId)).xdg_role;
    const rootIsToplevel = rootRole !== undefined && ctx.objects.get(rootRole).protocol.name === "xdg_toplevel";
    if (rootIsToplevel) {
        const fps = ctx.domain.windows.get(rootRole as WaylandWinId)?.frameRate;
        const pacing = ctx.domain.commitPacing;
        if (fps === undefined) pacing.limits.delete(surfaceId);
        else pacing.limits.set(surfaceId, fps);
    }
    const hasBuffer = ctx.objects.getOption(surfaceId)?.data.current.buffer != null;
    if (!s.initialCommitDone) {
        s.initialCommitDone = true;
        // 规范要求初始 commit 不带 buffer；真带了就直接算 map，这时候 configure 本来就在 map 之后
        if (hasBuffer) s.firstBufferDone = true;
        sendConfigure(ctx, xdgSurfaceId, false);
        return;
    }
    // 首次带 buffer 的提交才是 map。map 前下发的 configure 里如果带了
    // maximized/fullscreen，Chromium 会记住状态但不用它的宽高，之后也不再自己补一次；
    // 这里在 map 后再下发同一个 configure，客户端才会按最大化尺寸提交新 buffer。
    // 必须放到当前请求批次之后：Chromium 在 commit 的处理过程中收到的 configure
    // 会保持未 ack 状态，也不应用其中的尺寸（Electron 43 上能稳定复现）。
    if (!s.firstBufferDone && hasBuffer) {
        s.firstBufferDone = true;
        const isToplevel = ctx.objects.get(s.xdg_role).protocol.name === "xdg_toplevel";
        const win = isToplevel ? ctx.domain.windows.get(s.xdg_role as WaylandWinId) : undefined;
        if (win !== undefined && (win.maximized || win.fullscreen)) {
            queueMicrotask(() => sendConfigure(ctx, xdgSurfaceId, true));
            return;
        }
    }
    if (s.configurePending) sendConfigure(ctx, xdgSurfaceId, false);
}

/**
 * 对外出口。实现方是 `protocols/ext/xdg_shell.ts` 的 `domain.windows` initializer
 * ——它把 Store 调用转成 `ctx.client.emit`；`host/server.ts` 订阅这些事件做 fan-in，
 * 分配全局 `WinHandle` 后以 `window.*`（见 api.ts）转发给桌面。
 *
 * Store 与协议 handler 都不认识 server，改对外形状只动上面那一层接线。
 */
export interface WindowsSink {
    created(id: WaylandWinId, renderId: string): void;
    closed(id: WaylandWinId): void;
    appidChanged(id: WaylandWinId, appid: string): void;
    decoratedChanged(id: WaylandWinId, decorated: boolean): void;
    parentChanged(id: WaylandWinId, parent: WaylandWinId | undefined): void;
    modalChanged(id: WaylandWinId, modal: boolean): void;
    resized(id: WaylandWinId, width: number, height: number): void;
    startMove(id: WaylandWinId): void;
    maximized(id: WaylandWinId): void;
    unmaximized(id: WaylandWinId): void;
    fullscreened(id: WaylandWinId): void;
    unfullscreened(id: WaylandWinId): void;
    titleChanged(id: WaylandWinId, title: string): void;
}

/**
 * 窗口记录的唯一持有者。
 *
 * 状态与事件绑在同一次调用里，避免「发了事件但记录没改」这类不同步；
 * 桌面侧看到的 `window.*` 事件由 server fan-in 自本类的 sink。
 */
export class WindowsStore {
    #wins = new Map<WaylandWinId, WindowRecord>();
    #sink: WindowsSink;

    constructor(sink: WindowsSink) {
        this.#sink = sink;
    }

    /**
     * 活的 Map，只留给协议模块与 host 内部（`WindowsApi.wins` 契约）。
     */
    get wins(): Map<WaylandWinId, WindowRecord> {
        return this.#wins;
    }

    get(id: WaylandWinId): WindowRecord | undefined {
        return this.#wins.get(id);
    }

    /** xdg_surface.get_toplevel */
    created(id: WaylandWinId, renderId: string): void {
        this.#wins.set(id, {
            actived: false,
            box: { width: 0, height: 0 },
            appid: "",
            decorated: false,
            title: "",
            modal: false,
            minSize: { width: 0, height: 0 },
            maxSize: { width: 0, height: 0 },
            maximized: false,
            minimized: false,
            fullscreen: false,
            fullscreenRestoreMaximized: false,
        });
        this.#sink.created(id, renderId);
    }

    /**
     * 仅移除记录。destroy 流程里 xdg 侧清理必须夹在「移除记录」与「发关闭事件」之间——
     * `toplevelDestroyed` 会触发桌面可见的 `onToplevelRemove`，原顺序是
     * 记录删除 → onToplevelRemove → windowClosed，两者的先后桌面能观察到。
     */
    remove(id: WaylandWinId): void {
        this.#wins.delete(id);
    }

    /** 仅发关闭事件，须在 xdg 侧清理之后调用 */
    notifyClosed(id: WaylandWinId): void {
        this.#sink.closed(id);
    }

    setTitle(id: WaylandWinId, title: string): void {
        // 先发事件再改记录，顺序对桌面可观察
        this.#sink.titleChanged(id, title);
        const w = this.#wins.get(id);
        if (w) w.title = title;
    }

    /** 只改该窗口的身份：同一连接里的不同 toplevel 各有自己的 app_id */
    setAppid(id: WaylandWinId, appid: string): void {
        const w = this.#wins.get(id);
        if (w === undefined || w.appid === appid) return;
        // 先改记录再发事件：window.changed 的 payload 要自包含
        w.appid = appid;
        this.#sink.appidChanged(id, appid);
    }

    /** xdg-decoration 协商结果：桌面据此决定是否绘制自己的标题栏 */
    setDecorated(id: WaylandWinId, decorated: boolean): void {
        const w = this.#wins.get(id);
        if (w === undefined || w.decorated === decorated) return;
        w.decorated = decorated;
        this.#sink.decoratedChanged(id, decorated);
    }

    /** xdg_toplevel.set_parent —— 只改记录，层级/摆放由桌面决定 */
    setParent(id: WaylandWinId, parent: WaylandWinId | undefined): void {
        const w = this.#wins.get(id);
        if (w === undefined || w.parent === parent) return;
        w.parent = parent;
        this.#sink.parentChanged(id, parent);
    }

    /**
     * 父窗口销毁：子窗口按 xdg-shell 接到祖父窗口（没有祖父就取消父关系）。
     * 必须由调用方在父窗口记录删除之前调。
     */
    detachChildren(id: WaylandWinId): void {
        const grandparent = this.#wins.get(id)?.parent;
        for (const [childId, w] of this.#wins) {
            if (w.parent !== id) continue;
            w.parent = grandparent;
            this.#sink.parentChanged(childId, grandparent);
        }
    }

    /** xdg-dialog-v1 的模态提示；父窗口输入阻塞由桌面决定 */
    setModal(id: WaylandWinId, modal: boolean): void {
        const w = this.#wins.get(id);
        if (w === undefined || w.modal === modal) return;
        w.modal = modal;
        this.#sink.modalChanged(id, modal);
    }

    /**
     * set_min_size / set_max_size：0 表示该轴不限制。
     * 只改窗口记录（桌面在开始缩放时读 `WindowInfo.minSize/maxSize`），不发事件。
     */
    setSizeLimits(
        id: WaylandWinId,
        min?: { width: number; height: number },
        max?: { width: number; height: number },
    ): void {
        const w = this.#wins.get(id);
        if (w === undefined) return;
        if (min !== undefined) w.minSize = min;
        if (max !== undefined) w.maxSize = max;
    }

    /** xdg_surface.set_window_geometry —— 只通知，不改 box（box 由桌面命令维护） */
    resized(id: WaylandWinId, width: number, height: number): void {
        this.#sink.resized(id, width, height);
    }

    startMove(id: WaylandWinId): void {
        this.#sink.startMove(id);
    }

    /** 客户端请求最大化/取消最大化：先改记录再发事件，window.changed 的 states 才自包含 */
    setMaximized(id: WaylandWinId, maximized: boolean): void {
        const w = this.#wins.get(id);
        if (w) {
            w.maximized = maximized;
            // 全屏与最大化互斥：客户端从全屏里请求最大化时，configure 不再同时带两个状态
            if (maximized) {
                w.fullscreen = false;
                w.fullscreenRestoreMaximized = false;
            } else {
                // 显式取消最大化后，退出全屏也不再自动恢复最大化
                w.fullscreenRestoreMaximized = false;
            }
        }
        if (maximized) this.#sink.maximized(id);
        else this.#sink.unmaximized(id);
    }

    /** 客户端请求全屏/取消全屏：与最大化互斥，先改记录再发事件 */
    setFullscreen(id: WaylandWinId, fullscreen: boolean): void {
        const w = this.#wins.get(id);
        if (w) {
            if (fullscreen && !w.fullscreen) w.fullscreenRestoreMaximized = w.maximized;
            w.fullscreen = fullscreen;
            if (fullscreen) w.maximized = false;
            else if (w.fullscreenRestoreMaximized) {
                w.maximized = true;
                w.fullscreenRestoreMaximized = false;
            }
        }
        if (fullscreen) this.#sink.fullscreened(id);
        else this.#sink.unfullscreened(id);
    }
}

// ───────────── 域状态：xdg_surface 的 role、父子关系、几何 ─────────────
// xdg 自己造、自己用，经 `ctx.domain.xdgSurface` 暴露；对 wl_surface 只持有
// `wlSurfaceData` 实例（core 构造后由 host 注入），运行时反向依赖仍为零。

export class xdgSurfaceData {
    wl_surface: wlSurfaceData;

    xdg_surface: Record<
        WaylandObjectId2<"xdg_surface">,
        {
            surface: WaylandObjectId2<"wl_surface">;
            /**
             * 已生效的显式窗口几何（`set_window_geometry`），生效时已按 surface 子树边界裁剪。
             * 一旦设置就保持到下一次 `set_window_geometry` 生效，之后 surface 尺寸变化不再改它。
             */
            winGeo?: { x: number; y: number; w: number; h: number };
            /** `set_window_geometry` 的待生效值：双缓冲，主 surface 下一次提交时应用 */
            pendingWinGeo?: { x: number; y: number; w: number; h: number };
            offset: { x: number; y: number }; // 一般popup的才有
            xdg_role?: WaylandObjectId2<"xdg_toplevel" | "xdg_popup">;
            parent: WaylandObjectId2<"xdg_surface"> | undefined;
            children: WaylandObjectId2<"xdg_surface">[];
            /**
             * 客户端是否已完成该 xdg_surface 的「初始 commit（无 buffer）」。
             * 规范要求初始 commit 之后才能发 configure；Qt/KDE 会丢弃更早的 configure。
             */
            initialCommitDone: boolean;
            /** 是否提交过带 buffer 的首帧（map）；map 前的 configure 不能被所有客户端正确应用 */
            firstBufferDone?: boolean;
            /** 初始 commit 前桌面就可能改了状态（focus/setBox），先记下，等 commit 再发 */
            configurePending: boolean;
            /** 已下发、尚未 ack 的 configure serial（按发送顺序；ack 会一并消费更早的） */
            pendingConfigureSerials: number[];
            /**
             * 最近一次同步到渲染元素/桌面的有效几何。
             * 显式几何和 surface 子树包围盒两个来源都汇总到这里，避免重复写 DOM、重复发 `window.changed`。
             */
            appliedRect?: { x: number; y: number; w: number; h: number };
            /** popup 的初始 configure 参数，get_popup 时按 positioner 算好 */
            popupConfigure?: { x: number; y: number; width: number; height: number };
            /** 等待随下一次 popup configure 一起发出的 reposition token（只保留最后一次） */
            repositionToken?: number;
        }
    > = {};
    xdg_popup = new Map<WaylandObjectId2<"xdg_popup">, WaylandObjectId2<"xdg_surface">>();
    xdg_toplevel = new Map<WaylandObjectId2<"xdg_toplevel">, WaylandObjectId2<"xdg_surface">>();
    /**
     * seat 名 → 显式 popup grab 栈（父 popup 在前、topmost 在后）。
     * 同一 seat 只有一个 grab 生效；嵌套菜单会用子 popup 的 grab 覆盖，销毁后栈顶回落到父 popup。
     */
    private popupGrabs = new Map<
        string,
        { popupId: WaylandObjectId2<"xdg_popup">; xdgSurfaceId: WaylandObjectId2<"xdg_surface"> }[]
    >();
    /** 反向索引：commit 走 wl_surface id，靠它找回 xdg_surface */
    private byWlSurface = new Map<WaylandObjectId2<"wl_surface">, WaylandObjectId2<"xdg_surface">>();
    private render: renderTools;
    private idScope: (id: unknown) => string;
    /** core 的 subsurface 树与对象表：`hitTest` 的正向依赖（ext → core 允许） */
    private subsurface: SubSurfaceApi;
    private objects: ObjectApi;
    private ctx: ModuleCtx;
    constructor(ctx: ModuleCtx) {
        this.ctx = ctx;
        this.wl_surface = ctx.core.surface;
        this.render = this.wl_surface.render;
        this.idScope = this.wl_surface.idScope;
        this.subsurface = ctx.core.subsurface;
        this.objects = ctx.objects;
    }

    addXdgSurface(id: WaylandObjectId2<"xdg_surface">, wlSurface: WaylandObjectId2<"wl_surface">) {
        this.xdg_surface[id] = {
            surface: wlSurface,
            parent: undefined,
            children: [],
            offset: { x: 0, y: 0 },
            initialCommitDone: false,
            configurePending: false,
            pendingConfigureSerials: [],
        };
        this.byWlSurface.set(wlSurface, id);

        this.render.createXdgSurfaceEle(this.idScope(id), this.idScope(wlSurface));
    }
    getXdgSurfaceByWlSurface(id: WaylandObjectId2<"wl_surface">) {
        return this.byWlSurface.get(id);
    }
    /** 外部状态（如装饰模式）变化后请求一次 configure；初始 commit 前会转成 pending */
    requestConfigure(id: WaylandObjectId2<"xdg_surface">) {
        sendConfigure(this.ctx, id, true);
    }
    nextConfigureSerial() {
        // 与输入事件、ping 共用客户端级序列：客户端可能拿任意事件的 serial 做用户操作判定
        return this.ctx.domain.serial.next();
    }
    /** ack 只接受已下发的 serial；成功时一并消费更早的 configure（协议语义） */
    ackConfigure(id: WaylandObjectId2<"xdg_surface">, serial: number) {
        const s = this.getXdgSurface(id);
        if (s === undefined) return;
        const index = s.pendingConfigureSerials.indexOf(serial);
        if (index === -1) {
            this.ctx.postError("xdg_surface", id, "invalid_serial", `Unknown configure serial ${serial}`);
            return;
        }
        s.pendingConfigureSerials.splice(0, index + 1);
    }

    /** `xdg_popup.grab`：把 popup 压到该 seat 的 grab 栈顶 */
    grabPopup(seatName: string, popupId: WaylandObjectId2<"xdg_popup">, xdgSurfaceId: WaylandObjectId2<"xdg_surface">) {
        let list = this.popupGrabs.get(seatName);
        if (list === undefined) {
            list = [];
            this.popupGrabs.set(seatName, list);
        }
        const same = list.findIndex((g) => g.popupId === popupId);
        if (same >= 0) list.splice(same, 1);
        list.push({ popupId, xdgSurfaceId });
    }

    /** id 是否在 ancestorId 的子树里（含自身） */
    private inSubtree(id: WaylandObjectId2<"xdg_surface">, ancestorId: WaylandObjectId2<"xdg_surface">): boolean {
        let cur: WaylandObjectId2<"xdg_surface"> | undefined = id;
        while (cur !== undefined) {
            if (cur === ancestorId) return true;
            cur = this.xdg_surface[cur]?.parent;
        }
        return false;
    }

    /** 摘掉满足条件的 grab（topmost 先发 popup_done）；指针/失焦/销毁三个入口共用 */
    private dismissGrabs(
        where: (g: {
            popupId: WaylandObjectId2<"xdg_popup">;
            xdgSurfaceId: WaylandObjectId2<"xdg_surface">;
        }) => boolean,
        ctx: ModuleCtx,
    ) {
        for (const [seatName, list] of this.popupGrabs) {
            const kept: typeof list = [];
            const dismissed: typeof list = [];
            for (const g of list) (where(g) ? dismissed : kept).push(g);
            if (dismissed.length === 0) continue;
            if (kept.length === 0) this.popupGrabs.delete(seatName);
            else this.popupGrabs.set(seatName, kept);
            // 逆序：先关子菜单，再关父菜单
            for (const g of dismissed.toReversed()) ctx.sendNow(g.popupId, "xdg_popup.popup_done", {});
        }
    }

    /**
     * 指针按下时调用：关掉不再包含指针的 grabbing popup。
     * 命中父菜单内、子菜单外时只关子菜单；命中所有 popup 外时整条链关闭。
     */
    dismissGrabsForPointer(hit: HitTestResult | undefined, seatName: string, ctx: ModuleCtx) {
        if (!this.popupGrabs.has(seatName)) return;
        this.dismissGrabs((g) => hit === undefined || !this.inSubtree(hit.xdgSurface, g.xdgSurfaceId), ctx);
    }

    /** 窗口失焦/销毁：关掉属于该 toplevel 的全部 grabbing popup */
    dismissGrabsForWindow(winId: WaylandWinId, ctx: ModuleCtx) {
        const root = this.getXdgSurfaceByToplevel(winId);
        if (root === undefined) return;
        this.dismissGrabs((g) => this.rootXdgSurface(g.xdgSurfaceId) === root, ctx);
    }

    /** 删除 popup 时清掉它和它子树的 grab；子树里仍存活的 popup 会先收到 popup_done */
    private removePopupGrabs(
        popupId: WaylandObjectId2<"xdg_popup">,
        xdgSurfaceId: WaylandObjectId2<"xdg_surface">,
        ctx: ModuleCtx,
    ) {
        this.dismissGrabs((g) => g.xdgSurfaceId !== xdgSurfaceId && this.inSubtree(g.xdgSurfaceId, xdgSurfaceId), ctx);
        for (const [seatName, list] of this.popupGrabs) {
            const kept = list.filter((g) => g.popupId !== popupId);
            if (kept.length === 0) this.popupGrabs.delete(seatName);
            else this.popupGrabs.set(seatName, kept);
        }
    }
    getXdgSurface(id: WaylandObjectId2<"xdg_surface">) {
        return this.xdg_surface[id];
    }
    /** `xdg_surface.set_window_geometry`：双缓冲，主 surface 下一次提交时生效（见 `syncGeometryFromCommit`） */
    setWindowGeometry(id: WaylandObjectId2<"xdg_surface">, x: number, y: number, w: number, h: number) {
        this.xdg_surface[id].pendingWinGeo = { x, y, w, h };
    }
    /**
     * 只含“纯 subsurface”的子树：跳过本身是 xdg_surface 主 surface 的节点（popup 等）及其后代，
     * 也跳过客户端设成 desync 的独立覆盖层（Chromium 的 WaylandBubble）。
     * 同步模式的 subsurface 随父提交一起生效，才算窗口内容；其尺寸可以超出父 surface。
     */
    private getContentChildrenDeep(parent: WaylandObjectId2<"wl_surface">) {
        return this.subsurface.getChildrenDeep(parent).filter(({ id }) => {
            if (!this.subsurface.isSynchronized(id)) return false;
            let cur: WaylandObjectId2<"wl_surface"> | undefined = id;
            const seen = new Set<number>();
            while (cur !== undefined && cur !== parent && !seen.has(cur)) {
                seen.add(cur);
                if (this.byWlSurface.has(cur)) return false;
                cur = this.subsurface.getParent(cur);
            }
            return true;
        });
    }
    /**
     * 主 surface 与纯子 surface 的包围盒，surface-local 逻辑坐标。
     *
     * 缺省窗口几何包含 subsurface；协议明确 subsurface 可以超出父 surface、不被裁剪，
     * 所以这里取整棵纯子树的并集。客户端可能把 popup/覆盖层也做成 wl_subsurface，
     * 这类 xdg 根节点和 desync 覆盖层由 `getContentChildrenDeep` 过滤掉。
     * 主 surface 还没有 buffer（含 dmabuf 尚未生效）时返回 0，由调用方保留上一次有效几何。
     */
    getSurfaceBounds(id: WaylandObjectId2<"xdg_surface">) {
        const mainSurface = this.getXdgSurface(id).surface;
        const size = this.wl_surface.getWlSurface(mainSurface).size;
        if (size.w <= 0 || size.h <= 0) return { x: 0, y: 0, w: 0, h: 0 };

        let minX = 0;
        let minY = 0;
        let maxX = size.w;
        let maxY = size.h;
        for (const { offsetRect } of this.getContentChildrenDeep(mainSurface)) {
            minX = Math.min(minX, offsetRect.x);
            minY = Math.min(minY, offsetRect.y);
            maxX = Math.max(maxX, offsetRect.x + offsetRect.w);
            maxY = Math.max(maxY, offsetRect.y + offsetRect.h);
        }
        return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
    }
    /**
     * 显式几何按 surface 子树边界裁剪（xdg-shell 的 effective window geometry）；
     * 尚未 map、边界为空时保留声明值，交集为空时同样保留（与 wlroots 的兜底一致）。
     */
    private clampGeometry(
        geo: { x: number; y: number; w: number; h: number },
        bounds: { x: number; y: number; w: number; h: number },
    ) {
        if (bounds.w <= 0 || bounds.h <= 0) return { ...geo };
        const x1 = Math.max(geo.x, bounds.x);
        const y1 = Math.max(geo.y, bounds.y);
        const x2 = Math.min(geo.x + geo.w, bounds.x + bounds.w);
        const y2 = Math.min(geo.y + geo.h, bounds.y + bounds.h);
        if (x2 <= x1 || y2 <= y1) return { ...geo };
        return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    /** 有效几何变化时同步渲染元素；顶层窗口再广播一次 `window.changed`（矩形全量比较，含 x/y 偏移） */
    private applyGeometry(
        id: WaylandObjectId2<"xdg_surface">,
        rect: { x: number; y: number; w: number; h: number },
        ctx: ModuleCtx,
    ) {
        if (rect.w <= 0 || rect.h <= 0) return;
        const s = this.getXdgSurface(id);
        const prev = s.appliedRect;
        if (prev && prev.x === rect.x && prev.y === rect.y && prev.w === rect.w && prev.h === rect.h) return;
        s.appliedRect = rect;
        this.render.setXdgSurfaceGeo(this.idScope(id), rect.w, rect.h, rect.x, rect.y);
        const role = s.xdg_role;
        if (role !== undefined && this.objects.get(role).protocol.name === "xdg_toplevel") {
            ctx.domain.windows.resized(role as WaylandObjectId2<"xdg_toplevel">, rect.w, rect.h);
        }
    }
    /**
     * 一次提交（含它带动的同步子 surface）生效后更新几何：
     * - 主 surface 提交时应用挂起的显式几何，并按子树边界裁剪；
     * - 显式几何一旦生效就不再随 surface 变化（协议规定）；
     * - 从未设置过时，每次提交都重算 surface+subsurface 包围盒（动态更新）。
     */
    syncGeometryFromCommit(committedSurface: SurfaceId, ctx: ModuleCtx) {
        let cur: SurfaceId | undefined = committedSurface;
        const seen = new Set<number>();
        let id: WaylandObjectId2<"xdg_surface"> | undefined;
        while (cur !== undefined && !seen.has(cur)) {
            seen.add(cur);
            id = this.byWlSurface.get(cur);
            if (id !== undefined) break;
            cur = this.subsurface.getParent(cur);
        }
        if (id === undefined) return;
        const s = this.getXdgSurface(id);
        if (s === undefined || s.xdg_role === undefined) return;

        if (s.pendingWinGeo !== undefined && s.surface === committedSurface) {
            s.winGeo = this.clampGeometry(s.pendingWinGeo, this.getSurfaceBounds(id));
            s.pendingWinGeo = undefined;
        }
        if (s.winGeo !== undefined) {
            this.applyGeometry(id, s.winGeo, ctx);
            return;
        }
        // 挂起的显式几何等它自己的主 surface 提交；子树里的其它提交先不要冒充窗口尺寸
        if (s.pendingWinGeo !== undefined) return;
        this.applyGeometry(id, this.getSurfaceBounds(id), ctx);
    }
    getXdgSurfaceByToplevel(id: WaylandObjectId2<"xdg_toplevel">) {
        return this.xdg_toplevel.get(id);
    }
    toplevelOfSurface(surface: SurfaceId): WaylandWinId | undefined {
        return toplevelOfSurface(this.ctx, surface);
    }
    getXdgSurfaceByPopup(id: WaylandObjectId2<"xdg_popup">) {
        return this.xdg_popup.get(id);
    }
    setRelation(parent: WaylandObjectId2<"xdg_surface">, child: WaylandObjectId2<"xdg_surface">) {
        this.xdg_surface[child].parent = parent;
        this.xdg_surface[parent].children.push(child);
    }
    rmRelation(parent: WaylandObjectId2<"xdg_surface">, child: WaylandObjectId2<"xdg_surface">) {
        this.xdg_surface[child].parent = undefined;
        this.xdg_surface[parent].children = this.xdg_surface[parent].children.filter((c) => c !== child);
    }
    /** 有效窗口几何：显式 `winGeo` 优先；从未设置时取主 surface 与纯子 surface 的并集 */
    getXdgSurfaceRect(id: WaylandObjectId2<"xdg_surface">) {
        const s = this.getXdgSurface(id);
        if (s.winGeo !== undefined) return s.winGeo;
        const bounds = this.getSurfaceBounds(id);
        // 主 surface 暂无 buffer（dmabuf 还没生效/正在 unmap）时保留上一次有效几何，
        // 不要把正在提交的 popup/subsurface 当成窗口尺寸。
        if (bounds.w > 0 && bounds.h > 0) return bounds;
        return s.appliedRect ?? bounds;
    }
    /** 获取xdgsurface窗口大小 */
    getReRect(id: WaylandObjectId2<"xdg_surface">) {
        const rect = this.getXdgSurfaceRect(id);
        return { w: rect.w, h: rect.h };
    }
    setAsToplevel(id: WaylandObjectId2<"xdg_surface">, toplevelId: WaylandObjectId2<"xdg_toplevel">) {
        this.wl_surface.setWlSurfaceRole(this.getXdgSurface(id).surface, "toplevel");
        this.xdg_toplevel.set(toplevelId, id);
        this.xdg_surface[id].xdg_role = toplevelId;

        this.render.asToplevel(this.idScope(id));
    }
    setAsPopup(
        id: WaylandObjectId2<"xdg_surface">,
        popupId: WaylandObjectId2<"xdg_popup">,
        parent: WaylandObjectId2<"xdg_surface">,
    ) {
        this.wl_surface.setWlSurfaceRole(this.getXdgSurface(id).surface, "popup");
        this.xdg_popup.set(popupId, id);
        this.xdg_surface[id].xdg_role = popupId;
        this.setRelation(parent, id);

        this.render.addPopupToXdgSurface(this.idScope(id), this.idScope(parent));
    }
    setOffset(id: WaylandObjectId2<"xdg_surface">, x: number, y: number) {
        this.getXdgSurface(id).offset.x = x;
        this.getXdgSurface(id).offset.y = y;

        this.render.setPopupPosi(this.idScope(id), x, y);
    }
    /** xdg_surface 在窗口元素（顶层窗口几何原点）坐标系里的偏移：父链 offset 累加 */
    absoluteOffset(id: WaylandObjectId2<"xdg_surface">): { x: number; y: number } {
        const info = this.getXdgSurface(id);
        if (!info.parent) return { x: 0, y: 0 };
        const parent = this.absoluteOffset(info.parent);
        return { x: parent.x + info.offset.x, y: parent.y + info.offset.y };
    }
    /** 沿 parent 链找到顶层 xdg_surface（popup 的约束范围以它为界） */
    rootXdgSurface(id: WaylandObjectId2<"xdg_surface">): WaylandObjectId2<"xdg_surface"> {
        const info = this.getXdgSurface(id);
        if (!info.parent) return id;
        return this.rootXdgSurface(info.parent);
    }
    /** 连接断开：客户端不会再发 destroy 请求，主动撤掉该连接的全部 xdg 元素 */
    destroyAll(): void {
        const ids = Object.keys(this.xdg_surface) as unknown as WaylandObjectId2<"xdg_surface">[];
        for (const id of ids) {
            const info = this.xdg_surface[id];
            const role = info?.xdg_role;
            const type =
                role !== undefined && this.objects.getOption(role)?.protocol.name === "xdg_popup"
                    ? "popup"
                    : "toplevel";
            this.xdgSurfaceDestroyed(id, type);
        }
        this.xdg_popup.clear();
        this.xdg_toplevel.clear();
        this.popupGrabs.clear();
        this.byWlSurface.clear();
    }
    xdgSurfaceDestroyed(xdgSurfaceId: WaylandObjectId2<"xdg_surface">, type: "toplevel" | "popup") {
        const surface = this.xdg_surface[xdgSurfaceId]?.surface;
        if (surface !== undefined && this.byWlSurface.get(surface) === xdgSurfaceId) {
            this.byWlSurface.delete(surface);
        }
        delete this.xdg_surface[xdgSurfaceId];

        this.render.destroyXdgSurfaceEle(this.idScope(xdgSurfaceId), type);
    }
    popupDestroyed(popupId: WaylandObjectId2<"xdg_popup">, ctx: ModuleCtx) {
        const id = this.xdg_popup.get(popupId);
        if (id === undefined) {
            return;
        }
        // popup 的根 surface、它的 subsurface 子树和嵌套 popup 都算它的一部分：
        // 隐式 grab 落在 subsurface 上时，只比对根 surface 会漏掉，grab 会一直留着。
        const surfaces = this.surfaceTree(id);
        for (const seat of ctx.domain.seat.all()) {
            if (seat.pointerGrab !== undefined && seat.pointerGrab.buttons.size > 0) {
                if (surfaces.has(seat.pointerGrab.surface))
                    ctx.core.endPointerGrabForSurfaces([seat.pointerGrab.surface]);
            }
            if (seat.pointerFocus !== null && surfaces.has(seat.pointerFocus)) ctx.core.leavePointer(seat.name);
            if (seat.keyboardFocus !== null && surfaces.has(seat.keyboardFocus))
                ctx.core.focusKeyboard(null, seat.name);
        }
        this.removePopupGrabs(popupId, id, ctx);
        const xdgSurface = this.getXdgSurface(id);
        const parent = xdgSurface.parent;
        if (parent) {
            this.rmRelation(parent, id);
        }
        this.xdgSurfaceDestroyed(id, "popup");
        this.xdg_popup.delete(popupId);
    }
    /** xdg_surface 及其后代 popup 拥有的全部 wl_surface（根 + subsurface 子树） */
    private surfaceTree(id: WaylandObjectId2<"xdg_surface">): Set<SurfaceId> {
        const out = new Set<SurfaceId>();
        const walkXdg = (xdgId: WaylandObjectId2<"xdg_surface">) => {
            const info = this.xdg_surface[xdgId];
            if (info === undefined) return;
            out.add(info.surface);
            for (const child of this.subsurface.getChildrenDeep(info.surface)) out.add(child.id);
            for (const child of info.children) walkXdg(child);
        };
        walkXdg(id);
        return out;
    }
    toplevelDestroyed(toplevelId: WaylandObjectId2<"xdg_toplevel">) {
        const id = this.xdg_toplevel.get(toplevelId);
        if (id === undefined) {
            return;
        }
        const xdgSurface = this.getXdgSurface(id);
        const parent = xdgSurface.parent;
        if (parent) {
            this.rmRelation(parent, id);
        }
        this.xdgSurfaceDestroyed(id, "toplevel");
        this.xdg_toplevel.delete(toplevelId);
    }
    getChildenDeepOnlyPopup(parent: WaylandObjectId2<"xdg_surface">) {
        const children: {
            id: WaylandObjectId2<"xdg_surface">;
            offset: { x: number; y: number };
            size: { w: number; h: number };
        }[] = [];
        // 深度优先：父 popup 在前、子 popup 在后；hitTest 反向遍历，子菜单（更上层）先命中。
        // offset 用 absoluteOffset 合并父链，坐标系与顶层 xdg_surface 一致。
        const walk = (parentId: WaylandObjectId2<"xdg_surface">) => {
            for (const c of this.xdg_surface[parentId].children) {
                if (this.wl_surface.getWlSurface(this.getXdgSurface(c).surface).role !== "popup") continue;
                children.push({
                    id: c,
                    offset: this.absoluteOffset(c),
                    size: this.getReRect(c),
                });
                walk(c);
            }
        };
        walk(parent);
        return children;
    }

    /**
     * 指针命中检测（`ctx.domain.xdgSurface.hitTest` 的实现，纯几何）：
     * xdg 几何 + popup 树 + subsurface + input region。
     * 只做几何；焦点转移与 enter/leave 的协议动作在 `protocols/core/wayland.ts` 的 `input.pointer`。
     * 没命中任何 surface 时返回 undefined —— 此时**不发 leave**（见 core 的 todo）。
     */
    hitTest(winId: WaylandWinId, p: { x: number; y: number }, hold?: SurfaceId): HitTestResult | undefined {
        const xdgSurfaceId = this.getXdgSurfaceByToplevel(winId);
        if (xdgSurfaceId === undefined) return undefined;
        const { x, y } = p;

        // 隐式 grab：焦点固定在 hold 上，不按几何/input region 判定，只把坐标换算到它的局部坐标系
        if (hold !== undefined) {
            const candidates: {
                id: WaylandObjectId2<"xdg_surface">;
                offset: { x: number; y: number };
                role: "main" | "popup";
            }[] = [{ id: xdgSurfaceId, offset: { x: 0, y: 0 }, role: "main" }];
            for (const popup of this.getChildenDeepOnlyPopup(xdgSurfaceId)) {
                candidates.push({ id: popup.id, offset: popup.offset, role: "popup" });
            }
            for (const candidate of candidates) {
                const info = this.getXdgSurface(candidate.id);
                if (info === undefined) continue;
                const mainSurfaceId = info.surface;
                const selfOffset = info.winGeo ?? { x: 0, y: 0 };
                const surfaces = [
                    { id: mainSurfaceId, offsetRect: { x: 0, y: 0 } },
                    ...this.subsurface.getChildrenDeep(mainSurfaceId),
                ];
                for (const s of surfaces) {
                    if (s.id !== hold) continue;
                    return {
                        surface: hold,
                        xdgSurface: candidate.id,
                        x: x - (s.offsetRect.x - selfOffset.x + candidate.offset.x),
                        y: y - (s.offsetRect.y - selfOffset.y + candidate.offset.y),
                        role: candidate.role,
                    };
                }
            }
            return undefined;
        }

        // 获取在哪个xdgsurface上，并区分surface还是popup
        let inXdgSurface: WaylandObjectId2<"xdg_surface"> | undefined;
        /** 相对于主xdgsurface坐标，适用于popup */
        const xdgSurfaceOffset = { x: 0, y: 0 };
        let reasonSurfaceType: "main" | "popup" | null = null;
        for (const { id: p, offset, size } of this.getChildenDeepOnlyPopup(xdgSurfaceId).toReversed()) {
            const offsetX = offset.x;
            const offsetY = offset.y;
            const offsetX1 = offset.x + size.w;
            const offsetY1 = offset.y + size.h;
            if (x >= offsetX && x < offsetX1 && y >= offsetY && y < offsetY1) {
                inXdgSurface = p;
                xdgSurfaceOffset.x = offset.x;
                xdgSurfaceOffset.y = offset.y;
                reasonSurfaceType = "popup";
                break;
            }
        }
        if (!inXdgSurface) {
            if (x >= 0 && x < this.getReRect(xdgSurfaceId).w && y >= 0 && y < this.getReRect(xdgSurfaceId).h) {
                inXdgSurface = xdgSurfaceId;
                xdgSurfaceOffset.x = 0;
                xdgSurfaceOffset.y = 0;
                reasonSurfaceType = "main";
            } else {
                return undefined;
            }
        }
        // 获取与xdgsurface相关的所有surface，比如子表面
        const surfaces: {
            id: WaylandObjectId2<"wl_surface">;
            /** 相对于主surface坐标 */
            offsetRect: { x: number; y: number; w: number; h: number };
        }[] = [];
        const mainSurfaceId = this.getXdgSurface(inXdgSurface).surface;
        // 主 surface 尺寸：自家 `wl_surface` 域（原 host 的 getMainSurfaceRect 等价内联）
        const rel = this.wl_surface.getWlSurface(mainSurfaceId).size;
        const { winGeo: selfOffset = { x: 0, y: 0 } } = this.getXdgSurface(inXdgSurface);
        surfaces.push({ id: mainSurfaceId, offsetRect: { x: 0, y: 0, w: rel.w, h: rel.h } });
        surfaces.push(...this.subsurface.getChildrenDeep(mainSurfaceId));

        let inSurface: { id: WaylandObjectId2<"wl_surface">; x: number; y: number } | undefined;
        let canSend = false;
        for (const { id: s, offsetRect } of surfaces.toReversed()) {
            const offsetX = offsetRect.x - selfOffset.x + xdgSurfaceOffset.x;
            const offsetY = offsetRect.y - selfOffset.y + xdgSurfaceOffset.y;
            const offsetX1 = offsetRect.x + offsetRect.w - selfOffset.x + xdgSurfaceOffset.x;
            const offsetY1 = offsetRect.y + offsetRect.h - selfOffset.y + xdgSurfaceOffset.y;
            if (x >= offsetX && x < offsetX1 && y >= offsetY && y < offsetY1) {
                const nx = x - offsetX;
                const ny = y - offsetY;

                const surfaceInputRegion = this.objects.get<"wl_surface">(s).data.current.inputRegion;
                if (surfaceInputRegion) {
                    for (const r of surfaceInputRegion) {
                        if (nx >= r.x && nx < r.x + r.width && ny >= r.y && ny < r.y + r.height) {
                            if (r.type === "+") {
                                canSend = true;
                            } else {
                                canSend = false;
                                break;
                            }
                        }
                    }
                } else canSend = true;

                if (canSend) {
                    inSurface = { id: s, x: nx, y: ny };
                    break;
                }
            }
        }

        if (inSurface) {
            return {
                surface: inSurface.id,
                xdgSurface: inXdgSurface,
                x: inSurface.x,
                y: inSurface.y,
                role: reasonSurfaceType ?? "main",
            };
        }
        // 普通 hover 移出所有窗口仍需桌面主动通知（sendPointerLeave）：桌面只按命中发 input.pointer，
        // 指针落到桌面 UI/窗口外时 server 收不到事件，焦点会悬挂。隐式 grab 结束后的 leave 已由
        // core 的 clearPointerFocus 处理；这里保持纯几何语义（没命中就 undefined）。
        return undefined;
    }
}

export const xdgShellModule = defineModule({
    name: "xdg-shell",
    /** `ctx.domain.xdgSurface` 的实例；构造时吃 core 提供的 `ctx.core.surface`（装配先跑完 core 两趟） */
    domain: {
        xdgSurface: (ctx) => new xdgSurfaceData(ctx),
        xdg: () => ({ wmBase: new Set(), appid: undefined }),
        /**
         * 窗口记录 + `window.*` 的 fan-in 单写入点（原 `state/windows_store.ts`）。
         * 回调方向不是 `actions`（那是桌面→wayland 的命令入口），是 `ctx.client.emit`——
         * `host/server.ts` 订阅后 fan-in 成 `window.*`。原 host 里那段 7 行适配层移到这里。
         */
        windows: (ctx) =>
            new WindowsStore({
                created: (wid, renderId) => ctx.client.emit("windowCreated", wid, renderId),
                closed: (wid) => ctx.client.emit("windowClosed", wid),
                appidChanged: (wid, appid) => ctx.client.emit("windowAppid", wid, appid),
                decoratedChanged: (wid, decorated) => ctx.client.emit("windowDecorated", wid, decorated),
                parentChanged: (wid, parent) => ctx.client.emit("windowParent", wid, parent),
                modalChanged: (wid, modal) => ctx.client.emit("windowModal", wid, modal),
                resized: (wid, width, height) => ctx.client.emit("windowResized", wid, width, height),
                startMove: (wid) => ctx.client.emit("windowStartMove", wid),
                maximized: (wid) => ctx.client.emit("windowMaximized", wid),
                unmaximized: (wid) => ctx.client.emit("windowUnMaximized", wid),
                fullscreened: (wid) => ctx.client.emit("windowFullscreen", wid),
                unfullscreened: (wid) => ctx.client.emit("windowUnFullscreen", wid),
                titleChanged: (wid, title) => ctx.client.emit("title", wid, title),
            }),
    },
    /** 原先是 core `wl_registry.bind` 里的硬编码分支（带 TODO），现在走通用的 onBind */
    globals: [
        {
            name: "xdg_wm_base",
            onBind: (msg, ctx) => {
                const id = msg.id as WaylandObjectId2<"xdg_wm_base">;
                ctx.domain.xdg.wmBase.add(id);
                ctx.objects.setData(id, { pingSerials: new Map() });
            },
        },
    ],
    hooks: {
        /**
         * 每个 wl_surface.commit 都会到达（含无 buffer 的初始 commit）：
         * 初始 commit 回 xdg configure，之后的 commit 只在状态 pending 时补发。
         */
        onCommit: (surfaceId, _sizeChanged, ctx) => {
            onSurfaceCommit(ctx, surfaceId);
        },
        /**
         * 整棵子树的状态都已生效后再同步窗口几何：
         * 显式 `set_window_geometry` 在这里真正生效，缺省几何按 surface+subsurface 包围盒重算。
         */
        onCommitSettled: (surfaceId, ctx) => {
            ctx.domain.xdgSurface.syncGeometryFromCommit(surfaceId, ctx);
        },
        /** 真正合成了新像素才通知桌面；静态窗口不会持续产生 window.frame */
        onFrame: (surfaceId, _canvas, _pending, ctx) => {
            const winId = toplevelOfSurface(ctx, surfaceId);
            if (winId !== undefined) ctx.client.emit("windowFrame", winId);
            return undefined;
        },
    },
    requests: {
        "xdg_wm_base.get_xdg_surface": (x, ctx) => {
            const surfaceId = waylandObjectId(x.args.surface, "wl_surface");
            ctx.domain.xdgSurface.addXdgSurface(x.args.id, surfaceId);
        },
        "xdg_wm_base.create_positioner": (x, ctx) => {
            const thisObj = ctx.objects.get(x.args.id);
            thisObj.data = {
                size: { width: 0, height: 0 },
                anchor_rect: { x: 0, y: 0, width: 0, height: 0 },
                anchor: getEnumValue("xdg_positioner.anchor", "none"),
                gravity: getEnumValue("xdg_positioner.gravity", "none"),
                constraint_adjustment: getEnumValue("xdg_positioner.constraint_adjustment", "none"),
                offset: { x: 0, y: 0 },
                parent_size: { parent_width: 0, parent_height: 0 },
                reactive: false,
            };
        },
        "xdg_wm_base.pong": (x, ctx) => {
            const thisObj = ctx.objects.get(x.id);
            const p = thisObj.data.pingSerials.get(x.args.serial);
            p?.();
            thisObj.data.pingSerials.delete(x.args.serial);
        },
        "xdg_wm_base.destroy": (x, ctx) => {
            ctx.domain.xdg.wmBase.delete(x.id);
        },
        "xdg_positioner.set_size": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.size = x.args;
        },
        "xdg_positioner.set_anchor_rect": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.anchor_rect = x.args;
        },
        "xdg_positioner.set_anchor": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.anchor = x.args.anchor;
        },
        "xdg_positioner.set_gravity": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.gravity = x.args.gravity;
        },
        "xdg_positioner.set_constraint_adjustment": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.constraint_adjustment = x.args.constraint_adjustment;
        },
        "xdg_positioner.set_offset": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.offset = x.args;
        },
        "xdg_positioner.set_parent_size": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.parent_size = x.args;
        },
        "xdg_positioner.set_parent_configure": (x, ctx) => {
            // 定位算法当前不依赖父 configure 的历史状态，但 serial 仍要收下（协议调用是合法的）
            ctx.objects.get(x.id).data.parent_configure = x.args.serial;
        },
        "xdg_positioner.set_reactive": (x, ctx) => {
            const pData = ctx.objects.get(x.id).data;
            pData.reactive = true;
        },
        "xdg_surface.get_toplevel": (x, ctx) => {
            const xid = x.id;
            const toplevelId = x.args.id;
            ctx.sendNow(toplevelId, "xdg_toplevel.wm_capabilities", {
                capabilities: new Uint32Array([
                    getEnumValue("xdg_toplevel.wm_capabilities", "minimize"),
                    getEnumValue("xdg_toplevel.wm_capabilities", "maximize"),
                    getEnumValue("xdg_toplevel.wm_capabilities", "fullscreen"),
                ]),
            });
            const outerBounds = ctx.client.surfaceBounds() || { width: 800, height: 600 };
            ctx.send(toplevelId, "xdg_toplevel.configure_bounds", {
                width: outerBounds.width,
                height: outerBounds.height,
            });
            ctx.domain.xdgSurface.setAsToplevel(xid, toplevelId);
            ctx.domain.windows.created(toplevelId, ctx.core.surface.idScope(xid));
        },
        "xdg_surface.set_window_geometry": (x, ctx) => {
            const thisXdgSurface = ctx.domain.xdgSurface.getXdgSurface(x.id);
            if (thisXdgSurface === undefined) return;
            // xdg-shell：set_window_geometry 只能在 role 构造后调用
            if (thisXdgSurface.xdg_role === undefined) {
                ctx.postError("xdg_surface", x.id, "not_constructed", "xdg_surface must have a role");
                return;
            }
            if (x.args.width <= 0 || x.args.height <= 0) {
                ctx.postError("xdg_surface", x.id, "invalid_size", "Tried to set invalid xdg-surface geometry");
                return;
            }
            // 双缓冲：请求本身只记 pending，主 surface 下一次提交时才生效并广播
            ctx.domain.xdgSurface.setWindowGeometry(x.id, x.args.x, x.args.y, x.args.width, x.args.height);
        },
        "xdg_surface.get_popup": (x, ctx) => {
            const xid = x.id;
            const popupId = x.args.id;
            const parentXdgSurfaceId = waylandObjectId(x.args.parent, "xdg_surface");
            if (!parentXdgSurfaceId) {
                console.error("No parent for popup");
                return;
            }

            const positioner = ctx.objects.get(waylandObjectId(x.args.positioner, "xdg_positioner"));
            const rect = computePopupPosition(ctx, positioner.data, parentXdgSurfaceId);

            const xdgSurfaceM = ctx.domain.xdgSurface;
            xdgSurfaceM.setAsPopup(xid, popupId, parentXdgSurfaceId);
            xdgSurfaceM.setOffset(xid, rect.x, rect.y);

            // 初始 commit 后才发 configure（Qt/KDE 只认那时机的 configure）
            xdgSurfaceM.getXdgSurface(xid).popupConfigure = {
                x: Math.floor(rect.x),
                y: Math.floor(rect.y),
                width: rect.width,
                height: rect.height,
            };
        },
        "xdg_surface.ack_configure": (x, ctx) => {
            ctx.domain.xdgSurface.ackConfigure(x.id, x.args.serial);
        },
        "xdg_popup.grab": (x, ctx) => {
            const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByPopup(x.id);
            if (xdgSurfaceId === undefined) return;
            const seat = ctx.domain.seat.get(x.args.seat);
            if (seat === undefined) return;
            // grab 必须由用户按键（serial）触发；拒绝时按协议立即 popup_done
            if (!ctx.domain.seat.isUserActionSerial(seat, x.args.serial)) {
                ctx.sendNow(x.id, "xdg_popup.popup_done", {});
                return;
            }
            ctx.domain.xdgSurface.grabPopup(seat.name, x.id, xdgSurfaceId);
        },
        "xdg_popup.reposition": (x, ctx) => {
            const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByPopup(x.id);
            if (xdgSurfaceId === undefined) return;
            const xdgSurface = ctx.domain.xdgSurface.getXdgSurface(xdgSurfaceId);
            const parent = xdgSurface.parent;
            // popup 一定挂在某个 xdg_surface 下；没有父节点说明状态已不完整，忽略
            if (parent === undefined) return;

            // 旧 positioner 的参数全部作废，按新的 positioner 重算位置与尺寸
            const positioner = ctx.objects.get(x.args.positioner);
            const rect = computePopupPosition(ctx, positioner.data, parent);
            ctx.domain.xdgSurface.setOffset(xdgSurfaceId, rect.x, rect.y);
            xdgSurface.popupConfigure = {
                x: Math.floor(rect.x),
                y: Math.floor(rect.y),
                width: rect.width,
                height: rect.height,
            };
            // repositioned 必须与 configure 序列一起发出；初始 commit 前先排队，只保留最后一次
            xdgSurface.repositionToken = x.args.token;
            ctx.domain.xdgSurface.requestConfigure(xdgSurfaceId);
        },
        "xdg_popup.destroy": (x, ctx) => {
            const xid = x.id;
            const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByPopup(xid);
            if (xdgSurfaceId === undefined) return;
            ctx.domain.xdgSurface.popupDestroyed(xid, ctx);
        },
        "xdg_toplevel.set_parent": (x, ctx) => {
            const parent = x.args.parent as WaylandWinId | undefined;
            if (parent !== undefined) {
                // 规范：父窗口不能是自己或自己的后代，否则 invalid_parent
                let cur: WaylandWinId | undefined = parent;
                while (cur !== undefined) {
                    if (cur === x.id) {
                        ctx.postError("xdg_toplevel", x.id, "invalid_parent");
                        return;
                    }
                    cur = ctx.domain.windows.get(cur)?.parent;
                }
            }
            ctx.domain.windows.setParent(x.id, parent);
        },
        "xdg_toplevel.set_app_id": (x, ctx) => {
            // 窗口身份按 toplevel 存：xwayland-satellite 用一个连接承载所有 X11 窗口，
            // 每个窗口的 WM_CLASS 不同，按连接只留一个会让任务栏把所有 X11 应用并成一个图标
            ctx.domain.windows.setAppid(x.id, x.args.app_id);
            // 连接级副本仅供剪贴板/拖拽等无窗口上下文的出口使用
            ctx.domain.xdg.appid = x.args.app_id;
        },
        "xdg_toplevel.set_title": (x, ctx) => {
            ctx.domain.windows.setTitle(x.id, x.args.title);
        },
        "xdg_toplevel.set_min_size": (x, ctx) => {
            if (x.args.width < 0 || x.args.height < 0) {
                ctx.postError("xdg_toplevel", x.id, "invalid_size");
                return;
            }
            const max = ctx.domain.windows.get(x.id)?.maxSize;
            if (max !== undefined && (max.width !== 0 || max.height !== 0)) {
                if ((max.width !== 0 && x.args.width > max.width) || (max.height !== 0 && x.args.height > max.height)) {
                    ctx.postError("xdg_toplevel", x.id, "invalid_size");
                    return;
                }
            }
            ctx.domain.windows.setSizeLimits(x.id, { width: x.args.width, height: x.args.height });
        },
        "xdg_toplevel.set_max_size": (x, ctx) => {
            if (x.args.width < 0 || x.args.height < 0) {
                ctx.postError("xdg_toplevel", x.id, "invalid_size");
                return;
            }
            const min = ctx.domain.windows.get(x.id)?.minSize;
            if (min !== undefined) {
                if (
                    (x.args.width !== 0 && min.width > x.args.width) ||
                    (x.args.height !== 0 && min.height > x.args.height)
                ) {
                    ctx.postError("xdg_toplevel", x.id, "invalid_size");
                    return;
                }
            }
            ctx.domain.windows.setSizeLimits(x.id, undefined, { width: x.args.width, height: x.args.height });
        },
        "xdg_toplevel.move": (x, ctx) => {
            const seat = ctx.domain.seat.get(x.args.seat);
            // 移动必须由用户按键触发；serial 不是最近下发的按键 serial 时忽略（协议允许）
            if (seat === undefined || !ctx.domain.seat.isUserActionSerial(seat, x.args.serial)) return;
            ctx.domain.windows.startMove(x.id);
        },
        "xdg_toplevel.set_maximized": (x, ctx) => {
            ctx.domain.windows.setMaximized(x.id, true);
        },
        "xdg_toplevel.unset_maximized": (x, ctx) => {
            ctx.domain.windows.setMaximized(x.id, false);
        },
        "xdg_toplevel.set_fullscreen": (x, ctx) => {
            // 单屏实现：忽略 output 参数，桌面按整块输出摆放窗口
            ctx.domain.windows.setFullscreen(x.id, true);
        },
        "xdg_toplevel.unset_fullscreen": (x, ctx) => {
            ctx.domain.windows.setFullscreen(x.id, false);
        },
        "xdg_toplevel.destroy": (x, ctx) => {
            const xdgSurfaceId = ctx.domain.xdgSurface.getXdgSurfaceByToplevel(x.id);
            if (xdgSurfaceId === undefined) return;
            // 窗口销毁是 server 已知的收尾点：grab 补 release，pointer/keyboard 焦点立即离开。
            // 此时 wl_surface 可能还活着，所以 leave 仍然能发给它。
            for (const seat of ctx.domain.seat.all()) {
                if (seat.pointerGrab?.winId === x.id) ctx.core.forcePointerGrab(seat.name, "destroy");
                const pointerFocused = seat.pointerFocus !== null && surfaceInToplevel(ctx, seat.pointerFocus, x.id);
                if (pointerFocused) ctx.core.leavePointer(seat.name);
                const keyboardFocused = seat.keyboardFocus !== null && surfaceInToplevel(ctx, seat.keyboardFocus, x.id);
                if (keyboardFocused) ctx.core.focusKeyboard(null, seat.name);
            }
            // 客户端应先销毁 decoration / dialog / exported；这里兜底，避免域里的映射留下已死的 toplevel
            ctx.domain.decoration.forgetToplevel(x.id);
            ctx.domain.dialog.forgetToplevel(x.id);
            // 导出句柄随 toplevel 一起作废：通知 server 摘掉 lookupExport 映射
            for (const handle of ctx.domain.export.forgetToplevel(x.id)) {
                ctx.client.emit("toplevelUnexported", handle);
            }
            // 关窗时仍在的 grabbing popup 一并 dismiss（否则关闭流程里可能漏掉）
            ctx.domain.xdgSurface.dismissGrabsForWindow(x.id, ctx);
            // 清掉 window.setScale 留下的 per-surface 覆盖值，surface id 复用时不串台
            const main = mainSurface(ctx, x.id);
            if (main !== null) ctx.domain.output.scaleOverrides.delete(main);
            // 记录删除前先把子窗口接到祖父：之后读不到父窗口自己的父链
            ctx.domain.windows.detachChildren(x.id);
            // 顺序对桌面可见：记录删除 → onToplevelRemove → windowClosed
            ctx.domain.windows.remove(x.id);
            ctx.domain.xdgSurface.toplevelDestroyed(x.id);
            ctx.domain.windows.notifyClosed(x.id);
        },
    },
    actions: {
        /**
         * 窗口命令：**两轴各自去重、互不派生**（规范对 `configure(activated)` 与
         * `wl_keyboard.enter` 的顺序没有要求）——
         * C 轴是 xdg 的 `actived` + configure；seat 轴交 `ctx.core.focusKeyboard`。
         * 键盘焦点由桌面驱动：hover 政策归桌面（想 focus-follows-mouse 就在 hover 时调本命令）。
         */
        "window.focus": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            if (!win.actived) {
                win.actived = true;
                win.minimized = false;
                configureWin(ctx, msg.winId);
            }
            // 主 surface 已解体的窗口只处理 actived，**不能**把焦点清空（会误伤真正在聚焦的那个）
            const surface = mainSurface(ctx, msg.winId);
            if (surface !== null) ctx.core.focusKeyboard(surface, FOCUS_SEAT);
        },
        "window.blur": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            // 窗口失焦时把它的 grabbing popup 一并关掉（点击其他窗口不会给本窗口送指针事件）
            ctx.domain.xdgSurface.dismissGrabsForWindow(msg.winId, ctx);
            if (win.actived) {
                win.actived = false;
                configureWin(ctx, msg.winId);
            }
            // 只清**自己拥有**的键盘焦点：桌面 `focusWin` 是「目标 focus + 其余 blur」的全量循环，
            // 这样写与遍历顺序无关，终态一定是目标窗口持有焦点（重复 blur 也被 focusKeyboard 去重）
            const surface = mainSurface(ctx, msg.winId);
            if (surface !== null && ctx.domain.seat.byName(FOCUS_SEAT)?.keyboardFocus === surface)
                ctx.core.focusKeyboard(null, FOCUS_SEAT);
        },
        "window.close": (msg, ctx) => {
            if (ctx.domain.windows.get(msg.winId) === undefined) return;
            ctx.sendNow(msg.winId, "xdg_toplevel.close", {});
        },
        /** 限制窗口的 frame callback 节奏；`null` 恢复跟随输出刷新率 */
        "window.setFrameRate": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            const fps = msg.args[0];
            win.frameRate = fps !== null && Number.isFinite(fps) && fps > 0 ? fps : undefined;
            applyWindowFrameRate(ctx, msg.winId);
        },
        /** 只记录桌面配置的盒子，不发 configure */
        "window.setBox": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            win.box = msg.args[0];
        },
        "window.setSize": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            win.box.width = msg.args[0].width;
            win.box.height = msg.args[0].height;
            configureWin(ctx, msg.winId);
        },
        /** 窗口缩放覆盖值；只推 preferred scale，不改全局输出 */
        "window.setScale": (msg, ctx) => {
            if (ctx.domain.windows.get(msg.winId) === undefined) return;
            const surface = mainSurface(ctx, msg.winId);
            if (surface === null) return;
            const input = msg.args[0];
            if (input !== null && !Number.isFinite(input)) return;
            const scale = input === null ? null : Math.max(0.1, input);
            const current = ctx.domain.output.scaleOverrides.get(surface);
            if (scale === null ? current === undefined : current === scale) return;
            // 覆盖值只存一份：core 的 sendPreferredScale、fractional-scale 和
            // host 的 WindowInfo.scale 都从这里读，不再另存窗口记录。
            if (scale === null) ctx.domain.output.scaleOverrides.delete(surface);
            else ctx.domain.output.scaleOverrides.set(surface, scale);
            const effective = surfaceScale(ctx, surface);
            const version = ctx.objects.getOption(surface)?.version ?? 0;
            if (version >= 6) {
                ctx.sendNow(surface, "wl_surface.preferred_buffer_scale", {
                    factor: preferredBufferScaleFactor(effective),
                });
            }
            const fractional = ctx.domain.fractionalScale?.bySurface.get(surface);
            if (fractional !== undefined && ctx.objects.has(fractional)) {
                ctx.sendNow(fractional, "wp_fractional_scale_v1.preferred_scale", {
                    scale: preferredFractionalScaleValue(effective),
                });
            }
            ctx.client.emit("windowScale", msg.winId);
        },
        "window.maximize": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            if (ctx.domain.xdgSurface.getXdgSurfaceByToplevel(msg.winId) === undefined) return;
            win.actived = true;
            win.maximized = true;
            win.fullscreen = false;
            win.fullscreenRestoreMaximized = false;
            win.minimized = false;
            win.box.width = msg.args[0]?.width ?? win.box.width;
            win.box.height = msg.args[0]?.height ?? win.box.height;
            configureWin(ctx, msg.winId);
        },
        "window.unmaximize": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            win.maximized = false;
            win.fullscreenRestoreMaximized = false;
            win.box.width = msg.args[0]?.width ?? win.box.width;
            win.box.height = msg.args[0]?.height ?? win.box.height;
            configureWin(ctx, msg.winId);
        },
        "window.fullscreen": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            if (ctx.domain.xdgSurface.getXdgSurfaceByToplevel(msg.winId) === undefined) return;
            if (!win.fullscreen) win.fullscreenRestoreMaximized = win.maximized;
            win.actived = true;
            win.fullscreen = true;
            win.maximized = false;
            win.minimized = false;
            win.box.width = msg.args[0]?.width ?? win.box.width;
            win.box.height = msg.args[0]?.height ?? win.box.height;
            configureWin(ctx, msg.winId);
        },
        "window.unfullscreen": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            const restoreMaximized = win.fullscreenRestoreMaximized;
            win.fullscreen = false;
            win.fullscreenRestoreMaximized = false;
            if (restoreMaximized) {
                // 退出全屏回到进入前的最大化；盒子交给桌面的 window.maximize 重新下发
                win.maximized = true;
            } else {
                win.box.width = msg.args[0]?.width ?? win.box.width;
                win.box.height = msg.args[0]?.height ?? win.box.height;
            }
            configureWin(ctx, msg.winId);
        },
        "window.minimize": (msg, ctx) => {
            const win = ctx.domain.windows.get(msg.winId);
            if (win === undefined) return;
            win.actived = false;
            win.minimized = true;
            configureWin(ctx, msg.winId);
        },
    },
});
