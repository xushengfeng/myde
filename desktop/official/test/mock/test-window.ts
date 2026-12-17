import { MockApp, type MockAppConfig } from "../../../../test/mock/apps";

/**
 * 测试窗口 mock：替代 `test/simple_app` 里的 window_open/background_effect。
 * 首帧前向服务端报 0×0、几何/首帧延迟提交、服务端装饰、configure 后按新尺寸重绘，
 * 都按真实客户端的时序在虚拟时钟上发生，测试不用启动 weston 和 Rust 应用。
 */
export class TestWindowApp extends MockApp {
    private committed = false;
    private pendingSize: { width: number; height: number } | null = null;
    private blurApplied = false;

    constructor(config: MockAppConfig) {
        super({
            ...config,
            ownTitleBar: false,
            reportInitialSize: false,
            deferGeometry: true,
        });
    }

    init(): void {
        this.committed = false;
        this.pendingSize = null;
        this.blurApplied = false;
    }

    protected onConfigure(width: number, height: number): void {
        if (this.config.sizeMode !== "configure") return;
        if (width > 0 && height > 0) this.pendingSize = { width, height };
    }

    render(): void {
        let changed = false;
        if (!this.committed) {
            this.committed = true;
            changed = true;
        } else if (this.pendingSize) {
            this.width = this.pendingSize.width;
            this.height = this.pendingSize.height;
            this.pendingSize = null;
            changed = true;
        }
        if (changed) {
            this.canvas.width = this.width;
            this.canvas.height = this.height;
            if (this.renderTools && this.surfaceId) {
                this.renderTools.setXdgSurfaceGeo(this.surfaceId, this.width, this.height, 0, 0);
            }
        }
        if (this.config.style === "background-effect" && this.renderTools && this.surfaceId && !this.blurApplied) {
            this.blurApplied = true;
            const inset = 12;
            this.renderTools.setBlurRegion(this.surfaceId, [
                { x: inset, y: inset, width: this.width - inset * 2, height: this.height - inset * 2, type: "+" },
                { x: 34, y: 34, width: 176, height: 112, type: "-" },
            ]);
        }
        super.render();
        if (changed) this.client?.emit("windowResized", this.windowId, this.width, this.height);
    }

    renderContent(): void {
        const ctx = this.ctx;
        const alpha = Math.max(0, Math.min(255, this.config.alpha ?? 255)) / 255;
        const effect = this.config.style === "background-effect";
        ctx.clearRect(0, 0, this.width, this.height);
        if (effect) {
            const radius = 26;
            ctx.beginPath();
            ctx.roundRect(0, 0, this.width, this.height, radius);
            ctx.fillStyle = `rgba(64, 120, 190, ${alpha * 0.85})`;
            ctx.fill();
            ctx.clearRect(34, 34, 176, 112);
            return;
        }
        const border = 6;
        ctx.fillStyle = `rgba(250, 250, 250, ${alpha})`;
        ctx.fillRect(0, 0, this.width, this.height);
        const cell = 48;
        for (let y = border; y < this.height - border; y += cell) {
            for (let x = border; x < this.width - border; x += cell) {
                const checker = (Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 0;
                ctx.fillStyle = checker ? `rgba(196, 92, 40, ${alpha})` : `rgba(240, 190, 140, ${alpha})`;
                ctx.fillRect(x, y, Math.min(cell, this.width - border - x), Math.min(cell, this.height - border - y));
            }
        }
        const bandY = Math.max(0, Math.floor(this.height / 2) - 12);
        ctx.fillStyle = `rgba(220, 60, 60, ${alpha})`;
        ctx.fillRect(border, bandY, Math.max(0, this.width - border * 2), Math.min(24, this.height - bandY));
    }

    handlePointerInContent(): void {}

    handleKey(): void {}
}
