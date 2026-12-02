import type { BatteryPoint } from "./perf_log";

const WINDOW_MS = 72 * 60 * 60 * 1000;
const COLOR_LINE = "#00aaff";
const COLOR_CHARGE = "#20a76b";
const COLOR_FLAT = "#20a76b44";
const COLOR_GRID = "#00000012";
const COLOR_TEXT = "#11111188";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

export type BatteryChart = {
    el: HTMLElement;
    setData(points: BatteryPoint[], now: number): void;
    destroy(): void;
};

/**
 * 最近 72 小时的电池百分比曲线。
 *
 * 绿色段表示充电，蓝色段表示放电；没有数据时只画网格和提示。
 */
export function createBatteryChart(options: { height?: number } = {}): BatteryChart {
    const height = Math.max(100, options.height ?? 170);
    const canvas = document.createElement("canvas");
    canvas.style.cssText = `display:block;width:100%;height:${height}px;border-radius:8px;background:#00000006;`;
    const el = document.createElement("div");
    el.style.cssText = "width:100%;min-width:0;";
    el.append(canvas);

    const context = canvas.getContext("2d");
    let points: BatteryPoint[] = [];
    let now = Date.now();
    let frame = 0;
    let disposed = false;

    const schedule = () => {
        if (disposed || frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            draw();
        });
    };

    const draw = () => {
        if (!context) return;
        const width = canvas.clientWidth;
        const boxHeight = canvas.clientHeight;
        if (width <= 0 || boxHeight <= 0) return;

        const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
        const pixelWidth = Math.max(1, Math.round(width * dpr));
        const pixelHeight = Math.max(1, Math.round(boxHeight * dpr));
        if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
            canvas.width = pixelWidth;
            canvas.height = pixelHeight;
        }
        context.setTransform(dpr, 0, 0, dpr, 0, 0);
        context.clearRect(0, 0, width, boxHeight);

        const left = 32;
        const right = 10;
        const top = 10;
        const bottom = 20;
        const plotWidth = Math.max(1, width - left - right);
        const plotHeight = Math.max(1, boxHeight - top - bottom);
        const start = now - WINDOW_MS;

        const xOf = (t: number) => left + ((t - start) / WINDOW_MS) * plotWidth;
        const yOf = (percent: number) => top + (1 - Math.min(100, Math.max(0, percent)) / 100) * plotHeight;

        context.font = `10px ${MONO}`;
        context.textBaseline = "middle";
        context.textAlign = "right";
        context.lineWidth = 1;

        for (const value of [0, 25, 50, 75, 100]) {
            const y = yOf(value);
            context.strokeStyle = COLOR_GRID;
            context.beginPath();
            context.moveTo(left, y);
            context.lineTo(left + plotWidth, y);
            context.stroke();
            context.fillStyle = COLOR_TEXT;
            context.fillText(`${value}%`, left - 6, y);
        }

        context.textAlign = "center";
        context.textBaseline = "top";
        context.fillStyle = COLOR_TEXT;
        const timeLabels = [
            { text: "72h前", t: start },
            { text: "48h前", t: start + WINDOW_MS / 3 },
            { text: "24h前", t: start + (WINDOW_MS * 2) / 3 },
            { text: "现在", t: now },
        ];
        for (const label of timeLabels) {
            const x = Math.min(left + plotWidth, Math.max(left, xOf(label.t)));
            context.fillText(label.text, x, top + plotHeight + 6);
        }

        context.save();
        context.beginPath();
        context.rect(left, top, plotWidth, plotHeight);
        context.clip();

        // 充电区间底色
        for (let index = 0; index < points.length; index++) {
            const point = points[index];
            if (!point.charging) continue;
            const next = points[index + 1];
            const a = Math.max(start, point.t);
            const b = Math.min(now, next?.t ?? now);
            if (b <= a) continue;
            context.fillStyle = COLOR_FLAT;
            context.fillRect(xOf(a), top, Math.max(1, xOf(b) - xOf(a)), plotHeight);
        }

        if (points.length > 1) {
            for (let index = 0; index < points.length - 1; index++) {
                const point = points[index];
                const next = points[index + 1];
                if (next.t < start || point.t > now) continue;
                const a = Math.max(start, point.t);
                const b = Math.min(now, next.t);
                if (b <= a) continue;
                const startPercent =
                    point.percent + ((next.percent - point.percent) * (a - point.t)) / Math.max(1, next.t - point.t);
                const endPercent =
                    point.percent + ((next.percent - point.percent) * (b - point.t)) / Math.max(1, next.t - point.t);
                context.strokeStyle = point.charging || next.charging ? COLOR_CHARGE : COLOR_LINE;
                context.lineWidth = 2;
                context.beginPath();
                context.moveTo(xOf(a), yOf(startPercent));
                context.lineTo(xOf(b), yOf(endPercent));
                context.stroke();
            }
        }

        const last = points[points.length - 1];
        if (last && last.t >= start) {
            context.fillStyle = last.charging ? COLOR_CHARGE : COLOR_LINE;
            context.beginPath();
            context.arc(Math.min(left + plotWidth, xOf(last.t)), yOf(last.percent), 2.5, 0, Math.PI * 2);
            context.fill();
        }

        context.restore();

        if (points.length === 0) {
            context.fillStyle = COLOR_TEXT;
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.font = `12px ${MONO}`;
            context.fillText("暂无电池记录", left + plotWidth / 2, top + plotHeight / 2);
        }
    };

    const resizeObserver = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => schedule());
    resizeObserver?.observe(el);

    return {
        el,
        setData(nextPoints, nextNow) {
            points = nextPoints;
            now = nextNow;
            schedule();
        },
        destroy() {
            disposed = true;
            resizeObserver?.disconnect();
            if (frame) cancelAnimationFrame(frame);
            frame = 0;
            el.remove();
        },
    };
}
