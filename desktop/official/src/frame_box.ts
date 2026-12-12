/**
 * frame 的外框几何轴：所有尺寸生产者（盒动画 gear、手动 resize 收尾、客户端尺寸回流）
 * 都把「外框盒」写进 FrameBoxSource，它写 frame DOM 并广播给订阅的内容。
 *
 * 单位语义：这里的盒子永远是外框（含标题栏，不管谁画）。
 * 栏高的换算在应用窗口侧的 WindowSemantic，本模块和 frame 都不知道栏的存在。
 * 每个内容实例独立订阅、各自决定跟盒方式（拉伸/重排）。
 */
import { timingFunction } from "myde-ui";
import { createAnimationGear } from "./clock";
import type { WindowBox, WindowBoxState } from "./window_frame";
import type { WindowRect, WindowSize } from "./window_management";

export type OuterBox = WindowRect;

/**
 * 统一盒动画的时长/曲线。打断语义：目标变了就从当前动画值向新目标重开一段恒定时长，
 * 结束时刻 = 最后一次调用 + 恒定时长（最大化/恢复/全屏/自动 resize/出生生长共用）。
 */
export const BOX_ANIM = { duration: 180, map: timingFunction.easeInOut };

/** 盒动画的宿主：写 DOM、量当前盒；居中/暂停居中由桌面侧提供 */
export type BoxHost = {
    handle: string;
    current(): WindowBox | undefined;
    write(box: WindowBox): void;
    centeredPosition?(width: number, height: number): { left: number; top: number };
    pauseCentering?(handle: string): void;
    resumeCentering?(handle: string): void;
};

/**
 * 通用外框动画。只负责几何；写成什么（拉伸内容、写镜像 DOM）由 host.write 决定。
 */
export function startWindowBoxTransition(
    host: BoxHost,
    state: WindowBoxState,
    target: WindowBox,
    opts: { centered?: boolean; pauseCentering?: boolean; onFinish?: () => void } = {},
): boolean {
    state.target = { ...target };
    state.centered = opts.centered === true;
    // 打断不丢已挂的收尾：新收尾排在旧的之后（启动的交还/预览清理不能被布局收尾顶掉）
    const prevFinish = state.onFinish;
    if (opts.onFinish) {
        const next = opts.onFinish;
        state.onFinish = prevFinish
            ? () => {
                  prevFinish();
                  next();
              }
            : next;
    }
    if (opts.pauseCentering && !state.pausedCentering) {
        host.pauseCentering?.(host.handle);
        state.pausedCentering = true;
    }
    if (!state.gear) {
        const from = host.current();
        if (!from) return false;
        state.values = { ...from };
        // 内容尺寸刚改过：先按当前盒渲染，避免动画第一帧以自然尺寸溢出
        host.write(from);
        const gear = createAnimationGear(from, { transition: { ...BOX_ANIM } });
        state.gear = gear;
        gear.setUpdateCallback((value) => {
            if (state.gear !== gear) return;
            state.values = value;
            // 位置来源优先级：飞行中心轨道 > 按当前尺寸居中 > 动画自己的位置
            const position = state.positionOf
                ? state.positionOf(value)
                : state.centered && host.centeredPosition
                  ? host.centeredPosition(value.width, value.height)
                  : { left: value.left, top: value.top };
            host.write({ left: position.left, top: position.top, width: value.width, height: value.height });
        });
    }
    retargetWindowBoxTransition(host, state);
    return true;
}

/** 打断/重新瞄准：目标已在 state.target，从当前动画值重开一段恒定时长 */
export function retargetWindowBoxTransition(host: BoxHost, state: WindowBoxState): void {
    const gear = state.gear;
    const target = state.target;
    if (!gear || !target) return;
    gear.moveTo(
        { ...target },
        {
            duration: BOX_ANIM.duration,
            map: BOX_ANIM.map,
            // 收尾只认自己这台齿轮：换轨/取消后旧时间线的 onComplete 不得打到新齿轮的状态上
            onComplete: () => {
                if (state.gear === gear) finishWindowBoxTransition(host, state);
            },
        },
    );
}

/** 取消盒动画（关闭/回收/坐标系重起时）：停掉在跑的时间线并清理状态，不写最终尺寸。positionOf 的生命周期归调用方 */
export function cancelWindowBoxTransition(state: WindowBoxState): void {
    // 停掉在跑的时间线：只丢引用它还会继续跑，旧 onComplete 反过来把新齿轮的收尾状态清掉，
    // 新动画的写全被挡、盒冻结在半路。moveTo 空目标 0 时长是齿轮公开接口里唯一能停线的方式
    state.gear?.moveTo({}, 0);
    state.gear = undefined;
    state.target = undefined;
    state.values = undefined;
    state.pausedCentering = false;
    state.onFinish = undefined;
}

/** 盒动画结束：先交还窗口自己的收尾（写最终盒/内容），再恢复这次自己暂停的居中 */
function finishWindowBoxTransition(host: BoxHost, state: WindowBoxState): void {
    if (!state.gear) return;
    state.gear = undefined;
    state.target = undefined;
    const onFinish = state.onFinish;
    state.onFinish = undefined;
    onFinish?.();
    if (state.pausedCentering) {
        state.pausedCentering = false;
        host.resumeCentering?.(host.handle);
    }
}

/** 盒变化的时序：transition = 过渡动画每帧；settled = 已经落到目标 */
export type FrameBoxPhase = "transition" | "settled";

/** 内容的跟盒行为：拿外框盒自己决定怎么贴（拉伸、重排或由布局引擎跟随） */
export type FrameBoxListener = (box: OuterBox, phase: FrameBoxPhase) => void;

/**
 * 外框几何轴：几何唯一真相是 `write` 收下的缓存盒，DOM 只是输出。
 * 位置/尺寸的每个写入者都必须走 `write`（只写一半的变体见 `writeFrameBoxPosition`/
 * `writeFrameBoxSize`），缓存和 DOM 才不会漂；命中检测/居中/躲让/订阅者一律读缓存。
 * 广播事件对象复用，动画路径零分配；订阅者只读事件里的 box，不要持有引用。
 */
export class FrameBoxSource {
    private readonly listeners: FrameBoxListener[] = [];
    private readonly eventBox: OuterBox = { left: 0, top: 0, width: 1, height: 1 };
    /** 最近一次写出去的外框盒（真相缓存） */
    private currentBox: OuterBox | undefined;

    constructor(
        /** 把外框盒写进 frame 的 DOM */
        private readonly writeDom: (box: OuterBox) => void,
        /** 初值：出生契约把盒直接写在 DOM 上；此后的真相只经 write 更新 */
        private readonly readDom: () => OuterBox | undefined,
    ) {}

    /** 当前外框盒；读取方都用它，不碰 DOM、不触发布局测量。
     * 首读时从出生契约的 DOM 样式取初值（构造时 frame 还没建完，读不到） */
    get current(): OuterBox | undefined {
        this.currentBox ??= this.readDom();
        return this.currentBox;
    }

    /**
     * 订阅跟盒；`followNow` 时立即按当前盒跟一次（订阅即贴合，
     * 内容替换不需要调用方手工补一次写入）。
     */
    subscribe(listener: FrameBoxListener, followNow = true): () => void {
        this.listeners.push(listener);
        const box = followNow ? this.current : undefined;
        if (box) {
            listener(box, "settled");
        }
        return () => {
            const index = this.listeners.indexOf(listener);
            if (index >= 0) this.listeners.splice(index, 1);
        };
    }

    /** 让所有订阅者按当前盒再跟一次（栏高/状态变化后重摆内容） */
    replay(): void {
        const box = this.current;
        if (!box) return;
        for (const listener of this.listeners) listener(box, "settled");
    }

    write(box: OuterBox, phase: FrameBoxPhase = "settled"): void {
        this.currentBox = { left: box.left, top: box.top, width: box.width, height: box.height };
        this.writeDom(this.currentBox);
        const event = this.eventBox;
        event.left = box.left;
        event.top = box.top;
        event.width = box.width;
        event.height = box.height;
        for (const listener of this.listeners) listener(event, phase);
    }
}

/**
 * 像素内容的拉伸：按「已画内容」的自然尺寸非等比拉伸铺满内容区。
 * 本地 body、popup 层都是像素内容，各是一个 StretchLayer，
 * 共享同一套拉伸数学；内容区几何（顶边 + 尺寸）由包装器的 `contentArea` 给出。
 *
 * 客户端可能晚几帧才提交新尺寸：拉伸保留到自然尺寸追上内容区，再撤 transform 1:1 贴合，
 * 避免旧 buffer 先按新盒缩小、再被新 buffer 撑大。
 */
export class StretchLayer {
    constructor(
        /** 被同步拉伸/摆放的元素 */
        private readonly elements: () => (HTMLElement | undefined)[],
        /** 自然（已画）尺寸（视觉 px） */
        private readonly naturalSize: () => WindowSize,
        /** 外框盒 → 像素内容区（WindowSemantic.contentArea） */
        private readonly contentArea: (box: OuterBox) => WindowRect,
    ) {}

    /** 跟盒：`frame.boxSource.subscribe(layer.apply)` */
    apply = (box: OuterBox): void => {
        const area = this.contentArea(box);
        const natural = this.naturalSize();
        const settled = Math.abs(natural.width - area.width) <= 0.5 && Math.abs(natural.height - area.height) <= 0.5;
        const transform = settled
            ? ""
            : `scale(${area.width / Math.max(1, natural.width)}, ${area.height / Math.max(1, natural.height)})`;
        for (const el of this.elements()) {
            if (!el) continue;
            // 内容区顶边统一由内容几何给出（服务器标题栏之下），元素不再各自摆 top
            el.style.top = `${area.top}px`;
            el.style.transformOrigin = settled ? "" : "0 0";
            el.style.transform = transform;
        }
    };
}
