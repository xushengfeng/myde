/**
 * 启动动画的定位与几何核心：起点/落点解析、视口↔屏内矩形换算、飞行中心插值、
 * 屏幕接管与支配判定。纯逻辑、无桌面副作用，虚拟时钟下可确定性断言。
 *
 * 状态机本体（press→flying→embedded 的齿轮与 DOM 壳）暂在 `main.ts`，
 * 迁移前置与计划见 todo（WindowFrame 类型外提 + LaunchHost 效果接口）。
 */

export type LaunchRect = { left: number; top: number; width: number; height: number };

/** 启动定位：每次启动可指定，缺省保持原来的图标起飞、居中落点 */
export type LaunchPositioning = {
    /** 动画起点（视口矩形）；缺省用 sourceRect/sourceEl，再缺省屏幕中心 64×64 */
    from?: LaunchRect;
    /** 落点（屏内左上，与 placeWindow 同坐标系）；缺省按工作区居中 */
    to?: { left: number; top: number };
};

/** 起点默认链：显式 from > sourceRect > 屏幕中心 64×64 图标位 */
export function resolveLaunchStart(
    position: LaunchPositioning | undefined,
    sourceRect: LaunchRect | undefined,
    stage: { width: number; height: number },
): LaunchRect {
    return (
        position?.from ??
        sourceRect ?? {
            left: stage.width / 2 - 32,
            top: stage.height / 2 - 32,
            width: 64,
            height: 64,
        }
    );
}

/**
 * 落点解析：显式 to 用给定左上（尺寸归窗口自己），缺省把窗口盒放到居中位置。
 * `centered` 是居中锚点（工作区中心或窗口居中管理器算出的左上）。
 */
export function resolveLaunchTarget(
    position: LaunchPositioning | undefined,
    size: { width: number; height: number },
    centered: { left: number; top: number },
): LaunchRect {
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const at = position?.to ?? centered;
    return { left: at.left, top: at.top, width, height };
}

/** 虚拟屏局部矩形 → 屏幕（视口）矩形 */
export function screenRectOf(transform: { x: number; y: number; scale: number }, local: LaunchRect): LaunchRect {
    return {
        left: transform.x + local.left * transform.scale,
        top: transform.y + local.top * transform.scale,
        width: local.width * transform.scale,
        height: local.height * transform.scale,
    };
}

/** 屏幕（视口）矩形 → 虚拟屏局部矩形 */
export function localRectOf(transform: { x: number; y: number; scale: number }, rect: LaunchRect): LaunchRect {
    const scale = Math.max(0.0001, transform.scale);
    return {
        left: (rect.left - transform.x) / scale,
        top: (rect.top - transform.y) / scale,
        width: rect.width / scale,
        height: rect.height / scale,
    };
}

/** 矩形中心 */
export function rectCenter(rect: LaunchRect): { x: number; y: number } {
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** 以中心和尺寸围出盒矩形（飞行几何每帧的收尾） */
export function boxAroundCenter(center: { x: number; y: number }, size: { width: number; height: number }): LaunchRect {
    return {
        left: center.x - size.width / 2,
        top: center.y - size.height / 2,
        width: size.width,
        height: size.height,
    };
}

/** 两点按进度插值（飞行中心、追平中心共用） */
export function lerpCenter(
    from: { x: number; y: number },
    to: { x: number; y: number },
    t: number,
): { x: number; y: number } {
    return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

/** 屏的落点相对起飞时记录的飞行目标变了 = 被别的操作（手势/总览/切屏）接管 */
export function isFlightTakenOver(
    target: { x: number; y: number; scale: number } | undefined,
    base: { x: number; y: number; scale: number } | undefined,
): boolean {
    if (!target || !base) return false;
    return (
        Math.abs(target.x - base.x) > 0.5 ||
        Math.abs(target.y - base.y) > 0.5 ||
        Math.abs(target.scale - base.scale) > 0.001
    );
}

/**
 * 支配条件（槽交给屏幕）：飞行结束；固定坐标阶段还要等屏停稳
 * （停稳后固定位置和屏幕位置重合，嵌入不跳）。
 */
export function canDominate(input: {
    phase: string;
    trackScreen: boolean;
    gearRunning: boolean;
    screenSettled: boolean;
}): boolean {
    if (input.phase !== "flying") return false;
    if (input.gearRunning) return false;
    if (!input.trackScreen && !input.screenSettled) return false;
    return true;
}
