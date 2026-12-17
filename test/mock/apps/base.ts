import type { renderTools } from "../../../src/wayland/render_tools";
import type { MockWaylandClient, MockWaylandWindow } from "../myde-mock";
import { createMockWindow } from "../myde-mock";

export interface MockAppConfig {
    id: string;
    name: string;
    icon: string;
    width: number;
    height: number;
    /** 窗口 appid，默认同 id */
    appid?: string;
    /** custom mock 的内容颜色 / 标签 */
    color?: string;
    label?: string;
    /** 请求服务端装饰（桌面画标题栏），默认 false */
    decorated?: boolean;
    /** 是否自己画标题栏，默认 true；服务端装饰的测试窗口用 false */
    ownTitleBar?: boolean;
    /** 窗口创建后先不提交首帧/几何（等 mock 时钟推进后再 startAnimation） */
    deferred?: boolean;
    /** 首帧前向服务端报告 0×0（桌面按默认尺寸起启动动画） */
    reportInitialSize?: boolean;
    /** 首帧前不设置 xdg 几何 */
    deferGeometry?: boolean;
    sizeMode?: "fixed" | "configure";
    alpha?: number;
    style?: string;
    childDelayMs?: number;
    maximizeParent?: boolean;
    maximizeAfterChild?: boolean;
    lateParent?: boolean;
}

/** 帧调度器：默认真实 rAF；桌面 mock 可注入虚拟时钟（如 official 的 clock.nextFrame） */
export type MockAppFrameScheduler = (cb: () => void) => void;

let frameScheduler: MockAppFrameScheduler = (cb) => requestAnimationFrame(cb);
let appNow: () => number = () => Date.now();

/** 替换 mock 应用的帧调度器；传 undefined 恢复真实 rAF */
export function setMockAppFrameScheduler(scheduler?: MockAppFrameScheduler): void {
    frameScheduler = scheduler ?? ((cb) => requestAnimationFrame(cb));
}

/** 替换 mock 应用的当前时间源；传 undefined 恢复 Date.now */
export function setMockAppNow(now?: () => number): void {
    appNow = now ?? (() => Date.now());
}

/** mock 应用当前时间（和帧调度器一起接入桌面 mock 时钟） */
export function mockNow(): number {
    return appNow();
}

const TITLE_BAR_HEIGHT = 32;

let nextWindowSeq = 0;

export abstract class MockApp {
    protected canvas: OffscreenCanvas;
    protected ctx: OffscreenCanvasRenderingContext2D;
    protected animationActive = false;
    protected width: number;
    protected height: number;
    protected readonly ownTitleBar: boolean;
    protected readonly titleBarHeight: number;
    protected client: MockWaylandClient | null = null;
    protected window: MockWaylandWindow | null = null;
    public windowId: string | null = null;
    protected renderTools: renderTools | null = null;
    protected surfaceId: string | null = null;
    protected title: string;
    protected isMaximized = false;
    private destroyed = false;

    constructor(protected config: MockAppConfig) {
        this.width = config.width;
        this.height = config.height;
        this.title = config.name;
        this.ownTitleBar = config.ownTitleBar !== false;
        this.titleBarHeight = this.ownTitleBar ? TITLE_BAR_HEIGHT : 0;
        // canvas总高度 = 标题栏高度 + 内容高度
        this.canvas = new OffscreenCanvas(this.width, this.height + this.titleBarHeight);
        this.ctx = this.canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
    }

    abstract init(): void;
    abstract renderContent(): void;
    abstract handlePointerInContent(event: "move" | "down" | "up", x: number, y: number): void;
    abstract handleKey(key: string, state: "pressed" | "released"): void;

    setClient(client: MockWaylandClient): void {
        this.client = client;
    }

    setRenderTools(renderTools: renderTools): void {
        this.renderTools = renderTools;
    }

    createWindow(): string | null {
        if (!this.client) return null;

        this.windowId = `win-${++nextWindowSeq}`;
        this.window = createMockWindow(this.windowId, {
            onAppidChanged: (appid) => this.client?.emit("windowAppid", this.windowId, appid),
            onTitleChanged: (title) => this.client?.emit("windowTitle", this.windowId, title),
        });

        const initialWidth = this.config.reportInitialSize === false ? 0 : this.width;
        const initialHeight = this.config.reportInitialSize === false ? 0 : this.height + this.titleBarHeight;
        this.window.setWinBoxData({ width: initialWidth, height: initialHeight });
        this.window.setDecorated?.(this.config.decorated === true);

        // clientId 是连接，appid 是每个 xdg toplevel 自己的身份：两边都设，窗口值优先
        const appid = this.config.appid ?? this.config.id;
        this.client.setAppid(appid);
        this.window.setAppid(appid);
        this.window.setTitle(this.title);

        // 创建wayland surface
        if (this.renderTools) {
            this.surfaceId = `surface-${this.windowId}`;
            this.renderTools.bindCanvas(this.surfaceId);
            this.renderTools.createXdgSurfaceEle(this.surfaceId, this.surfaceId);
            this.renderTools.asToplevel(this.surfaceId);
            if (this.config.deferGeometry !== true) {
                this.renderTools.setXdgSurfaceGeo(this.surfaceId, this.width, this.height + this.titleBarHeight, 0, 0);
            }

            // 设置renderId
            (this.window as any).setRenderId(this.surfaceId);
        }

        this.window.point.sendPointerEvent = (type, p) => {
            this.handlePointer(type, p.x, p.y);
        };
        this.window.point.sendKeyEvent = (code, state) => {
            this.handleKey(String(code), state);
        };

        this.client.getWindows().set(this.windowId, this.window);

        this.client.on(
            "windowConfigure",
            (id: string, configure: { width: number; height: number; states: Record<string, boolean> }) => {
                if (id === this.windowId) this.onConfigure(configure.width, configure.height, configure.states);
            },
        );

        this.client.on("windowMaximized", (id: string) => {
            if (id === this.windowId) {
                this.isMaximized = true;
            }
        });

        this.client.on("windowUnMaximized", (id: string) => {
            if (id === this.windowId) {
                this.isMaximized = false;
            }
        });

        // 桌面/远端关闭窗口时 server 会回发 windowClosed；停掉渲染和 surface，避免应用继续空转
        this.client.on("windowClosed", (id: string) => {
            if (id === this.windowId) this.destroy();
        });

        this.init();
        if (this.config.deferred !== true) this.startAnimation();

        return this.surfaceId || this.windowId;
    }

    /** 桌面下发 configure（最大化/全屏/尺寸）时调用；默认固定尺寸应用不跟随 */
    protected onConfigure(_width: number, _height: number, _states: Record<string, boolean>): void {}

    protected drawTitleBar(): void {
        const ctx = this.ctx;

        // 标题栏背景
        const gradient = ctx.createLinearGradient(0, 0, 0, this.titleBarHeight);
        gradient.addColorStop(0, "#4a4a6a");
        gradient.addColorStop(1, "#3a3a5a");
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, this.width, this.titleBarHeight);

        // 标题文本
        ctx.fillStyle = "#ffffff";
        ctx.font = "13px system-ui, -apple-system, sans-serif";
        ctx.textBaseline = "middle";
        ctx.fillText(this.title, 12, this.titleBarHeight / 2);

        // 按钮
        const buttonRadius = 7;
        const buttonY = this.titleBarHeight / 2;
        const buttonSpacing = 24;
        const buttonsStartX = this.width - 12 - buttonSpacing * 2;

        // 关闭按钮（红色）
        ctx.beginPath();
        ctx.arc(buttonsStartX + buttonSpacing * 2, buttonY, buttonRadius, 0, Math.PI * 2);
        ctx.fillStyle = "#ff6b6b";
        ctx.fill();

        // 最大化按钮（绿色）
        ctx.beginPath();
        ctx.arc(buttonsStartX + buttonSpacing, buttonY, buttonRadius, 0, Math.PI * 2);
        ctx.fillStyle = this.isMaximized ? "#4ecdc4" : "#4ecdc4";
        ctx.fill();

        // 最小化按钮（黄色）
        ctx.beginPath();
        ctx.arc(buttonsStartX, buttonY, buttonRadius, 0, Math.PI * 2);
        ctx.fillStyle = "#feca57";
        ctx.fill();
    }

    protected handlePointer(event: "move" | "down" | "up", x: number, y: number): void {
        // 检查是否在标题栏区域
        if (y < this.titleBarHeight) {
            if (event === "down") {
                // 检查是否点击了按钮
                const buttonRadius = 7;
                const buttonY = this.titleBarHeight / 2;
                const buttonSpacing = 24;
                const buttonsStartX = this.width - 12 - buttonSpacing * 2;

                // 关闭按钮
                const closeBtnX = buttonsStartX + buttonSpacing * 2;
                if (Math.sqrt((x - closeBtnX) ** 2 + (y - buttonY) ** 2) <= buttonRadius) {
                    this.destroy();
                    return;
                }

                // 最大化按钮
                const maximizeBtnX = buttonsStartX + buttonSpacing;
                if (Math.sqrt((x - maximizeBtnX) ** 2 + (y - buttonY) ** 2) <= buttonRadius) {
                    this.toggleMaximize();
                    return;
                }

                // 最小化按钮
                const minimizeBtnX = buttonsStartX;
                if (Math.sqrt((x - minimizeBtnX) ** 2 + (y - buttonY) ** 2) <= buttonRadius) {
                    this.minimize();
                    return;
                }

                // 标题栏拖拽
                this.startDrag();
            }
            return;
        }

        // 内容区域的事件
        this.handlePointerInContent(event, x, y - this.titleBarHeight);
    }

    protected toggleMaximize(): void {
        if (this.isMaximized) {
            // 取消最大化
            this.client?.emit("windowUnMaximized", this.windowId);
        } else {
            // 最大化
            this.client?.emit("windowMaximized", this.windowId);
        }
    }

    protected minimize(): void {
        // 最小化逻辑
    }

    protected startDrag(): void {
        // 拖拽逻辑，触发windowStartMove事件
        this.client?.emit("windowStartMove", this.windowId);
    }

    resize(width: number, height: number): void {
        this.width = width;
        this.height = height;
        this.canvas.width = width;
        this.canvas.height = height + this.titleBarHeight;
        if (this.renderTools && this.surfaceId) {
            this.renderTools.setXdgSurfaceGeo(this.surfaceId, width, height + this.titleBarHeight, 0, 0);
        }
    }

    render(): void {
        // 清空canvas
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        // 绘制标题栏
        if (this.ownTitleBar) this.drawTitleBar();

        // 绘制内容
        this.ctx.save();
        if (this.ownTitleBar) this.ctx.translate(0, this.titleBarHeight);
        this.renderContent();
        this.ctx.restore();
    }

    startAnimation(): void {
        if (this.animationActive) return;
        this.animationActive = true;
        const animate = () => {
            if (!this.animationActive) return;
            this.render();
            // 渲染到wayland surface
            if (this.renderTools && this.surfaceId) {
                this.renderTools.renderCanvas(this.canvas, this.surfaceId);
            }
            // 窗口共享按 window.frame 判断有新帧；自己的 client 再 fan-in 到 server
            if (this.windowId) this.client?.emit("windowFrame", this.windowId);
            frameScheduler(animate);
        };
        frameScheduler(animate);
    }

    stopAnimation(): void {
        // 调度器可能不支持取消（虚拟时钟只排队），用标志位停掉下一次续排
        this.animationActive = false;
    }

    getCanvas(): OffscreenCanvas {
        return this.canvas;
    }

    getSize(): { width: number; height: number } {
        return { width: this.width, height: this.height };
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.stopAnimation();
        if (this.renderTools && this.surfaceId) {
            this.renderTools.destroyXdgSurfaceEle(this.surfaceId, "toplevel");
            this.renderTools.destroyCanvas(this.surfaceId);
        }
        if (this.client && this.windowId) {
            // 触发windowClosed事件
            this.client.emit("windowClosed", this.windowId);
            this.client.getWindows().delete(this.windowId);

            // 如果所有窗口都关闭了，触发close事件
            if (this.client.getWindows().size === 0) {
                this.client.emit("close");
            }
        }
    }
}
