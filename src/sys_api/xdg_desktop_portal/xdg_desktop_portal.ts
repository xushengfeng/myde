import { type dbusIO, dbusServer } from "myde-dbus";
import { EventEmitter } from "../../event-emitter/event-emitter";
import { InputEventCodes } from "../../input_codes/types";
import type { RemoteDevice, RemoteInputEvent } from "../remote";
import { AccessRequestImpl, parseAccessOptions } from "./access";
import { portalFileBrowser } from "./browse";
import { FileChooserRequestImpl, parseFileChooserOptions } from "./file_chooser";
import { inhibitsIdle, parseInhibitReason } from "./inhibit";
import { keysymToKey } from "./keysym";
import type { PortalRequestBase } from "./portal_request";
import {
    ALL_REMOTE_DEVICES,
    PortalRemoteSessionImpl,
    parseRemoteDevices,
    RemoteDesktopRequestImpl,
} from "./remote_desktop";
import {
    PortalScreenCastSessionImpl,
    parseScreenCastOptions,
    SCREEN_CAST_SOURCE_BITS,
    ScreenCastRequestImpl,
} from "./screencast";
import {
    PickColorRequestImpl,
    parseScreenshotOptions,
    SCREENSHOT_TARGET_BITS,
    ScreenshotRequestImpl,
} from "./screenshot";
import type {
    FileChooserMode,
    ScreenCastCapture,
    ScreenCastCaptureSession,
    ScreenshotTarget,
    XdgPortalEvents,
} from "./types";
import { optionValue, type WireDict, type WireVar } from "./wire";

export const DEFAULT_PORTAL_BUS_NAME = "org.freedesktop.impl.portal.desktop.myde";
export const DEFAULT_PORTAL_OBJECT_PATH = "/org/freedesktop/portal/desktop";

interface PortalReply {
    signature: "ua{sv}";
    value: [number, WireDict];
}

function failedReply(): PortalReply {
    return { signature: "ua{sv}", value: [2, []] };
}

/** 抛出带合法 D-Bus 错误名的异常；普通的 Error.name 不是合法错误名，会让服务端断开连接 */
function dbusError(name: string, message: string): Error {
    const error = new Error(message);
    error.name = name;
    return error;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

interface InhibitEntry {
    id: string;
    appId: string;
    parentWindow: string;
    flags: number;
    reason: string;
}

interface ScreenCastSessionState {
    id: string;
    appId: string;
    kind: "screencast" | "remote";
    select?: ReturnType<typeof parseScreenCastOptions>;
    /** RemoteDesktop.SelectDevices 请求的设备；缺省全部 */
    devices?: RemoteDevice[];
    capture?: ScreenCastCaptureSession;
    portal?: PortalScreenCastSessionImpl;
    remote?: PortalRemoteSessionImpl;
    /** 仍在等用户选择的 Start 请求；应用关闭会话时要一并结束 */
    request?: ScreenCastRequestImpl | RemoteDesktopRequestImpl;
    started: boolean;
}

/**
 * MyDE 的 xdg-desktop-portal 后端。
 *
 * 前端（系统 xdg-desktop-portal）负责 sender 校验、request path、Documents portal
 * 和沙箱文件授权；这里实现 FileChooser、Screenshot、Access，并把交互通过事件交给桌面。
 *
 * 注意：前端只有在配置了 `org.freedesktop.impl.portal.Access` 后端时才会提供
 * Screenshot portal，所以 Access 不能省略。
 */
export class xdgDesktopPortal extends EventEmitter<XdgPortalEvents> {
    private readonly dbus: dbusIO;
    private readonly dbusServer: dbusServer;
    private readonly objectPath: string;
    private readonly requests = new Map<string, PortalRequestBase>();
    /** 前端向应用广告的截屏目标；桌面在第一次截屏请求前可用 setScreenshotTargets 扩展 */
    private readonly screenshotTargets = new Set<ScreenshotTarget>(["screen"]);
    private readonly screenCastSessions = new Map<string, ScreenCastSessionState>();
    /** org.freedesktop.impl.portal.Inhibit 的活跃请求（Request.Close 释放） */
    private readonly inhibits = new Map<string, InhibitEntry>();
    /** CreateMonitor 创建的监控会话 */
    private readonly inhibitMonitors = new Map<string, { appId: string; parentWindow: string }>();
    private idleInhibited = false;
    private readonly screenCastCapture?: ScreenCastCapture;
    private destroyed = false;
    readonly browse: portalFileBrowser;

    constructor(dbus: dbusIO, opts?: { busName?: string; objectPath?: string; screenCast?: ScreenCastCapture }) {
        super();
        this.dbus = dbus;
        this.objectPath = opts?.objectPath ?? DEFAULT_PORTAL_OBJECT_PATH;
        this.dbusServer = new dbusServer(dbus, opts?.busName ?? DEFAULT_PORTAL_BUS_NAME);
        this.screenCastCapture = opts?.screenCast;
        this.browse = new portalFileBrowser();
    }

    async init(): Promise<void> {
        await this.dbus.connect();
        await this.dbusServer.init();
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.FileChooser", {
            OpenFile: (handle: string, appId: string, parentWindow: string, title: string, options: WireDict) =>
                this.openFile("open", handle, appId, parentWindow, title, options),
            SaveFile: (handle: string, appId: string, parentWindow: string, title: string, options: WireDict) =>
                this.openFile("save", handle, appId, parentWindow, title, options),
            SaveFiles: (handle: string, appId: string, parentWindow: string, title: string, options: WireDict) =>
                this.openFile("save-many", handle, appId, parentWindow, title, options),
        });
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.Screenshot", {
            Screenshot: (handle: string, appId: string, parentWindow: string, options: WireDict) =>
                this.takeScreenshot(handle, appId, parentWindow, options),
            PickColor: (handle: string, appId: string, parentWindow: string, options: WireDict) =>
                this.pickColor(handle, appId, parentWindow, options),
        });
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.ScreenCast", {
            CreateSession: (handle: string, sessionHandle: string, appId: string, options: WireDict) =>
                this.createScreenCastSession(handle, sessionHandle, appId, options),
            SelectSources: (handle: string, sessionHandle: string, appId: string, options: WireDict) =>
                this.selectScreenCastSources(handle, sessionHandle, appId, options),
            Start: (handle: string, sessionHandle: string, appId: string, parentWindow: string, options: WireDict) =>
                this.startScreenCast(handle, sessionHandle, appId, parentWindow, options),
        });
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.RemoteDesktop", {
            CreateSession: (handle: string, sessionHandle: string, appId: string, options: WireDict) =>
                this.createRemoteDesktopSession(handle, sessionHandle, appId, options),
            SelectDevices: (handle: string, sessionHandle: string, appId: string, options: WireDict) =>
                this.selectRemoteDesktopDevices(handle, sessionHandle, appId, options),
            Start: (handle: string, sessionHandle: string, appId: string, parentWindow: string, options: WireDict) =>
                this.startRemoteDesktop(handle, sessionHandle, appId, parentWindow, options),
            NotifyPointerMotion: (sessionHandle: string, _options: WireDict, dx: number, dy: number) => {
                this.remotePointerMotion(sessionHandle, dx, dy);
                return undefined;
            },
            NotifyPointerMotionAbsolute: (
                sessionHandle: string,
                _options: WireDict,
                stream: number,
                x: number,
                y: number,
            ) => {
                this.remotePointerMotionAbsolute(sessionHandle, stream, x, y);
                return undefined;
            },
            NotifyPointerButton: (sessionHandle: string, _options: WireDict, button: number, state: number) => {
                this.remotePointerButton(sessionHandle, button, state);
                return undefined;
            },
            NotifyPointerAxis: (sessionHandle: string, options: WireDict, dx: number, dy: number) => {
                this.remotePointerAxis(sessionHandle, dx, dy, optionValue(options, "finish", "b") ?? false);
                return undefined;
            },
            NotifyPointerAxisDiscrete: (sessionHandle: string, _options: WireDict, axis: number, steps: number) => {
                this.remotePointerAxisDiscrete(sessionHandle, axis, steps);
                return undefined;
            },
            NotifyKeyboardKeycode: (sessionHandle: string, _options: WireDict, keycode: number, state: number) => {
                this.remoteKeyboardKeycode(sessionHandle, keycode, state);
                return undefined;
            },
            NotifyKeyboardKeysym: (sessionHandle: string, _options: WireDict, keysym: number, state: number) => {
                this.remoteKeyboardKeysym(sessionHandle, keysym, state);
                return undefined;
            },
            NotifyTouchDown: (
                sessionHandle: string,
                _options: WireDict,
                stream: number,
                slot: number,
                x: number,
                y: number,
            ) => {
                this.remoteTouch(sessionHandle, "down", stream, slot, x, y);
                return undefined;
            },
            NotifyTouchMotion: (
                sessionHandle: string,
                _options: WireDict,
                stream: number,
                slot: number,
                x: number,
                y: number,
            ) => {
                this.remoteTouch(sessionHandle, "move", stream, slot, x, y);
                return undefined;
            },
            NotifyTouchUp: (sessionHandle: string, _options: WireDict, slot: number) => {
                this.remoteTouchUp(sessionHandle, slot);
                return undefined;
            },
            ConnectToEIS: () => {
                throw dbusError(
                    "org.freedesktop.portal.Error.NotSupported",
                    "MyDE RemoteDesktop 暂不支持 EIS，请使用 Notify* 方法",
                );
            },
        });
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.Access", {
            AccessDialog: (
                handle: string,
                appId: string,
                parentWindow: string,
                title: string,
                subtitle: string,
                body: string,
                options: WireDict,
            ) => this.accessDialog(handle, appId, parentWindow, title, subtitle, body, options),
        });
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.impl.portal.Inhibit", {
            Inhibit: (handle: string, appId: string, window: string, flags: number, options: WireDict) => {
                this.inhibit(handle, appId, window, flags, options);
                return undefined;
            },
            CreateMonitor: (handle: string, sessionHandle: string, appId: string, window: string) =>
                this.createInhibitMonitor(handle, sessionHandle, appId, window),
            QueryEndResponse: (sessionHandle: string) => {
                this.queryEndResponse(sessionHandle);
                return undefined;
            },
        });
        // myde-dbus 的服务端没有内建 Properties，这里自己实现截图接口的 version / AvailableTargets
        this.dbusServer.addObject(this.objectPath, "org.freedesktop.DBus.Properties", {
            Get: (iface: string, name: string) => this.getProperty(iface, name),
            GetAll: (iface: string) => this.getAllProperties(iface),
            Set: () => {
                throw dbusError("org.freedesktop.DBus.Error.PropertyReadOnly", "portal 属性只读");
            },
        });
    }

    async destroy(): Promise<void> {
        this.destroyed = true;
        for (const handle of this.inhibits.keys()) this.dbusServer.removeObject(handle);
        this.inhibits.clear();
        this.setIdleInhibited(false);
        for (const sessionId of this.inhibitMonitors.keys()) this.dbusServer.removeObject(sessionId);
        this.inhibitMonitors.clear();
        for (const sessionId of [...this.screenCastSessions.keys()]) {
            await this.stopScreenCastSession(sessionId, "error");
        }
        for (const request of [...this.requests.values()]) {
            await request.fail("portal destroyed");
            this.requests.delete(request.id);
            this.dbusServer.removeObject(request.id, "org.freedesktop.impl.portal.Request");
        }
    }

    /** 当前是否有应用通过 Inhibit portal 禁止空闲/锁屏 */
    isIdleInhibited(): boolean {
        return this.idleInhibited;
    }

    private setIdleInhibited(inhibited: boolean): void {
        if (this.idleInhibited === inhibited) return;
        this.idleInhibited = inhibited;
        this.emit("inhibit.changed", inhibited);
    }

    private inhibit(handle: string, appId: string, window: string, flags: number, options: WireDict | undefined): void {
        if (
            this.destroyed ||
            !handle ||
            !handle.startsWith("/") ||
            this.inhibits.has(handle) ||
            this.requests.has(handle)
        ) {
            throw dbusError("org.freedesktop.portal.Error.Failed", "无效或重复的 inhibit 请求");
        }
        this.inhibits.set(handle, {
            id: handle,
            appId: appId ?? "",
            parentWindow: window ?? "",
            flags: typeof flags === "number" ? flags : 0,
            reason: parseInhibitReason(options),
        });
        this.dbusServer.addObject(handle, "org.freedesktop.impl.portal.Request", {
            Close: async () => {
                this.releaseInhibit(handle);
            },
        });
        this.updateIdleInhibited();
    }

    private releaseInhibit(handle: string): void {
        if (!this.inhibits.delete(handle)) return;
        this.updateIdleInhibited();
        setImmediate(() => {
            if (!this.destroyed) this.dbusServer.removeObject(handle);
        });
    }

    private updateIdleInhibited(): void {
        let inhibited = false;
        for (const entry of this.inhibits.values()) {
            if (inhibitsIdle(entry.flags)) {
                inhibited = true;
                break;
            }
        }
        this.setIdleInhibited(inhibited);
    }

    private createInhibitMonitor(
        handle: string,
        sessionHandle: string,
        appId: string,
        window: string,
    ): { signature: "u"; value: [number] } {
        if (
            this.destroyed ||
            !handle ||
            !handle.startsWith("/") ||
            !sessionHandle ||
            !sessionHandle.startsWith("/") ||
            this.requests.has(handle) ||
            this.inhibitMonitors.has(sessionHandle) ||
            this.screenCastSessions.has(sessionHandle)
        ) {
            return { signature: "u", value: [2] };
        }
        this.inhibitMonitors.set(sessionHandle, {
            appId: appId ?? "",
            parentWindow: window ?? "",
        });
        this.dbusServer.addObject(sessionHandle, "org.freedesktop.impl.portal.Session", {
            Close: async () => {
                this.closeInhibitMonitor(sessionHandle);
            },
        });
        this.dbusServer.addObject(sessionHandle, "org.freedesktop.DBus.Properties", {
            Get: (iface: string, name: string) => this.getSessionProperty(iface, name),
            GetAll: (iface: string) => this.getSessionProperties(iface),
            Set: () => {
                throw dbusError("org.freedesktop.DBus.Error.PropertyReadOnly", "session 属性只读");
            },
        });
        return { signature: "u", value: [0] };
    }

    private closeInhibitMonitor(sessionHandle: string): void {
        if (!this.inhibitMonitors.delete(sessionHandle)) return;
        setImmediate(() => {
            if (!this.destroyed) this.dbusServer.removeObject(sessionHandle);
        });
    }

    private queryEndResponse(sessionHandle: string): void {
        if (!this.inhibitMonitors.has(sessionHandle)) return;
    }

    /**
     * 设置前端广告给应用的截屏目标。桌面能处理窗口/区域选择时在初始化阶段调用；
     * 缺省只广告 "screen"（后端自己截全屏）。
     */
    setScreenshotTargets(targets: ScreenshotTarget[]): void {
        this.screenshotTargets.clear();
        for (const target of targets) this.screenshotTargets.add(target);
    }

    private async openFile(
        mode: FileChooserMode,
        handle: string,
        appId: string,
        parentWindow: string,
        title: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (this.destroyed || !handle.startsWith("/") || this.requests.has(handle)) {
            return failedReply();
        }

        let request: FileChooserRequestImpl | undefined;
        try {
            request = new FileChooserRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                title: title ?? "",
                mode,
                options: parseFileChooserOptions(options),
            });
            this.trackRequest(request);
            if (this.listenerCount("fileChooser.request") === 0) {
                await request.fail("desktop 没有注册 fileChooser.request 监听");
            } else {
                this.emit("fileChooser.request", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] file chooser ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    private async takeScreenshot(
        handle: string,
        appId: string,
        parentWindow: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (this.destroyed || !handle.startsWith("/") || this.requests.has(handle)) {
            return failedReply();
        }

        let request: ScreenshotRequestImpl | undefined;
        try {
            request = new ScreenshotRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                options: parseScreenshotOptions(options),
            });
            this.trackRequest(request);
            if (this.listenerCount("screenshot.request") === 0) {
                // 没有桌面 UI：直接截整个桌面。interactive 只是提示，可以忽略。
                const result = await request.captureDefault();
                if (!result.ok) console.warn(`[portal] 默认截屏失败: ${result.error}`);
            } else {
                this.emit("screenshot.request", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] screenshot ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    private async pickColor(
        handle: string,
        appId: string,
        parentWindow: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (this.destroyed || !handle.startsWith("/") || this.requests.has(handle)) {
            return failedReply();
        }

        let request: PickColorRequestImpl | undefined;
        try {
            const dict = Array.isArray(options) ? options : [];
            request = new PickColorRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                modal: optionValue(dict, "modal", "b") ?? true,
            });
            this.trackRequest(request);
            if (this.listenerCount("screenshot.pickColor") === 0) {
                await request.fail("desktop 没有注册 screenshot.pickColor 监听");
            } else {
                this.emit("screenshot.pickColor", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] pick color ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    private async accessDialog(
        handle: string,
        appId: string,
        parentWindow: string,
        title: string,
        subtitle: string,
        body: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (this.destroyed || !handle.startsWith("/") || this.requests.has(handle)) {
            return failedReply();
        }

        let request: AccessRequestImpl | undefined;
        try {
            request = new AccessRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                title: title ?? "",
                subtitle: subtitle ?? "",
                body: body ?? "",
                options: parseAccessOptions(options),
            });
            this.trackRequest(request);
            if (this.listenerCount("access.request") === 0) {
                // 权限记录与控制在 myde 侧做；在接上之前先全部允许，避免截图等 portal 不可用。
                console.log(`[portal] 没有桌面处理权限请求，默认允许: ${request.title}`);
                await request.accept();
            } else {
                this.emit("access.request", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] access dialog ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    private captureApi(): ScreenCastCapture | undefined {
        return this.screenCastCapture ?? globalThis.myde?.MSysApi?.screencast;
    }

    private async createScreenCastSession(
        handle: string,
        sessionHandle: string,
        appId: string,
        _options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (
            this.destroyed ||
            !handle.startsWith("/") ||
            !sessionHandle.startsWith("/") ||
            this.screenCastSessions.has(sessionHandle)
        ) {
            return failedReply();
        }
        this.screenCastSessions.set(sessionHandle, {
            id: sessionHandle,
            appId: appId ?? "",
            kind: "screencast",
            started: false,
        });
        this.addScreenCastSessionObject(sessionHandle);
        // 前端会自己创建 session_handle；这里不返回 results。
        return { signature: "ua{sv}", value: [0, []] };
    }

    private async createRemoteDesktopSession(
        handle: string,
        sessionHandle: string,
        appId: string,
        _options: WireDict | undefined,
    ): Promise<PortalReply> {
        if (
            this.destroyed ||
            !handle.startsWith("/") ||
            !sessionHandle.startsWith("/") ||
            this.screenCastSessions.has(sessionHandle)
        ) {
            return failedReply();
        }
        this.screenCastSessions.set(sessionHandle, {
            id: sessionHandle,
            appId: appId ?? "",
            kind: "remote",
            started: false,
        });
        this.addScreenCastSessionObject(sessionHandle);
        return { signature: "ua{sv}", value: [0, []] };
    }

    private async selectRemoteDesktopDevices(
        handle: string,
        sessionHandle: string,
        _appId: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        const session = this.screenCastSessions.get(sessionHandle);
        if (this.destroyed || !handle.startsWith("/") || !session || session.kind !== "remote" || session.started) {
            return failedReply();
        }
        session.devices = parseRemoteDevices(options);
        return { signature: "ua{sv}", value: [0, []] };
    }

    private async selectScreenCastSources(
        handle: string,
        sessionHandle: string,
        _appId: string,
        options: WireDict | undefined,
    ): Promise<PortalReply> {
        const session = this.screenCastSessions.get(sessionHandle);
        if (this.destroyed || !handle.startsWith("/") || !session || session.started) {
            return failedReply();
        }
        session.select = parseScreenCastOptions(options);
        return { signature: "ua{sv}", value: [0, []] };
    }

    private async startScreenCast(
        handle: string,
        sessionHandle: string,
        appId: string,
        parentWindow: string,
        _options: WireDict | undefined,
    ): Promise<PortalReply> {
        const session = this.screenCastSessions.get(sessionHandle);
        if (this.destroyed || !handle.startsWith("/") || !session || session.kind !== "screencast" || session.started) {
            return failedReply();
        }
        // portal 只允许 Start 一次；先占位，避免并发/重试产生第二个录制会话。
        session.started = true;
        const select = session.select ?? parseScreenCastOptions(undefined);
        let request: ScreenCastRequestImpl | undefined;
        try {
            request = new ScreenCastRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                sessionId: sessionHandle,
                options: select,
                capture: this.captureApi(),
                createSession: (capture) => {
                    const portalSession = new PortalScreenCastSessionImpl({
                        id: sessionHandle,
                        appId: session.appId,
                        capture,
                        callbacks: {
                            onStopRequest: (reason) => {
                                void this.stopScreenCastSession(sessionHandle, reason);
                            },
                        },
                    });
                    session.capture = capture;
                    session.portal = portalSession;
                    this.emit("screencast.started", portalSession);
                    return portalSession;
                },
            });
            this.trackRequest(request);
            session.request = request;
            if (this.listenerCount("screencast.request") === 0) {
                const result = await request.acceptDefault();
                if (!result.ok) console.warn(`[portal] 默认录屏失败: ${result.error}`);
            } else {
                this.emit("screencast.request", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] screencast ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    private async startRemoteDesktop(
        handle: string,
        sessionHandle: string,
        appId: string,
        parentWindow: string,
        _options: WireDict | undefined,
    ): Promise<PortalReply> {
        const session = this.screenCastSessions.get(sessionHandle);
        if (this.destroyed || !handle.startsWith("/") || !session || session.kind !== "remote" || session.started) {
            return failedReply();
        }
        session.started = true;
        const select = session.select ?? parseScreenCastOptions(undefined);
        const devices = session.devices ?? ALL_REMOTE_DEVICES;
        let request: RemoteDesktopRequestImpl | undefined;
        try {
            request = new RemoteDesktopRequestImpl({
                id: handle,
                appId: appId ?? "",
                parentWindow: parentWindow ?? "",
                sessionId: sessionHandle,
                options: select,
                devices,
                capture: this.captureApi(),
                createSession: (capture, granted, onInput) => {
                    const remote = new PortalRemoteSessionImpl({
                        id: sessionHandle,
                        appId: session.appId,
                        capture,
                        devices: granted,
                        callbacks: {
                            onStopRequest: (reason) => {
                                void this.stopScreenCastSession(sessionHandle, reason);
                            },
                        },
                    });
                    remote.setInputHandler(onInput);
                    session.capture = capture;
                    session.portal = remote;
                    session.remote = remote;
                    this.emit("remoteDesktop.started", remote);
                    return remote;
                },
            });
            this.trackRequest(request);
            session.request = request;
            if (this.listenerCount("remoteDesktop.request") === 0) {
                // 远程控制不做无确认兜底：没有桌面 UI 就失败。
                await request.acceptDefault();
            } else {
                this.emit("remoteDesktop.request", request);
            }
            const result = await request.wait();
            return { signature: "ua{sv}", value: [result.response, result.results] };
        } catch (e) {
            console.warn(`[portal] remote desktop ${handle} failed:`, e);
            await request?.fail(errorMessage(e));
            return failedReply();
        } finally {
            if (request) this.untrackRequest(request.id);
        }
    }

    /** 远程输入统一入口：会话、设备权限和已停止状态都在这里检查。 */
    private emitRemoteInput(sessionId: string, event: RemoteInputEvent): void {
        const session = this.screenCastSessions.get(sessionId);
        if (!session?.remote || !session.started) return;
        session.remote.emitInput(event);
    }

    private remoteStreamSize(sessionId: string, stream?: number): { width: number; height: number } | undefined {
        const session = this.screenCastSessions.get(sessionId);
        const streams = session?.capture?.streams ?? [];
        // 参数是 PipeWire 节点 id，不是数组下标；只有一个流时直接用它。
        const info = (stream === undefined ? undefined : streams.find((item) => item.nodeId === stream)) ?? streams[0];
        if (!info || info.size.width <= 0 || info.size.height <= 0) return undefined;
        return info.size;
    }

    private remotePointerMotion(sessionId: string, dx: number, dy: number): void {
        const size = this.remoteStreamSize(sessionId);
        if (!size) return;
        this.emitRemoteInput(sessionId, {
            kind: "pointerMove",
            space: "relative",
            dx: dx / size.width,
            dy: dy / size.height,
        });
    }

    private remotePointerMotionAbsolute(sessionId: string, stream: number, x: number, y: number): void {
        const size = this.remoteStreamSize(sessionId, stream);
        if (!size) return;
        this.emitRemoteInput(sessionId, {
            kind: "pointerMove",
            space: "absolute",
            target: stream,
            x: x / size.width,
            y: y / size.height,
        });
    }

    private remotePointerButton(sessionId: string, button: number, state: number): void {
        this.emitRemoteInput(sessionId, {
            kind: "pointerButton",
            button,
            state: state === 0 ? "released" : "pressed",
        });
    }

    private remotePointerAxis(sessionId: string, dx: number, dy: number, finish: boolean): void {
        const size = this.remoteStreamSize(sessionId);
        if (!size) return;
        this.emitRemoteInput(sessionId, {
            kind: "pointerAxis",
            dx: dx / size.width,
            dy: dy / size.height,
            finish,
        });
    }

    private remotePointerAxisDiscrete(sessionId: string, axis: number, steps: number): void {
        this.emitRemoteInput(sessionId, {
            kind: "pointerAxisDiscrete",
            axis: axis === 1 ? "horizontal" : "vertical",
            steps,
        });
    }

    private remoteKeyboardKeycode(sessionId: string, keycode: number, state: number): void {
        const session = this.screenCastSessions.get(sessionId);
        const pressed = state !== 0;
        if (session?.remote) {
            if (pressed) session.remote.pressedKeys.add(keycode);
            else session.remote.pressedKeys.delete(keycode);
        }
        this.emitRemoteInput(sessionId, {
            kind: "key",
            keycode,
            state: pressed ? "pressed" : "released",
        });
    }

    /**
     * RustDesk 的 portal 输入模式对 ASCII 可打印字符用 keysym；这里按 US 布局换成
     * evdev keycode。大写/符号需要 Shift 时自动补一次，但如果远端已经按着 Shift
     * （同一个 session 的 keycode 事件）就不再补，也不会在 release 时收掉它。
     */
    private remoteKeyboardKeysym(sessionId: string, keysym: number, state: number): void {
        const session = this.screenCastSessions.get(sessionId);
        const remote = session?.remote;
        const mapped = keysymToKey(keysym);
        if (!remote) return;
        if (!mapped) {
            console.warn(`[portal] RemoteDesktop 未知 keysym: 0x${keysym.toString(16)}`);
            return;
        }
        const pressed = state !== 0;
        if (pressed) {
            const shiftHeld =
                remote.pressedKeys.has(InputEventCodes.KEY_LEFTSHIFT) ||
                remote.pressedKeys.has(InputEventCodes.KEY_RIGHTSHIFT);
            if (mapped.shift && !shiftHeld) {
                remote.pressedKeys.add(InputEventCodes.KEY_LEFTSHIFT);
                remote.autoShiftKeysyms.add(keysym);
                this.emitRemoteInput(sessionId, {
                    kind: "key",
                    keycode: InputEventCodes.KEY_LEFTSHIFT,
                    state: "pressed",
                });
            }
            remote.pressedKeys.add(mapped.keycode);
            this.emitRemoteInput(sessionId, { kind: "key", keycode: mapped.keycode, state: "pressed" });
            return;
        }
        remote.pressedKeys.delete(mapped.keycode);
        this.emitRemoteInput(sessionId, { kind: "key", keycode: mapped.keycode, state: "released" });
        if (remote.autoShiftKeysyms.delete(keysym)) {
            remote.pressedKeys.delete(InputEventCodes.KEY_LEFTSHIFT);
            this.emitRemoteInput(sessionId, {
                kind: "key",
                keycode: InputEventCodes.KEY_LEFTSHIFT,
                state: "released",
            });
        }
    }

    private remoteTouch(
        sessionId: string,
        phase: "down" | "move",
        stream: number,
        slot: number,
        x: number,
        y: number,
    ): void {
        const size = this.remoteStreamSize(sessionId, stream);
        if (!size) return;
        this.emitRemoteInput(sessionId, {
            kind: "touch",
            phase,
            target: stream,
            slot,
            x: x / size.width,
            y: y / size.height,
        });
    }

    private remoteTouchUp(sessionId: string, slot: number): void {
        this.emitRemoteInput(sessionId, { kind: "touch", phase: "up", target: 0, slot });
    }

    /**
     * 结束 session 的抓帧。`app` 是应用调用 Session.Close，前端不需要 Closed；
     * `desktop`/`error` 由后端主动结束，需要发 Closed 让前端通知应用。
     */
    private async stopScreenCastSession(sessionId: string, reason: "app" | "desktop" | "error"): Promise<void> {
        const session = this.screenCastSessions.get(sessionId);
        if (!session) return;
        this.screenCastSessions.delete(sessionId);
        // 应用会在只切换选择器 tab 时也关掉会话：结束还在等选择的请求，
        // 让桌面收起旧选择器，下一轮 Start 才不会叠出第二个。
        session.request?.cancelFromBackend();
        session.request = undefined;
        const capture = session.capture;
        session.capture = undefined;
        if (capture) {
            try {
                await capture.stop();
            } catch (e) {
                console.warn("[portal] 停止录屏失败:", e);
            }
        }
        session.portal?.notifyStopped(reason);
        if (reason !== "app" && !this.destroyed) {
            try {
                await this.dbusServer.emitSignal(sessionId, "org.freedesktop.impl.portal.Session", "Closed");
            } catch (e) {
                console.warn("[portal] 发送 Session.Closed 失败:", e);
            }
        }
        if (session.kind === "remote") this.emit("remoteDesktop.stopped", sessionId, reason);
        else this.emit("screencast.stopped", sessionId, reason);
        // 应用调用 Close 时，前端正等当前方法返回；下一轮再移除对象，避免回复失败。
        setImmediate(() => {
            if (!this.destroyed) this.dbusServer.removeObject(sessionId);
        });
    }

    private addScreenCastSessionObject(sessionId: string): void {
        this.dbusServer.addObject(sessionId, "org.freedesktop.impl.portal.Session", {
            Close: async () => {
                await this.stopScreenCastSession(sessionId, "app");
            },
        });
        // 前端用 GDBusProxy 打开 Session（会 GetAll）；没有 Properties 也能继续，但会报错。
        this.dbusServer.addObject(sessionId, "org.freedesktop.DBus.Properties", {
            Get: (iface: string, name: string) => this.getSessionProperty(iface, name),
            GetAll: (iface: string) => this.getSessionProperties(iface),
            Set: () => {
                throw dbusError("org.freedesktop.DBus.Error.PropertyReadOnly", "session 属性只读");
            },
        });
    }

    private screenCastSessionProperties(iface: string): Record<string, WireVar> {
        if (iface !== "org.freedesktop.impl.portal.Session") return {};
        return { version: { signature: "u", value: [1] } };
    }

    private getSessionProperty(iface: string, name: string): { signature: "v"; value: [WireVar] } {
        const property = this.screenCastSessionProperties(iface)[name];
        if (!property) {
            throw dbusError("org.freedesktop.DBus.Error.UnknownProperty", `未知属性 ${iface}.${name}`);
        }
        return { signature: "v", value: [property] };
    }

    private getSessionProperties(iface: string): { signature: "a{sv}"; value: [WireDict] } {
        const properties = Object.entries(this.screenCastSessionProperties(iface)).map(
            ([name, property]): [string, WireVar] => [name, property],
        );
        return { signature: "a{sv}", value: [properties] };
    }

    private trackRequest(request: PortalRequestBase): void {
        this.requests.set(request.id, request);
        this.dbusServer.addObject(request.id, "org.freedesktop.impl.portal.Request", {
            Close: async () => {
                request.closeFromFrontend();
            },
        });
    }

    private untrackRequest(handle: string): void {
        this.requests.delete(handle);
        this.dbusServer.removeObject(handle, "org.freedesktop.impl.portal.Request");
    }

    private portalProperties(iface: string): Record<string, WireVar> {
        if (iface === "org.freedesktop.impl.portal.Screenshot") {
            let targets = 0;
            for (const target of this.screenshotTargets) targets |= SCREENSHOT_TARGET_BITS[target];
            return {
                version: { signature: "u", value: [3] },
                AvailableTargets: { signature: "u", value: [targets] },
            };
        }
        if (iface === "org.freedesktop.impl.portal.RemoteDesktop") {
            return {
                // v1：只实现 D-Bus Notify*；ConnectToEIS/libei 留到以后。
                version: { signature: "u", value: [1] },
                AvailableDeviceTypes: { signature: "u", value: [7] },
            };
        }
        if (iface === "org.freedesktop.impl.portal.ScreenCast") {
            let sources = 0;
            for (const type of ["monitor", "window"] as const) sources |= SCREEN_CAST_SOURCE_BITS[type];
            return {
                // v3：有 AvailableSourceTypes / source_type，不处理 restore token。
                version: { signature: "u", value: [3] },
                AvailableSourceTypes: { signature: "u", value: [sources] },
                // hidden 和 embedded 都广告：应用（如 OBS）默认请求 hidden，只广告
                // embedded 会让前端在 SelectSources 阶段直接拒绝，桌面收不到请求。
                // 桌面光标画在页面里，目前两种模式都会把光标录进整屏流。
                AvailableCursorModes: { signature: "u", value: [3] },
            };
        }
        return {};
    }

    private getProperty(iface: string, name: string): { signature: "v"; value: [WireVar] } {
        const property = this.portalProperties(iface)[name];
        if (!property) {
            throw dbusError("org.freedesktop.DBus.Error.UnknownProperty", `未知属性 ${iface}.${name}`);
        }
        return { signature: "v", value: [property] };
    }

    private getAllProperties(iface: string): { signature: "a{sv}"; value: [WireDict] } {
        const properties = Object.entries(this.portalProperties(iface)).map(([name, property]): [string, WireVar] => [
            name,
            property,
        ]);
        return { signature: "a{sv}", value: [properties] };
    }
}

export type {
    AccessRequest,
    FileChooserMode,
    FileChooserRequest,
    FileChooserSelection,
    PickColorRequest,
    PortalAcceptResult,
    PortalChoice,
    PortalChoiceOption,
    PortalDirEntry,
    PortalFileKind,
    PortalFilter,
    PortalFilterRule,
    PortalPlace,
    PortalRemoteSession,
    PortalScreenCastSession,
    PortalStat,
    RemoteDesktopAcceptOptions,
    RemoteDesktopAcceptResult,
    RemoteDesktopRequest,
    ScreenCastAcceptResult,
    ScreenCastCapture,
    ScreenCastCaptureSession,
    ScreenCastCursorMode,
    ScreenCastRequest,
    ScreenCastRestoreData,
    ScreenCastSource,
    ScreenCastSourceType,
    ScreenCastStreamInfo,
    ScreenshotAcceptOptions,
    ScreenshotAcceptResult,
    ScreenshotRequest,
    ScreenshotTarget,
    XdgPortalEvents,
} from "./types";
