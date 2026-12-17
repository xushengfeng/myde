import type { RemoteDevice, RemoteInputEvent } from "../remote";
import type {
    ScreenCastSource as CaptureSource,
    ScreenCastStreamInfo as CaptureStreamInfo,
    ScreenCastRect,
} from "../screencast";
import type { ScreenshotImage } from "../screenshot";

export type PortalFilterRule = { kind: "glob" | "mime"; pattern: string };

export interface PortalFilter {
    name: string;
    rules: PortalFilterRule[];
}

export interface PortalChoiceOption {
    id: string;
    label: string;
}

export interface PortalChoice {
    id: string;
    label: string;
    /** 空数组表示布尔选择（true/false） */
    options: PortalChoiceOption[];
    initial: string;
}

export type FileChooserMode = "open" | "save" | "save-many";

export interface PortalRequest {
    /** 与 portal 后端收到的 request object path 相同 */
    readonly id: string;
    readonly appId: string;
    /** 原样保留 wayland:<token> / x11:<id>；当前没有 xdg-foreign，暂不解析 */
    readonly parentWindow: string;
    readonly modal: boolean;
    /** 用户取消：response=1 */
    cancel(): Promise<void>;
    /** 内部失败：response=2 */
    fail(message?: string): Promise<void>;
    /** 应用调用 org.freedesktop.impl.portal.Request.Close 时触发 */
    onCancel(handler: () => void): () => void;
}

export interface FileChooserSelection {
    /** 绝对路径，由 portal 后端转成 file:// URI */
    paths: string[];
    choices?: Record<string, string>;
    currentFilter?: PortalFilter;
}

export type PortalAcceptResult = { ok: true } | { ok: false; error: string };

export interface FileChooserRequest extends PortalRequest {
    readonly title: string;
    readonly mode: FileChooserMode;
    readonly acceptLabel: string;
    readonly multiple: boolean;
    readonly directory: boolean;
    readonly filters: PortalFilter[];
    readonly currentFilter?: PortalFilter;
    readonly choices: PortalChoice[];
    readonly currentFolder?: string;
    readonly currentName: string;
    readonly currentFile?: string;
    /** SaveFiles 的文件名列表（不含目录） */
    readonly files: string[];
    accept(selection: FileChooserSelection): Promise<PortalAcceptResult>;
}

export type XdgPortalEvents = {
    "fileChooser.request": [request: FileChooserRequest];
    /** 是否有应用通过 org.freedesktop.portal.Inhibit（flags 含 idle）禁止空闲/锁屏 */
    "inhibit.changed": [inhibited: boolean];
    "screenshot.request": [request: ScreenshotRequest];
    "screenshot.pickColor": [request: PickColorRequest];
    "access.request": [request: AccessRequest];
    "screencast.request": [request: ScreenCastRequest];
    "screencast.started": [session: PortalScreenCastSession];
    "screencast.stopped": [sessionId: string, reason: "app" | "desktop" | "error"];
    "remoteDesktop.request": [request: RemoteDesktopRequest];
    "remoteDesktop.started": [session: PortalRemoteSession];
    "remoteDesktop.stopped": [sessionId: string, reason: "app" | "desktop" | "error"];
};

/** 截屏目标，对应 portal 的 target 位 */
export type ScreenshotTarget = "screen" | "window" | "area" | "active-window";

export interface ScreenshotAcceptOptions {
    /** 保存目录，缺省是 `<Pictures>/Screenshots` */
    directory?: string;
    /** 文件名（含或不含 .png），缺省按时间生成 */
    name?: string;
}

export type ScreenshotAcceptResult = { ok: true; uri: string; path: string } | { ok: false; error: string };

export interface ScreenshotRequest extends PortalRequest {
    /** 应用希望先在截图前提供裁剪/选择窗口等交互 */
    readonly interactive: boolean;
    readonly target: ScreenshotTarget;
    /** 前端已经查过 screenshot 权限 */
    readonly permissionStoreChecked: boolean;
    /**
     * 提交截屏。后端负责把 PNG 写到图片目录并转成 file:// URI。
     * 桌面可以用 `MSysApi.screenshot.capture()` 得到图像。
     */
    accept(image: ScreenshotImage, options?: ScreenshotAcceptOptions): Promise<ScreenshotAcceptResult>;
}

export interface PickColorRequest extends PortalRequest {
    /** color 是 sRGB，三个分量都在 0..1 */
    accept(color: [number, number, number]): Promise<PortalAcceptResult>;
}

export interface AccessRequest extends PortalRequest {
    readonly title: string;
    readonly subtitle: string;
    readonly body: string;
    readonly denyLabel: string;
    readonly grantLabel: string;
    readonly icon: string;
    readonly choices: PortalChoice[];
    /** 用户允许：response=0 */
    accept(choices?: Record<string, string>): Promise<PortalAcceptResult>;
    /** 用户拒绝：response=1 */
    deny(): Promise<void>;
}

export type ScreenCastSourceType = "monitor" | "window";

export type ScreenCastCursorMode = "hidden" | "embedded" | "metadata";

/** impl ScreenCast v4 的 restore_data：厂商、版本号、实现私有数据。 */
export interface ScreenCastRestoreData {
    vendor: string;
    version: number;
    data: unknown;
}

/** 桌面在 Start 里选择的一个源。 */
export interface ScreenCastSource {
    type: ScreenCastSourceType;
    /** monitor: 输出名，可省略；window: WinHandle */
    id?: string;
    /** 桌面页面里的 CSS 矩形；报告给应用的 position/size 用，window 源必填 */
    rect?: ScreenCastRect;
}

/** portal Start 返回的流，交给 xdg-desktop-portal 前端。 */
export interface ScreenCastStreamInfo {
    nodeId: number;
    serial: number;
    /** 1 monitor，2 window */
    sourceType: 1 | 2;
    position?: { x: number; y: number };
    size: { width: number; height: number };
}

/** 交给桌面的录制会话：应用关闭或桌面停止时结束。 */
export interface PortalScreenCastSession {
    readonly id: string;
    readonly appId: string;
    readonly streams: ScreenCastStreamInfo[];
    /** 桌面主动停止；后端会停掉抓帧并给应用发 Closed */
    stop(): Promise<void>;
    /** 会话结束时触发；返回值用于取消监听 */
    onStop(handler: (reason: "app" | "desktop" | "error") => void): () => void;
}

export type ScreenCastAcceptResult = { ok: true; session: PortalScreenCastSession } | { ok: false; error: string };

export interface ScreenCastRequest extends PortalRequest {
    readonly sessionId: string;
    readonly types: ScreenCastSourceType[];
    readonly multiple: boolean;
    readonly cursorMode: ScreenCastCursorMode;
    /** v4 起才有；当前只广告 v3，保留给以后恢复 */
    readonly restoreData?: ScreenCastRestoreData;
    /**
     * 桌面从 `server.windows.list()` 等来源选好源后调用。
     * window 源必须带 handle 和 rect；桌面对关闭了选择器的应用可以直接给整屏。
     */
    accept(
        sources: ScreenCastSource[],
        options?: {
            frameRate?: number;
            /** 桌面已决定不做类型限制（例如默认整屏）时，允许传入请求类型之外的源 */
            allowAnyType?: boolean;
        },
    ): Promise<ScreenCastAcceptResult>;
}

/** 交给桌面的远程控制会话。 */
export interface PortalRemoteSession extends PortalScreenCastSession {
    readonly devices: RemoteDevice[];
}

export type RemoteDesktopAcceptResult = { ok: true; session: PortalRemoteSession } | { ok: false; error: string };

export interface RemoteDesktopAcceptOptions {
    sources: ScreenCastSource[];
    /** 实际授予的设备；缺省等于请求的设备，后端会收窄到请求范围 */
    devices?: RemoteDevice[];
    frameRate?: number;
    allowAnyType?: boolean;
    onInput?: (event: RemoteInputEvent) => void;
}

export interface RemoteDesktopRequest extends PortalRequest {
    readonly sessionId: string;
    readonly types: ScreenCastSourceType[];
    readonly multiple: boolean;
    readonly cursorMode: ScreenCastCursorMode;
    /** SelectDevices 请求的设备位 */
    readonly devices: RemoteDevice[];
    accept(options: RemoteDesktopAcceptOptions): Promise<RemoteDesktopAcceptResult>;
}

/** 抓帧 API 的最小接口，测试可注入假实现。 */
export interface ScreenCastCaptureSession {
    readonly streams: CaptureStreamInfo[];
    stop(): Promise<void>;
}

export interface ScreenCastCapture {
    start(sources: CaptureSource[], options?: { frameRate?: number }): Promise<ScreenCastCaptureSession>;
}

export type PortalFileKind = "file" | "directory" | "symlink" | "other";

export interface PortalDirEntry {
    name: string;
    path: string;
    kind: PortalFileKind;
    targetKind?: PortalFileKind;
    size: number;
    mtime: number;
    hidden: boolean;
    mime: string;
}

export interface PortalStat {
    path: string;
    kind: PortalFileKind;
    targetKind?: PortalFileKind;
    size: number;
    mtime: number;
}

export interface PortalPlace {
    id: string;
    label: string;
    path: string;
    icon: string;
}
