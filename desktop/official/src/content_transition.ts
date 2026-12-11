/**
 * 内容过渡协调器：自动 resize（最大化/恢复/全屏/界面缩放/客户端自己改尺寸）时
 * 新旧内容并存——旧内容快照（ghost）和新内容各自是独立的内容层，由这里统一驱动时序：
 * 先显示 ghost，等客户端提交目标尺寸的 buffer（最多 `IMAGE_FRAME_WAIT_MS`）再交叉淡化。
 *
 * 透明度合成补偿（`contentOpacityForGhost`）保证 ghost 与新内容两层 alpha 合成不跳；
 * 淡化只作用于新内容的 surface 画布，背景模糊层保持常驻不透明。
 */

import type { AnimationGear } from "myde-ui";
import { timingFunction } from "myde-ui";
import { createAnimationGear } from "./animation_time";
import { contentOpacityForGhost } from "./image_fade";
import type { WindowSize } from "./window_management";

/** 等待客户端提交目标尺寸的 buffer 的上限；超时按当前画面开始淡化 */
export const IMAGE_FRAME_WAIT_MS = 120;
/** 图像交叉淡化独立于盒动画，长度略短一些 */
export const IMAGE_FADE_TRANSITION = { duration: 160, map: timingFunction.easeInOut };

/** 旧内容快照层（ghost）：快照由调用方截取创建，协调器只驱动透明度和生命周期 */
export type GhostFadeLayer = {
    /** 快照自身的 alpha 估计值 */
    alpha: number;
    setOpacity(opacity: number): void;
    remove(): void;
};

type ImageTransition = {
    phase: "waiting" | "fading";
    alphaFrom: number;
    alphaTo: number;
    targetWidth: number;
    targetHeight: number;
    waitTimer?: ReturnType<typeof setTimeout>;
    gear?: AnimationGear<{ a: number }>;
};

export type ContentFadeDeps = {
    /** 本次布局请求的目标内容尺寸（视觉 px） */
    targetSize: () => WindowSize;
    /** 已画内容是否已经到达目标尺寸 */
    paintedAtTarget: (target: WindowSize) => boolean;
    /** 新 buffer 到了重新看一眼当前画面的 alpha（前后透明度可能不一致） */
    previewAlpha: () => number | undefined;
    /** 新内容的淡化（只作用 canvas；背景模糊层不淡） */
    setContentFade: (opacity: number, fading: boolean) => void;
    /** 过渡结束：按当前盒收尾拉伸等 */
    onFinish: () => void;
};

/** 内容过渡协调器：挂在窗口上，管 ghost + 新内容两个内容层的时序 */
export class ContentFadeTransition {
    private image: ImageTransition | undefined;
    private ghost: GhostFadeLayer | undefined;

    constructor(private readonly deps: ContentFadeDeps) {}

    get active(): boolean {
        return this.image !== undefined;
    }

    /** 还在等目标尺寸的 buffer（可以改目标重等） */
    get waiting(): boolean {
        return this.image?.phase === "waiting";
    }

    /** 开始一段新的图像过渡：已有过渡先取消（新的盒动画开新的） */
    start(ghost: GhostFadeLayer): void {
        this.cancel();
        this.ghost = ghost;
        const target = this.deps.targetSize();
        const image: ImageTransition = {
            phase: "waiting",
            alphaFrom: ghost.alpha,
            alphaTo: ghost.alpha,
            targetWidth: Math.max(1, target.width),
            targetHeight: Math.max(1, target.height),
        };
        this.image = image;
        this.applyOpacity(1);
        if (this.deps.paintedAtTarget(target)) this.beginFade();
        else this.retimeWait();
    }

    /** 目标尺寸变了：按新目标重新等，避免用旧目标提前开始淡化 */
    retarget(width: number, height: number): void {
        const image = this.image;
        if (image?.phase !== "waiting") return;
        image.targetWidth = width;
        image.targetHeight = height;
        this.retimeWait();
    }

    /** 客户端提交了一帧：到达目标尺寸就开始淡化 */
    notifyPainted(): void {
        const image = this.image;
        if (image?.phase !== "waiting") return;
        if (this.deps.paintedAtTarget({ width: image.targetWidth, height: image.targetHeight })) this.beginFade();
    }

    /** 取消：不淡了，ghost 直接撤掉 */
    cancel(): void {
        const image = this.image;
        if (image) {
            this.image = undefined;
            if (image.waitTimer !== undefined) clearTimeout(image.waitTimer);
        }
        this.ghost?.remove();
        this.ghost = undefined;
        this.clearContentFade();
    }

    private retimeWait(): void {
        const image = this.image;
        if (image?.phase !== "waiting") return;
        if (image.waitTimer !== undefined) {
            clearTimeout(image.waitTimer);
            image.waitTimer = undefined;
        }
        if (this.deps.paintedAtTarget({ width: image.targetWidth, height: image.targetHeight })) {
            this.beginFade();
            return;
        }
        image.waitTimer = setTimeout(() => {
            image.waitTimer = undefined;
            this.beginFade();
        }, IMAGE_FRAME_WAIT_MS);
    }

    private beginFade(): void {
        const image = this.image;
        const ghost = this.ghost;
        if (image?.phase !== "waiting" || !ghost) return;
        image.phase = "fading";
        if (image.waitTimer !== undefined) {
            clearTimeout(image.waitTimer);
            image.waitTimer = undefined;
        }
        // 新 buffer 到了：重新看一下当前内容的 alpha，处理前后透明度不一致的情况
        const alpha = this.deps.previewAlpha();
        if (alpha !== undefined) image.alphaTo = alpha;
        this.applyOpacity(1);

        const gear = createAnimationGear({ a: 1 }, { transition: IMAGE_FADE_TRANSITION });
        image.gear = gear;
        gear.setUpdateCallback(({ a }) => {
            if (this.image !== image) return;
            this.applyOpacity(a);
        });
        gear.moveTo(
            { a: 0 },
            {
                ...IMAGE_FADE_TRANSITION,
                onComplete: () => {
                    if (this.image !== image) return;
                    this.image = undefined;
                    this.ghost?.remove();
                    this.ghost = undefined;
                    this.clearContentFade();
                    this.deps.onFinish();
                },
            },
        );
    }

    /** 按 ghost 透明度和两层 alpha 同时设置内容透明度，保证合成 alpha 不跳 */
    private applyOpacity(a: number): void {
        const image = this.image;
        const ghost = this.ghost;
        if (!image || !ghost) return;
        const ghostOpacity = Math.max(0, Math.min(1, a));
        ghost.setOpacity(ghostOpacity);
        const surfaceOpacity = contentOpacityForGhost(ghostOpacity, image.alphaFrom, image.alphaTo);
        this.deps.setContentFade(surfaceOpacity, surfaceOpacity < 0.999);
    }

    private clearContentFade(): void {
        this.deps.setContentFade(1, false);
    }
}
