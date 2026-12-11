/**
 * frame 的外框几何轴：所有尺寸生产者（盒动画 gear、手动 resize 收尾、客户端尺寸回流）
 * 都把「外框盒」写进 FrameBoxSource，它写 frame DOM 并广播给订阅的内容。
 *
 * 单位语义：这里的盒子永远是外框（含标题栏，不管谁画）。
 * 栏高的换算在应用窗口侧的 WindowSemantic，本模块和 frame 都不知道栏的存在。
 * 过渡期新旧内容并存：每个内容实例独立订阅、各自决定跟盒方式，
 * 透明度/时序由 content_transition 的协调器管。
 */
import type { WindowRect, WindowSize } from "./window_management";

export type OuterBox = WindowRect;

/** 盒变化的时序：transition = 过渡动画每帧；settled = 已经落到目标 */
export type FrameBoxPhase = "transition" | "settled";

/** 内容的跟盒行为：拿外框盒自己决定怎么贴（拉伸、重排或由布局引擎跟随） */
export type FrameBoxListener = (box: OuterBox, phase: FrameBoxPhase) => void;

/**
 * 外框几何轴：写 frame DOM 并广播。广播事件对象复用，动画路径零分配；
 * 订阅者只读事件里的 box，不要持有引用。
 */
export class FrameBoxSource {
    private readonly listeners: FrameBoxListener[] = [];
    private readonly eventBox: OuterBox = { left: 0, top: 0, width: 1, height: 1 };

    constructor(
        /** 把外框盒写进 frame 的 DOM */
        private readonly writeDom: (box: OuterBox) => void,
        /** 从 DOM 读当前外框（生产者之间以 DOM 为准，避免缓存漂移） */
        private readonly readDom: () => OuterBox | undefined,
    ) {}

    /**
     * 订阅跟盒；`followNow` 时立即按当前盒跟一次（订阅即贴合，
     * 内容替换不需要调用方手工补一次写入）。
     */
    subscribe(listener: FrameBoxListener, followNow = true): () => void {
        this.listeners.push(listener);
        if (followNow) {
            const box = this.readDom();
            if (box) listener(box, "settled");
        }
        return () => {
            const index = this.listeners.indexOf(listener);
            if (index >= 0) this.listeners.splice(index, 1);
        };
    }

    /** 让所有订阅者按当前盒再跟一次（栏高/状态变化后重摆内容） */
    replay(): void {
        const box = this.readDom();
        if (!box) return;
        for (const listener of this.listeners) listener(box, "settled");
    }

    write(box: OuterBox, phase: FrameBoxPhase = "settled"): void {
        this.writeDom(box);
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
 * 本地 body、popup 层、ghost 快照都是像素内容，各是一个 StretchLayer，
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
