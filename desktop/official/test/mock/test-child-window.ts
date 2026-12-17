import type { renderTools } from "../../../../src/wayland/render_tools";
import type { MockApp, MockAppConfig } from "../../../../test/mock/apps";
import { createMockWindow, type MockWaylandClient } from "../../../../test/mock/myde-mock";
import { delay, nextFrame } from "../../src/clock";

type ChildWindow = {
    winId: string;
    surfaceId: string;
    width: number;
    height: number;
    canvas: OffscreenCanvas;
    ctx: OffscreenCanvasRenderingContext2D;
    window: ReturnType<typeof createMockWindow>;
};

/**
 * 替代 test/simple_app 的 child_window：一个连接里的父子两个窗口。
 * 父窗口可先/后最大化，子窗口可晚设置 parent；内容用绿/红纯色供截图断言层叠。
 */
export class TestChildWindowApp {
    windowId: string | null = null;
    private client!: MockWaylandClient;
    private renderTools!: renderTools;
    private windows = new Map<string, ChildWindow>();
    private parent: ChildWindow | undefined;
    private running = true;
    private destroyed = false;
    private firstFrameDone = false;

    constructor(private readonly config: MockAppConfig) {}

    setClient(client: MockWaylandClient): void {
        this.client = client;
    }

    setRenderTools(tools: renderTools): void {
        this.renderTools = tools;
    }

    private createWindow(winId: string, width: number, height: number, title: string, color: string): ChildWindow {
        const appid = this.config.appid ?? this.config.id;
        const window = createMockWindow(winId, {
            onAppidChanged: (next) => this.client.emit("windowAppid", winId, next),
            onTitleChanged: (next) => this.client.emit("windowTitle", winId, next),
        });
        window.setWinBoxData({ width, height });
        window.setDecorated(true);
        window.setAppid(appid);
        window.setTitle(title);
        const surfaceId = `surface-${winId}`;
        this.renderTools.bindCanvas(surfaceId);
        this.renderTools.createXdgSurfaceEle(surfaceId, surfaceId);
        this.renderTools.asToplevel(surfaceId);
        this.renderTools.setXdgSurfaceGeo(surfaceId, width, height, 0, 0);
        (window as unknown as { setRenderId(id: string): void }).setRenderId(surfaceId);
        this.client.getWindows().set(winId, window);
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, width, height);
        const entry: ChildWindow = { winId, surfaceId, width, height, canvas, ctx, window };
        this.windows.set(winId, entry);
        return entry;
    }

    createWindowRoot(): string | null {
        if (!this.client || !this.renderTools) return null;
        const appid = this.config.appid ?? this.config.id;
        this.client.setAppid(appid);
        const parent = this.createWindow("win-parent", 800, 600, "Parent Window", "#28c828");
        this.parent = parent;
        this.windowId = parent.winId;
        this.client.on("windowClosed", (winId: string) => this.handleClosed(winId));
        const renderLoop = () => {
            if (!this.running) return;
            for (const entry of this.windows.values()) {
                this.renderTools.renderCanvas(entry.canvas, entry.surfaceId);
                this.client.emit("windowFrame", entry.winId);
            }
            if (!this.firstFrameDone) {
                this.firstFrameDone = true;
                if (this.config.maximizeParent !== false && this.config.maximizeAfterChild !== true) {
                    this.client.emit("windowMaximized", parent.winId);
                }
            }
            nextFrame(renderLoop);
        };
        nextFrame(renderLoop);

        const childDelay = Math.max(0, this.config.childDelayMs ?? 800);
        delay(childDelay, () => this.createChild());
        if (this.config.maximizeParent !== false && this.config.maximizeAfterChild === true) {
            delay(childDelay + 500, () => {
                if (this.running) this.client.emit("windowMaximized", parent.winId);
            });
        }
        return parent.surfaceId;
    }

    private createChild(): void {
        if (!this.running || !this.parent) return;
        const child = this.createWindow("win-child", 400, 300, "Child Dialog", "#dc2828");
        this.client.emit("windowCreated", child.winId, child.surfaceId);
        const attachParent = () => {
            if (!this.running) return;
            this.client.emit("windowParent", child.winId, this.parent?.winId);
        };
        if (this.config.lateParent === true) delay(200, attachParent);
        else attachParent();
    }

    private handleClosed(winId: string): void {
        const entry = this.windows.get(winId);
        if (!entry) return;
        this.renderTools.destroyXdgSurfaceEle(entry.surfaceId, "toplevel");
        this.renderTools.destroyCanvas(entry.surfaceId);
        this.client.getWindows().delete(winId);
        this.windows.delete(winId);
        if (this.windows.size === 0) {
            this.running = false;
            this.parent = undefined;
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.running = false;
        for (const winId of [...this.windows.keys()]) this.handleClosed(winId);
    }

    getCanvas(): OffscreenCanvas | undefined {
        return this.parent?.canvas;
    }
}

export function createChildWindowApp(config: MockAppConfig): MockApp {
    const app = new TestChildWindowApp(config);
    const wrapper = {
        windowId: null as string | null,
        setClient: (client: MockWaylandClient) => app.setClient(client),
        setRenderTools: (tools: renderTools) => app.setRenderTools(tools),
        createWindow: () => {
            const id = app.createWindowRoot();
            wrapper.windowId = app.windowId;
            return id;
        },
        startAnimation: () => {},
        stopAnimation: () => {},
        destroy: () => app.destroy(),
        getCanvas: () => app.getCanvas(),
        getSize: () => ({ width: config.width, height: config.height }),
    };
    return wrapper as unknown as MockApp;
}
