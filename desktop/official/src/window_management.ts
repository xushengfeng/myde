/**
 * 虚拟屏内窗口的统一布局与尺寸限制。
 *
 * 本地 Wayland 窗口、桌面内部窗口和远端镜像共用这一份计算：
 * - 普通窗口的内容尺寸来自窗口自己（客户端几何 / 源窗口尺寸），超出可用区的部分由这里夹住；
 * - 最大化使用窗口可用区，全屏使用整块输出；
 * - 最小/最大尺寸同时考虑桌面兜底、窗口自己的 size hints 和当前可用区。
 *
 * 这里只做纯计算，不碰 DOM；调用方负责写外框、下发 configure 或转发给远端源窗口。
 */

/** 桌面兜底的最小窗口内容尺寸（视觉 px） */
export const WINDOW_MIN_CONTENT_WIDTH = 200;
export const WINDOW_MIN_CONTENT_HEIGHT = 150;

export type WindowState = "normal" | "maximized" | "fullscreen";

export type WindowSize = {
    width: number;
    height: number;
};

export type WindowRect = {
    left: number;
    top: number;
    width: number;
    height: number;
};

export type WindowSizeHints = {
    /** 窗口自己的最小内容尺寸（逻辑 px）；缺省或 0 表示不额外限制 */
    minSize?: WindowSize;
    /** 窗口自己的最大内容尺寸（逻辑 px）；缺省或 0 表示不额外限制 */
    maxSize?: WindowSize;
};

export type WindowLayoutSpec = WindowSizeHints & {
    /** 普通状态下的内容尺寸（逻辑 px，不含桌面标题栏） */
    content: WindowSize;
    /** 内容逻辑尺寸 → 桌面视觉 px 的缩放 */
    scale: number;
    /** 是否由桌面绘制客户端样式标题栏 */
    decorated: boolean;
};

export type WindowLayoutMetrics = {
    /** 窗口可用区（视觉 px，已避开工具栏） */
    workArea: WindowRect;
    /** 整块输出尺寸（视觉 px） */
    output: WindowSize;
    /** 客户端样式标题栏的视觉高度 */
    titlebar: number;
    /** 桌面兜底的最小内容尺寸（视觉 px）；缺省用窗口管理的默认值 */
    minContent?: WindowSize;
};

type ResolvedMetrics = Omit<WindowLayoutMetrics, "minContent"> & { minContent: WindowSize };

function positive(value: number | undefined, fallback: number) {
    return Number.isFinite(value) && value !== undefined && value > 0 ? value : fallback;
}

function size(value: WindowSize | undefined): WindowSize {
    return {
        width: positive(value?.width, 1),
        height: positive(value?.height, 1),
    };
}

/** 0/负数表示该轴不限制 */
function hint(value: number | undefined): number {
    return Number.isFinite(value) && value !== undefined && value > 0 ? value : Number.POSITIVE_INFINITY;
}

export type WindowLayoutInput = WindowSizeHints & {
    content: WindowSize;
    scale: number;
    decorated: boolean;
};

/** 所有窗口的布局输入都从这里构造，避免各调用点重复拼字段 */
export function createWindowLayoutSpec(input: WindowLayoutInput): WindowLayoutSpec {
    return {
        content: size(input.content),
        scale: positive(input.scale, 1),
        decorated: input.decorated === true,
        ...(input.minSize ? { minSize: input.minSize } : {}),
        ...(input.maxSize ? { maxSize: input.maxSize } : {}),
    };
}

export class WindowLayoutManager {
    private metrics: ResolvedMetrics = {
        workArea: { left: 0, top: 0, width: 1, height: 1 },
        output: { width: 1, height: 1 },
        titlebar: 0,
        minContent: { width: WINDOW_MIN_CONTENT_WIDTH, height: WINDOW_MIN_CONTENT_HEIGHT },
    };

    setMetrics(metrics: WindowLayoutMetrics) {
        this.metrics = {
            workArea: {
                left: Number.isFinite(metrics.workArea.left) ? metrics.workArea.left : 0,
                top: Number.isFinite(metrics.workArea.top) ? metrics.workArea.top : 0,
                width: positive(metrics.workArea.width, 1),
                height: positive(metrics.workArea.height, 1),
            },
            output: size(metrics.output),
            titlebar: Math.max(0, Number.isFinite(metrics.titlebar) ? metrics.titlebar : 0),
            minContent: size(
                metrics.minContent ?? { width: WINDOW_MIN_CONTENT_WIDTH, height: WINDOW_MIN_CONTENT_HEIGHT },
            ),
        };
    }

    /** 当前窗口可用区（视觉 px，已避开工具栏） */
    workArea(): WindowRect {
        return { ...this.metrics.workArea };
    }

    /** 客户端样式标题栏的视觉高度；本地 frame 和 mask 都从这里取 */
    titlebarHeight() {
        return this.metrics.titlebar;
    }

    /** 标题栏的逻辑高度（内部窗口外层按逻辑尺寸创建时用） */
    titlebarLogical(spec: WindowLayoutSpec) {
        return this.titlebar(spec) / this.scale(spec);
    }

    private scale(spec: WindowLayoutSpec) {
        return positive(spec.scale, 1);
    }

    private titlebar(spec: WindowLayoutSpec) {
        return spec.decorated ? this.metrics.titlebar : 0;
    }

    /**
     * 普通窗口内容尺寸的限制（逻辑 px）。
     * 最大尺寸取「窗口自己的上限」和「可用区」中更小的一个；窗口自己的最小尺寸更大时允许溢出。
     */
    limits(spec: WindowLayoutSpec): { min: WindowSize; max: WindowSize } {
        const scale = this.scale(spec);
        const bar = this.titlebar(spec);
        const minWidth = Math.max(this.metrics.minContent.width / scale, positive(spec.minSize?.width, 0));
        const minHeight = Math.max(this.metrics.minContent.height / scale, positive(spec.minSize?.height, 0));
        const maxWidth = Math.max(minWidth, Math.min(hint(spec.maxSize?.width), this.metrics.workArea.width / scale));
        const maxHeight = Math.max(
            minHeight,
            Math.min(hint(spec.maxSize?.height), Math.max(1, this.metrics.workArea.height - bar) / scale),
        );
        return {
            min: { width: minWidth, height: minHeight },
            max: { width: maxWidth, height: maxHeight },
        };
    }

    /** 把普通内容尺寸夹进窗口管理允许的范围 */
    clampContent(spec: WindowLayoutSpec): WindowSize {
        const limits = this.limits(spec);
        const content = size(spec.content);
        return {
            width: Math.round(Math.min(limits.max.width, Math.max(limits.min.width, content.width))),
            height: Math.round(Math.min(limits.max.height, Math.max(limits.min.height, content.height))),
        };
    }

    /** 各状态下内容区在视觉 px 下的尺寸（不含标题栏；全屏没有标题栏） */
    contentVisual(state: WindowState, spec: WindowLayoutSpec): WindowSize {
        const scale = this.scale(spec);
        const bar = this.titlebar(spec);
        if (state === "maximized") {
            return {
                width: Math.max(1, Math.round(this.metrics.workArea.width)),
                height: Math.max(1, Math.round(Math.max(1, this.metrics.workArea.height - bar))),
            };
        }
        if (state === "fullscreen") {
            return {
                width: Math.max(1, Math.round(this.metrics.output.width)),
                height: Math.max(1, Math.round(this.metrics.output.height)),
            };
        }
        const content = size(spec.content);
        return {
            width: Math.max(1, Math.round(content.width * scale)),
            height: Math.max(1, Math.round(content.height * scale)),
        };
    }

    /** 各状态下内容区的逻辑尺寸（下发 configure / 转发给源窗口） */
    content(state: WindowState, spec: WindowLayoutSpec): WindowSize {
        if (state === "normal") return size(spec.content);
        const scale = this.scale(spec);
        const visual = this.contentVisual(state, spec);
        return {
            width: Math.max(1, Math.floor(visual.width / scale)),
            height: Math.max(1, Math.floor(visual.height / scale)),
        };
    }

    /** 各状态下的外框尺寸（视觉 px，含标题栏） */
    outerSize(state: WindowState, spec: WindowLayoutSpec): WindowSize {
        if (state === "maximized") {
            return {
                width: Math.max(1, Math.round(this.metrics.workArea.width)),
                height: Math.max(1, Math.round(this.metrics.workArea.height)),
            };
        }
        if (state === "fullscreen") {
            return {
                width: Math.max(1, Math.round(this.metrics.output.width)),
                height: Math.max(1, Math.round(this.metrics.output.height)),
            };
        }
        const content = this.contentVisual("normal", spec);
        return {
            width: content.width,
            height: Math.max(1, content.height + this.titlebar(spec)),
        };
    }

    /** 各状态下的目标外框；普通状态只给尺寸，位置由窗口自己保留 */
    box(state: WindowState, spec: WindowLayoutSpec): WindowRect {
        const outer = this.outerSize(state, spec);
        if (state === "fullscreen") {
            return { left: 0, top: 0, ...outer };
        }
        if (state === "maximized") {
            return { left: this.metrics.workArea.left, top: this.metrics.workArea.top, ...outer };
        }
        return { left: 0, top: 0, ...outer };
    }

    /** 把视觉外框（含标题栏）夹进可用区和普通窗口的 min/max；只移动，不改窗外的尺寸来源 */
    clampOuterBox(box: WindowRect, spec: WindowLayoutSpec): WindowRect {
        const limits = this.limits(spec);
        const minOuter = this.outerSize("normal", { ...spec, content: limits.min });
        const maxOuter = this.outerSize("normal", { ...spec, content: limits.max });
        return this.clampPosition({
            ...box,
            width: Math.min(maxOuter.width, Math.max(minOuter.width, box.width)),
            height: Math.min(maxOuter.height, Math.max(minOuter.height, box.height)),
        });
    }

    /** 把外框位置收进可用区；比可用区还大的窗口允许溢出，只保证左上角在内 */
    clampPosition(box: WindowRect): WindowRect {
        const area = this.metrics.workArea;
        return {
            ...box,
            left: Math.min(Math.max(box.left, area.left), Math.max(area.left, area.left + area.width - box.width)),
            top: Math.min(Math.max(box.top, area.top), Math.max(area.top, area.top + area.height - box.height)),
        };
    }

    /**
     * 手动 resize 的内容框夹取：保持当前 left/top（已被拖拽逻辑定好），
     * 再按可用区和窗口 min/max 限制内容宽高。
     */
    clampContentBox(box: WindowRect, spec: WindowLayoutSpec): WindowRect {
        const area = this.metrics.workArea;
        const scale = this.scale(spec);
        const bar = this.titlebar(spec);
        const limits = this.limits(spec);
        let left = box.left;
        let top = box.top;
        let width = box.width;
        let height = box.height;
        if (left < area.left) {
            width += left - area.left;
            left = area.left;
        }
        if (top < area.top) {
            height += top - area.top;
            top = area.top;
        }
        const minWidth = limits.min.width * scale;
        const minHeight = limits.min.height * scale;
        width = Math.min(Math.max(width, minWidth), Math.max(minWidth, area.left + area.width - left));
        height = Math.min(Math.max(height, minHeight), Math.max(minHeight, area.top + area.height - top - bar));
        return { left, top, width, height };
    }

    /** 外框换算回内容逻辑尺寸（远端镜像同步给源窗口时用） */
    contentFromBox(state: WindowState, box: WindowRect, spec: WindowLayoutSpec): WindowSize {
        const scale = this.scale(spec);
        const bar = state === "fullscreen" ? 0 : this.titlebar(spec);
        return {
            width: Math.max(1, Math.floor(box.width / scale)),
            height: Math.max(1, Math.floor(Math.max(1, box.height - bar) / scale)),
        };
    }
}

/**
 * 应用窗口侧的语义包装器：装饰归属、窗口状态、已画内容尺寸都归它，
 * 「内容 ↔ 外框」的换算（服务器标题栏）只在这里做。
 *
 * 和客户端自绘装饰地位等同：自绘的应用自己管标题栏的渲染和大小（外框=内容），
 * 服务端装饰由桌面帮应用画，栏高也由这里记账；frame 的几何轴只看外框盒。
 */
export class WindowSemantic {
    /** 应用声明的装饰归属（xdg-decoration 协商结果）：桌面帮应用画标题栏 */
    appDecorated = false;
    /** 内容自己的装饰标记（远端窗口等）；缺省跟随 appDecorated */
    contentDecorated?: boolean;
    fullscreen = false;
    maximized = false;
    /** 最近一帧已画的内容尺寸（视觉 px）：内容适配器的拉伸基准 */
    paintedSize: WindowSize = { width: 1, height: 1 };

    /** 视觉标题栏高度的提供者（跟随界面缩放变化） */
    constructor(private readonly titlebarVisual: () => number) {}

    /** 服务端装饰：标题栏由桌面绘制的应用 */
    get serverDecorated(): boolean {
        return this.contentDecorated ?? this.appDecorated;
    }

    /** 当前标题栏占用（视觉 px）：应用自绘或全屏时为 0 */
    get bar(): number {
        return this.serverDecorated && !this.fullscreen ? this.titlebarVisual() : 0;
    }

    /** 按「恢复后」的标题栏占用：退出全屏的尺寸计算不能参考当前的全屏 */
    get restoredBar(): number {
        return this.serverDecorated ? this.titlebarVisual() : 0;
    }

    get mode(): WindowState {
        return this.fullscreen ? "fullscreen" : this.maximized ? "maximized" : "normal";
    }

    /** 内容区尺寸（视觉 px）→ 外框尺寸 */
    toOuterSize(content: WindowSize): WindowSize {
        return { width: Math.max(1, content.width), height: Math.max(1, content.height + this.bar) };
    }

    /**
     * 外框盒里的像素内容区（frame 内绝对定位坐标，视觉 px）：
     * 服务器标题栏之下整块区域。本地 body/popup、ghost 快照都住在这一块，
     * 顶边和拉伸尺寸都从这里出，任何层不再自己减栏。
     */
    contentArea(box: WindowRect): WindowRect {
        return {
            left: 0,
            top: this.bar,
            width: Math.max(1, box.width),
            height: Math.max(1, box.height - this.bar),
        };
    }

    /**
     * zoom 子树里的内容区（逻辑 px）：远端 deco canvas 这类内部窗口内容的坐标系带
     * `zoom: --desktop-ui-scale`，栏高要换算回逻辑单位（逻辑 38px = 视觉 bar）。
     */
    contentAreaLogical(boxLogical: WindowRect, scale: number): WindowRect {
        const s = positive(scale, 1);
        const bar = this.bar / s;
        return {
            left: 0,
            top: bar,
            width: Math.max(1, boxLogical.width),
            height: Math.max(1, boxLogical.height - bar),
        };
    }

    /** 外框尺寸 → 内容区尺寸（视觉 px） */
    toContentSize(outer: WindowSize): WindowSize {
        return { width: Math.max(1, outer.width), height: Math.max(1, outer.height - this.bar) };
    }

    /** 内容区盒（视觉 px）→ 外框盒 */
    toOuterBox(box: WindowRect): WindowRect {
        return { ...box, height: Math.max(1, box.height + this.bar) };
    }

    /** 内容视觉尺寸 → 客户端逻辑尺寸（window.setSize / configure 的协议出口） */
    toClientLogical(contentVisual: WindowSize, scale: number): WindowSize {
        const s = positive(scale, 1);
        return {
            width: Math.max(1, Math.round(contentVisual.width / s)),
            height: Math.max(1, Math.round(contentVisual.height / s)),
        };
    }
}
