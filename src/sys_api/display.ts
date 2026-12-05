import type { USocket } from "myde-unix-socket";
import { EventEmitter } from "../event-emitter/event-emitter";

const { ipcRenderer } = require("electron") as typeof import("electron");

export interface ScreenMode {
    width: number;
    height: number;
    /** Hz */
    refresh_rate: number;
}

export interface Screen {
    name: string;
    width: number;
    height: number;
    /** Hz */
    refresh_rate: number;
    /** wrap 报告的可用模式；旧版 wrap 或不支持的后端没有该字段 */
    modes?: ScreenMode[];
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

export class display extends EventEmitter<Record<string, [DisplayMessage]>> {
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
                transforms: transform,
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

    disconnect(): void {
        if (this.socket) {
            this.socket.destroy();
            this.socket = null;
        }
    }
}
