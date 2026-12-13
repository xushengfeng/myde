/**
 * 窗口共享：把本机顶层窗口的列表和 preview 帧发给已连接设备。
 *
 * - 窗口列表、输入、文本焦点（输入法）、光标和"移动到新显示器"走 `window` 协议；
 * - 预览直接复用 Wayland server 的 `windows.preview()`，按双方硬件编解码能力
 *   从 VP8/VP9/H.264/HEVC/AV1 中选择共同 codec，不支持时回退 raw；
 * - 远端窗口不写入 raw/user registry，合并和订阅状态都在这里维护；
 * - 被拉取的源窗口会按接收方的显示器尺寸重排，并用遮罩盖住，保证源端仍能取回。
 */

import {
    type AppClient,
    decoderCodecsFor,
    type EncodedFrame,
    encoderCodecExtras,
    encoderCodecsFor,
    selectVideoCodec,
    type VideoCodecCapability,
    type VideoOptions,
    type VideoQuality,
    type VideoSink,
    type VideoSource,
    type VideoSubscription,
} from "../../../src/connect/app";
import type { Connect } from "../../../src/connect/connect";
import { AnyTarget } from "../../../src/connect/connect";
import type { CursorState, TextInputState, WaylandServer, WindowInfo } from "../../../src/wayland";

export interface SharedWindowInfo {
    /** 源设备上的窗口 handle */
    id: string;
    /** 源设备上该窗口所属的 wayland 客户端；接收方按它/appid 打自动拉取标记（老对端不发时为空） */
    clientId: string;
    /** 源设备上的父窗口 handle（`xdg_toplevel.set_parent`）；顶层窗口为空，接收方按它把子窗口挂到父镜像上 */
    parent: string;
    /** 源窗口是否模态（配合 parent 阻塞父窗口输入） */
    modal: boolean;
    title: string;
    appid: string;
    /** 源设备是否为服务端装饰；接收方需要自己补顶栏 */
    decorated: boolean;
    /** 内容区逻辑尺寸 */
    width: number;
    height: number;
    /** 源窗口当前的最大化/全屏状态；接收方按同样的状态打开镜像 */
    states: { maximized: boolean; fullscreen: boolean };
    /** 源客户端自己的最小/最大内容尺寸（逻辑 px，0 表示不限制）；接收方交给窗口管理统一夹取 */
    minSize: { width: number; height: number };
    maxSize: { width: number; height: number };
}

/** 源端窗口列表的直接输入；新增字段和状态、size hints 可以缺省，由 normalizeSharedWindowInfo 补默认值 */
export type SharedWindowInfoInput = Omit<
    SharedWindowInfo,
    "clientId" | "parent" | "modal" | "states" | "minSize" | "maxSize"
> & {
    clientId?: string;
    parent?: string;
    modal?: boolean;
    states?: Partial<SharedWindowInfo["states"]>;
    minSize?: Partial<SharedWindowInfo["minSize"]>;
    maxSize?: Partial<SharedWindowInfo["maxSize"]>;
};

/** 本地列表、远端列表和测试注入共用同一套字段默认值 */
function normalizeSharedWindowInfo(window: SharedWindowInfoInput): SharedWindowInfo {
    return {
        id: window.id,
        clientId: window.clientId ?? "",
        parent: window.parent ?? "",
        modal: window.modal === true,
        title: window.title || "未命名窗口",
        appid: window.appid ?? "",
        decorated: window.decorated === true,
        width: Math.max(1, Number(window.width) || 1),
        height: Math.max(1, Number(window.height) || 1),
        states: {
            maximized: window.states?.maximized === true,
            fullscreen: window.states?.fullscreen === true,
        },
        minSize: {
            width: Math.max(0, Number(window.minSize?.width) || 0),
            height: Math.max(0, Number(window.minSize?.height) || 0),
        },
        maxSize: {
            width: Math.max(0, Number(window.maxSize?.width) || 0),
            height: Math.max(0, Number(window.maxSize?.height) || 0),
        },
    };
}

export type SharedWindowInput =
    | { type: "pointer"; phase: "move" | "down" | "up"; x: number; y: number; button: number }
    | {
          type: "scroll";
          deltaX: number;
          deltaY: number;
          source?: "wheel" | "finger" | "continuous";
          value120X?: number;
          value120Y?: number;
          stop?: boolean;
      }
    | { type: "key"; code: number; state: "pressed" | "released" }
    /** 镜像窗口获得焦点：源端把键盘焦点让给这个窗口（互联全局抢占） */
    | { type: "focus" }
    /** 镜像窗口失焦：源端释放这个窗口的键盘焦点，允许空焦点 */
    | { type: "blur" }
    /** 输入法上屏/预编辑；`preedit` 为 true 时替换源客户端当前的内联预编辑 */
    | { type: "text"; text: string; preedit: boolean }
    | { type: "close" };

export interface RemoteWindow {
    /** `${deviceId}/${windowId}` */
    key: string;
    deviceId: string;
    deviceName: string;
    window: SharedWindowInfo;
}

/** 自动拉取标记的匹配范围：源端 wayland 客户端或 xdg app_id，任一命中即算同一范围 */
export interface AutoPullScope {
    clientId?: string;
    appId?: string;
}

/**
 * 自动拉取标记：命中的新远端窗口直接拉取，不再走待拉取 mask。
 * - `source: "pull"`：手动拉取某个窗口时按它的 clientId/appId 打上，锚定在该范围的
 *   已拉取窗口上；该范围最后一个镜像取消订阅或被别的设备接管后立即失效，普通关闭
 *   后保留一段宽限期，应用自己换/重开窗口仍自动拉取；
 * - `source: "launch"`：远程图标启动器在启动应用那一刻按应用 app_id 打标记，
 *   不参与上面的自动失效，失效时机由启动器自行管理（markAutoPull 返回取消函数）。
 */
export interface AutoPullMark extends AutoPullScope {
    deviceId: string;
    source: "pull" | "launch";
    /** 启动标记的起飞点（视口矩形，点击的图标位）；拉取方按它播出场动画 */
    origin?: { left: number; top: number; width: number; height: number };
}

/** appid 归一化：desktopFile 带 .desktop 后缀、wayland app_id 不带，比较时统一剥掉 */
export function normAppId(appId: string): string {
    return appId.toLowerCase().replace(/\.desktop$/, "");
}

export interface RemoteWindowFrame {
    key: string;
    deviceId: string;
    windowId: string;
    width: number;
    height: number;
    /** 解码后的画布（首选，可直接 drawImage）或 raw 帧的 ImageData */
    image: ImageData | OffscreenCanvas;
}

/**
 * 接收方把窗口当作一块"新显示器"后给源端的尺寸和状态。
 * 源窗口会按 `width`/`height`（surface 逻辑 px）重排，并跟随 `maximized`/`fullscreen`
 * 切换状态，让应用自己的全屏/最大化界面也能适配。`scale` 是接收方输出缩放，
 * 源端用 `window.setScale` 让客户端按这个密度重绘。
 */
export interface RemoteDisplay {
    width: number;
    height: number;
    scale: number;
    maximized: boolean;
    fullscreen: boolean;
}

/** 源端被远端显示器占用的窗口；桌面据此把本地内容替换成 mask */
export interface SourceWindowMaskVideo {
    codec: string;
    width: number;
    height: number;
    fps: number;
    bitrate: number;
    hardware: boolean;
    /** 平台登记了硬件编码器，但实际试编失败；mask 上说明为什么仍是软件编码 */
    hardwareUnavailable?: boolean;
}

export interface SourceWindowMaskPerformance {
    /** 本地 WebRTC 候选对 RTT，毫秒 */
    rtt?: number;
    /** p2p / relay */
    mode?: "p2p" | "relay" | "unknown";
    /** 源端实际发送帧率 */
    fps?: number;
    /** 源端实际发送码率，bps */
    bitrate?: number;
    /** 源端编码耗时，毫秒 */
    encodeMs?: number;
    /** 接收端反馈：解码耗时，毫秒 */
    decodeMs?: number;
    /** 接收端反馈：解码队列深度 */
    decodeQueue?: number;
    /** 接收端反馈：已解码帧数 */
    decoded?: number;
}

export interface SourceWindowMask {
    windowId: string;
    deviceName: string;
    title: string;
    /** false 表示窗口已经取回/关闭，mask 应移除 */
    active: boolean;
    /** 本次视频订阅的编码配置 */
    video?: SourceWindowMaskVideo;
    /** 连接和编解码性能；随反馈更新 */
    perf?: SourceWindowMaskPerformance;
}

/** 源窗口的指针光标；图像光标没有可共享的 surface，接收方回退到默认箭头 */
export interface SharedWindowCursor {
    kind: "hidden" | "shape";
    /** wp_cursor_shape 的枚举名，如 default / text / pointer / ew-resize */
    shape?: string;
}

type WindowListMessage = { windows: SharedWindowInfo[] };
type WindowInputMessage = { window: string; event: SharedWindowInput };
type WindowTextInputMessage = { window: string; state?: TextInputState };
type WindowCursorMessage = { window: string; cursor: SharedWindowCursor };
type WindowMoveMessage = {
    window: string;
    display: RemoteDisplay;
    /** 拉取时的首条 move：允许从其他设备手里接管；后续 resize/状态同步不允许换设备 */
    takeover?: boolean;
};
type WindowLeaveMessage = { window: string };
type WindowTakebackMessage = { window: string };
type WindowStartMoveMessage = { window: string };
type WindowStateMessage = { window: string; maximized: boolean; fullscreen: boolean };

type WindowMode = "normal" | "maximized" | "fullscreen";

type RemoteDisplayEntry = {
    deviceId: string;
    display: RemoteDisplay;
    restore: { width: number; height: number; maximized: boolean; fullscreen: boolean };
};

type StreamEntry = {
    key: string;
    deviceId: string;
    windowId: string;
    generation: number;
    subscription?: VideoSubscription;
    latest?: { image: ImageData | OffscreenCanvas; width: number; height: number };
};

const HIGH_QUALITY: VideoOptions = {
    windowId: "",
    codec: "vp8",
    // 帧率优先：运动时按编码耗时自动降分辨率，静止后补一帧全分辨率。
    maxFps: 60,
    maxBitrate: 20_000_000,
    // 接收方把窗口当作新显示器，预览按接近 1:1 的物理像素传；上限只兜住超大窗口
    maxWidth: 4096,
    maxHeight: 2304,
    keyframeIntervalMs: 10_000,
    // 4 MiB 的默认窗口在码率较高时会积压；视频只保留约半秒的发送窗口，
    // 解码跟不上时尽早让源端等待，而不是把延迟堆在接收端。
    window: 500_000,
};

/**
 * 软件编码允许降到的分辨率下限（相对接收方显示像素）。
 * 清晰度优先：再低就宁可牺牲质量/帧率，避免 1080p 被砍到 0.5 后看起来发糊。
 */
const MIN_STREAM_SCALE = 0.75;
/** 两帧间隔小于它视为连续运动，此时帧率优先。 */
const MOTION_FRAME_MS = 250;
/** 运动停止多久后补一帧全分辨率画面。 */
const QUALITY_REFRESH_DELAY_MS = 600;
/** 两次高质量补帧之间的最小间隔，避免光标闪烁反复触发。 */
const QUALITY_REFRESH_MIN_MS = 2_000;
/** 编码耗时占帧间隔的比例上限；超过就降分辨率。 */
const ENCODE_BUDGET_RATIO = 0.8;
/** 升分辨率前的安全余量：预测到下一档后仍要低于降档阈值，避免来回抖动。 */
const UPSCALE_MARGIN = 0.7;
/** 分辨率调整的最小间隔，避免频繁重建编码器。 */
const SCALE_ADJUST_MS = 250;
/** 稳定反馈累计几次（500ms 一次）后提高质量/帧率。 */
const STABLE_FEEDBACK_STEPS = 2;
/** 压力下调时的帧率下限；再低就只靠降分辨率。 */
const MIN_ADAPTIVE_FPS = 10;
/** 压力下调/恢复时质量 bpp 的调整比例；两个方向大致互逆，避免来回抖。 */
const PRESSURE_QUALITY_DOWN = 0.85;
const PRESSURE_QUALITY_UP = 1.15;
type VideoCodecFamily = "vp9" | "vp8" | "avc" | "hevc" | "av1";

/**
 * 视频质量用“每像素每帧的比特数”（bit / pixel / frame，bpp）表示，
 * 只和编码 codec、画面内容有关，与分辨率、帧率无关。
 * - `min`：人眼可接受的下限，再低就降分辨率/帧率；
 * - `high`：高质量目标，约为 `min` 的 2 倍。
 *
 * 码率 = bpp × 像素数 × 编码器目标帧率。低帧率内容按实际的编码器目标帧率换算，
 * 这样码率上限不会被“按 60fps 分码率、实际只出 5fps”摊薄，画面不会发糊。
 */
const QUALITY_BPP: Record<VideoCodecFamily, { min: number; high: number }> = {
    vp9: { min: 0.08, high: 0.16 },
    vp8: { min: 0.12, high: 0.24 },
    avc: { min: 0.1, high: 0.2 },
    hevc: { min: 0.07, high: 0.14 },
    av1: { min: 0.06, high: 0.12 },
};
/** 绝对最低目标码率；再小的窗口也不低于这个值。 */
const MIN_TARGET_BITRATE = 1_000_000;
/** 第一次出帧时还不知道内容帧率，先按这个保守值分码率；连续出帧后立刻按实际间隔校正。 */
const INITIAL_ENCODE_FPS = 10;
/** 估算内容帧率时允许的最低帧率，避免长时间静止后算出 0.1fps 这类极端值。 */
const MIN_ENCODE_FPS = 1;
/**
 * 镜像从窗口列表消失后 "pull" 自动拉取标记的保留时间。应用自己换窗口（splash → 主窗、
 * 关闭后重开）时没有新的 launch，留一段宽限期让新窗口仍按同一应用自动拉取。
 * 取消订阅和被其它设备接管不走宽限期，立即失效。
 */
const AUTO_PULL_GRACE_MS = 60_000;

export function codecFamilyOf(codec: string): VideoCodecFamily | undefined {
    if (codec.startsWith("vp09")) return "vp9";
    if (codec === "vp8") return "vp8";
    if (codec.startsWith("avc1") || codec.startsWith("avc3")) return "avc";
    if (codec.startsWith("hvc1") || codec.startsWith("hev1")) return "hevc";
    if (codec.startsWith("av01")) return "av1";
    return undefined;
}

/** 质量 0..1 映射到 codec 的 bpp；未知 codec（raw）返回 0。 */
export function qualityBpp(codec: string, quality: number): number {
    const family = codecFamilyOf(codec);
    if (!family) return 0;
    const { min, high } = QUALITY_BPP[family];
    return min + (high - min) * clamp(quality, 0, 1);
}

/**
 * 按质量换算编码器目标码率。`fps` 必须是即将写进编码器配置的目标帧率，
 * 不能拿协商上限或瞬时内容帧率顶替，否则每帧拿到的比特数会和预期不一致。
 */
export function qualityBitrate(options: {
    codec: string;
    width: number;
    height: number;
    fps: number;
    quality: number;
    maxBitrate: number;
}): number {
    const bpp = qualityBpp(options.codec, options.quality);
    if (bpp <= 0) return 0;
    const pixels = Math.max(1, options.width) * Math.max(1, options.height);
    const fps = Math.max(MIN_ENCODE_FPS, options.fps);
    const bitrate = Math.round(pixels * fps * bpp);
    return Math.min(Math.max(MIN_TARGET_BITRATE, bitrate), Math.max(1, options.maxBitrate));
}

/**
 * WebCodecs 的 isConfigSupported 只说明平台登记了硬件编码器；Linux Chromium 上
 * 实际编码 canvas 帧时常因无法创建可映射共享图像而失败（GPU 进程甚至会崩溃）。
 * 这里用一帧 I420 真正试编一次，确认硬件编码可用；结果按 codec 缓存。
 */
let hardwareEncodeBlocked = false;
const hardwareEncodeTrials = new Map<string, Promise<boolean>>();
function hardwareEncoderUsable(capability: VideoCodecCapability): Promise<boolean> {
    if (hardwareEncodeBlocked) return Promise.resolve(false);
    const key = `${capability.codec}|${capability.bitstream ?? ""}|${capability.latencyMode ?? ""}`;
    const cached = hardwareEncodeTrials.get(key);
    if (cached) return cached;
    const trial = (async () => {
        if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") return false;
        const width = 1280;
        const height = 720;
        const chromaWidth = width / 2;
        const chromaHeight = height / 2;
        const data = new Uint8Array(width * height + chromaWidth * chromaHeight * 2).fill(128);
        let encoder: VideoEncoder | undefined;
        let frame: VideoFrame | undefined;
        let chunks = 0;
        let failed = false;
        try {
            frame = new VideoFrame(data, {
                format: "I420",
                codedWidth: width,
                codedHeight: height,
                timestamp: 0,
                layout: [
                    { offset: 0, stride: width },
                    { offset: width * height, stride: chromaWidth },
                    { offset: width * height + chromaWidth * chromaHeight, stride: chromaWidth },
                ],
            });
            encoder = new VideoEncoder({
                output: () => {
                    chunks++;
                },
                error: () => {
                    failed = true;
                },
            });
            encoder.configure({
                ...encoderCodecExtras(capability.codec, capability.bitstream),
                codec: capability.codec,
                width,
                height,
                bitrate: 2_000_000,
                framerate: 30,
                ...(capability.latencyMode === "quality" ? {} : { latencyMode: "realtime" as const }),
                hardwareAcceleration: "prefer-hardware",
            });
            encoder.encode(frame, { keyFrame: true });
            await Promise.race([encoder.flush(), new Promise<void>((resolve) => setTimeout(resolve, 1000))]);
        } catch {
            return false;
        } finally {
            try {
                frame?.close();
            } catch {
                // 已经关闭
            }
            try {
                encoder?.close();
            } catch {
                // 已经关闭
            }
        }
        return chunks > 0 && !failed;
    })();
    hardwareEncodeTrials.set(key, trial);
    return trial;
}

/** 接收端允许领先解码的帧数；超过后 `write` 不 resolve，流层就不会 ack。 */
const MAX_DECODE_QUEUE = 2;

const EMPTY_TEXT_INPUT: TextInputState = { supported: false, enabled: false, cursorRect: null };

/** 查询远端文本焦点的最短间隔；输入法合成期间每次更新都会问一次光标位置 */
const TEXT_INPUT_CACHE_MS = 120;

function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function sleep(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

/** 等比放入 `maxWidth × maxHeight`；默认只缩小，`allowUpscale` 时小图也会放大到目标框 */
export function fitSize(width: number, height: number, maxWidth?: number, maxHeight?: number, allowUpscale = false) {
    let scale = allowUpscale ? Number.POSITIVE_INFINITY : 1;
    if (maxWidth) scale = Math.min(scale, maxWidth / width);
    if (maxHeight) scale = Math.min(scale, maxHeight / height);
    if (!Number.isFinite(scale)) scale = 1;
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

/** 远端传来的文本状态只信任协议字段，避免把不完整对象直接交给输入法 */
function normalizeTextInput(state: TextInputState | undefined): TextInputState {
    if (!state) return EMPTY_TEXT_INPUT;
    const cursor = state.cursorRect;
    return {
        supported: state.supported === true,
        ...(state.protocol === "v1" || state.protocol === "v3" ? { protocol: state.protocol } : {}),
        enabled: state.enabled === true,
        cursorRect:
            state.enabled === true && cursor
                ? {
                      x: Number(cursor.x) || 0,
                      y: Number(cursor.y) || 0,
                      w: Math.max(1, Number(cursor.w) || 1),
                      h: Math.max(1, Number(cursor.h) || 1),
                  }
                : null,
    };
}

function normalizeDisplay(display: RemoteDisplay): RemoteDisplay {
    return {
        width: Math.max(1, Math.round(Number(display?.width) || 1)),
        height: Math.max(1, Math.round(Number(display?.height) || 1)),
        scale: Math.max(0.1, Number(display?.scale) || 1),
        maximized: display?.maximized === true,
        fullscreen: display?.fullscreen === true,
    };
}

function displayMode(display: { maximized: boolean; fullscreen: boolean }): WindowMode {
    return display.fullscreen ? "fullscreen" : display.maximized ? "maximized" : "normal";
}

function isDescriptionCodec(codec: string): boolean {
    return codec.startsWith("avc1") || codec.startsWith("avc3") || codec.startsWith("hvc1") || codec.startsWith("hev1");
}

function bytesToBase64(data: Uint8Array): string {
    let text = "";
    for (let i = 0; i < data.length; i++) text += String.fromCharCode(data[i]);
    return btoa(text);
}

function base64ToBytes(value: string): Uint8Array {
    const text = atob(value);
    const data = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) data[i] = text.charCodeAt(i);
    return data;
}

function toUint8Array(value: AllowSharedBufferSource): Uint8Array {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return new Uint8Array(value as unknown as ArrayBuffer);
}

function toImageData(frame: EncodedFrame, fallbackWidth: number, fallbackHeight: number): ImageData | undefined {
    const width = Math.max(1, Math.round(frame.width ?? fallbackWidth));
    const height = Math.max(1, Math.round(frame.height ?? fallbackHeight));
    const expected = width * height * 4;
    const bytes =
        frame.data.byteOffset === 0 && frame.data.byteLength === frame.data.buffer.byteLength
            ? frame.data
            : frame.data.slice();
    if (bytes.byteLength !== expected) return undefined;
    return new ImageData(new Uint8ClampedArray(bytes), width, height);
}

export class WindowShareHub {
    private readonly windows = new Map<string, RemoteWindow>();
    private readonly byDevice = new Map<string, Set<string>>();
    private readonly streams = new Map<string, StreamEntry>();
    private readonly changes = new Set<() => void>();
    private readonly frameListeners = new Set<(frame: RemoteWindowFrame) => void>();
    private readonly maskListeners = new Set<(state: SourceWindowMask) => void>();
    private readonly cursorListeners = new Set<(key: string, cursor: SharedWindowCursor) => void>();
    private readonly takebackListeners = new Set<(key: string) => void>();
    private readonly remoteMoveListeners = new Set<(key: string) => void>();
    private readonly remoteStateListeners = new Set<
        (key: string, state: { maximized: boolean; fullscreen: boolean }) => void
    >();
    private readonly pulled = new Set<string>();
    /** 自动拉取标记：命中的新窗口直接拉取 */
    private readonly autoPullMarks = new Map<string, AutoPullMark>();
    private readonly autoPullListeners = new Set<(key: string, mark: AutoPullMark) => void>();
    /** 窗口消失后延迟 prune "pull" 标记，见 AUTO_PULL_GRACE_MS */
    private pullMarkPruneTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly autoPullGraceMs: number;
    /** 源端被远端占用的窗口 → 接收方要求的显示参数和原始状态 */
    private readonly remoteDisplays = new Map<string, RemoteDisplayEntry>();
    /** 源端窗口的视频订阅配置和接收方反馈，用于 mask 上的性能展示 */
    private readonly sourceStats = new Map<
        string,
        { video?: SourceWindowMaskVideo; perf: SourceWindowMaskPerformance; lastMaskAt: number }
    >();
    /** 有新的合成帧、等待下一次编码的窗口 */
    private readonly dirtyWindows = new Set<string>();
    /** 正在被远程拉取的窗口和订阅数；共享期间压低源客户端渲染帧率 */
    private readonly streamFrameCounts = new Map<string, number>();
    /** 接收端缓存的源窗口文本输入状态，避免合成期间每次光标更新都跑一次请求 */
    private readonly textInputCache = new Map<string, { at: number; state: TextInputState }>();
    /** 正在进行的文本状态查询；同一窗口的并发查询合并成一次 */
    private readonly textInputRequests = new Map<string, Promise<TextInputState>>();
    private readonly cleanups: Array<() => void> = [];
    private pushTimer: ReturnType<typeof setTimeout> | undefined;
    private disposed = false;

    constructor(
        private readonly op: {
            app: AppClient;
            connect: Connect;
            server: WaylandServer;
            deviceName?: (deviceId: string) => string;
            /** 源窗口共享期间限制客户端渲染帧率；null 交回桌面按屏幕状态决定 */
            setWindowFrameRate?: (handle: string, fps: number | null) => void;
            /**
             * 远端开始驱动目标窗口（点击/按键/上屏/镜像聚焦）：互联全局抢占——源端整桌让出本地焦点，
             * wayland 键盘焦点给被驱动窗口。返回 false 表示不接受（例如源端锁屏），这次输入丢弃。
             */
            driveWindow: (handle: string) => boolean;
            /** 远端释放目标窗口（镜像失焦）：源端窗口失焦，本地保持空焦点 */
            releaseWindow: (handle: string) => void;
            /** 镜像窗口消失后自动拉取标记的宽限期，默认为 AUTO_PULL_GRACE_MS；测试用 */
            autoPullGraceMs?: number;
        },
    ) {
        const { app, connect, server } = op;
        this.autoPullGraceMs = op.autoPullGraceMs ?? AUTO_PULL_GRACE_MS;

        this.cleanups.push(
            app.on<WindowListMessage>("window", "list", (event) => {
                if (event.data) this.applyRemoteList(event.from, event.data.windows ?? []);
            }),
        );
        this.cleanups.push(
            app.on<WindowInputMessage>("window", "input", (event) => {
                if (event.data) this.applyInput(event.from, event.data);
            }),
        );
        this.cleanups.push(
            app.onRequest("window", "list", () => ({ ok: true, data: { windows: this.localWindows() } })),
        );
        this.cleanups.push(
            app.onRequest<WindowInputMessage>("window", "input", (request) => {
                if (request.data) this.applyInput(request.from, request.data);
                return { ok: true };
            }),
        );
        this.cleanups.push(
            app.onRequest<WindowTextInputMessage>("window", "textInput", async (request) => {
                const window = typeof request.data?.window === "string" ? request.data.window : "";
                return { ok: true, data: { window, state: await this.localTextInput(window) } };
            }),
        );
        this.cleanups.push(
            app.on<WindowMoveMessage>("window", "move", (event) => {
                if (event.data) this.applyRemoteDisplay(event.from, event.data);
            }),
        );
        this.cleanups.push(
            app.on<WindowLeaveMessage>("window", "leave", (event) => {
                if (!event.data) return;
                // 窗口可能已经被别的设备接管：旧设备迟到的 leave 不能把源窗口收回来
                const entry = this.remoteDisplays.get(event.data.window);
                if (entry && entry.deviceId !== event.from) return;
                this.restoreRemoteDisplay(event.data.window);
            }),
        );
        this.cleanups.push(
            app.on<WindowTakebackMessage>("window", "takeback", (event) => {
                if (!event.data?.window) return;
                const key = `${event.from}/${event.data.window}`;
                for (const handler of this.takebackListeners) handler(key);
            }),
        );
        this.cleanups.push(
            app.on<WindowStartMoveMessage>("window", "startMove", (event) => {
                if (!event.data?.window) return;
                const key = `${event.from}/${event.data.window}`;
                for (const handler of this.remoteMoveListeners) handler(key);
            }),
        );
        this.cleanups.push(
            app.on<WindowCursorMessage>("window", "cursor", (event) => {
                const data = event.data;
                if (!data?.window || !data.cursor) return;
                const key = `${event.from}/${data.window}`;
                if (!this.windows.has(key)) return;
                for (const handler of this.cursorListeners) handler(key, data.cursor);
            }),
        );
        this.cleanups.push(
            app.on<WindowStateMessage>("window", "state", (event) => {
                const data = event.data;
                if (!data?.window) return;
                const key = `${event.from}/${data.window}`;
                for (const handler of this.remoteStateListeners) {
                    handler(key, { maximized: data.maximized === true, fullscreen: data.fullscreen === true });
                }
            }),
        );
        this.cleanups.push(app.video.onRequest((from, options) => this.acceptVideo(from, options)));

        this.cleanups.push(
            app.onPeer((targetId) => {
                void this.pushList(targetId);
                void this.requestList(targetId);
            }),
        );
        this.cleanups.push(
            connect.on("connected", (targetId) => {
                void this.pushList(targetId);
                void this.requestList(targetId);
            }),
        );
        this.cleanups.push(
            connect.on("disconnected", (targetId) => {
                this.dropDevice(targetId);
            }),
        );
        for (const connection of connect.getActiveConnections()) {
            void app.ensurePeer(connection.targetId).then(() => {
                void this.pushList(connection.targetId);
                void this.requestList(connection.targetId);
            });
        }

        this.cleanups.push(server.on("window.created", () => this.schedulePush()));
        this.cleanups.push(
            server.on("window.changed", (info) => {
                this.syncRemoteState(info.handle, info.states.maximized, info.states.fullscreen);
                this.schedulePush();
            }),
        );
        // 客户端在预览里拖自己的标题栏（xdg_toplevel.move）：让接收方移动本地镜像
        this.cleanups.push(
            server.on("window.startMove", (handle: string) => {
                const entry = this.remoteDisplays.get(handle);
                if (!entry) return;
                void this.op.app
                    .send(entry.deviceId, "window", "startMove", {
                        window: handle,
                    } satisfies WindowStartMoveMessage)
                    .catch((error: unknown) => console.warn("[window-share] startMove relay failed", error));
            }),
        );
        this.cleanups.push(
            server.on("window.closed", (handle: string) => {
                this.dirtyWindows.delete(handle);
                this.clearRemoteDisplay(handle);
                this.schedulePush();
            }),
        );
        this.cleanups.push(
            server.on("window.frame", (handle: string) => {
                this.dirtyWindows.add(handle);
            }),
        );
        this.cleanups.push(
            server.on("cursor.changed", (clientId: string, state: CursorState, window?: string) => {
                this.relayCursor(clientId, state, window);
            }),
        );
    }

    list(): RemoteWindow[] {
        return [...this.windows.values()];
    }

    get(key: string): RemoteWindow | undefined {
        return this.windows.get(key);
    }

    getFrame(key: string): RemoteWindowFrame | undefined {
        const entry = this.streams.get(key);
        const latest = entry?.latest;
        if (!entry || !latest) return undefined;
        return {
            key,
            deviceId: entry.deviceId,
            windowId: entry.windowId,
            width: latest.width,
            height: latest.height,
            image: latest.image,
        };
    }

    onChange(handler: () => void): () => void {
        this.changes.add(handler);
        return () => this.changes.delete(handler);
    }

    onFrame(handler: (frame: RemoteWindowFrame) => void): () => void {
        this.frameListeners.add(handler);
        return () => this.frameListeners.delete(handler);
    }

    /** 测试用：注入一条远端窗口，不建立真实的 video 订阅 */
    addTestRemoteWindow(deviceId: string, window: SharedWindowInfoInput): void {
        const normalized = normalizeSharedWindowInfo(window);
        const key = `${deviceId}/${normalized.id}`;
        const entry = { key, deviceId, deviceName: this.deviceName(deviceId), window: normalized };
        this.windows.set(key, entry);
        const keys = this.byDevice.get(deviceId) ?? new Set<string>();
        keys.add(key);
        this.byDevice.set(deviceId, keys);
        this.emitAutoPull([entry]);
        this.emitChange();
        this.pruneAutoPullMarks();
    }

    /** 测试用：清掉注入的远端窗口，模拟设备断开 */
    clearTestRemotes(deviceId: string): void {
        this.dropDevice(deviceId);
    }

    /** 测试用：模拟源窗口列表里的尺寸/标题更新 */
    updateTestRemoteWindow(deviceId: string, window: Partial<SharedWindowInfo> & { id: string }): void {
        const key = `${deviceId}/${window.id}`;
        const existing = this.windows.get(key);
        if (!existing) return;
        Object.assign(existing.window, window);
        existing.window = normalizeSharedWindowInfo(existing.window);
        this.emitChange();
    }

    /** 源端窗口被远端显示器占用/取回时通知桌面盖遮罩或移除遮罩 */
    onMask(handler: (state: SourceWindowMask) => void): () => void {
        this.maskListeners.add(handler);
        return () => this.maskListeners.delete(handler);
    }

    /** 源端主动断开后通知接收方关闭本地镜像 */
    onTakeback(handler: (key: string) => void): () => void {
        this.takebackListeners.add(handler);
        return () => this.takebackListeners.delete(handler);
    }

    /** 源窗口在预览里开始拖动（客户端自绘标题栏），接收方应移动本地镜像 */
    onRemoteMove(handler: (key: string) => void): () => void {
        this.remoteMoveListeners.add(handler);
        return () => this.remoteMoveListeners.delete(handler);
    }

    /** 源窗口自己改了最大化/全屏（例如客户端标题栏按钮），接收方镜像跟随 */
    onRemoteState(handler: (key: string, state: { maximized: boolean; fullscreen: boolean }) => void): () => void {
        this.remoteStateListeners.add(handler);
        return () => this.remoteStateListeners.delete(handler);
    }

    /** 源窗口的指针光标变化（窗口被远端显示器占用时转发给接收方） */
    onCursor(handler: (key: string, cursor: SharedWindowCursor) => void): () => void {
        this.cursorListeners.add(handler);
        return () => this.cursorListeners.delete(handler);
    }

    /** 命中自动拉取标记的新窗口；在窗口列表变化通知之前触发，桌面直接拉取、不走待拉取 mask */
    onAutoPull(handler: (key: string, mark: AutoPullMark) => void): () => void {
        this.autoPullListeners.add(handler);
        return () => this.autoPullListeners.delete(handler);
    }

    /**
     * 打自动拉取标记，返回取消函数。手动拉取走 `pull()` 里的自动标记；
     * 远程图标启动器在启动应用那一刻按应用 app_id 打 `source: "launch"` 的标记
     * （可带起飞点 `origin`），之后该应用的新窗口走同一套匹配和拉取路径。
     */
    markAutoPull(mark: AutoPullMark): () => void {
        if (!mark.clientId && !mark.appId) return () => {};
        const key = `${mark.deviceId}|${mark.source}|${mark.clientId ?? ""}|${mark.appId ?? ""}`;
        this.autoPullMarks.set(key, { ...mark });
        return () => {
            if (this.autoPullMarks.get(key)?.source === mark.source) this.autoPullMarks.delete(key);
        };
    }

    pull(key: string, display?: RemoteDisplay): RemoteWindow | undefined {
        const window = this.windows.get(key);
        if (!window) return undefined;
        this.pulled.add(key);
        this.markPulledClient(window);
        this.ensureStream(key);
        // 首条 move 标记为拉取：只有拉取才允许从别的设备手里接管窗口
        if (display) this.move(key, display, true);
        return window;
    }

    /**
     * 窗口已经接手启动占位、还没建立镜像前先登记 pull 跟踪。占位消费会取消 launch 标记，
     * 首窗若在拉取落定前就被应用换掉（splash → 主窗），没有这一步后续窗口会掉回待拉取。
     */
    trackPulledWindow(key: string): void {
        const remote = this.windows.get(key);
        if (remote) this.markPulledClient(remote);
    }

    /** 手动拉取的窗口给它的客户端/app 打自动拉取标记：之后同一范围的新窗口直接拉取 */
    private markPulledClient(remote: RemoteWindow): void {
        const clientId = remote.window.clientId;
        const appId = remote.window.appid;
        if (!clientId && !appId) return;
        this.markAutoPull({
            deviceId: remote.deviceId,
            ...(clientId ? { clientId } : {}),
            ...(appId ? { appId } : {}),
            source: "pull",
        });
    }

    private markMatches(mark: AutoPullMark, remote: RemoteWindow): boolean {
        if (mark.deviceId !== remote.deviceId) return false;
        if (mark.clientId && mark.clientId === remote.window.clientId) return true;
        if (mark.appId && remote.window.appid && normAppId(mark.appId) === normAppId(remote.window.appid)) return true;
        return false;
    }

    /** 新窗口命中自动拉取标记：通知桌面直接拉取；多个标记命中时优先 launch（带起飞点） */
    private emitAutoPull(fresh: RemoteWindow[]): void {
        for (const remote of fresh) {
            const marks = [...this.autoPullMarks.values()].filter((mark) => this.markMatches(mark, remote));
            if (marks.length === 0) continue;
            const mark = marks.find((item) => item.source === "launch") ?? marks[0];
            for (const handler of [...this.autoPullListeners]) handler(remote.key, mark);
        }
    }

    /** "pull" 标记锚定在已拉取窗口上：该范围最后一个拉取释放/关闭后标记失效 */
    private pruneAutoPullMarks(): void {
        for (const [key, mark] of [...this.autoPullMarks]) {
            if (mark.source !== "pull") continue;
            const alive = [...this.pulled].some((pulledKey) => {
                const remote = this.windows.get(pulledKey);
                return remote !== undefined && this.markMatches(mark, remote);
            });
            if (!alive) this.autoPullMarks.delete(key);
        }
    }

    /** 窗口消失后延迟 prune：宽限期内应用的后续窗口仍自动拉取 */
    private schedulePullMarkPrune(): void {
        if (this.disposed) return;
        if (this.pullMarkPruneTimer) clearTimeout(this.pullMarkPruneTimer);
        this.pullMarkPruneTimer = setTimeout(() => {
            this.pullMarkPruneTimer = undefined;
            this.pruneAutoPullMarks();
        }, this.autoPullGraceMs);
    }

    /** 接收方把窗口的"新显示器"尺寸/状态同步给源端 */
    move(key: string, display: RemoteDisplay, takeover = false): void {
        const window = this.windows.get(key);
        if (!window) return;
        void this.op.app
            .send(window.deviceId, "window", "move", {
                window: window.window.id,
                display: normalizeDisplay(display),
                ...(takeover ? { takeover: true } : {}),
            } satisfies WindowMoveMessage)
            .catch((error: unknown) => console.warn("[window-share] move remote failed", error));
    }

    /** 接收方取消订阅：源窗口恢复原来的尺寸和状态，不关闭窗口 */
    release(key: string): void {
        if (!this.pulled.delete(key)) return;
        this.pruneAutoPullMarks();
        this.closeStream(key);
        const window = this.windows.get(key);
        if (!window) return;
        void this.op.app
            .send(window.deviceId, "window", "leave", { window: window.window.id } satisfies WindowLeaveMessage)
            .catch((error: unknown) => console.warn("[window-share] leave remote failed", error));
    }

    /**
     * 源端已被别的设备接管（takeback）：本机只释放本地订阅，不能再发 leave，
     * 否则会把源窗口从新设备手里收回来。
     */
    abandon(key: string): void {
        if (!this.pulled.delete(key)) return;
        this.pruneAutoPullMarks();
        this.closeStream(key);
        this.textInputCache.delete(key);
        this.textInputRequests.delete(key);
    }

    /** 源端遮罩上的"断开"：本地恢复并通知接收方关闭镜像 */
    takeBackSource(windowId: string): void {
        const entry = this.remoteDisplays.get(windowId);
        if (!entry) return;
        this.restoreRemoteDisplay(windowId);
        void this.op.app
            .send(entry.deviceId, "window", "takeback", {
                window: windowId,
            } satisfies WindowTakebackMessage)
            .catch((error: unknown) => console.warn("[window-share] takeback notify failed", error));
    }

    closeRemote(key: string): void {
        const window = this.windows.get(key);
        if (!window) return;
        void this.op.app
            .send(window.deviceId, "window", "input", {
                window: window.window.id,
                event: { type: "close" },
            } satisfies WindowInputMessage)
            .catch((error: unknown) => console.warn("[window-share] close remote failed", error));
    }

    input(key: string, event: SharedWindowInput): void {
        const window = this.windows.get(key);
        if (!window) return;
        void this.op.app.send(window.deviceId, "window", "input", {
            window: window.window.id,
            event,
        } satisfies WindowInputMessage);
    }

    /**
     * 源窗口当前的文本输入状态（是否支持 text-input、是否拿到文本焦点、光标矩形）。
     * 接收端的输入法据此决定是否拦截按键；光标矩形已经换算成窗口内容坐标。
     */
    async textInput(key: string): Promise<TextInputState> {
        const window = this.windows.get(key);
        if (!window) return EMPTY_TEXT_INPUT;
        const cached = this.textInputCache.get(key);
        if (cached && performance.now() - cached.at < TEXT_INPUT_CACHE_MS) return cached.state;
        const pending = this.textInputRequests.get(key);
        if (pending) return pending;

        const request = this.op.app
            .request<WindowTextInputMessage>(
                window.deviceId,
                "window",
                "textInput",
                { window: window.window.id },
                { timeout: 1000 },
            )
            .then((result) => {
                const state = result.ok ? normalizeTextInput(result.data?.state) : EMPTY_TEXT_INPUT;
                if (this.windows.has(key)) this.textInputCache.set(key, { at: performance.now(), state });
                return state;
            })
            .catch(() => EMPTY_TEXT_INPUT)
            .finally(() => {
                if (this.textInputRequests.get(key) === request) this.textInputRequests.delete(key);
            });
        this.textInputRequests.set(key, request);
        return request;
    }

    /** 窗口内容变了（点击、切换焦点）后，下一次查询重新问源端 */
    invalidateTextInput(key?: string): void {
        if (key === undefined) {
            this.textInputCache.clear();
            return;
        }
        this.textInputCache.delete(key);
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        if (this.pushTimer) clearTimeout(this.pushTimer);
        if (this.pullMarkPruneTimer) clearTimeout(this.pullMarkPruneTimer);
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const key of [...this.streams.keys()]) this.closeStream(key);
        for (const handle of [...this.streamFrameCounts.keys()]) this.op.setWindowFrameRate?.(handle, null);
        this.streamFrameCounts.clear();
        for (const windowId of [...this.remoteDisplays.keys()]) this.restoreRemoteDisplay(windowId);
        this.windows.clear();
        this.byDevice.clear();
        this.changes.clear();
        this.frameListeners.clear();
        this.maskListeners.clear();
        this.cursorListeners.clear();
        this.takebackListeners.clear();
        this.remoteMoveListeners.clear();
        this.remoteStateListeners.clear();
        this.sourceStats.clear();
        this.textInputCache.clear();
        this.textInputRequests.clear();
        this.pulled.clear();
        this.autoPullMarks.clear();
        this.autoPullListeners.clear();
    }

    // ── 源端：窗口列表 ─────────────────────────────────────────────────────────

    /**
     * 源端回答接收端的文本焦点查询。光标矩形在 Wayland 里是 surface 局部坐标，
     * 预览帧只包含窗口内容区，所以这里减掉窗口几何原点再发给接收端。
     */
    private async localTextInput(windowId: string): Promise<TextInputState> {
        const info = windowId ? this.op.server.windows.get(windowId) : undefined;
        if (!info || info.parent !== null) return EMPTY_TEXT_INPUT;
        let state: TextInputState;
        try {
            state = await this.op.server.request("textInput.get", info.handle);
        } catch {
            return EMPTY_TEXT_INPUT;
        }
        const cursor = state.cursorRect;
        return {
            supported: state.supported === true,
            ...(state.protocol === "v1" || state.protocol === "v3" ? { protocol: state.protocol } : {}),
            enabled: state.enabled === true,
            cursorRect:
                state.enabled === true && cursor
                    ? { x: cursor.x - info.rect.x, y: cursor.y - info.rect.y, w: cursor.w, h: cursor.h }
                    : null,
        };
    }

    private localWindows(): SharedWindowInfo[] {
        return this.op.server.windows.list().map((window) =>
            normalizeSharedWindowInfo({
                id: window.handle,
                clientId: window.clientId,
                parent: window.parent ?? undefined,
                modal: window.modal,
                title: window.title,
                appid: window.appid,
                decorated: window.decorated,
                width: window.rect.w,
                height: window.rect.h,
                states: window.states,
                minSize: window.minSize,
                maxSize: window.maxSize,
            }),
        );
    }

    private schedulePush(): void {
        if (this.disposed || this.pushTimer) return;
        this.pushTimer = setTimeout(() => {
            this.pushTimer = undefined;
            void this.pushList();
        }, 80);
    }

    private async pushList(targetId?: string): Promise<void> {
        if (this.disposed) return;
        try {
            if (targetId) {
                await this.op.app.send(targetId, "window", "list", { windows: this.localWindows() });
            } else {
                await this.op.app.send(AnyTarget, "window", "list", { windows: this.localWindows() });
            }
        } catch (error) {
            console.warn("[window-share] push list failed", error);
        }
    }

    private async requestList(targetId: string): Promise<void> {
        if (this.disposed) return;
        try {
            const result = await this.op.app.request<WindowListMessage>(targetId, "window", "list");
            if (result.ok && result.data) this.applyRemoteList(targetId, result.data.windows ?? []);
        } catch {
            // 对方可能还不支持窗口共享
        }
    }

    // ── 源端：移动到新显示器 ───────────────────────────────────────────────────

    private applyRemoteDisplay(deviceId: string, message: WindowMoveMessage): void {
        if (this.disposed || typeof message.window !== "string") return;
        const info = this.op.server.windows.get(message.window);
        if (!info || info.parent !== null) return;
        const display = normalizeDisplay(message.display);
        let entry = this.remoteDisplays.get(info.handle);
        if (!entry) {
            entry = {
                deviceId,
                display,
                restore: {
                    width: Math.max(1, info.rect.w),
                    height: Math.max(1, info.rect.h),
                    maximized: info.states.maximized,
                    fullscreen: info.states.fullscreen,
                },
            };
            this.remoteDisplays.set(info.handle, entry);
        } else if (entry.deviceId !== deviceId) {
            // 只有新设备明确拉取才能接管；原设备迟到的 resize/状态 move 直接丢弃
            if (message.takeover !== true) return;
            const previousDevice = entry.deviceId;
            entry.deviceId = deviceId;
            entry.display = display;
            this.sourceStats.delete(info.handle);
            void this.op.app
                .send(previousDevice, "window", "takeback", {
                    window: info.handle,
                } satisfies WindowTakebackMessage)
                .catch((error: unknown) => console.warn("[window-share] takeover notify failed", error));
        } else {
            entry.deviceId = deviceId;
            entry.display = display;
        }

        this.emitMaskFor(info.handle, deviceId, info.title || "未命名窗口", true);

        const size = { width: display.width, height: display.height };
        // 先告诉客户端新显示器的缩放，让它按新密度重绘；再下发尺寸/状态
        this.op.server.notify("window.setScale", info.handle, display.scale);
        // 让源窗口跟随接收方显示器的最大化/全屏状态，应用自己的标题栏和全屏界面也能适配。
        // 本机桌面收到遮罩事件后会跳过这些窗口的本地布局，不会按自己的可用区抢回尺寸。
        this.notifyWindowMode(info, displayMode(display), size);
    }

    /**
     * 源窗口自己的最大化/全屏状态变了（例如客户端标题栏按钮），且不是接收方刚要求的：
     * 通知接收方镜像跟随，再让接收方按新状态回传尺寸。
     */
    private syncRemoteState(windowId: string, maximized: boolean, fullscreen: boolean): void {
        const entry = this.remoteDisplays.get(windowId);
        if (!entry) return;
        if (entry.display.maximized === maximized && entry.display.fullscreen === fullscreen) return;
        entry.display = { ...entry.display, maximized, fullscreen };
        void this.op.app
            .send(entry.deviceId, "window", "state", {
                window: windowId,
                maximized,
                fullscreen,
            } satisfies WindowStateMessage)
            .catch((error: unknown) => console.warn("[window-share] state relay failed", error));
    }

    /**
     * 源窗口在远端显示器上：把该 client 的光标状态转给接收方。
     * 事件带窗口时只转给那个窗口（同一个客户端的其它窗口各有自己的光标）；没有窗口线索时
     * 退回按 client 转发，保证接收方仍能拿到光标。
     */
    private relayCursor(clientId: string, state: CursorState, window?: string): void {
        const cursor: SharedWindowCursor =
            state.kind === "hidden"
                ? { kind: "hidden" }
                : { kind: "shape", shape: state.kind === "shape" ? state.shape : "default" };
        for (const [windowId, entry] of this.remoteDisplays) {
            if (window !== undefined && windowId !== window) continue;
            const info = this.op.server.windows.get(windowId);
            if (!info || info.clientId !== clientId) continue;
            void this.op.app
                .send(entry.deviceId, "window", "cursor", {
                    window: windowId,
                    cursor,
                } satisfies WindowCursorMessage)
                .catch(() => {});
        }
    }

    private restoreRemoteDisplay(windowId: string): void {
        const entry = this.remoteDisplays.get(windowId);
        if (!entry) return;
        this.remoteDisplays.delete(windowId);
        this.sourceStats.delete(windowId);
        const info = this.op.server.windows.get(windowId);
        this.emitMaskFor(windowId, entry.deviceId, info?.title || "", false);
        if (!info) return;
        const size = { width: entry.restore.width, height: entry.restore.height };
        // 远端期间可能把窗口切成了最大化/全屏；恢复本地普通窗口要先把状态清掉
        this.notifyWindowMode(info, displayMode(entry.restore), size, {
            exitFrom: {
                fullscreen: info.states.fullscreen || entry.display.fullscreen,
                maximized: info.states.maximized,
            },
            alwaysUnmaximize: true,
        });
        // 最后恢复源端输出缩放，客户端按本机密度重绘
        this.op.server.notify("window.setScale", windowId, null);
    }

    /** 源窗口被关闭：只清掉遮罩状态，不再向已不存在的窗口下发命令 */
    private clearRemoteDisplay(windowId: string): void {
        const entry = this.remoteDisplays.get(windowId);
        if (!entry) return;
        this.remoteDisplays.delete(windowId);
        this.sourceStats.delete(windowId);
        this.emitMaskFor(windowId, entry.deviceId, "", false);
    }

    /** 源窗口跟着接收方显示器切状态；普通模式按需要先退出全屏/最大化 */
    private notifyWindowMode(
        info: WindowInfo,
        mode: WindowMode,
        size: { width: number; height: number },
        options: {
            exitFrom?: { fullscreen: boolean; maximized: boolean };
            /** 恢复本地状态时即使没最大化也重下一次尺寸，确保盒子回到原值 */
            alwaysUnmaximize?: boolean;
        } = {},
    ): void {
        if (mode === "fullscreen") {
            this.op.server.notify("window.fullscreen", info.handle, size);
            return;
        }
        if (mode === "maximized") {
            this.op.server.notify("window.maximize", info.handle, size);
            return;
        }
        const exitFrom = options.exitFrom ?? {
            fullscreen: info.states.fullscreen,
            maximized: info.states.maximized,
        };
        if (exitFrom.fullscreen) this.op.server.notify("window.unfullscreen", info.handle);
        if (options.alwaysUnmaximize || exitFrom.maximized) {
            this.op.server.notify("window.unmaximize", info.handle, size);
        } else {
            this.op.server.notify("window.setSize", info.handle, size);
        }
    }

    private emitMaskFor(windowId: string, deviceId: string, title: string, active: boolean): void {
        const stats = this.sourceStats.get(windowId);
        const state: SourceWindowMask = {
            windowId,
            deviceName: this.deviceName(deviceId),
            title,
            active,
        };
        if (stats?.video) state.video = stats.video;
        if (stats && Object.keys(stats.perf).length > 0) state.perf = stats.perf;
        this.emitMask(state);
    }

    private emitMask(state: SourceWindowMask): void {
        for (const handler of this.maskListeners) handler(state);
    }

    /** 更新源端 mask 上的视频配置/性能，并通知桌面；mask 不存在时只记录。 */
    private updateSourceStats(
        windowId: string,
        patch: { video?: SourceWindowMaskVideo; perf?: SourceWindowMaskPerformance },
    ): void {
        let stats = this.sourceStats.get(windowId);
        if (!stats) {
            stats = { perf: {}, lastMaskAt: Number.NEGATIVE_INFINITY };
            this.sourceStats.set(windowId, stats);
        }
        if (patch.video) stats.video = patch.video;
        if (patch.perf) Object.assign(stats.perf, patch.perf);
        const now = performance.now();
        if (!patch.video && now - stats.lastMaskAt < 250) return;
        stats.lastMaskAt = now;
        const entry = this.remoteDisplays.get(windowId);
        if (!entry) return;
        const info = this.op.server.windows.get(windowId);
        this.emitMask({
            windowId,
            deviceName: this.deviceName(entry.deviceId),
            title: info?.title || "未命名窗口",
            active: true,
            video: stats.video,
            perf: stats.perf,
        });
    }

    private deviceName(deviceId: string): string {
        return this.op.deviceName?.(deviceId) || deviceId.slice(0, 8);
    }

    // ── 源端：preview 帧 ───────────────────────────────────────────────────────

    private acceptVideo(from: string, options: VideoOptions): VideoSource | undefined {
        const info = this.op.server.windows.get(options.windowId);
        if (!info || info.parent !== null) return undefined;

        let maxFps = clamp(options.maxFps || 60, 1, 60);
        let maxWidth = options.maxWidth ?? 1280;
        let maxHeight = options.maxHeight ?? 960;
        /** 接收方请求的帧率上限；硬件编码只在 30fps 可用时，运行期失败要恢复到它 */
        let requestedFps = maxFps;
        /**
         * 软件编码时按压力缩小的分辨率系数。
         * 接收方按 1:1 物理像素拉流，2880×1800 这类窗口软件编码跟不上，
         * 先降分辨率比直接降帧率更有效（像素数按平方下降）。
         */
        let resolutionScale = 1;
        /** 最近一次运动时稳定下来的分辨率系数；静止补全分辨率后重新运动时直接回到它 */
        let lastMotionScale = 1;
        let lastScaleAt = 0;
        let paused = false;
        let epoch = 1;
        let stopped = false;
        /** 下一个编码帧强制关键帧；接收方解码错误或新订阅时置位 */
        let forceKeyframe = true;
        let codec = "raw";
        let hardware = false;
        /** 协商的码率上限；实际目标码率由 quality 和编码器目标帧率换算，不直接等于它 */
        let bitrate = Math.max(200_000, options.maxBitrate || 4_000_000);
        /**
         * 质量 0..1，含义见 QUALITY_BPP：1 是高质量目标，0 是人眼可接受下限。
         * 码率、分辨率、帧率都是这个值的下游，不再把码率本身当质量指标。
         */
        let quality = 1;
        /** 帧率上限，同时也是 loop 的取帧节奏；自适应压力下会降低 */
        let targetFps = maxFps;
        /** 编码器目标帧率：按实际内容出帧间隔估计，码率换算和 encoder framerate 都用它 */
        let encodeFps = Math.min(maxFps, INITIAL_ENCODE_FPS);
        let targetBitrate = 0;
        let appliedEncodeFps = 0;
        let appliedBitrate = 0;
        let encoderLatencyMode: "realtime" | "quality" = "realtime";
        let encoderBitstream: "annexb" | "avc" | "hevc" | undefined;
        let decoderDescription: string | undefined;
        let videoInfo: SourceWindowMaskVideo | undefined;
        /** 平台报告有硬件编码、但试编/实际编码失败；mask 上标注原因 */
        let hardwareUnavailable = false;
        /** 当前尺寸/码率下可用的软件编码 codec（不含硬件） */
        let fallbackCodec: VideoCodecCapability | undefined;
        let stableFeedback = 0;
        let lastReduceAt = 0;
        /** 提交编码到拿到码流的耗时（EMA），自适应和 mask 共用 */
        let encodeMs = 0;
        /** 只统计 delta 帧的编码耗时；关键帧的尖峰不参与降分辨率判断 */
        let encodeMsDelta = 0;
        /** 上一次实际编码帧的时间；用来判断窗口是否连续运动 */
        let lastCaptureAt = 0;
        /** 最近一次连续运动的时间；静止一段时间后补一帧全分辨率 */
        let lastMotionAt = 0;
        /** 最近一次补全分辨率画面的时间 */
        let lastQualityRefreshAt = performance.now();
        /** 最近一次接收端解码压力或链路背压的时间，抑制刚降档就恢复 */
        let lastStressAt = 0;
        let lastBackpressureAt = 0;
        /** 最近一秒实际发送帧率，用来判断升分辨率会不会掉帧 */
        let measuredFps = 0;
        /** 连续运动时最近帧间隔的 EMA；用它决定编码预算，避免低帧率内容按高帧率预算降分辨率 */
        let frameIntervalMs = 0;
        /** 所有出帧间隔的 EMA；用来估计编码器目标帧率，静止后也会降到实际出帧节奏 */
        let contentIntervalMs = 0;
        /** 连续出现接收端压力的反馈次数；单次抖动不降档 */
        let stressCount = 0;
        /** 复用缩放画布，避免降分辨率时每帧分配一块新画布 */
        let scaledCanvas: OffscreenCanvas | undefined;
        let scaledCtx: OffscreenCanvasRenderingContext2D | undefined;

        /** 按当前质量/尺寸/编码器目标帧率换算目标码率；尺寸未知时先用协商尺寸 */
        const recomputeBitrate = (width = videoInfo?.width ?? 1, height = videoInfo?.height ?? 1) => {
            if (codec === "raw") {
                targetBitrate = 0;
                return targetBitrate;
            }
            targetBitrate = qualityBitrate({ codec, width, height, fps: encodeFps, quality, maxBitrate: bitrate });
            return targetBitrate;
        };

        /** 当前分辨率/帧率下，人眼可接受的最低目标码率（quality = 0） */
        const comfortBitrate = (width: number, height: number, fps = encodeFps) => {
            if (codec === "raw") return MIN_TARGET_BITRATE;
            return qualityBitrate({ codec, width, height, fps, quality: 0, maxBitrate: bitrate });
        };

        /**
         * 按比例调整质量对应的 bpp，保留原来“每次把目标码率乘 0.7 / 1.25”的幅度；
         * 质量内部按 bpp 插值，所以这里换算回 0..1。
         */
        const scaleQuality = (factor: number) => {
            const family = codecFamilyOf(codec);
            if (!family) return;
            const { min, high } = QUALITY_BPP[family];
            const next = clamp(qualityBpp(codec, quality) * factor, min, high);
            quality = high > min ? (next - min) / (high - min) : 0;
            recomputeBitrate();
        };

        /**
         * 压力下调：质量和帧率同时小步下降，不设先后优先级。
         * 这样每档总码率约降到 0.85 × 0.9 ≈ 0.77，但不会单独把画面降糊或卡成幻灯片；
         * 两者都到下限后，再降分辨率把像素需求降下来。
         */
        const relievePressure = () => {
            const qualityAtFloor = quality <= 0.01;
            const fpsAtFloor = targetFps <= MIN_ADAPTIVE_FPS;
            if (!qualityAtFloor || !fpsAtFloor) {
                if (!qualityAtFloor) scaleQuality(PRESSURE_QUALITY_DOWN);
                if (!fpsAtFloor) {
                    const step = Math.max(2, Math.round(targetFps * 0.1));
                    targetFps = Math.max(MIN_ADAPTIVE_FPS, targetFps - step);
                    encodeFps = Math.min(encodeFps, targetFps);
                }
                recomputeBitrate();
                return true;
            }
            if (!hardware && codec !== "raw" && resolutionScale > MIN_STREAM_SCALE) {
                resolutionScale = Math.max(MIN_STREAM_SCALE, resolutionScale * 0.9);
                lastMotionScale = resolutionScale;
                lastScaleAt = performance.now();
                forceKeyframe = true;
                return true;
            }
            return false;
        };

        /**
         * 用相邻出帧间隔更新编码器目标帧率。长时间静止后的第一帧会直接采信新间隔，
         * 避免沿用运动时的 60fps，把静止画面按 60fps 分码率而发糊；
         * 重新连续运动时第一帧也会立刻把估计抬回高帧率。
         */
        const updateEncodeFps = (intervalMs: number) => {
            if (!(intervalMs > 0) || !Number.isFinite(intervalMs)) return;
            if (
                contentIntervalMs <= 0 ||
                intervalMs < contentIntervalMs * 0.5 ||
                intervalMs > contentIntervalMs * 2.5
            ) {
                contentIntervalMs = intervalMs;
            } else {
                contentIntervalMs = contentIntervalMs * 0.7 + intervalMs * 0.3;
            }
            const fps = Math.round(
                clamp(1000 / Math.max(1, contentIntervalMs), MIN_ENCODE_FPS, Math.max(MIN_ENCODE_FPS, targetFps)),
            );
            if (Math.abs(fps - encodeFps) >= 1) {
                encodeFps = fps;
                recomputeBitrate();
            }
        };

        /**
         * 接收方显示器的物理像素上限。源端按 display.width * display.scale 重绘，
         * 流再大也只是在接收方被缩小，白占编码时间和带宽。
         */
        const streamLimit = () => {
            const display = this.remoteDisplays.get(options.windowId)?.display;
            if (!display) return { width: maxWidth, height: maxHeight };
            return {
                width: Math.max(1, Math.min(maxWidth, Math.round(display.width * display.scale))),
                height: Math.max(1, Math.min(maxHeight, Math.round(display.height * display.scale))),
            };
        };

        /** 硬编一般要求偶数尺寸；窗口逻辑尺寸经常是奇数，先对齐再编码 */
        const even2 = (value: number) => Math.max(2, value - (value % 2));

        const capture = () => {
            const preview = this.op.server.windows.preview(options.windowId, { contentOnly: true, popups: true });
            if (!preview || preview.width <= 1 || preview.height <= 1) return undefined;
            const limit = streamLimit();
            const fitted = fitSize(
                preview.width,
                preview.height,
                Math.max(1, Math.round(limit.width * resolutionScale)),
                Math.max(1, Math.round(limit.height * resolutionScale)),
            );
            const width = even2(fitted.width);
            const height = even2(fitted.height);
            let source: OffscreenCanvas = preview;
            if (width !== preview.width || height !== preview.height) {
                if (!scaledCanvas || scaledCanvas.width !== width || scaledCanvas.height !== height) {
                    scaledCanvas = new OffscreenCanvas(width, height);
                    scaledCtx = scaledCanvas.getContext("2d") ?? undefined;
                }
                if (!scaledCtx) return undefined;
                scaledCtx.imageSmoothingEnabled = true;
                scaledCtx.imageSmoothingQuality = "high";
                scaledCtx.drawImage(preview, 0, 0, preview.width, preview.height, 0, 0, width, height);
                source = scaledCanvas;
            }
            return { source, width, height };
        };

        return {
            accept: async (op) => {
                const preview = this.op.server.windows.preview(options.windowId, { contentOnly: true, popups: true });
                const width = preview && preview.width > 1 ? preview.width : info.rect.w;
                const height = preview && preview.height > 1 ? preview.height : info.rect.h;
                maxWidth = op.maxWidth ?? 1280;
                maxHeight = op.maxHeight ?? 960;
                const limit = streamLimit();
                const fitted = fitSize(
                    width,
                    height,
                    Math.max(1, Math.round(limit.width * resolutionScale)),
                    Math.max(1, Math.round(limit.height * resolutionScale)),
                );
                const size = { width: even2(fitted.width), height: even2(fitted.height) };
                maxFps = clamp(op.maxFps || 60, 1, 60);
                requestedFps = maxFps;
                hardwareUnavailable = hardwareEncodeBlocked;
                bitrate = Math.max(200_000, op.maxBitrate || 4_000_000);
                // 两端各自探测：接收方把可解码列表放在 op.codecs，源端探测可编码列表后求交。
                const encoders = await encoderCodecsFor({
                    width: size.width,
                    height: size.height,
                    bitrate,
                    framerate: maxFps,
                });
                const peerCodecs = this.op.app.getPeer(from)?.capabilities?.videoCodecs;
                const requested = op.codecs?.length
                    ? op.codecs
                    : peerCodecs?.length
                      ? peerCodecs
                      : op.codec && op.codec !== "raw"
                        ? [{ codec: op.codec }]
                        : [];
                let softwareEncoders = encoders.filter((entry) => entry.hardware !== true);
                let selected = selectVideoCodec(encoders, requested);
                // isConfigSupported 说支持不等于真的能编；第一次选中硬件时先试编一帧
                if (selected?.hardware === true && !(await hardwareEncoderUsable(selected))) {
                    hardwareUnavailable = true;
                    selected = selectVideoCodec(softwareEncoders, requested);
                }
                // 有些硬编只开放到 30fps（当前 Electron/Intel VAAPI 的 H.264 就是如此）。
                // 60fps 探不到硬件时再按 30fps 探一次；试编通过才接受 30fps 硬编。
                if (selected?.hardware !== true && maxFps > 30 && !hardwareEncodeBlocked) {
                    const hardware30 = await encoderCodecsFor({
                        width: size.width,
                        height: size.height,
                        bitrate,
                        framerate: 30,
                    });
                    const selected30 = selectVideoCodec(
                        hardware30.filter((entry) => entry.hardware === true),
                        requested,
                    );
                    if (selected30?.hardware === true && (await hardwareEncoderUsable(selected30))) {
                        selected = selected30;
                        maxFps = 30;
                    } else if (selected30?.hardware === true) {
                        hardwareUnavailable = true;
                    }
                    softwareEncoders = softwareEncoders.concat(hardware30.filter((entry) => entry.hardware !== true));
                }
                const seenSoftware = new Set<string>();
                softwareEncoders = softwareEncoders.filter((entry) => {
                    if (seenSoftware.has(entry.codec)) return false;
                    seenSoftware.add(entry.codec);
                    return true;
                });
                fallbackCodec = selectVideoCodec(softwareEncoders, requested);
                codec = selected?.codec ?? "raw";
                hardware = selected?.hardware === true;
                encoderLatencyMode = selected?.latencyMode ?? "realtime";
                encoderBitstream = selected?.bitstream;
                console.info(
                    `[window-share] probe ${size.width}x${size.height}@${maxFps} ${Math.round(bitrate / 1_000_000)}Mbps hardware=${hardwareEncodeBlocked ? "blocked" : hardware ? "usable" : "software"} selected=${selected?.codec ?? "none"} encoders=${encoders.map((entry) => `${entry.codec}${entry.hardware ? "*" : ""}`).join(",")} requested=${requested.map((entry) => entry.codec).join(",")}`,
                );
                targetFps = codec === "raw" ? Math.min(maxFps, 15) : maxFps;
                quality = 1;
                encodeFps = Math.min(targetFps, INITIAL_ENCODE_FPS);
                contentIntervalMs = 0;
                appliedBitrate = 0;
                appliedEncodeFps = 0;
                videoInfo = {
                    codec,
                    width: size.width,
                    height: size.height,
                    fps: codec === "raw" ? targetFps : encodeFps,
                    bitrate: 0,
                    hardware,
                    ...(hardwareUnavailable ? { hardwareUnavailable: true } : {}),
                };
                recomputeBitrate(size.width, size.height);
                videoInfo.bitrate = targetBitrate;
                this.updateSourceStats(options.windowId, { video: videoInfo });
                return {
                    codec,
                    width: size.width,
                    height: size.height,
                    fps: targetFps,
                    bitrate: targetBitrate,
                    hardware,
                    epoch,
                };
            },
            start: (_op, sink) => {
                stopped = false;
                forceKeyframe = true;
                const startedAt = performance.now();
                // raw 帧没有压缩，按原分辨率推到 60fps 会把链路塞满；共享期间更保守一些
                this.retainWindowFrameRate(options.windowId, codec === "raw" ? Math.min(maxFps, 15) : maxFps);
                const windowId = options.windowId;
                const keyframeIntervalMs = Math.max(500, options.keyframeIntervalMs ?? 4000);
                /** 按已编码帧数而不是墙钟时间决定关键帧：窗口偶尔更新一次时不会每次都是关键帧 */
                const keyframeEveryFrames = Math.max(8, Math.round(keyframeIntervalMs / (1000 / Math.max(1, maxFps))));
                let encoder: VideoEncoder | undefined;
                let encodedWidth = 0;
                let encodedHeight = 0;
                let framesSinceKeyframe = 0;
                let lastPerfAt = 0;
                let lastConnStatsAt = 0;
                let sentFrames = 0;
                let sentBytes = 0;
                let measuredAt = performance.now();
                /** 上一次重配编码器的时间；WebCodecs 改码率/帧率会顺带产生关键帧，不能每次反馈都配 */
                let lastReconfigureAt = 0;
                /** 下一次重配必须立即生效（运动结束补帧时用） */
                let forceReconfigure = false;
                /** 持续背压从什么时候开始；先降质量，持续一段时间再牺牲分辨率和帧率 */
                let backpressureSince = 0;
                /** 编码器输出按顺序异步写流，编码线程不必等网络确认 */
                let writeChain: Promise<void> = Promise.resolve();
                let pendingWrites = 0;
                /** 提交编码到拿到输出码流的时间，用来显示真实编码耗时 */
                const submittedAt = new Map<number, { at: number; width: number; height: number }>();

                const queueChunk = (chunk: {
                    data: Uint8Array;
                    keyframe: boolean;
                    timestamp: number;
                    description: string | undefined;
                    width: number;
                    height: number;
                    codec: string;
                    epoch: number;
                }) => {
                    pendingWrites++;
                    writeChain = writeChain
                        .then(async () => {
                            if (stopped) return;
                            await sink.write({
                                data: chunk.data,
                                pts: chunk.timestamp,
                                keyframe: chunk.keyframe,
                                codec: chunk.codec,
                                epoch: chunk.epoch,
                                width: chunk.width,
                                height: chunk.height,
                                description: chunk.description,
                            });
                            sentFrames++;
                            sentBytes += chunk.data.byteLength;
                        })
                        .catch(() => {
                            // 对端可能已经断开，后续由流的 closed 状态收尾
                        })
                        .finally(() => {
                            pendingWrites--;
                        });
                };

                const configureEncoder = (width: number, height: number) => {
                    encoder?.close();
                    encoder = undefined;
                    submittedAt.clear();
                    decoderDescription = undefined;

                    /** 硬件编码在运行期失败时切到软件编码；同 codec 没有软件实现时换 fallbackCodec */
                    const fallBackToSoftware = () => {
                        // 实际帧 encode 失败说明这套硬件路径不可用；本次运行不再尝试
                        hardwareEncodeBlocked = true;
                        hardwareUnavailable = true;
                        hardware = false;
                        if (encoder) {
                            try {
                                encoder.close();
                            } catch {}
                            encoder = undefined;
                        }
                        if (fallbackCodec) {
                            codec = fallbackCodec.codec;
                            encoderBitstream = fallbackCodec.bitstream;
                            encoderLatencyMode = fallbackCodec.latencyMode ?? "realtime";
                        }
                        // 硬编可能只在 30fps 可用；失败后软件编码恢复接收方请求的帧率上限
                        maxFps = requestedFps;
                        targetFps = maxFps;
                        encodeFps = Math.min(targetFps, Math.max(MIN_ENCODE_FPS, encodeFps));
                        recomputeBitrate();
                        this.op.setWindowFrameRate?.(windowId, maxFps);
                        forceKeyframe = true;
                        if (videoInfo) {
                            videoInfo = {
                                ...videoInfo,
                                codec,
                                hardware: false,
                                hardwareUnavailable: true,
                                fps: codec === "raw" ? targetFps : encodeFps,
                                bitrate: targetBitrate,
                            };
                            this.updateSourceStats(windowId, { video: videoInfo });
                        }
                    };

                    const build = (useHardware: boolean): VideoEncoder => {
                        const streamCodec = codec;
                        const streamEpoch = epoch;
                        const next = new VideoEncoder({
                            output: (chunk, metadata) => {
                                const description = metadata?.decoderConfig?.description;
                                if (description && (encoderBitstream === "avc" || encoderBitstream === "hevc")) {
                                    decoderDescription = bytesToBase64(toUint8Array(description));
                                }
                                const data = new Uint8Array(chunk.byteLength);
                                chunk.copyTo(data);
                                const submitted = submittedAt.get(chunk.timestamp);
                                if (submitted) submittedAt.delete(chunk.timestamp);
                                queueChunk({
                                    data,
                                    keyframe: chunk.type === "key",
                                    timestamp: chunk.timestamp,
                                    description: decoderDescription,
                                    width: submitted?.width ?? encodedWidth,
                                    height: submitted?.height ?? encodedHeight,
                                    codec: streamCodec,
                                    epoch: streamEpoch,
                                });
                                if (submitted) {
                                    const latency = performance.now() - submitted.at;
                                    encodeMs = encodeMs > 0 ? encodeMs * 0.8 + latency * 0.2 : latency;
                                    if (chunk.type !== "key") {
                                        encodeMsDelta =
                                            encodeMsDelta > 0 ? encodeMsDelta * 0.8 + latency * 0.2 : latency;
                                    }
                                }
                            },
                            error: (error) => {
                                console.warn("[window-share] encode failed", error?.name, error?.message, error);
                                if (!useHardware) return;
                                // 强制 VAAPI 后运行期失败：优先同 codec 软件，没有就换 fallbackCodec
                                if (encoder === next) encoder = undefined;
                                try {
                                    next.close();
                                } catch {}
                                fallBackToSoftware();
                            },
                        });
                        try {
                            next.configure({
                                ...encoderCodecExtras(codec, encoderBitstream),
                                codec,
                                width,
                                height,
                                bitrate: targetBitrate,
                                framerate: encodeFps,
                                ...(encoderLatencyMode === "realtime" ? { latencyMode: "realtime" as const } : {}),
                                hardwareAcceleration: useHardware ? "prefer-hardware" : "no-preference",
                            });
                        } catch (error) {
                            try {
                                next.close();
                            } catch {}
                            throw error;
                        }
                        return next;
                    };

                    try {
                        encoder = build(hardware);
                    } catch (error) {
                        if (!hardware) {
                            encoder = undefined;
                            throw error;
                        }
                        console.warn("[window-share] hardware encoder unavailable, falling back to software", error);
                        fallBackToSoftware();
                        throw error;
                    }
                    encodedWidth = width;
                    encodedHeight = height;
                    appliedBitrate = targetBitrate;
                    appliedEncodeFps = encodeFps;
                    forceKeyframe = true;
                };

                const loop = async () => {
                    while (!stopped) {
                        if (!this.op.server.windows.get(options.windowId)) {
                            // 源窗口已经没了：主动 end，接收方不必再等下一帧或等到窗口列表刷新
                            try {
                                await sink.end?.();
                            } catch {
                                // 对端可能已经断开
                            }
                            stopped = true;
                            encoder?.close();
                            encoder = undefined;
                            return;
                        }
                        const now = performance.now();
                        if (now - lastConnStatsAt > 2000) {
                            lastConnStatsAt = now;
                            void this.op.connect
                                .getTransportStats(from)
                                .then((stats) => {
                                    if (!stats) return;
                                    this.updateSourceStats(windowId, {
                                        perf: { rtt: stats.rtt, mode: stats.mode },
                                    });
                                })
                                .catch(() => {});
                        }
                        if (now - measuredAt >= 1000) {
                            const seconds = (now - measuredAt) / 1000;
                            const fps = sentFrames / seconds;
                            const measuredBitrate = (sentBytes * 8) / seconds;
                            measuredFps = fps;
                            sentFrames = 0;
                            sentBytes = 0;
                            measuredAt = now;
                            this.updateSourceStats(windowId, {
                                perf: { fps, bitrate: measuredBitrate },
                            });
                        }
                        // 即将出帧时先按这次的间隔校正编码器目标帧率，再决定是否重配；
                        // 这样静止后的第一帧就会按低帧率分到足够的每帧比特，不会沿用 60fps 的额度。
                        const pendingFrame = forceKeyframe || this.dirtyWindows.has(windowId);
                        if (codec !== "raw" && pendingFrame && lastCaptureAt > 0) {
                            updateEncodeFps(now - lastCaptureAt);
                        }
                        if (
                            codec !== "raw" &&
                            !forceKeyframe &&
                            !this.dirtyWindows.has(windowId) &&
                            now - lastMotionAt >= QUALITY_REFRESH_DELAY_MS &&
                            now - lastQualityRefreshAt >= QUALITY_REFRESH_MIN_MS &&
                            now - lastStressAt > 1500 &&
                            now - lastBackpressureAt > 2000 &&
                            now - lastReduceAt > 2000 &&
                            (resolutionScale < 1 || quality < 1 || targetFps < maxFps)
                        ) {
                            // 运动结束后补一帧全分辨率：静止期间没有别的流量，这次编码不占交互延迟。
                            // 同时把编码器目标帧率降到静止内容的实际节奏，避免补帧仍按 60fps 分码率。
                            const sizeChanged = resolutionScale !== 1;
                            resolutionScale = 1;
                            quality = 1;
                            targetFps = maxFps;
                            if (lastCaptureAt > 0) updateEncodeFps(now - lastCaptureAt);
                            recomputeBitrate();
                            lastQualityRefreshAt = now;
                            forceKeyframe = true;
                            forceReconfigure = !sizeChanged;
                        }
                        if (targetBitrate !== appliedBitrate || encodeFps !== appliedEncodeFps) {
                            // WebCodecs 在 configure() 后会自己产生一个关键帧；把小的码率/帧率调整攒起来，
                            // 至少 2 秒一次、变化达到 20%/2fps 才真正重配。内容帧率明显变化
                            // （静止后开始运动、运动后静止）时例外，尽早把每帧的码率预算校正过来。
                            const rateJump = encodeFps > appliedEncodeFps * 1.5 || appliedEncodeFps > encodeFps * 1.5;
                            const rateUp = encodeFps > appliedEncodeFps;
                            const meaningful =
                                forceReconfigure ||
                                !encoder ||
                                Math.abs(targetBitrate - appliedBitrate) >= Math.max(100_000, appliedBitrate * 0.2) ||
                                Math.abs(encodeFps - appliedEncodeFps) >= 2;
                            const due =
                                forceReconfigure ||
                                !encoder ||
                                now - lastReconfigureAt >= 2000 ||
                                (rateJump && now - lastReconfigureAt >= (rateUp ? 250 : 500));
                            let applied = false;
                            if (meaningful && due) {
                                if (encoder && encodedWidth > 1 && encodedHeight > 1) {
                                    try {
                                        encoder.configure({
                                            ...encoderCodecExtras(codec, encoderBitstream),
                                            codec,
                                            width: encodedWidth,
                                            height: encodedHeight,
                                            bitrate: targetBitrate,
                                            framerate: encodeFps,
                                            ...(encoderLatencyMode === "realtime"
                                                ? { latencyMode: "realtime" as const }
                                                : {}),
                                            hardwareAcceleration: hardware ? "prefer-hardware" : "no-preference",
                                        });
                                        lastReconfigureAt = now;
                                        forceKeyframe = true;
                                        applied = true;
                                    } catch (error) {
                                        console.warn("[window-share] reconfigure failed", error);
                                        targetBitrate = appliedBitrate;
                                        encodeFps = appliedEncodeFps;
                                    }
                                } else {
                                    applied = true;
                                }
                            }
                            if (applied) {
                                forceReconfigure = false;
                                appliedBitrate = targetBitrate;
                                appliedEncodeFps = encodeFps;
                                if (videoInfo) {
                                    videoInfo = {
                                        ...videoInfo,
                                        fps: codec === "raw" ? targetFps : appliedEncodeFps,
                                        bitrate: codec === "raw" ? 0 : appliedBitrate,
                                    };
                                    this.updateSourceStats(windowId, { video: videoInfo });
                                }
                            }
                        }
                        if (encodeMs > 0 && now - lastPerfAt > 500) {
                            lastPerfAt = now;
                            this.updateSourceStats(windowId, { perf: { encodeMs } });
                        }
                        if (paused) {
                            await sleep(50);
                            continue;
                        }
                        if (pendingWrites > 2) {
                            // 发送端积压：先让写链排空，避免编码器继续堆积
                            await sleep(16);
                            continue;
                        }
                        if (!forceKeyframe && !this.dirtyWindows.has(windowId)) {
                            // 窗口没有提交新帧时不编码，避免静态画面持续占 CPU/带宽
                            await sleep(16);
                            continue;
                        }
                        if (!sink.writable) {
                            const blockedAt = performance.now();
                            if (backpressureSince === 0) backpressureSince = blockedAt;
                            lastBackpressureAt = blockedAt;
                            await new Promise<void>((resolve) => {
                                const timer = setTimeout(() => {
                                    off();
                                    resolve();
                                }, 100);
                                const off = sink.onDrain(() => {
                                    clearTimeout(timer);
                                    off();
                                    resolve();
                                });
                            });
                            if (!sink.writable) {
                                const nowBlocked = performance.now();
                                // 刚开流时接收端还在建解码器，500KB 窗口短暂写满不代表链路不够；
                                // 留 3 秒启动期，并且至少持续 1 秒背压才降档。
                                if (
                                    nowBlocked - startedAt > 3000 &&
                                    nowBlocked - backpressureSince > 1000 &&
                                    nowBlocked - lastReduceAt > 1500
                                ) {
                                    lastReduceAt = nowBlocked;
                                    relievePressure();
                                }
                                continue;
                            }
                            backpressureSince = 0;
                        }
                        const started = performance.now();
                        const sinceLast = lastCaptureAt > 0 ? started - lastCaptureAt : Number.POSITIVE_INFINITY;
                        // 连续出帧才算运动；光标闪烁这类低频更新仍按静止处理，静止后补全分辨率
                        const motion = sinceLast < MOTION_FRAME_MS;
                        if (motion && !hardware && codec !== "raw" && resolutionScale > lastMotionScale + 0.02) {
                            // 静止补帧用了全分辨率；重新运动时先回到上次跟得上帧率的系数，避免先慢编一帧
                            resolutionScale = lastMotionScale;
                            forceKeyframe = true;
                        }
                        const captured = capture();
                        if (captured) {
                            lastCaptureAt = started;
                            if (motion) {
                                lastMotionAt = started;
                                // 用实际出帧间隔而不是目标帧率算编码预算：15fps 的视频不必按 60fps 降分辨率
                                frameIntervalMs =
                                    frameIntervalMs > 0 ? frameIntervalMs * 0.7 + sinceLast * 0.3 : sinceLast;
                            }
                            this.dirtyWindows.delete(windowId);
                            if (
                                videoInfo &&
                                (videoInfo.width !== captured.width || videoInfo.height !== captured.height)
                            ) {
                                videoInfo = { ...videoInfo, width: captured.width, height: captured.height };
                                recomputeBitrate(captured.width, captured.height);
                                videoInfo.bitrate = targetBitrate;
                                this.updateSourceStats(windowId, { video: videoInfo });
                            }
                            if (codec !== "raw") {
                                if (!encoder || captured.width !== encodedWidth || captured.height !== encodedHeight) {
                                    try {
                                        configureEncoder(captured.width, captured.height);
                                    } catch (error) {
                                        console.warn("[window-share] encoder setup failed", error);
                                        await sleep(200);
                                        continue;
                                    }
                                }
                                const timestamp = Math.round(started * 1000);
                                const videoFrame = new VideoFrame(captured.source, { timestamp });
                                const keyFrame = forceKeyframe || framesSinceKeyframe >= keyframeEveryFrames;
                                forceKeyframe = false;
                                if (keyFrame) framesSinceKeyframe = 0;
                                else framesSinceKeyframe++;
                                submittedAt.set(timestamp, {
                                    at: performance.now(),
                                    width: captured.width,
                                    height: captured.height,
                                });
                                try {
                                    encoder?.encode(videoFrame, { keyFrame });
                                    // 软件编码器按帧 flush：强制它立刻吐出当前帧，避免 lookahead 把画面延迟到下一帧。
                                    // 硬件编码不 flush，等 GPU 完成回调即可。
                                    if (!hardware) await encoder?.flush();
                                } catch (error) {
                                    submittedAt.delete(timestamp);
                                    console.warn("[window-share] encode enqueue failed", error);
                                } finally {
                                    videoFrame.close();
                                }
                                // 清晰度优先：软件编码跟不上时最多把分辨率降到 MIN_STREAM_SCALE，
                                // 之后保持这个分辨率，让帧率自然下降，而不是继续砍分辨率。
                                // 静止帧不降档，避免把运动结束后补的全分辨率画面又压回去。
                                const maxInterval = 1000 / Math.max(1, targetFps);
                                const contentInterval = frameIntervalMs > 0 ? frameIntervalMs : maxInterval;
                                const intervalBudget = contentInterval * ENCODE_BUDGET_RATIO;
                                const adjustAt = performance.now();
                                const scaleMs = encodeMsDelta > 0 ? encodeMsDelta : encodeMs;
                                const comfort = comfortBitrate(captured.width, captured.height);
                                if (!hardware && scaleMs > 0) {
                                    if (motion && comfort > bitrate * 1.02 && resolutionScale > MIN_STREAM_SCALE) {
                                        // 当前分辨率在码率上限下已经低于舒适线：降分辨率，不要继续糊
                                        const next = clamp(
                                            resolutionScale * Math.sqrt((bitrate * 0.95) / comfort),
                                            MIN_STREAM_SCALE,
                                            1,
                                        );
                                        if (next < resolutionScale - 0.02) {
                                            resolutionScale = next;
                                            lastMotionScale = next;
                                            lastScaleAt = adjustAt;
                                            forceKeyframe = true;
                                        }
                                    } else if (
                                        motion &&
                                        scaleMs > intervalBudget &&
                                        adjustAt - lastScaleAt > SCALE_ADJUST_MS
                                    ) {
                                        const next = clamp(
                                            resolutionScale * Math.sqrt(intervalBudget / scaleMs),
                                            MIN_STREAM_SCALE,
                                            1,
                                        );
                                        if (Math.abs(next - resolutionScale) > 0.02) {
                                            resolutionScale = next;
                                            lastMotionScale = next;
                                            lastScaleAt = adjustAt;
                                            forceKeyframe = true;
                                        }
                                    } else if (
                                        resolutionScale < 1 &&
                                        measuredFps >= (1000 / contentInterval) * 0.85 &&
                                        adjustAt - lastScaleAt > 3000 &&
                                        adjustAt - lastStressAt > 3000 &&
                                        adjustAt - lastBackpressureAt > 3000
                                    ) {
                                        // 按像素平方估算升一档后的编码耗时；留 10% 余量给采集和呈现
                                        const nextScale = Math.min(1, resolutionScale * 1.12);
                                        const predicted =
                                            (scaleMs / (resolutionScale * resolutionScale)) * nextScale * nextScale;
                                        if (
                                            nextScale > resolutionScale + 0.01 &&
                                            predicted < contentInterval * UPSCALE_MARGIN
                                        ) {
                                            resolutionScale = nextScale;
                                            lastMotionScale = nextScale;
                                            lastScaleAt = adjustAt;
                                            forceKeyframe = true;
                                        }
                                    }
                                }
                            } else {
                                const ctx = captured.source.getContext("2d");
                                const image = ctx?.getImageData(0, 0, captured.width, captured.height);
                                if (image) {
                                    await sink.write({
                                        data: new Uint8Array(image.data.buffer),
                                        pts: started,
                                        keyframe: true,
                                        codec: "raw",
                                        epoch,
                                        width: captured.width,
                                        height: captured.height,
                                    });
                                    sentFrames++;
                                    sentBytes += image.data.byteLength;
                                }
                            }
                        }
                        const elapsed = performance.now() - started;
                        await sleep(Math.max(0, 1000 / Math.max(1, targetFps) - elapsed));
                    }
                };
                void loop().catch((error: unknown) => {
                    if (!stopped) console.warn("[window-share] video loop failed", error);
                });
                return () => {
                    stopped = true;
                    encoder?.close();
                    encoder = undefined;
                    this.releaseWindowFrameRate(options.windowId);
                };
            },
            setQuality(op: VideoQuality) {
                if (op.maxFps !== undefined) {
                    maxFps = clamp(op.maxFps, 1, 60);
                    targetFps = Math.min(targetFps, maxFps);
                    encodeFps = Math.min(encodeFps, maxFps);
                    recomputeBitrate();
                }
                if (op.maxBitrate !== undefined) {
                    bitrate = Math.max(200_000, op.maxBitrate);
                    recomputeBitrate();
                }
                if (op.scale !== undefined) {
                    const scale = clamp(op.scale, 0.1, 1);
                    maxWidth = Math.max(1, Math.round((info.rect.w || 1) * scale));
                    maxHeight = Math.max(1, Math.round((info.rect.h || 1) * scale));
                }
                paused = op.paused === true;
                if (op.paused === false) {
                    forceKeyframe = true;
                    epoch++;
                }
            },
            pause() {
                paused = true;
            },
            resume() {
                paused = false;
                // 暂停期间编码器没有输出，恢复后从关键帧重新开始，避免接收方等 delta 帧
                forceKeyframe = true;
                epoch++;
            },
            requestKeyframe() {
                forceKeyframe = true;
            },
            feedback: (data) => {
                if (data?.needsKeyframe) forceKeyframe = true;
                const queue = data?.decodeQueue ?? 0;
                const decodeMs = data?.decodeMs ?? 0;
                const now = performance.now();
                const interval = 1000 / Math.max(1, targetFps);
                // 关键帧请求只补帧，不算压力；只有解码队列/耗时持续偏高才降档
                const stress = queue > 1 || decodeMs > Math.max(10, interval * 0.55);
                if (stress) {
                    stressCount++;
                    lastStressAt = now;
                    stableFeedback = 0;
                    // 单次反馈不降档；连续两次（约 1 秒）才动
                    if (stressCount >= 2 && now - lastReduceAt > 1000) {
                        lastReduceAt = now;
                        relievePressure();
                    }
                } else {
                    stressCount = 0;
                    stableFeedback++;
                    if (stableFeedback >= STABLE_FEEDBACK_STEPS) {
                        stableFeedback = 0;
                        // 稳定后快速加质量/帧率；刚降过档的 1.5 秒内不恢复，避免来回抖动
                        if (now - lastStressAt > 1500 && now - lastReduceAt > 1500) {
                            scaleQuality(PRESSURE_QUALITY_UP);
                            const fpsStep = Math.max(2, Math.round(maxFps / 15));
                            targetFps = Math.min(maxFps, targetFps + fpsStep);
                        }
                    }
                }
                this.updateSourceStats(options.windowId, {
                    perf: {
                        decodeQueue: data?.decodeQueue,
                        decodeMs: data?.decodeMs,
                        decoded: data?.decodedSeq,
                    },
                });
            },
        } satisfies VideoSource;
    }

    // ── 源端：输入 ─────────────────────────────────────────────────────────────

    private applyInput(from: string, message: WindowInputMessage): void {
        const info = this.op.server.windows.get(message.window);
        if (!info || info.parent !== null) return;
        // 窗口已经被别的设备接管：旧设备迟到的输入/关闭不能作用到源窗口
        const owner = this.remoteDisplays.get(info.handle);
        if (owner && owner.deviceId !== from) return;
        const event = message.event;
        if (!event) return;

        if (event.type === "blur") {
            this.op.releaseWindow(info.handle);
            return;
        }
        if (event.type === "close") {
            this.op.server.notify("window.close", info.handle);
            return;
        }
        // 点击/按键/上屏/镜像聚焦都会抢驱动权（键盘焦点跟着正在用它的人走）；被拒绝就丢弃这次输入
        const drives =
            event.type === "key" ||
            event.type === "text" ||
            event.type === "focus" ||
            (event.type === "pointer" && event.phase === "down");
        if (drives && !this.op.driveWindow(info.handle)) return;

        if (event.type === "pointer") {
            this.op.server.notify("input.pointer", info.handle, {
                type: event.phase,
                x: clamp(event.x, 0, info.rect.w),
                y: clamp(event.y, 0, info.rect.h),
                button: event.button,
            });
            return;
        }
        if (event.type === "scroll") {
            this.op.server.notify("input.scroll", info.handle, {
                deltaX: event.deltaX,
                deltaY: event.deltaY,
                deltaZ: 0,
                source: event.source ?? "wheel",
                value120X: event.value120X,
                value120Y: event.value120Y,
                stop: event.stop,
            });
            return;
        }
        if (event.type === "key") {
            this.op.server.notify("input.key", info.handle, event.code, event.state);
            return;
        }
        if (event.type === "text") {
            // 接收端的输入法把上屏/预编辑送过来；源客户端要处于焦点才能接收 text-input
            this.op.server.notify("input.text", info.handle, String(event.text ?? ""), event.preedit === true);
            return;
        }
    }

    // ── 接收端：远端窗口和帧 ───────────────────────────────────────────────────

    private applyRemoteList(deviceId: string, windows: SharedWindowInfo[]): void {
        if (this.disposed) return;
        const deviceName = this.deviceName(deviceId);
        const next = new Map<string, SharedWindowInfo>();
        for (const window of windows) {
            if (typeof window.id !== "string" || !window.id) continue;
            next.set(window.id, normalizeSharedWindowInfo(window));
        }

        const previous = this.byDevice.get(deviceId) ?? new Set<string>();
        const current = new Set<string>();
        const fresh: RemoteWindow[] = [];
        for (const [windowId, window] of next) {
            const key = `${deviceId}/${windowId}`;
            current.add(key);
            const existing = this.windows.get(key);
            if (existing) {
                existing.deviceName = deviceName;
                // 保持对象引用：桌面拉取窗口时闭包里拿到的 remote.window 要跟着尺寸变化
                Object.assign(existing.window, window);
            } else {
                const entry = { key, deviceId, deviceName, window };
                this.windows.set(key, entry);
                fresh.push(entry);
            }
            if (this.pulled.has(key)) this.ensureStream(key);
        }

        let removed = false;
        for (const key of previous) {
            if (current.has(key)) continue;
            removed = true;
            this.windows.delete(key);
            this.textInputCache.delete(key);
            this.textInputRequests.delete(key);
            this.pulled.delete(key);
            this.closeStream(key);
        }
        this.byDevice.set(deviceId, current);
        // 先让新窗口按标记自动拉取（此时待拉取 mask 还没建，镜像直接开出来），
        // 再发列表变化；同一批里"旧窗口关闭 + 同范围新窗口出现"时标记跟着新拉取继续存活
        this.emitAutoPull(fresh);
        this.emitChange();
        // 窗口消失不立刻 prune：应用自己换窗口（splash → 主窗、关闭后重开）在宽限期内
        // 仍按同一应用自动拉取；期间有新窗口接手标记时，到期检查会看到它仍然存活
        if (removed && this.autoPullMarks.size > 0) this.schedulePullMarkPrune();
    }

    private dropDevice(deviceId: string): void {
        // 远端设备断开：本机窗口如果还在对方显示器上，先恢复本地状态
        for (const [windowId, entry] of [...this.remoteDisplays]) {
            if (entry.deviceId === deviceId) this.restoreRemoteDisplay(windowId);
        }
        // 该设备的自动拉取标记一起失效
        for (const [key, mark] of [...this.autoPullMarks]) {
            if (mark.deviceId === deviceId) this.autoPullMarks.delete(key);
        }
        const keys = this.byDevice.get(deviceId);
        if (!keys) return;
        this.byDevice.delete(deviceId);
        for (const key of keys) {
            this.windows.delete(key);
            this.textInputCache.delete(key);
            this.textInputRequests.delete(key);
            this.pulled.delete(key);
            this.closeStream(key);
        }
        this.emitChange();
    }

    private ensureStream(key: string): void {
        const window = this.windows.get(key);
        if (!window || this.disposed) return;
        let entry = this.streams.get(key);
        if (entry?.subscription) return;
        if (!entry) {
            entry = {
                key,
                deviceId: window.deviceId,
                windowId: window.window.id,
                generation: 0,
            };
            this.streams.set(key, entry);
        }
        entry.generation++;
        const generation = entry.generation;
        const target = entry;
        void (async () => {
            // 解码能力探测是异步的；先探测再订阅，把接收方的优先级列表带给源端。
            const codecs = await decoderCodecsFor({
                width: window.window.width,
                height: window.window.height,
            });
            if (this.streams.get(key) !== target || target.generation !== generation) return;
            const options: VideoOptions = { ...HIGH_QUALITY, windowId: window.window.id, codecs };
            try {
                const subscription = await this.op.app.video.subscribe(
                    window.deviceId,
                    options,
                    this.createSink(target, generation, codecs),
                );
                if (this.streams.get(key) !== target || target.generation !== generation) {
                    subscription.close();
                    return;
                }
                target.subscription = subscription;
            } catch (error) {
                console.warn("[window-share] preview subscribe failed", key, error);
            }
        })();
    }

    private closeStream(key: string): void {
        const entry = this.streams.get(key);
        if (!entry) return;
        entry.generation++;
        entry.subscription?.close();
        this.streams.delete(key);
    }

    private retainWindowFrameRate(handle: string, fps: number): void {
        const count = (this.streamFrameCounts.get(handle) ?? 0) + 1;
        this.streamFrameCounts.set(handle, count);
        if (count === 1) this.op.setWindowFrameRate?.(handle, fps);
    }

    private releaseWindowFrameRate(handle: string): void {
        const count = (this.streamFrameCounts.get(handle) ?? 1) - 1;
        if (count > 0) {
            this.streamFrameCounts.set(handle, count);
            return;
        }
        this.streamFrameCounts.delete(handle);
        this.op.setWindowFrameRate?.(handle, null);
    }

    private createSink(entry: StreamEntry, generation: number, decoderCodecs: VideoCodecCapability[]): VideoSink {
        let width = 1;
        let height = 1;
        let codec = "raw";
        let preferHardware = false;
        let decoderDescription: string | undefined;
        let decoder: VideoDecoder | undefined;
        const decoderHardware = new Map(decoderCodecs.map((item) => [item.codec, item.hardware === true]));
        let decodeCanvas: OffscreenCanvas | undefined;
        let decodeCtx: OffscreenCanvasRenderingContext2D | undefined;
        /**
         * 已送进解码器但还没输出的帧数。流层要等 `write` 完成才 ack，
         * 所以这里必须等解码真正消化，不能把“进解码队列”当成已接收。
         */
        let pending = 0;
        const waiters = new Set<() => void>();
        const decodeStarts: number[] = [];
        let decodeMs = 0;
        let lastFeedbackAt = 0;
        let lastOutputAt = performance.now();
        let decodedFrames = 0;
        let needsKeyframe = false;

        const wakeWaiters = () => {
            const list = [...waiters];
            waiters.clear();
            for (const fn of list) fn();
        };
        const releasePending = () => {
            if (pending > 0) pending--;
            wakeWaiters();
        };
        const waitDecodeRoom = async () => {
            while (pending >= MAX_DECODE_QUEUE) {
                await new Promise<void>((resolve) => {
                    let done = false;
                    const finish = () => {
                        if (done) return;
                        done = true;
                        clearTimeout(timer);
                        waiters.delete(finish);
                        resolve();
                    };
                    // 解码器异常/关闭时也要能解除等待，避免流永远不 ack
                    const timer = setTimeout(finish, 1000);
                    waiters.add(finish);
                });
                if (pending >= MAX_DECODE_QUEUE && performance.now() - lastOutputAt > 1500) {
                    // 解码器长时间没有输出，通常说明丢了关键帧或解码卡住；要求源端重发关键帧
                    needsKeyframe = true;
                    sendFeedback(true);
                    entry.subscription?.requestKeyframe();
                }
            }
        };
        const sendFeedback = (force = false) => {
            const subscription = entry.subscription;
            if (!subscription) return;
            const now = performance.now();
            if (!force && now - lastFeedbackAt < 500) return;
            lastFeedbackAt = now;
            subscription.feedback({
                decodeQueue: decoder?.decodeQueueSize ?? 0,
                decodedSeq: decodedFrames,
                decodeMs: decodeMs > 0 ? decodeMs : undefined,
                needsKeyframe: needsKeyframe || undefined,
            });
            needsKeyframe = false;
        };

        const emitFrame = (image: ImageData | OffscreenCanvas, frameWidth: number, frameHeight: number) => {
            if (this.streams.get(entry.key) !== entry || entry.generation !== generation) return;
            entry.latest = { image, width: frameWidth, height: frameHeight };
            const remote = this.windows.get(entry.key);
            if (!remote) return;
            const payload: RemoteWindowFrame = {
                key: entry.key,
                deviceId: entry.deviceId,
                windowId: remote.window.id,
                width: frameWidth,
                height: frameHeight,
                image,
            };
            for (const listener of this.frameListeners) listener(payload);
        };

        const ensureDecodeCanvas = (nextWidth: number, nextHeight: number) => {
            if (decodeCanvas && decodeCanvas.width === nextWidth && decodeCanvas.height === nextHeight) return;
            decodeCanvas = new OffscreenCanvas(nextWidth, nextHeight);
            decodeCtx = decodeCanvas.getContext("2d") ?? undefined;
        };

        const openDecoder = (allowHardwareFallback = true) => {
            if (typeof VideoDecoder === "undefined") {
                console.warn("[window-share] VideoDecoder unavailable", codec);
                return;
            }
            decoder?.close();
            pending = 0;
            decodeStarts.length = 0;
            lastOutputAt = performance.now();
            wakeWaiters();

            const build = (useHardware: boolean): VideoDecoder => {
                const next = new VideoDecoder({
                    output: (frame) => {
                        try {
                            if (this.streams.get(entry.key) !== entry || entry.generation !== generation) return;
                            const frameWidth = Math.max(1, frame.displayWidth);
                            const frameHeight = Math.max(1, frame.displayHeight);
                            const started = decodeStarts.shift();
                            if (started !== undefined) {
                                const sample = performance.now() - started;
                                decodeMs = decodeMs > 0 ? decodeMs * 0.8 + sample * 0.2 : sample;
                            }
                            ensureDecodeCanvas(frameWidth, frameHeight);
                            if (!decodeCtx || !decodeCanvas) return;
                            decodeCtx.drawImage(frame, 0, 0, frameWidth, frameHeight);
                            decodedFrames++;
                            lastOutputAt = performance.now();
                            // 直接共享 OffscreenCanvas，由界面 drawImage；不做 getImageData 全帧回读，
                            // 否则每帧几次 MB 的主线程拷贝会阻塞光标和输入。
                            emitFrame(decodeCanvas, frameWidth, frameHeight);
                        } finally {
                            frame.close();
                            releasePending();
                        }
                    },
                    error: (error) => {
                        console.warn("[window-share] decode failed", error);
                        if (useHardware && decoder === next) {
                            // 强制 VAAPI 解码失败：同一个 codec 退回软件解码
                            preferHardware = false;
                            decoder = undefined;
                            try {
                                next.close();
                            } catch {}
                            pending = 0;
                            decodeStarts.length = 0;
                            wakeWaiters();
                            openDecoder(false);
                            entry.subscription?.requestKeyframe();
                            return;
                        }
                        needsKeyframe = true;
                        pending = 0;
                        decodeStarts.length = 0;
                        wakeWaiters();
                        if (decoder === next) decoder = undefined;
                        sendFeedback(true);
                        entry.subscription?.requestKeyframe();
                    },
                });
                try {
                    next.configure({
                        codec,
                        codedWidth: width,
                        codedHeight: height,
                        optimizeForLatency: true,
                        hardwareAcceleration: useHardware ? "prefer-hardware" : "no-preference",
                        ...(decoderDescription ? { description: base64ToBytes(decoderDescription) } : {}),
                    });
                } catch (error) {
                    try {
                        next.close();
                    } catch {}
                    throw error;
                }
                return next;
            };

            try {
                decoder = build(preferHardware);
            } catch (error) {
                if (preferHardware && allowHardwareFallback) {
                    console.warn("[window-share] hardware decoder unavailable, falling back to software", error);
                    preferHardware = false;
                    try {
                        decoder = build(false);
                    } catch (softwareError) {
                        console.warn("[window-share] decoder setup failed", softwareError);
                        decoder = undefined;
                    }
                } else {
                    console.warn("[window-share] decoder setup failed", error);
                    decoder = undefined;
                }
            }
        };

        return {
            configure: (meta) => {
                width = meta.width;
                height = meta.height;
                codec = meta.codec;
                preferHardware = decoderHardware.get(codec) === true;
                decoderDescription = undefined;
                decoder?.close();
                decoder = undefined;
                pending = 0;
                wakeWaiters();
                if (codec === "raw") return;
                // H.264/HEVC 可能用 AVC/HEVC 格式，description 随首帧到达；先不初始化，等 write
                if (isDescriptionCodec(codec)) return;
                openDecoder();
            },
            write: async (frame) => {
                if (this.streams.get(entry.key) !== entry || entry.generation !== generation) return;
                if (codec === "raw") {
                    const image = toImageData(frame, width, height);
                    if (!image) return;
                    width = image.width;
                    height = image.height;
                    emitFrame(image, image.width, image.height);
                    return;
                }
                if (frame.codec && frame.codec !== codec) {
                    // 源端硬件编码失败后可能换到软件 codec；按帧里的 codec 重建解码器
                    codec = frame.codec;
                    preferHardware = decoderHardware.get(codec) === true;
                    decoderDescription = undefined;
                    width = Math.max(1, frame.width ?? width);
                    height = Math.max(1, frame.height ?? height);
                    decoder?.close();
                    decoder = undefined;
                    pending = 0;
                    decodeStarts.length = 0;
                    wakeWaiters();
                    openDecoder();
                }
                if (frame.width && frame.height && (frame.width !== width || frame.height !== height)) {
                    width = frame.width;
                    height = frame.height;
                    openDecoder();
                }
                let descriptionChanged = false;
                if (frame.description && frame.description !== decoderDescription) {
                    decoderDescription = frame.description;
                    descriptionChanged = true;
                }
                if (descriptionChanged) openDecoder();
                if (!decoder) openDecoder();
                if (!decoder) return;
                pending++;
                decodeStarts.push(performance.now());
                try {
                    decoder.decode(
                        new EncodedVideoChunk({
                            type: frame.keyframe ? "key" : "delta",
                            timestamp: Math.round(frame.pts),
                            data: frame.data,
                        }),
                    );
                } catch (error) {
                    console.warn("[window-share] decode enqueue failed", error);
                    decodeStarts.pop();
                    releasePending();
                    return;
                }
                sendFeedback();
                await waitDecodeRoom();
            },
            close: () => {
                pending = 0;
                wakeWaiters();
                decoder?.close();
                decoder = undefined;
                if (this.streams.get(entry.key) === entry && entry.generation === generation) {
                    this.streams.delete(entry.key);
                }
            },
        };
    }

    private emitChange(): void {
        for (const handler of this.changes) handler();
    }
}

export function createWindowShareHub(op: {
    app: AppClient;
    connect: Connect;
    server: WaylandServer;
    deviceName?: (deviceId: string) => string;
    setWindowFrameRate?: (handle: string, fps: number | null) => void;
    /**
     * 远端开始驱动目标窗口（点击/按键/上屏/镜像聚焦）：互联全局抢占——源端整桌让出本地焦点，
     * wayland 键盘焦点给被驱动窗口。返回 false 表示不接受（例如源端锁屏），这次输入丢弃。
     */
    driveWindow: (handle: string) => boolean;
    /** 远端释放目标窗口（镜像失焦）：源端窗口失焦，本地保持空焦点 */
    releaseWindow: (handle: string) => void;
    /** 镜像窗口消失后自动拉取标记的宽限期，默认为 AUTO_PULL_GRACE_MS；测试用 */
    autoPullGraceMs?: number;
}): WindowShareHub {
    return new WindowShareHub(op);
}
