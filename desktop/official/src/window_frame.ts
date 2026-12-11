import type { ElType } from "dkh-ui";
import type { AnimationGear } from "myde-ui";
import type { WinHandle } from "../../../src/desktop-api";
import type { ContentFadeTransition } from "./content_transition";
import type { FrameBoxSource, StretchLayer } from "./frame_box";
import type { WindowSemantic } from "./window_management";

export type ClientFrameContent = {
    /** 整个内容根，铺满 frame */
    el: ElType<HTMLElement>;
    /** 服务端装饰层：标题栏和主体都放在里面；圆角、阴影、裁剪由它统一负责 */
    decor: ElType<HTMLElement>;
    /** popup 层：在装饰层外面，菜单/提示可以超出窗口 */
    popupHost?: ElType<HTMLElement>;
    /** 主体：用于尺寸测量和盒动画拉伸 */
    body: HTMLElement;
    /** 服务端装饰的标题栏；无装饰时不存在 */
    titlebar?: ElType<HTMLElement>;
    /** 标题栏部件；内容切换时同步到 frame 的快捷字段 */
    header?: ElType<HTMLElement>;
    icon?: ElType<HTMLElement>;
    title?: ElType<HTMLElement>;
    controls?: ElType<HTMLElement>[];
    maximizeIcon?: ElType<HTMLElement>;
    restoreIcon?: ElType<HTMLElement>;
    /** 内容自己的装饰标记；缺省跟随窗口语义（`semantic.serverDecorated`） */
    decorated?: boolean;
    dispose?(): void;
};

/** 视觉外框：盒动画、本地客户端窗口和远端镜像共用 */
export type WindowBox = { left: number; top: number; width: number; height: number };

/**
 * 外框动画状态。BoxHost 负责实际写 DOM；BoxState 只保存这次过渡。
 * 内容过渡（ghost/淡化/客户端 buffer 拉伸）不属于这里，由窗口类型自己的写入实现处理。
 */
export type WindowBoxState = {
    gear?: AnimationGear<WindowBox>;
    target?: WindowBox;
    /** 当前动画值（每帧镜像）；飞行合成写盒读这里 */
    values?: WindowBox;
    /**
     * 写盒位置的覆盖（启动飞行的中心轨道）：提供后按它摆位置，
     * centered 逻辑失效；飞行落定后摘掉。
     */
    positionOf?: (value: { width: number; height: number }) => { left: number; top: number };
    /** 动画中是否按当前尺寸重新居中 */
    centered: boolean;
    /** 这次动画自己加的居中暂停，结束时要还回去 */
    pausedCentering: boolean;
    onFinish?: () => void;
};

/** 客户端和内部窗口共用的外框字段；启动流程也只依赖这一部分 */
export type FrameCommon = {
    /** 全局窗口身份；父子关系/命中测试按它查 */
    handle: WinHandle;
    el: ElType<HTMLElement>;
    /** 内容宿主：客户端是 xdg surface，内部窗口是 inner 容器 */
    body: HTMLElement;
    /**
     * 应用窗口侧的语义包装器：装饰归属、窗口状态、已画内容尺寸都归它，
     * 栏高与「内容 ↔ 外框」换算只在它那里做；frame 只是引用，不自己持有状态。
     */
    semantic: WindowSemantic;
    /**
     * 外框几何轴：写 frame DOM 并广播给内容适配器。
     * 所有尺寸生产者（盒动画、手动 resize 收尾、客户端尺寸回流）都写它。
     */
    boxSource: FrameBoxSource;
    /** 内容区的显示尺寸（视觉 px）：桌面这次请求的内容尺寸（不含服务器标题栏） */
    surfaceWidth: number;
    surfaceHeight: number;
    /** 启动动画期间由 launch 驱动舞台槽，view 暂不写 transform */
    launching?: boolean;
    /** 接管换层过渡：先模糊再落到屏内层叠，这段时间保持飞入层 */
    layerHold?: boolean;
    /** 启动收尾后由内部窗口补缩放热区等 */
    onLaunchFinish?: () => void;
    /** 已经收到首帧尺寸，启动过渡白底可以撤掉 */
    painted?: boolean;
    /** 还在等客户端窗口：元素已经是 frame，但 handle/content 还没填 */
    pending?: boolean;
    /** 启动遮罩（白底 + 图标 + 取消按钮）；窗口内容在它下面，替换时它淡出 */
    mask?: ElType<HTMLElement>;
    maskSetIcon?: (src: string | undefined) => void;
    /** 没有窗口时的 kill 按钮和窗口出现后的 close 按钮，都在遮罩里 */
    killBtn?: ElType<HTMLElement>;
    closeBtn?: ElType<HTMLElement>;
    /**
     * 盒 resize 动画（渲染轴）。运行期间只有它写外框位置/尺寸，
     * 其它尺寸回调只更新目标并重新瞄准。与启动动画完全独立，可以跨过支配和预览。
     */
    boxGear?: AnimationGear<{ width: number; height: number }>;
    /** 真实目标外框（surface + 标题栏），盒动画的终点 */
    boxTarget?: { width: number; height: number };
    /**
     * 自动 resize 的外框动画：最大化/恢复/全屏/界面缩放/客户端自己改尺寸。
     * 和启动的 boxGear 分开；内容淡化由 image 独立驱动。
     */
    box: WindowBoxState;
};

export type ClientWindowFrame = FrameCommon & {
    /** 客户端窗口；内部窗口用 InternalWindowFrame */
    internal?: false;
    header: ElType<HTMLElement>;
    icon: ElType<HTMLElement>;
    title: ElType<HTMLElement>;
    /** 当前内容（装饰外壳 + 主体） */
    content: ClientFrameContent;
    /** 当前内容的 popup 层；没有 popup 时不存在 */
    popupHost?: ElType<HTMLElement>;
    /** 标题栏右上角的窗口控制按钮（最大化/恢复、关闭） */
    controls: ElType<HTMLElement>[];
    maximizeIcon: ElType<HTMLElement>;
    restoreIcon: ElType<HTMLElement>;
    appid: string;
    /** xdg surface id（WindowInfo.renderId），渲染层尺寸回调按它反查 */
    renderId: string;
    /**
     * 本地像素内容的拉伸适配器：按 `semantic.paintedSize` 非等比拉伸铺满内容区，
     * 等客户端新 buffer 追上目标再撤 transform。过渡期和 ghost 快照各是一个内容层。
     */
    stretch: StretchLayer;
    /** 内容过渡协调器：ghost 与新内容并存时的等待与交叉淡化 */
    fade: ContentFadeTransition;
    /** 当前内容层的订阅退订句柄（mask 替换内容时解除拉伸订阅） */
    stretchSub?: () => void;
    /** mask 内容的重排适配器订阅句柄 */
    relayoutSub?: () => void;
    /** 最大化/全屏前的位置：退出时回到这里，不重新居中 */
    restorePosition?: { left: number; top: number };
    /** 最大化/全屏前的内容尺寸（逻辑 px）：退出时恢复到这里 */
    restoreSize?: { width: number; height: number };
};

/** 桌面内部窗口的 frame：只管外框和状态，内容按外框尺寸布局 */
export type InternalWindowFrame = FrameCommon & {
    internal: true;
    /** 正常状态下的逻辑尺寸；未手动 resize 时随界面缩放更新外框 */
    logicalSize: { width: number; height: number };
    /** 用户手动 resize 过：尺寸不再跟随界面缩放 */
    userSized: boolean;
    /** 最大化前的外框和居中状态 */
    restoreBox?: WindowBox;
    wasPaused: boolean;
};

/** 客户端窗口或桌面内部窗口的 frame */
export type WindowFrame = ClientWindowFrame | InternalWindowFrame;
