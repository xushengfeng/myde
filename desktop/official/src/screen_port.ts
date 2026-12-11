/**
 * frame 与启动动画向屏幕语义要的几何查询。
 *
 * 只收 frame 相关的只读查询和接管判定：盒的飞行目标、槽嵌入、镜像换算、支配权门槛。
 * 屏幕生命周期（占屏、窗口绑定、回收、切屏命令）不在这层，编排抽取需要时再扩。
 * 生产实现是 `main.ts` 的 ViewData 适配器；测试注入自己的实现（如固定落点、可控行停稳）。
 */
import type { WinHandle } from "../../../src/desktop-api";

export type ScreenId = string;

/** 屏变换：位置与缩放是 frame 几何要的部分，透明度/模糊是特殊屏淡出用的渲染量 */
export type ScreenTransform = {
    x: number;
    y: number;
    scale: number;
    opacity: number;
    /** 特殊屏淡出时的模糊量（px），普通屏为 0 */
    blur: number;
};

export interface ScreenPort {
    /** 窗口所在虚拟屏 */
    screenIdOf(winid: WinHandle): ScreenId | undefined;
    /**
     * 屏停稳后的落点变换：启动飞行的目标位置。
     * 常规模式按命令目标（focus 目标屏）算，总览时是 grid 落点；屏不在布局里时缺。
     */
    committedTransform(screenId: ScreenId): ScreenTransform | undefined;
    /** 布局落点缓存（最近一次布局写入的 target）：落点缺时的兜底 */
    layoutTarget(screenId: ScreenId): ScreenTransform | undefined;
    /** 屏当前变换（渲染缓存，只读）：槽嵌入、镜像内容换算用 */
    visualTransform(screenId: ScreenId): ScreenTransform | undefined;
    /** 屏与两轴都停稳了吗：启动动画支配权交接（槽交给屏幕）的门槛 */
    isScreenSettled(screenId: ScreenId): boolean;
    /** 手势或总览接管了虚拟屏：目标不再由创屏滑动决定，启动盒改为跟屏 */
    viewTakeoverActive(): boolean;
    /** 启动动画先占一个应用屏，窗口创建后 attachWindowToScreen 绑定 */
    addPendingAppScreen(): ScreenId;
    /** 真实窗口绑到预先创建的应用屏 */
    attachWindowToScreen(
        winid: WinHandle,
        screenId: ScreenId,
        options?: { focus?: boolean; used?: boolean; keepOverview?: boolean },
    ): void;
    /** 切屏 */
    setCurrentScreen(screenId: ScreenId, animate?: boolean): void;
    /** 目标屏是否就是当前屏 */
    isCurrentScreen(screenId: ScreenId): boolean;
    /** 回收没有窗口的待定屏（托盘面板关闭等） */
    discardPendingScreen(screenId: ScreenId): void;
}
