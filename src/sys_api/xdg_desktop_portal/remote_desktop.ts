import { type RemoteDevice, type RemoteInputEvent, remoteDeviceForEvent } from "../remote";
import { PortalRequestBase } from "./portal_request";
import {
    normalizeScreenCastSources,
    type ParsedScreenCastOptions,
    PortalScreenCastSessionImpl,
    type ScreenCastSessionCallbacks,
    screenCastStreamsResults,
} from "./screencast";
import type {
    PortalRemoteSession,
    RemoteDesktopAcceptOptions,
    RemoteDesktopAcceptResult,
    RemoteDesktopRequest,
    ScreenCastCapture,
    ScreenCastCaptureSession,
    ScreenCastCursorMode,
    ScreenCastSourceType,
} from "./types";
import { optionValue, variant, type WireDict } from "./wire";

/** portal RemoteDesktop 的 device 位。 */
export const REMOTE_DEVICE_BITS: Record<RemoteDevice, number> = {
    keyboard: 1,
    pointer: 2,
    touchscreen: 4,
};

export const ALL_REMOTE_DEVICES: RemoteDevice[] = ["keyboard", "pointer", "touchscreen"];

const DEVICE_BY_BIT = new Map<number, RemoteDevice>([
    [REMOTE_DEVICE_BITS.keyboard, "keyboard"],
    [REMOTE_DEVICE_BITS.pointer, "pointer"],
    [REMOTE_DEVICE_BITS.touchscreen, "touchscreen"],
]);

/** 解析 SelectDevices 的 `types`，缺省全部。 */
export function parseRemoteDevices(options: WireDict | undefined): RemoteDevice[] {
    const dict = Array.isArray(options) ? options : [];
    const bits = optionValue(dict, "types", "u") ?? 7;
    const devices: RemoteDevice[] = [];
    for (const [bit, device] of DEVICE_BY_BIT) {
        if (bits & bit) devices.push(device);
    }
    return devices;
}

export function remoteDevicesBits(devices: readonly RemoteDevice[]): number {
    let bits = 0;
    for (const device of devices) bits |= REMOTE_DEVICE_BITS[device];
    return bits;
}

/** 只授予应用确实请求过的设备。 */
function grantedDevices(
    requested: readonly RemoteDevice[],
    granted: readonly RemoteDevice[] | undefined,
): RemoteDevice[] {
    if (!granted) return [...requested];
    return granted.filter((device) => requested.includes(device));
}

/** 远程控制会话：在录制会话上增加已授予的设备和一个输入回调。 */
export class PortalRemoteSessionImpl extends PortalScreenCastSessionImpl implements PortalRemoteSession {
    readonly devices: RemoteDevice[];
    /** 当前按着的键（evdev keycode）；keysym 自动补 Shift 时用来避免抢用户自己的 Shift。 */
    readonly pressedKeys = new Set<number>();
    /** 已经自动补过 Shift 的 keysym；对应 release 时收回那一次 Shift。 */
    readonly autoShiftKeysyms = new Set<number>();
    private inputHandler?: (event: RemoteInputEvent) => void;
    private inputClosed = false;

    constructor(op: {
        id: string;
        appId: string;
        capture: ScreenCastCaptureSession;
        devices: RemoteDevice[];
        callbacks: ScreenCastSessionCallbacks;
    }) {
        super({ id: op.id, appId: op.appId, capture: op.capture, callbacks: op.callbacks });
        this.devices = op.devices;
    }

    setInputHandler(handler: ((event: RemoteInputEvent) => void) | undefined): void {
        this.inputHandler = handler;
    }

    /** 后端收到 Notify* 后调到桌面。 */
    emitInput(event: RemoteInputEvent): void {
        if (this.inputClosed) return;
        if (!this.devices.includes(remoteDeviceForEvent(event))) return;
        this.inputHandler?.(event);
    }

    override notifyStopped(reason: "app" | "desktop" | "error"): void {
        this.inputClosed = true;
        this.inputHandler = undefined;
        this.pressedKeys.clear();
        this.autoShiftKeysyms.clear();
        super.notifyStopped(reason);
    }
}

/**
 * 一次 RemoteDesktop.Start 请求。
 *
 * 录制源复用 ScreenCast.SelectSources 的结果；Start 结果同时带 `streams` 和 `devices`。
 * 桌面 accept 时传入 `onInput`，后端收到 Notify* 后归一化坐标再交给它。
 */
export class RemoteDesktopRequestImpl extends PortalRequestBase implements RemoteDesktopRequest {
    readonly sessionId: string;
    readonly types: ScreenCastSourceType[];
    readonly multiple: boolean;
    readonly cursorMode: ScreenCastCursorMode;
    readonly devices: RemoteDevice[];

    private readonly capture?: ScreenCastCapture;
    private readonly createSession: (
        capture: ScreenCastCaptureSession,
        devices: RemoteDevice[],
        onInput?: (event: RemoteInputEvent) => void,
    ) => PortalRemoteSession;
    private accepted = false;

    constructor(op: {
        id: string;
        appId: string;
        parentWindow: string;
        sessionId: string;
        options: ParsedScreenCastOptions;
        devices: RemoteDevice[];
        capture?: ScreenCastCapture;
        createSession: (
            capture: ScreenCastCaptureSession,
            devices: RemoteDevice[],
            onInput?: (event: RemoteInputEvent) => void,
        ) => PortalRemoteSession;
    }) {
        super({
            id: op.id,
            appId: op.appId,
            parentWindow: op.parentWindow,
            modal: true,
        });
        this.sessionId = op.sessionId;
        this.types = op.options.types;
        this.multiple = op.options.multiple;
        this.cursorMode = op.options.cursorMode;
        this.devices = op.devices;
        this.capture = op.capture;
        this.createSession = op.createSession;
    }

    /** 远程控制不能自动放行：没有桌面监听时直接失败。 */
    async acceptDefault(): Promise<RemoteDesktopAcceptResult> {
        const error = "desktop 没有注册 remoteDesktop.request 监听";
        await this.fail(error);
        return { ok: false, error };
    }

    async accept(options: RemoteDesktopAcceptOptions): Promise<RemoteDesktopAcceptResult> {
        if (this.isClosed) return { ok: false, error: "请求已结束" };
        if (this.accepted) return { ok: false, error: "请求已经接受" };
        if (!this.capture) {
            const error = "远程控制需要抓帧 API";
            await this.fail(error);
            return { ok: false, error };
        }

        const selected = normalizeScreenCastSources(
            options.sources,
            this.types,
            this.multiple,
            options.allowAnyType === true,
        );
        if (selected.length === 0) {
            const error = "没有可用的远程控制源";
            await this.fail(error);
            return { ok: false, error };
        }
        // 应用可以只共享画面（devices 为空），Start 结果里 devices=0；不强制要求输入设备。
        const granted = grantedDevices(this.devices, options.devices);

        let capture: ScreenCastCaptureSession;
        try {
            capture = await this.capture.start(selected, { frameRate: options.frameRate });
        } catch (e) {
            const error = e instanceof Error ? e.message : String(e);
            console.warn(`[portal] remote desktop start failed: ${error}`);
            await this.fail(error);
            return { ok: false, error };
        }
        if (this.isClosed) {
            await capture.stop().catch(() => {});
            return { ok: false, error: "请求已结束" };
        }
        try {
            this.accepted = true;
            const session = this.createSession(capture, granted, options.onInput);
            this.finish(0, [
                ...screenCastStreamsResults(session.streams),
                ["devices", variant("u", [remoteDevicesBits(granted)])],
            ]);
            return { ok: true, session };
        } catch (e) {
            await capture.stop().catch(() => {});
            const error = e instanceof Error ? e.message : String(e);
            await this.fail(error);
            return { ok: false, error };
        }
    }
}
