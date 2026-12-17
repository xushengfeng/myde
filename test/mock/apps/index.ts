import type { renderTools } from "../../../src/wayland/render_tools";
import type { MockWaylandClient } from "../myde-mock";
import type { MockApp, MockAppConfig } from "./base";
import { BouncingBallApp } from "./bouncing-ball";
import { CustomMockApp } from "./custom";
import { MouseTrailApp } from "./mouse-trail";
import { RotatingShapeApp } from "./rotating-shape";

export type { MockAppConfig, MockAppFrameScheduler } from "./base";
export { MockApp, mockNow, setMockAppFrameScheduler, setMockAppNow } from "./base";

export const mockApps: Record<string, MockAppConfig> = {
    "bouncing-ball": {
        id: "bouncing-ball",
        name: "Bouncing Ball",
        icon: "🎯",
        width: 800,
        height: 600,
    },
    "mouse-trail": {
        id: "mouse-trail",
        name: "Mouse Trail",
        icon: "🖱️",
        width: 800,
        height: 600,
    },
    "rotating-shape": {
        id: "rotating-shape",
        name: "Rotating Shape",
        icon: "🔄",
        width: 800,
        height: 600,
    },
    custom: {
        id: "custom",
        name: "Custom Mock",
        icon: "▦",
        width: 640,
        height: 480,
    },
};

export type MockAppFactory = (config: MockAppConfig) => MockApp;

const mockAppFactories: Record<string, MockAppFactory> = {
    "bouncing-ball": (config) => new BouncingBallApp(config),
    "mouse-trail": (config) => new MouseTrailApp(config),
    "rotating-shape": (config) => new RotatingShapeApp(config),
    custom: (config) => new CustomMockApp(config),
};

/** 注册自定义 mock 软件：配置进应用列表，factory 决定窗口内容/行为 */
export function registerMockApp(config: MockAppConfig, factory: MockAppFactory): void {
    mockApps[config.id] = config;
    mockAppFactories[config.id] = factory;
}

/** 注册一个 custom 外观的自定义 mock 软件（纯色 + 标签） */
export function registerCustomMockApp(config: MockAppConfig): void {
    registerMockApp(config, (next) => new CustomMockApp(next));
}

export function unregisterMockApp(id: string): void {
    delete mockApps[id];
    delete mockAppFactories[id];
}

/** 单次启动覆盖：不修改注册表，只影响这次实例 */
export type MockAppLaunchOptions = {
    appid?: string;
    title?: string;
    width?: number;
    height?: number;
    /** custom mock 的内容颜色 / 标签 */
    color?: string;
    label?: string;
    decorated?: boolean;
    ownTitleBar?: boolean;
    deferred?: boolean;
    reportInitialSize?: boolean;
    deferGeometry?: boolean;
    sizeMode?: "fixed" | "configure";
    alpha?: number;
    style?: string;
    childDelayMs?: number;
    maximizeParent?: boolean;
    maximizeAfterChild?: boolean;
    lateParent?: boolean;
};

export function createMockApp(
    id: string,
    client: MockWaylandClient,
    renderTools: renderTools,
    options: MockAppLaunchOptions = {},
): { app: MockApp; renderId: string } | null {
    const base = mockApps[id];
    const factory = mockAppFactories[id];
    if (!base || !factory) return null;
    const config: MockAppConfig = {
        ...base,
        ...(options.appid === undefined ? {} : { appid: options.appid }),
        ...(options.title === undefined ? {} : { name: options.title }),
        ...(options.width === undefined ? {} : { width: options.width }),
        ...(options.height === undefined ? {} : { height: options.height }),
        ...(options.color === undefined ? {} : { color: options.color }),
        ...(options.label === undefined ? {} : { label: options.label }),
        ...(options.decorated === undefined ? {} : { decorated: options.decorated }),
        ...(options.ownTitleBar === undefined ? {} : { ownTitleBar: options.ownTitleBar }),
        ...(options.deferred === undefined ? {} : { deferred: options.deferred }),
        ...(options.reportInitialSize === undefined ? {} : { reportInitialSize: options.reportInitialSize }),
        ...(options.deferGeometry === undefined ? {} : { deferGeometry: options.deferGeometry }),
        ...(options.sizeMode === undefined ? {} : { sizeMode: options.sizeMode }),
        ...(options.alpha === undefined ? {} : { alpha: options.alpha }),
        ...(options.style === undefined ? {} : { style: options.style }),
        ...(options.childDelayMs === undefined ? {} : { childDelayMs: options.childDelayMs }),
        ...(options.maximizeParent === undefined ? {} : { maximizeParent: options.maximizeParent }),
        ...(options.maximizeAfterChild === undefined ? {} : { maximizeAfterChild: options.maximizeAfterChild }),
        ...(options.lateParent === undefined ? {} : { lateParent: options.lateParent }),
    };

    const app = factory(config);
    app.setClient(client);
    app.setRenderTools(renderTools);
    const renderId = app.createWindow();
    if (!renderId) return null;

    return { app, renderId };
}

export function getMockAppIcon(icon: string, size: number = 48): string {
    // 使用一个简单的SVG作为图标
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="#2a2a4a"/>
        <text x="${size / 2}" y="${size / 2}" text-anchor="middle" dominant-baseline="central" font-size="${size * 0.5}" fill="white">${icon}</text>
    </svg>`;
    // 使用encodeURIComponent而不是btoa，因为emoji字符不能用btoa编码
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function getMockAppList(): Array<{ id: string; name: string; icon: string }> {
    return Object.values(mockApps).map((app) => ({
        id: app.id,
        name: app.name,
        icon: app.icon,
    }));
}
