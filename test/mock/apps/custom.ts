import { MockApp } from "./base";

/** 可配置的通用 mock 窗口：纯色背景 + 标签，底部有一个随帧移动的条 */
export class CustomMockApp extends MockApp {
    private frame = 0;

    init(): void {
        this.frame = 0;
    }

    renderContent(): void {
        this.ctx.fillStyle = this.config.color ?? "#3b6ea5";
        this.ctx.fillRect(0, 0, this.width, this.height);

        this.ctx.textAlign = "center";
        this.ctx.textBaseline = "middle";

        this.ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
        this.ctx.font = "20px system-ui, sans-serif";
        this.ctx.fillText(this.config.label ?? this.title, this.width / 2, this.height / 2);

        this.ctx.fillStyle = "rgba(255, 255, 255, 0.62)";
        this.ctx.font = "12px system-ui, sans-serif";
        this.ctx.fillText(
            `${this.config.appid ?? this.config.id} · ${this.width}×${this.height}`,
            this.width / 2,
            this.height / 2 + 28,
        );

        // 移动条：测试步进虚拟时钟时可以直接看到 mock 软件也在推进
        const x = (this.frame++ * 3) % Math.max(1, this.width);
        this.ctx.fillStyle = "rgba(255, 255, 255, 0.4)";
        this.ctx.fillRect(x, this.height - 6, 12, 6);
    }

    handlePointerInContent(): void {}

    handleKey(): void {}
}
