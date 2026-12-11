import type { USocket } from "myde-unix-socket";
import { EventEmitter } from "../event-emitter/event-emitter";
import {
    combineGains,
    composeGamma,
    DEFAULT_COLOR_TEMPERATURE,
    gainsAreNeutral,
    gammaForGains,
    MAX_COLOR_TEMPERATURE,
    MIN_COLOR_TEMPERATURE,
    normalizeColorTemperature,
} from "./color_math";
import {
    type DdcDetectEntry,
    ddcDisplayId,
    ddcMonitorName,
    parseDdcDetectOutput,
    parseDdcVcp,
    runCommand,
} from "./ddc";

const { ipcRenderer } = require("electron") as typeof import("electron");

export interface ScreenMode {
    width: number;
    height: number;
    /** Hz */
    refresh_rate: number;
}

/** 屏幕颜色处理能力 */
export interface ScreenColorCapabilities {
    /** 硬件 gamma LUT 条目数；0 表示不支持 */
    gamma_lut_size: number;
    /** 是否支持硬件 3×3 CTM */
    ctm: boolean;
    /** 是否支持 3D LUT（由 wrap 渲染器实现；启用后 wrap 强制离屏合成） */
    lut3d: boolean;
}

/** 每通道 gamma LUT，三个数组长度相同，取值 0..1 */
export interface GammaLut {
    red: number[];
    green: number[];
    blue: number[];
}

/** 3D LUT：size³ 个 RGB，长度 size³×3，r 下标变化最快，取值 0..1 */
export interface Lut3d {
    size: number;
    data: number[];
}

/**
 * 单个屏幕的颜色处理链，按上屏顺序执行：3D LUT → CTM → gamma LUT。
 * 字段缺省或 `null` 表示复位该阶段。
 */
export interface ScreenColor {
    gamma?: GammaLut | null;
    /** 3×3 矩阵，行主序，9 个数 */
    ctm?: number[] | null;
    lut3d?: Lut3d | null;
}

/** 连续型 VCP 特性的当前值/最大值 */
export interface DdcFeatureValue {
    current: number;
    max: number;
}

export interface RgbGain {
    red: number;
    green: number;
    blue: number;
}

/** 某个显示器能做的颜色控制；DDC 和 wrap 的能力在这里合并 */
export interface ColorDisplayCapabilities {
    /** 支持色温；min/max 是取值区间 */
    colorTemperature?: { min: number; max: number };
    rgbGain?: boolean;
    /** 以下三项只可能来自 wrap */
    gamma?: boolean;
    ctm?: boolean;
    lut3d?: boolean;
}

/**
 * 一个物理显示器的统一颜色视图。
 *
 * 同一个外接屏会按 DRM connector id 把 DDC 和 wrap 两条后端合并到一条记录里；
 * 色温/RGB 优先走 DDC，没有 DDC 时由 wrap 生成 gamma LUT。
 */
export interface ColorDisplay {
    /** `display:<sysfs connector 名>`（如 `display:card0-eDP-1`）；无法匹配时回退 `ddc:...` / `wrap:<index>` */
    id: string;
    name: string;
    connectorId?: number;
    capabilities: ColorDisplayCapabilities;
    /** 当前色温；DDC 读硬件，wrap 用 API 最近一次设置 */
    colorTemperature?: number;
    rgbGain?: RgbGain;
}

/** 只走 wrap 的 GPU 颜色管线；未提供的阶段表示复位 */
export interface ColorPipeline {
    gamma?: GammaLut;
    ctm?: number[];
    lut3d?: Lut3d;
}

export type ColorDisplayEvents = {
    added: [display: ColorDisplay];
    removed: [id: string];
    changed: [id: string, display: ColorDisplay];
};

type DdcBackend = {
    bus: number;
    /** 0x0C 连续色温 */
    temperature?: { min: number; max: number; current: number };
    /** 0x16/0x18/0x1A 的 max */
    rgbMax: [number, number, number];
    rgbGain?: RgbGain;
};

type WrapBackend = {
    index: number;
    caps: ScreenColorCapabilities;
    temperature: number;
    rgbGain: RgbGain;
    pipeline: ColorPipeline;
};

type DisplayRecord = {
    info: ColorDisplay;
    /** DDC/系统里的 connector 名，用于和 wrap 屏幕合并 */
    connectorName?: string;
    ddc?: DdcBackend;
    wrap?: WrapBackend;
};

const RGB_CODES = [0x16, 0x18, 0x1a] as const;
const RGB_KEYS = ["red", "green", "blue"] as const;
const MAX_LUT3D_SIZE = 48;
const DISPLAY_ID_PREFIX = "display:";

export interface Screen {
    name: string;
    /** DRM connector id；旧版 wrap 没有，用于和 DDC 显示器合并 */
    connector_id?: number;
    /** sysfs connector 名（如 card0-eDP-1）；旧版 wrap 没有 */
    connector_name?: string;
    width: number;
    height: number;
    /** Hz */
    refresh_rate: number;
    /** wrap 报告的可用模式；旧版 wrap 或不支持的后端没有该字段 */
    modes?: ScreenMode[];
    /** 颜色处理能力；旧版 wrap 没有该字段 */
    color?: ScreenColorCapabilities;
}

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface Transform {
    rotation?: number;
}

export interface ScreenPowerResult {
    on: boolean;
    /** 实际被接受的屏幕下标；winit 后端为空 */
    screens: number[];
}

interface DisplayMessage {
    type: string;
    [key: string]: unknown;
}

interface PendingRequest {
    resolve: (value: unknown) => void;
    reject: (reason: Error) => void;
    timer?: ReturnType<typeof setTimeout>;
}

type DisplayEvents = Record<string, unknown[]> & ColorDisplayEvents;

export class display extends EventEmitter<DisplayEvents> {
    private socket: USocket | null = null;
    /**
     * 每个响应类型一条队列。
     *
     * wrap 的响应只带 `type`、没有请求 id，同一类型可以同时有多个请求在飞
     * （例如加载时的 `getScreens` 和屏幕信息同步）。响应在连接上按请求顺序
     * 返回，所以按类型 FIFO 对应即可，不能用单个槽位互相覆盖。
     */
    private pendingRequests = new Map<string, PendingRequest[]>();
    private buffer: ArrayBuffer = new ArrayBuffer(0);
    private type: "desktop" | "window" = "window";
    private features = new Set<string>();
    /** 桌面脚本执行到末尾后才回应 wrap 心跳；加载器在桌面入口末尾调用 markReady() */
    private ready = false;

    /* ---- 颜色控制状态：DDC 和 wrap 两条后端按物理显示器合并 ---- */
    private colorDisplays = new Map<string, DisplayRecord>();
    private colorQueues = new Map<string, Promise<void>>();
    private colorsStarted = false;
    private colorsRefreshing = false;
    private colorsDestroyed = false;
    private ddcMissing = false;

    setType(type: "desktop" | "window") {
        this.type = type;
    }

    getType(): "desktop" | "window" {
        return this.type;
    }

    /** 当前 wrap 提供的能力，如 "screen-power"、"screen-mode" */
    supports(feature: string): boolean {
        return this.features.has(feature);
    }

    /**
     * 桌面入口脚本已执行到末尾，此后才回应 wrap 的 Ping。
     * 加载器在注入的桌面脚本末尾自动调用，不需要桌面自己处理。
     */
    markReady(): void {
        this.ready = true;
    }

    async connect(op: {
        socketPath: string;
        /** wrap 的认证 token；加载器从 renderer URL 参数取出后传入 */
        token?: string;
        mus: typeof import("myde-unix-socket");
        features?: string[];
    }): Promise<void> {
        if (this.type !== "desktop") {
            return;
        }

        this.ready = false;
        this.features = new Set(op.features ?? []);
        const mus = op.mus;
        this.socket = new mus.USocket({ path: op.socketPath });

        // 首帧认证：wrap 只接受带有效 token 的连接，其他连接会被直接断开
        if (op.token) {
            try {
                this.send({ type: "Auth", token: op.token });
            } catch (error) {
                console.error("Display auth failed:", error);
            }
        } else {
            console.warn("display: 缺少 wrap 认证 token，连接会被拒绝");
        }

        this.socket.on("data", (data) => {
            // data is a Node Buffer: its underlying ArrayBuffer may be pooled,
            // so only pass the actual [byteOffset, byteOffset + byteLength) range.
            this.handleData(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        });

        this.socket.on("error", (error) => {
            console.error("Display socket error:", error);
        });

        this.socket.on("close", () => {
            console.log("Display socket closed");
            this.socket = null;
        });
    }

    private handleData(data: Uint8Array): void {
        // Append new data to buffer
        const newBuffer = new ArrayBuffer(this.buffer.byteLength + data.byteLength);
        const newView = new Uint8Array(newBuffer);
        newView.set(new Uint8Array(this.buffer));
        newView.set(data, this.buffer.byteLength);
        this.buffer = newBuffer;

        // Process complete messages
        while (this.buffer.byteLength >= 4) {
            const view = new DataView(this.buffer);
            const len = view.getUint32(0, false); // Big-endian length

            if (this.buffer.byteLength < 4 + len) {
                break; // Not enough data for complete message
            }

            const payload = new Uint8Array(this.buffer, 4, len);
            const json = new TextDecoder().decode(payload);
            const message = JSON.parse(json) as DisplayMessage;

            // Remove processed message from buffer
            this.buffer = this.buffer.slice(4 + len);

            // Handle message
            this.handleMessage(message);
        }
    }

    private handleMessage(message: DisplayMessage): void {
        const { type, ...data } = message;

        // wrap 的心跳：桌面已执行到入口末尾才回 Pong，证明页面逻辑正常跑完。
        // 页面卡死或初始化失败时没有回包，wrap 会在超时后退出并释放屏幕。
        if (type === "Ping" && this.ready) {
            try {
                this.send({ type: "Pong" });
            } catch {
                // socket 已断开，close 事件会停止心跳
            }
        }

        if (type === "Error") {
            // Error 不带请求 id，无法对应到具体请求，只能全部拒绝
            const error = new Error(data.message as string);
            for (const list of this.pendingRequests.values()) {
                for (const pending of list) {
                    if (pending.timer !== undefined) clearTimeout(pending.timer);
                    pending.reject(error);
                }
            }
            this.pendingRequests.clear();
        } else {
            // 同类型响应按请求顺序返回（见 sendWithResponse），取队列最前面的请求
            const list = this.pendingRequests.get(type);
            const pending = list?.shift();
            if (list && list.length === 0) this.pendingRequests.delete(type);
            if (pending) {
                if (pending.timer !== undefined) clearTimeout(pending.timer);
                if (type === "Screens") {
                    pending.resolve(data.screens as Screen[]);
                } else if (type === "InputState") {
                    pending.resolve(data.enabled as boolean);
                } else if (type === "ScreenPower") {
                    pending.resolve({
                        on: data.on as boolean,
                        screens: data.screens as number[],
                    } satisfies ScreenPowerResult);
                } else if (type === "ScreenMode") {
                    pending.resolve({
                        width: data.width as number,
                        height: data.height as number,
                        refresh_rate: data.refresh_rate as number,
                    } satisfies ScreenMode);
                } else {
                    pending.resolve(undefined);
                }
            }
        }

        // Notify message handlers
        this.emit(type, message);
    }

    private send(data: object): void {
        if (!this.socket) {
            throw new Error("Display socket not connected");
        }

        const json = JSON.stringify(data);
        const encoder = new TextEncoder();
        const jsonBytes = encoder.encode(json);
        const payloadLen = jsonBytes.length;

        const buffer = new ArrayBuffer(4 + payloadLen);
        const view = new DataView(buffer);
        view.setUint32(0, payloadLen, false); // Big-endian length
        new Uint8Array(buffer, 4).set(jsonBytes);

        this.socket.write(Buffer.from(buffer));
    }

    private sendWithResponse(type: string, data: object, responseType: string): Promise<unknown> {
        return new Promise((resolve, reject) => {
            const pending: PendingRequest = { resolve, reject };
            pending.timer = setTimeout(() => {
                const list = this.pendingRequests.get(responseType);
                if (!list) return;
                const index = list.indexOf(pending);
                if (index === -1) return;
                list.splice(index, 1);
                if (list.length === 0) this.pendingRequests.delete(responseType);
                reject(new Error(`Request timeout: ${type}`));
            }, 5000);

            const list = this.pendingRequests.get(responseType) ?? [];
            list.push(pending);
            this.pendingRequests.set(responseType, list);

            try {
                this.send({ type, ...data });
            } catch (error) {
                const index = list.indexOf(pending);
                if (index !== -1) list.splice(index, 1);
                if (list.length === 0) this.pendingRequests.delete(responseType);
                if (pending.timer !== undefined) clearTimeout(pending.timer);
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    }

    async setWindowSize(width: number, height: number): Promise<void> {
        if (this.type !== "desktop") {
            return;
        }
        // await this.sendWithResponse("SetWindowSize", { width, height }, "WindowSizeSet");
        ipcRenderer.send("SetWindowSize", { width, height });
    }

    async renderToScreen(screenIndex: number, rect: Rect, transform?: Transform): Promise<void> {
        if (this.type !== "desktop") {
            return;
        }
        await this.sendWithResponse(
            "RenderToScreen",
            {
                screen_index: screenIndex,
                rect,
                transform,
            },
            "RenderedToScreen",
        );
    }

    async getScreens(): Promise<Screen[]> {
        if (this.type !== "desktop") {
            return [];
        }
        return (await this.sendWithResponse("GetScreens", {}, "Screens")) as Screen[];
    }

    /**
     * 切换屏幕模式（分辨率 + 刷新率）。
     * 只接受 `getScreens()` 返回的 `modes` 中的模式，返回实际生效的模式；
     * 非桌面模式、旧版 wrap 或 winit 后端返回 undefined。
     */
    async setScreenMode(screenIndex: number, mode: ScreenMode): Promise<ScreenMode | undefined> {
        if (this.type !== "desktop" || !this.supports("screen-mode")) {
            return undefined;
        }
        return (await this.sendWithResponse(
            "SetScreenMode",
            {
                screen_index: screenIndex,
                width: mode.width,
                height: mode.height,
                refresh_rate: mode.refresh_rate,
            },
            "ScreenMode",
        )) as ScreenMode | undefined;
    }

    /** 只改刷新率，分辨率沿用该屏幕当前模式。 */
    async setScreenRefreshRate(screenIndex: number, refreshRate: number): Promise<ScreenMode | undefined> {
        if (this.type !== "desktop" || !this.supports("screen-mode")) {
            return undefined;
        }
        const screens = await this.getScreens();
        const screen = screens[screenIndex];
        if (!screen) {
            throw new Error(`Invalid screen index: ${screenIndex}`);
        }
        return this.setScreenMode(screenIndex, {
            width: screen.width,
            height: screen.height,
            refresh_rate: refreshRate,
        });
    }

    async setInputEnabled(enabled: boolean): Promise<boolean> {
        if (this.type !== "desktop") {
            return false;
        }
        return (await this.sendWithResponse("SetInputEnabled", { enabled }, "InputState")) as boolean;
    }

    /**
     * 设置屏幕电源（DPMS）。仅在 DRM + 支持该能力的 wrap 下有效；
     * `screenIndex` 缺省表示所有屏幕。
     */
    async setScreenPower(on: boolean, screenIndex?: number): Promise<ScreenPowerResult> {
        if (this.type !== "desktop" || !this.supports("screen-power")) {
            return { on, screens: [] };
        }
        return (await this.sendWithResponse(
            "SetScreenPower",
            { on, screen_index: screenIndex },
            "ScreenPower",
        )) as ScreenPowerResult;
    }

    /**
     * 设置单个屏幕的颜色处理链（3D LUT → CTM → gamma LUT）。
     *
     * 只对 `getScreens()` 里 `color` 能力允许的部分生效；不支持的下发会返回错误。
     * gamma/CTM 直接写 DRM 硬件属性，立即生效；3D LUT 由 wrap 渲染器在下一帧生效。
     */
    async setScreenColor(screenIndex: number, color: ScreenColor): Promise<void> {
        // 旧版 wrap 不认识 SetScreenColor，发了会断开控制连接；先看能力广告
        if (this.type !== "desktop" || !this.supports("screen-color")) {
            return;
        }
        await this.sendWithResponse("SetScreenColor", { screen_index: screenIndex, color }, "ScreenColorSet");
    }

    async initColor(): Promise<void> {
        if (this.colorsStarted || this.colorsDestroyed) return;
        this.colorsStarted = true;
        await this.refreshColorDisplays();
    }

    getColorDisplays(): ColorDisplay[] {
        return Array.from(this.colorDisplays.values(), (record) => cloneDisplay(record.info));
    }

    getColorDisplay(id: string): ColorDisplay | undefined {
        const record = this.colorDisplays.get(id);
        return record ? cloneDisplay(record.info) : undefined;
    }

    async refreshColorDisplays(): Promise<ColorDisplay[]> {
        if (this.colorsDestroyed) return [];
        if (this.colorsRefreshing) return this.getColorDisplays();
        this.colorsRefreshing = true;
        try {
            const previous = this.colorDisplays;
            const next = new Map<string, DisplayRecord>();

            for (const record of await this.scanDdc()) {
                record.info.id = displayPublicId(record.connectorName, record.info.connectorId, record.info.id);
                next.set(record.info.id, record);
            }

            for (const [index, screen] of (await this.wrapColorScreens()).entries()) {
                const caps = screen.color;
                if (!caps || (caps.gamma_lut_size === 0 && !caps.ctm && !caps.lut3d)) continue;
                const publicId = displayPublicId(screen.connector_name, screen.connector_id, `wrap:${index}`);
                // 同一个物理屏优先按 connector 名合并，再按 connector id 兜底
                const existing =
                    next.get(publicId) ??
                    [...next.values()].find(
                        (record) =>
                            (screen.connector_id !== undefined && record.info.connectorId === screen.connector_id) ||
                            (screen.connector_name !== undefined && record.connectorName === screen.connector_name),
                    );
                const previousWrap =
                    previous.get(publicId)?.wrap ??
                    (existing ? previous.get(existing.info.id)?.wrap : undefined) ??
                    previous.get(`wrap:${index}`)?.wrap;
                const wrap: WrapBackend = {
                    index,
                    caps,
                    temperature: previousWrap?.temperature ?? DEFAULT_COLOR_TEMPERATURE,
                    rgbGain: previousWrap?.rgbGain ?? { red: 100, green: 100, blue: 100 },
                    pipeline: previousWrap?.pipeline ?? {},
                };
                if (existing) {
                    existing.wrap = wrap;
                    existing.connectorName = existing.connectorName ?? screen.connector_name;
                    existing.info.connectorId = screen.connector_id ?? existing.info.connectorId;
                    existing.info.name = existing.info.name || screen.name;
                    refreshInfo(existing);
                } else {
                    const info = baseInfo(
                        screen.connector_name ?? screen.name,
                        publicId,
                        screen.connector_id,
                        screen.connector_name,
                        undefined,
                        wrap,
                    );
                    next.set(publicId, { info, wrap });
                }
            }

            if (this.colorsDestroyed) return [];
            this.colorDisplays = next;
            for (const [id, record] of next) {
                const before = previous.get(id);
                if (!before) {
                    this.emit("added", cloneDisplay(record.info));
                } else if (JSON.stringify(before.info) !== JSON.stringify(record.info)) {
                    this.emit("changed", id, cloneDisplay(record.info));
                }
            }
            for (const id of previous.keys()) {
                if (!next.has(id)) this.emit("removed", id);
            }
            return this.getColorDisplays();
        } finally {
            this.colorsRefreshing = false;
        }
    }

    /**
     * 设置色温。合并了 DDC 的显示器写显示器固件（0x0C）；否则用 wrap 的
     * gamma LUT 做白点缩放。
     */
    async setColorTemperature(id: string, value: number): Promise<number> {
        const record = this.requireDisplay(id);
        const range = record.info.capabilities.colorTemperature;
        if (!range) throw new Error(`显示设备不支持色温: ${record.info.name}`);
        const target = clamp(Math.round(value), range.min, range.max);
        if (record.ddc?.temperature) {
            await this.writeDdc(record, [0x0c], [target]);
            record.ddc.temperature.current = target;
        } else if (record.wrap && record.wrap.caps.gamma_lut_size > 0) {
            record.wrap.temperature = normalizeColorTemperature(target);
            await this.applyWrap(record);
        } else {
            throw new Error(`显示设备没有可用的色温后端: ${record.info.name}`);
        }
        refreshInfo(record);
        this.emit("changed", id, cloneDisplay(record.info));
        return target;
    }

    /** 设置 RGB 增益（0-100）。有 DDC 写 0x16/0x18/0x1A，否则用 wrap gamma。 */
    async setRgbGain(id: string, gain: RgbGain): Promise<RgbGain> {
        const record = this.requireDisplay(id);
        if (!record.info.capabilities.rgbGain) {
            throw new Error(`显示设备不支持 RGB 增益: ${record.info.name}`);
        }
        const values: RgbGain = {
            red: clamp(Math.round(gain.red), 0, 100),
            green: clamp(Math.round(gain.green), 0, 100),
            blue: clamp(Math.round(gain.blue), 0, 100),
        };
        const ddc = record.ddc;
        if (ddc?.rgbGain) {
            const raw = RGB_KEYS.map((key, index) => {
                const max = ddc.rgbMax[index];
                return clamp(Math.round((values[key] / 100) * max), 0, max);
            });
            await this.writeDdc(record, [...RGB_CODES], raw);
            ddc.rgbGain = values;
        } else if (record.wrap && record.wrap.caps.gamma_lut_size > 0) {
            record.wrap.rgbGain = values;
            await this.applyWrap(record);
        } else {
            throw new Error(`显示设备没有可用的 RGB 增益后端: ${record.info.name}`);
        }
        refreshInfo(record);
        this.emit("changed", id, cloneDisplay(record.info));
        return { ...values };
    }

    /**
     * 设置 wrap 的 GPU 颜色管线（gamma/CTM/3D LUT）。未提供的阶段会被复位；
     * 色温和 RGB 增益仍保留并合成到 gamma LUT 里。
     */
    async setColorPipeline(id: string, pipeline: ColorPipeline): Promise<void> {
        const record = this.requireDisplay(id);
        const wrap = record.wrap;
        if (!wrap) throw new Error(`显示设备没有 wrap 颜色管线: ${record.info.name}`);
        validatePipeline(pipeline, wrap.caps);
        wrap.pipeline = clonePipeline(pipeline);
        await this.applyWrap(record);
        this.emit("changed", id, cloneDisplay(record.info));
    }

    destroyColor(): void {
        this.colorsDestroyed = true;
        this.colorDisplays.clear();
        this.colorQueues.clear();
        for (const event of ["added", "removed", "changed"] as const) this.removeAllListeners(event);
    }

    private async applyWrap(record: DisplayRecord): Promise<void> {
        const wrap = record.wrap;
        if (!wrap || !this.supports("screen-color")) return;
        const gains = combineGains(wrap.temperature, wrap.rgbGain);
        let gamma: GammaLut | undefined;
        if (wrap.pipeline.gamma) gamma = composeGamma(wrap.pipeline.gamma, gains);
        else if (!gainsAreNeutral(gains)) gamma = gammaForGains(gains);
        const color: ScreenColor = {
            gamma,
            ctm: wrap.pipeline.ctm,
            lut3d: wrap.pipeline.lut3d,
        };
        await this.setScreenColor(wrap.index, color);
    }

    private requireDisplay(id: string): DisplayRecord {
        const record = this.colorDisplays.get(id);
        if (!record) throw new Error(`未知的显示设备: ${id}`);
        return record;
    }

    private async wrapColorScreens() {
        if (this.getType() !== "desktop" || !this.supports("screen-color")) return [];
        return this.getScreens().catch(() => []);
    }

    /** 同一屏幕的写入串行执行，避免连续拖动时并发抢 i2c。 */
    private async writeDdc(record: DisplayRecord, codes: number[], values: number[]): Promise<void> {
        const id = record.info.id;
        const bus = record.ddc?.bus;
        if (bus === undefined) throw new Error(`显示设备没有 DDC 后端: ${record.info.name}`);
        const previous = this.colorQueues.get(id) ?? Promise.resolve();
        const task = previous.then(async () => {
            for (let i = 0; i < codes.length; i++) {
                const code = codes[i].toString(16).padStart(2, "0");
                const result = await runCommand(
                    "ddcutil",
                    ["--bus", String(bus), "--brief", "setvcp", code, String(values[i])],
                    20000,
                );
                if (result.code !== 0) {
                    const reason = result.stderr.trim() || result.stdout.trim() || `退出码 ${result.code}`;
                    throw new Error(`ddcutil setvcp 失败: ${reason}`);
                }
            }
        });
        this.colorQueues.set(id, task);
        try {
            await task;
        } finally {
            if (this.colorQueues.get(id) === task) this.colorQueues.delete(id);
        }
    }

    private async scanDdc(): Promise<DisplayRecord[]> {
        if (this.ddcMissing) return [];
        let detected: { code: number; stdout: string; stderr: string };
        try {
            detected = await runCommand("ddcutil", ["detect", "--brief"], 30000);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                this.ddcMissing = true;
                console.warn("[display-color] 未找到 ddcutil，外接屏颜色控制不可用");
            } else {
                console.warn(
                    "[display-color] ddcutil detect 失败:",
                    error instanceof Error ? error.message : String(error),
                );
            }
            return [];
        }

        const records: DisplayRecord[] = [];
        const seen = new Set<string>();
        for (const entry of parseDdcDetectOutput(detected.stdout)) {
            const fallbackId = ddcDisplayId(entry);
            if (seen.has(fallbackId)) continue;
            seen.add(fallbackId);

            const temperature = await this.readFeature(entry, 0x0c);
            const gains = await this.readRgbGain(entry);
            const info: ColorDisplay = {
                id: fallbackId,
                name: ddcMonitorName(entry),
                connectorId: entry.connectorId,
                capabilities: {},
            };
            const ddc: DdcBackend = {
                bus: entry.bus,
                temperature: temperature ? { min: 0, max: temperature.max, current: temperature.current } : undefined,
                rgbMax: gains?.max ?? [100, 100, 100],
                rgbGain: gains?.gain,
            };
            const record: DisplayRecord = { info, connectorName: entry.connector, ddc };
            refreshInfo(record);
            records.push(record);
        }
        return records;
    }

    private async readRgbGain(entry: DdcDetectEntry): Promise<
        | {
              gain: RgbGain;
              max: [number, number, number];
          }
        | undefined
    > {
        const values: number[] = [];
        const max: [number, number, number] = [100, 100, 100];
        for (let i = 0; i < RGB_CODES.length; i++) {
            const value = await this.readFeature(entry, RGB_CODES[i]);
            if (!value) return undefined;
            values.push(value.current);
            max[i] = value.max;
        }
        return {
            gain: {
                red: toPercent(values[0], max[0]),
                green: toPercent(values[1], max[1]),
                blue: toPercent(values[2], max[2]),
            },
            max,
        };
    }

    private async readFeature(entry: DdcDetectEntry, code: number): Promise<DdcFeatureValue | undefined> {
        const hex = code.toString(16).padStart(2, "0");
        try {
            const result = await runCommand("ddcutil", ["--bus", String(entry.bus), "--brief", "getvcp", hex], 15000);
            if (result.code !== 0 && !result.stdout) return undefined;
            const value = parseDdcVcp(result.stdout, code);
            if (!value) return undefined;
            return value;
        } catch {
            return undefined;
        }
    }

    disconnect(): void {
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
        }
    }
}

function baseInfo(
    name: string,
    id: string,
    connectorId: number | undefined,
    connectorName: string | undefined,
    ddc: DdcBackend | undefined,
    wrap: WrapBackend | undefined,
): ColorDisplay {
    const record: DisplayRecord = {
        info: { id, name, connectorId, capabilities: {} },
        connectorName,
        ddc,
        wrap,
    };
    refreshInfo(record);
    return record.info;
}

/** 稳定 id：优先 sysfs connector 名，其次 connector id，最后回退 */
function displayPublicId(connectorName: string | undefined, connectorId: number | undefined, fallback: string): string {
    if (connectorName) return `${DISPLAY_ID_PREFIX}${connectorName}`;
    if (connectorId) return `${DISPLAY_ID_PREFIX}#${connectorId}`;
    return fallback;
}

/** 合并 DDC/wrap 能力与当前值 */
function refreshInfo(record: DisplayRecord): void {
    const { info, ddc, wrap } = record;
    const caps: ColorDisplayCapabilities = {};
    if (ddc?.temperature) {
        caps.colorTemperature = { min: ddc.temperature.min, max: ddc.temperature.max };
    } else if (wrap && wrap.caps.gamma_lut_size > 0) {
        caps.colorTemperature = { min: MIN_COLOR_TEMPERATURE, max: MAX_COLOR_TEMPERATURE };
    }
    if (ddc?.rgbGain || (wrap && wrap.caps.gamma_lut_size > 0)) caps.rgbGain = true;
    if (wrap) {
        caps.gamma = wrap.caps.gamma_lut_size > 0;
        caps.ctm = wrap.caps.ctm;
        caps.lut3d = wrap.caps.lut3d;
    }
    info.capabilities = caps;

    info.colorTemperature = ddc?.temperature ? ddc.temperature.current : wrap ? wrap.temperature : undefined;
    info.rgbGain = ddc?.rgbGain
        ? { ...ddc.rgbGain }
        : wrap && !isNeutralGain(wrap.rgbGain)
          ? { ...wrap.rgbGain }
          : undefined;
}

function validatePipeline(pipeline: ColorPipeline, caps: ScreenColorCapabilities): void {
    if (pipeline.gamma) {
        if (caps.gamma_lut_size === 0) throw new Error("该屏幕不支持 gamma LUT");
        const { red, green, blue } = pipeline.gamma;
        const n = red.length;
        if (n < 2 || green.length !== n || blue.length !== n) {
            throw new Error("gamma LUT 三个通道长度不一致");
        }
        if ([...red, ...green, ...blue].some((value) => !Number.isFinite(value))) {
            throw new Error("gamma LUT 含非有限值");
        }
    }
    if (pipeline.ctm) {
        if (!caps.ctm) throw new Error("该屏幕不支持 CTM");
        if (pipeline.ctm.length !== 9 || pipeline.ctm.some((value) => !Number.isFinite(value))) {
            throw new Error("CTM 必须是 9 个有限数");
        }
    }
    if (pipeline.lut3d) {
        if (!caps.lut3d) throw new Error("该屏幕不支持 3D LUT");
        const { size, data } = pipeline.lut3d;
        if (!Number.isInteger(size) || size < 2 || size > MAX_LUT3D_SIZE) {
            throw new Error(`3D LUT 尺寸必须是 2..${MAX_LUT3D_SIZE}`);
        }
        if (data.length !== size ** 3 * 3 || data.some((value) => !Number.isFinite(value))) {
            throw new Error("3D LUT 数据长度或取值无效");
        }
    }
}

function clonePipeline(pipeline: ColorPipeline): ColorPipeline {
    return {
        gamma: pipeline.gamma
            ? {
                  red: [...pipeline.gamma.red],
                  green: [...pipeline.gamma.green],
                  blue: [...pipeline.gamma.blue],
              }
            : undefined,
        ctm: pipeline.ctm ? [...pipeline.ctm] : undefined,
        lut3d: pipeline.lut3d ? { size: pipeline.lut3d.size, data: [...pipeline.lut3d.data] } : undefined,
    };
}

function cloneDisplay(info: ColorDisplay): ColorDisplay {
    return {
        ...info,
        capabilities: {
            ...info.capabilities,
            colorTemperature: info.capabilities.colorTemperature
                ? { ...info.capabilities.colorTemperature }
                : undefined,
        },
        colorTemperature: info.colorTemperature,
        rgbGain: info.rgbGain ? { ...info.rgbGain } : undefined,
    };
}

function isNeutralGain(gain: RgbGain): boolean {
    return gain.red === 100 && gain.green === 100 && gain.blue === 100;
}

function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.min(max, Math.max(min, value));
}

function toPercent(value: number, max: number): number {
    if (max <= 0) return 0;
    return clamp(Math.round((value / max) * 100), 0, 100);
}
