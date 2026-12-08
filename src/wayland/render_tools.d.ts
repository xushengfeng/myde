export type renderToolsOn = {
    onToplevelCreate?: (wid: string) => void;
    onToplevelRemove?: (wid: string) => void;
    /**
     * xdg 根的显示尺寸（CSS px，已乘输出 scale）：取 xdg window geometry，
     * 不含客户端自绘阴影/装饰（buffer 可能更大）。没有显式几何时是 surface 子树包围盒。
     * 几何变化或像素/画布尺寸写进 DOM 的同一时刻发出，供桌面让窗口外框跟随 surface，
     * 避免用 ResizeObserver 之类异步观察产生一帧偏差。
     */
    onXdgSurfaceSize?: (xdgId: string, width: number, height: number) => void;
    // canvas为string时是语义光标（wp_cursor_shape_device_v1.shape的枚举名，热点为0），undefined表示隐藏光标
    // hx/hy 是 surface-local 热点；scale 是当前输出缩放，桌面显示热点 = hx/hy × scale
    onCursorUpdata?: (canvas: OffscreenCanvas | string | undefined, hx: number, hy: number, scale: number) => void;
};

export interface renderTools {
    on(op?: renderToolsOn): void;
    idScope(): (id: unknown) => string;
    bindCanvas(id: string): void;
    /**
     * 输出缩放（桌面显示 px = surface 逻辑 px × scale）。
     * renderTools 内部保存逻辑几何，scale 变化时重新套到 DOM 上。
     */
    setScale?(scale: number): void;
    /**
     * `op.logicalWidth/Height` 是 surface 逻辑尺寸；官方实现会按 `scale` 算 CSS 尺寸。
     * 不传时保持位图原尺寸（外部实现的旧行为）。
     */
    renderCanvas(canvas: OffscreenCanvas, id: string, op?: { logicalWidth: number; logicalHeight: number }): void;
    /**
     * 背景模糊区域（`ext_background_effect_v1`，surface 局部逻辑坐标，含 `+`/`-` 语义）。
     * 渲染在 surface 像素之下、桌面内容之上；`undefined`/空区域表示移除。
     * 在 `wl_surface.commit` 后调用，和 `renderCanvas` 一样按 `setScale` 换到 CSS px。
     */
    setBlurRegion(
        id: string,
        region: { x: number; y: number; width: number; height: number; type: "+" | "-" }[] | undefined,
    ): void;
    destroyCanvas(id: string): void;
    setCanvasAnchor(id: string, parentId: string): void;
    setCanvasOffset(id: string, x: number, y: number): void;
    setBufferOffset(id: string, x: number, y: number): void;
    createXdgSurfaceEle(id: string, canvasId: string): void;
    getXdgSurfaceEle(id: string): unknown;
    destroyXdgSurfaceEle(id: string, type: "toplevel" | "popup"): void;
    setXdgSurfaceGeo(id: string, width: number, height: number, offsetX: number, offsetY: number): void;
    asToplevel(id: string): void;
    /** 桌面提供 popup 宿主（在窗口装饰层外面）；不设置时 popup 挂在 xdg 根元素上 */
    setPopupHost?(id: string, host: HTMLElement | undefined): void;
    addPopupToXdgSurface(popupSurfaceId: string, parentSurfaceId: string): void;
    setPopupPosi(popupSurfaceId: string, x: number, y: number): void;
    // canvas为string时是语义光标（wp_cursor_shape_device_v1.shape的枚举名，热点为0），undefined表示隐藏光标
    setCursor(canvas: OffscreenCanvas | string | undefined, hotspotX: number, hotspotY: number): void;
}
