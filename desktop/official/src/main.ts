import { addClass, addStyle, button, type ElType, ele, image, pack, txt, view } from "dkh-ui";
import { type AnimationGear, timingFunction } from "myde-ui";
import type { IconSource } from "../../../src/connect/app";
import type {
    ColorDisplay,
    ConnectConnection,
    DesktopIconConfig,
    DeviceInfo,
    FileChooserRequest,
    InputManager,
    RemoteInputEvent,
    RemoteInputRouter,
    RemoteInputTarget,
    SemanticWheelEvent,
    UniInputEvent,
    UniPointerEvent,
    WheelEventSemantics,
    WinHandle,
} from "../../../src/desktop-api";
import { InputEventCodes } from "../../../src/input_codes/types";
import type { blueDevice } from "../../../src/sys_api/blue";
import { expandDesktopExec } from "../../../src/sys_api/desktop_exec";
import type { MenuItem } from "../../../src/sys_api/menu";
import type { wifiDevice } from "../../../src/sys_api/network";
import type { NotificationData, NotificationInput } from "../../../src/sys_api/notification";
import type { powerDevice } from "../../../src/sys_api/power";
import { createRemoteInputRouter } from "../../../src/sys_api/remote";
import { MouseAccelerator, normalizePointerSpeed } from "../../../src/utils/pointer_accel";
import { TouchpadInput } from "../../../src/utils/touchpad";
import type { CursorState, DragStartInfo, GestureCommand, TextInputState, WindowInfo } from "../../../src/wayland";
import type { AgentMessageNotification, AgentStatusState } from "./agent_protocol";
import { createAgentServer } from "./agent_server";
import { type ClipboardItem, type ClipboardStation, initClipboard } from "./clipboard";
import { clipboardPreview, clipboardTime, createClipboardStationTool } from "./clipboard_tool";
import { type Cancel, now as clockNow, createAnimationGear, delay, nextFrame, setAnimationSpeed } from "./clock";
import { DEFAULT_COLOR_TEMPERATURE, parseCubeLut } from "./color";
import { Cursor } from "./cursor";
import {
    createDesktopViewPublisher,
    type DesktopViewPublisher,
    type DesktopWindowKind,
    type LocalDesktopView,
    parseDesktopState,
} from "./desktop_view";
import { DragIcon } from "./drag_icon";
import {
    createFileChooserContent,
    deviceFilePlaces,
    type FileChooserPlace,
    fileChooserHeaderIcon,
    fileChooserTitle,
} from "./file_chooser";
import { FileShareManager } from "./file_share";
import { installFingerprintRegistry } from "./fingerprint_registry";
import {
    applyClientFrameChrome,
    CLIENT_FRAME_TITLE_STYLE,
    CLIENT_FRAME_TITLEBAR_STYLE,
    CLIENT_TITLEBAR_HEIGHT,
    createFrameGeometry,
    currentFrameBox,
    currentWindowBox,
    frameContentDisplaySize,
    initFrame,
    setFrameContent,
    settleFrameContentStretch,
    syncClientFrameMaximized,
    updateClientFrameControls,
    writeFrameBox,
    writeFrameBoxPosition,
    writeFrameBoxSize,
} from "./frame";
import {
    type BoxHost,
    cancelWindowBoxTransition,
    type FrameBoxPhase,
    FrameBoxSource,
    retargetWindowBoxTransition,
    startWindowBoxTransition,
} from "./frame_box";
import {
    createClientFrameContent,
    createClientTitlebar,
    createLocalFrameContent,
    type LocalFrameContentDeps,
} from "./frame_content";
import { createHub } from "./hub";
import { getIconX, getIconXEl } from "./icon";
import {
    createIdleTracker,
    createIdleTriggerStore,
    DEFAULT_IDLE_LOCK_MS,
    type IdleTracker,
    normalizeIdleLockMs,
} from "./idle";
import { ImeController, type ImeWindowFrame } from "./ime/ime";
import { DEFAULT_IME_BINDINGS, type KeyBinding, matchBindings } from "./ime/shortcut";
import { createImeTool } from "./ime/tool";
import { setInputImeBridge } from "./input";
import {
    BTN_TO_BUTTON,
    canKey,
    canPoint,
    HI_RES_SCALE,
    hasRelativeXY,
    type InputDeviceKind,
    type InputPointerPos,
    inputDeviceKey,
    inputDeviceKind,
    isTouchpad,
    isTouchscreen,
    pointerKindOf,
    ratioToView,
    WHEEL_SEQUENCE_DELAY,
    WHEEL_STEP,
} from "./input_evdev";
import { createInterconnectBridge, parseAppIconId, parseIconRefId } from "./interconnect";
import { latinVariants } from "./latin";
import { type LaunchPositioning, type LaunchRect, resolveLaunchStart, screenRectOf } from "./launch_animation";
import {
    CLOSE_FADE,
    LAUNCH_FLIGHT_SLOT_Z,
    LaunchController,
    type LaunchHost,
    type LaunchSlotView,
    type PendingLaunch,
} from "./launch_controller";
import {
    desktopEntryHintId,
    matchDesktopEntry,
    type NotificationArt,
    normalizeNotificationHints,
    notificationPixelsToRgba,
    takeNotificationArt,
} from "./notification_image";
import { createPerfLog, type PerfLog } from "./perf_log";
import { createLidPowerPolicy } from "./policies";
import { createPolkitDialog } from "./polkit_dialog";
import { fetchAsDataUrl, isPortableImageSource, MAX_IMAGE_BYTES, portableImage } from "./portable_image";
import { type BindingSource, buildLocalKey, Registry } from "./registry";
import type { id, RegistrySchema, TrayMenuEntry, UserRegistrySchema } from "./registry_schema";
import {
    createPendingMaskPanel,
    createPullWaitingPanel,
    createRemoteMaskPanel,
    formatMaskPerf,
    formatMaskVideo,
} from "./remote_mask";
import { ScreenManager } from "./screen";
import type { ScreenId, ScreenPort, ScreenTransform } from "./screen_port";
import { automaticScreenCastSources, chooseShareSources, type SharePickerHost } from "./screencast_picker";
import { type SearchAiHandler, SearchEngine, type SearchProvider, type SearchResult, scoreLatin } from "./search";
import { type SearchAlias, SearchAliasStore } from "./search_alias";
import { type SearchPriorityRule, SearchPriorityStore } from "./search_priority";
import { type SearchProviderDefinition, SearchProviderManager } from "./search_provider";
import {
    buildSearchSelection,
    type SearchApiRequest,
    type SearchSelectionEvent,
    type SearchSelectRequest,
    summarizeSearchResult,
} from "./search_selection";
import {
    type ConnectLogEntry,
    createSettingsContent,
    type ImePanelPreeditMode,
    type InputDeviceConfig,
    type InputDeviceSettingsInfo,
} from "./settings";
import type { ShareExport } from "./share_fs";
import {
    mapIncomingClipboardMime,
    mapLocalToVirtual,
    mapOutgoingClipboardMime,
    mapOutgoingClipboardText,
} from "./share_paths";
import { installSystemRegistry } from "./system_registry";
import { createBluePanel, createClockPanel, createConnectPanel, createPowerPanel, createWifiPanel } from "./tool_panel";
import {
    aLineText,
    gGlassStyle,
    gRadius,
    gShadowStyle,
    gTextStyle,
    LAUNCHER_SHELL_HEIGHT,
    mMedia,
    nNotiList,
    nNotiToast,
    nNumber,
    OSD_HEIGHT,
    OSD_WIDTH,
    px,
    type SearchBarItem,
    sSize,
    sSize2,
    tTrayMenu,
    uBrightnessList,
    uBrightnessSlider,
    uChoiceRow,
    uIconTile,
    ui,
    uLevelRow,
    uScrollList,
    uSearchBar,
    uStatusToast,
    uSystemMenu,
    vVolume,
} from "./ui";
import { makeUserId, parseUserId, sharedItemKey, userIdOwner } from "./user_registry_keys";
import {
    createAsciiKeyboard,
    createFullKeyboard,
    type FullKeyboardHandle,
    type VkbDispatcher,
    type VkbImeAccess,
    type VkbKeyPress,
    type VkbSettings,
    type VkbSettingsAccess,
} from "./virtual_keyboard/keyboard";
import { TouchpadMode } from "./virtual_keyboard/touchpad_mode";
import { createWallpaperStore, type WallpaperSlot } from "./wallpaper";
import type {
    ClientFrameContent,
    ClientWindowFrame,
    InternalWindowFrame,
    WindowBox,
    WindowBoxState,
    WindowFrame,
} from "./window_frame";
import {
    createWindowLayoutSpec,
    WindowLayoutManager,
    type WindowLayoutSpec,
    WindowSemantic,
    type WindowSize,
    type WindowState,
} from "./window_management";
import {
    createWindowShareHub,
    fitSize,
    normAppId,
    type RemoteDisplay,
    type RemoteWindow,
    type RemoteWindowFrame,
    type SharedWindowCursor,
    type SourceWindowMask,
} from "./window_share";

/** Chromium / Electron 的 Scheduler API；当前 TS lib 没有声明 */
declare const scheduler: { yield(): Promise<void> };

const debugGesture =
    (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.MYDE_DEBUG_GESTURE === "1";
/** 测试实例默认不写真实用户的 72h 日志；需要验证日志时用 MYDE_PERF_LOG=1 显式打开 */
const perfLogEnv = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/**
 * 测试实例：Electron 测试进程用 `process.env.testMode`；浏览器 mock 页面用运行时开关，
 * 因为构建时 Vite 会把 `process.env` 定死成空对象。
 */
const testMode = perfLogEnv?.testMode === "on" || (globalThis as { __mydeTestMode?: boolean }).__mydeTestMode === true;
const perfLogEnabled = !testMode || perfLogEnv?.MYDE_PERF_LOG === "1";

// ========== Registry ==========

/** 剪贴板数据层（server 创建后 init，见 `initClipboard`）；焦点路径可能早于初始化，所以可空 */
let clipboard: ClipboardStation | undefined;

type ToolShowTip = (s?: { state?: "show" | "hide" | "toggle"; anchorEl?: HTMLElement }) => void;
/** 剪贴板/中转站顶栏工具；拖拽事件会直接打开它 */
let clipboardStationTool: ReturnType<typeof createClipboardStationTool> | undefined;
let clipboardToolEl: HTMLElement | undefined;
let showClipboardTip: ToolShowTip | undefined;
/** 当前进行中的客户端拖拽；指针落在中转站弹窗上时把数据收进来 */
let activeDrag: DragStartInfo | undefined;
/** 中转站自动弹出可能正好盖住指针，要求指针在弹窗上停留一小段时间才算“要放这里” */
let stationHoverAt = 0;
let stationWasHover = false;
/** 72h 性能/电池日志；Registry 建立后初始化 */
let perfLog: PerfLog | undefined;
/** 搜索优先级规则；Registry 建立后初始化 */
let searchPriorityStore: SearchPriorityStore | undefined;
/** 搜索别名；Registry 建立后初始化 */
let searchAliasStore: SearchAliasStore | undefined;
/** 搜索 provider 注册表与远端聚合 */
let searchProviderManager: SearchProviderManager | undefined;
/** 最近一次搜索 API 查询，供 AI 触发结果 */
let lastSearchApi:
    | {
          query: string;
          resolvedQuery?: string;
          actor: string;
          results: SearchResult[];
      }
    | undefined;
let searchApiEngine: SearchEngine | undefined;
let searchSelectionSeq = 0;

const { MSysApi, MInputMap, MUtils, MSetting } = myde;
const fs = MSysApi.fs;

/** 测试注入的应用列表；设置后替代真实 .desktop 扫描（`__mydeTest.setApps`） */
let testApps: DesktopApp[] | undefined;

/** `lans` 省略时由系统 api 按会话语言自动匹配本地化字段 */
function desktopApps(lans?: string[]): Promise<DesktopApp[]> {
    return testApps ? Promise.resolve(testApps) : MSysApi.getDesktopEntries(lans);
}

/** `lans` 省略时由系统 api 按会话语言自动匹配本地化字段 */
function desktopApp(appid: string, lans?: string[]): Promise<DesktopApp | undefined> {
    return testApps
        ? Promise.resolve(testApps.find((app) => app.desktopFile === appid))
        : MSysApi.getDesktopEntry(appid, lans);
}

type DesktopCommandContext = {
    name: string;
    nameLocal?: string;
    icon: string;
    desktopFile: string;
    desktopPath?: string;
};
type DesktopCommandTemplate = { exec: string; args?: readonly string[] };

/** 把 .desktop 的 Exec 模板展开成程序+参数（默认无目标，去掉 %f/%F/%u/%U） */
function expandDesktopCommand(
    app: DesktopCommandContext,
    command: DesktopCommandTemplate,
    options?: { targets?: readonly string[]; extraArgs?: readonly string[] },
): { exec: string; args: string[] } {
    const commands = expandDesktopExec(
        { exec: command.exec, args: command.args ?? [] },
        {
            name: app.name,
            nameLocal: app.nameLocal,
            icon: app.icon,
            desktopFile: app.desktopFile,
            desktopPath: app.desktopPath,
        },
        options,
    );
    return { exec: command.exec, args: commands[0] ?? [] };
}

const knownAppIds = new Set<string>();
function publishApps(apps: DesktopApp[]) {
    const ids: id<"app[].set[]">[] = [];
    const alive = new Set<string>();
    for (const app of apps) {
        const itemId = app.desktopFile;
        const globalId = makeUserId(localDeviceId, itemId);
        alive.add(itemId);
        rawRegistry.setData(localKey("app[].set[]", globalId), {
            id: globalId,
            desktopFile: app.desktopFile,
            name: app.name,
            nameLocal: app.nameLocal,
            comment: app.comment,
            commentLocal: app.commentLocal,
            icon: app.icon,
            exec: app.exec,
            args: app.args ?? [],
            ...(app.desktopPath ? { desktopPath: app.desktopPath } : {}),
            env: app.env,
            ...(app.actions?.length
                ? { actions: app.actions.map((action) => ({ ...action, args: action.args ?? [] })) }
                : {}),
        });
        userRegistry.setSetCallback(
            userRegistry.buildVarId("app[].set[].launch", [localDeviceId, globalId]),
            async (value) => {
                const parsed = parseAppLaunchValue(value);
                await launchRegisteredApp(itemId, parsed.actionId, parsed.args);
            },
        );
        ids.push(globalId as id<"app[].set[]">);
    }
    for (const itemId of knownAppIds) {
        if (!alive.has(itemId)) {
            rawRegistry.deleteData(localKey("app[].set[]", makeUserId(localDeviceId, itemId)));
        }
    }
    knownAppIds.clear();
    for (const itemId of alive) knownAppIds.add(itemId);
    rawRegistry.setData(localKey("app[].set"), ids);
}

function refreshAppList() {
    return desktopApps()
        .then(publishApps)
        .catch((error) => console.warn("[app] 读取应用列表失败", error));
}

function parseAppLaunchValue(value: unknown): { actionId?: string; args?: string[] } {
    if (typeof value === "string") return { actionId: value };
    if (value && typeof value === "object" && !Array.isArray(value)) {
        const data = value as { actionId?: unknown; args?: unknown };
        return {
            ...(typeof data.actionId === "string" ? { actionId: data.actionId } : {}),
            ...(Array.isArray(data.args)
                ? { args: data.args.filter((item): item is string => typeof item === "string") }
                : {}),
        };
    }
    return {};
}

async function launchRegisteredApp(id: string, actionId?: string, args?: string[]) {
    const appKey = localKey("app[].set[]", makeUserId(localDeviceId, id));
    let app = rawRegistry.peek(appKey);
    if (!app) {
        await refreshAppList();
        app = rawRegistry.peek(appKey);
    }
    if (!app) return;
    // 远端请求启动某个 Action：exec/env/名字都取动作自己的
    const action = actionId ? app.actions?.find((item) => item.id === actionId) : undefined;
    if (actionId && !action) return;
    const command = expandDesktopCommand(app, action ?? app, args?.length ? { extraArgs: args } : undefined);
    launchApp({
        exec: command.exec,
        args: command.args,
        env: action?.env ?? app.env,
        name: action?.nameLocal || action?.name || app.nameLocal || app.name,
        appid: app.desktopFile,
        icon: searchIcon(action?.icon || app.icon),
    });
}

async function launchAppOnDevice(info: { deviceId: string; app: string; actionId?: string; args?: string[] }) {
    if (!info.deviceId || info.deviceId === localDeviceId) {
        await launchRegisteredApp(info.app, info.actionId, info.args);
        return;
    }
    const globalAppId = makeUserId(info.deviceId, info.app);
    const key = sharedItemKey("app.set", info.deviceId, globalAppId, ".launch");
    if (!userRegistry.hasSetCallback(key as never)) {
        throw new Error(`目标设备 ${info.deviceId} 没有已同步的应用: ${info.app}`);
    }
    const payload =
        info.actionId || info.args?.length
            ? {
                  ...(info.actionId ? { actionId: info.actionId } : {}),
                  ...(info.args?.length ? { args: info.args } : {}),
              }
            : true;
    const accepted = await userRegistry.invokeAction(key as never, payload, "user");
    if (!accepted) throw new Error("远程启动应用失败");
}

/** registry 里的图标转成对端可直接显示的 data URL。 */
const portableImageDeps = {
    resolveIcon: (src: string, size: number) => MSysApi.getDesktopIcon(src, { size, theme: setting.get("icon.theme") }),
    readImage: (path: string) => MSysApi.nativefs.readImage(path, { maxBytes: MAX_IMAGE_BYTES }),
    fetchImage: (src: string) => fetchAsDataUrl(src),
};

/** 封面原图可能很大，先放宽读取上限，再压到单条消息能承受的大小。 */
const portableCoverDeps = {
    ...portableImageDeps,
    readImage: (path: string) => MSysApi.nativefs.readImage(path, { maxBytes: 4 * 1024 * 1024 }),
    fetchImage: (src: string) => fetchAsDataUrl(src, 4 * 1024 * 1024),
    maxLength: MAX_IMAGE_BYTES,
    fitImage: fitCoverImage,
};

/** 把过大的封面对齐到 640px 并重编码成 JPEG；失败时退回原值。 */
async function fitCoverImage(src: string, maxLength: number): Promise<string | undefined> {
    try {
        const img = new Image();
        img.decoding = "async";
        img.src = src;
        await img.decode();
        const maxSide = 640;
        const width = img.naturalWidth || maxSide;
        const height = img.naturalHeight || maxSide;
        const scale = Math.min(1, maxSide / Math.max(width, height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return undefined;
        // 封面通常不透明，统一铺黑再画，避免透明区域在 JPEG 里变色
        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const out = canvas.toDataURL("image/jpeg", 0.85);
        return out.length <= maxLength ? out : undefined;
    } catch {
        return undefined;
    }
}

function transferableImage(src: string | undefined, size: number): Promise<string | undefined> {
    return portableImage(src, size, portableImageDeps);
}

function transferableCover(src: string | undefined): Promise<string | undefined> {
    return portableImage(src, 640, portableCoverDeps);
}

/** 通知 hint 的 RGB(A) 像素 → data URL；过大的图缩到 640px 并压成 JPEG。 */
async function notificationPixelsImage(value: unknown): Promise<string | undefined> {
    const pixels = notificationPixelsToRgba(value);
    if (!pixels) return undefined;
    const source = document.createElement("canvas");
    source.width = pixels.width;
    source.height = pixels.height;
    const sourceCtx = source.getContext("2d");
    if (!sourceCtx) return undefined;
    const imageData = sourceCtx.createImageData(pixels.width, pixels.height);
    imageData.data.set(pixels.rgba);
    sourceCtx.putImageData(imageData, 0, 0);

    const maxSide = 640;
    const scale = Math.min(1, maxSide / Math.max(pixels.width, pixels.height));
    let canvas = source;
    if (scale < 1) {
        canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(pixels.width * scale));
        canvas.height = Math.max(1, Math.round(pixels.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return undefined;
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    }
    const dataUrl = canvas.toDataURL("image/png");
    if (dataUrl.length <= MAX_IMAGE_BYTES) return dataUrl;
    const fitted = await fitCoverImage(dataUrl, MAX_IMAGE_BYTES);
    return fitted && fitted.length <= MAX_IMAGE_BYTES ? fitted : undefined;
}

/** 通知图片 hint → 可直接显示的 data URL；转换不出来就不显示图片。 */
async function notificationArtwork(art: NotificationArt | undefined): Promise<string | undefined> {
    if (!art) return undefined;
    if (art.kind === "pixels") return notificationPixelsImage(art.value);
    const image = await transferableCover(art.value);
    return image && isPortableImageSource(image) ? image : undefined;
}

/**
 * 通知的应用图标。
 *
 * `app_icon` 为空或解析不到时用 `desktop-entry` hint；Firefox、Slack 等会只给
 * 这个 hint，而且值的大小写不一定和 `.desktop` 文件名一致。
 */
async function notificationAppIcon(entry: NotificationEntry, hints: Record<string, unknown>): Promise<string> {
    const usable = (icon: string | undefined) => (icon && isPortableImageSource(icon) ? icon : undefined);
    if (entry.app_icon) {
        const direct = usable(await transferableImage(entry.app_icon, 64));
        if (direct) return direct;
    }
    const id = desktopEntryHintId(hints["desktop-entry"]);
    if (!id) return "";
    let app = await desktopApp(id).catch(() => undefined);
    if (!app) app = matchDesktopEntry(await desktopApps().catch(() => []), hints["desktop-entry"]);
    if (!app?.icon) return "";
    return usable(await transferableImage(app.icon, 64)) ?? "";
}

type InternalWindowEntry = {
    el: ElType<HTMLDivElement>;
    title: string;
    /** 外框控制器：位置、尺寸、最大化动画和状态都由它管理 */
    frame?: InternalWindowFrame;
    setActive(active: boolean): void;
    close(): void;
    setMaximized?(maximized: boolean): void;
    dispose?: () => void;
};

/** 桌面自己创建的 DOM 窗口（不是 Wayland 客户端），与客户端窗口共用虚拟桌面、聚焦和关闭逻辑 */
const internalWindows = new Map<string, InternalWindowEntry>();

let scheduleDesktopViewSync: (() => void) | undefined;

/** 虚拟屏/窗口的对外状态变化后安排一次快照发布 */
function notifyDesktopViewChanged(): void {
    scheduleDesktopViewSync?.();
}

/** 内部窗口标题变化：搜索、虚拟屏标题等读的是窗口表里的 title，改这里才会跟着变 */
function setInternalWindowTitle(id: MWinId, title: string): void {
    const entry = internalWindows.get(id);
    if (entry) {
        entry.title = title;
        notifyDesktopViewChanged();
    }
}

function isInternalWindow(id: MWinId | undefined): id is string {
    return id !== undefined && internalWindows.has(id);
}

type Plant = {
    id: string;
    items: { id: string; posi?: { archor: "center" | "start" | "end"; offset: number } }[];
    glow: boolean;
    posi: "top" | "left" | "right" | "bottom";
};

const OSD_MAX_VISIBLE = 4;
const OSD_GAP = sSize2.paddingx;
const OSD_ANIMATION_DURATION = 300;

type ShowTip = (op?: {
    state?: "show" | "hide" | "toggle";
    anchorEl?: HTMLElement;
    /** 已经展开时把锚点位置平滑移过去，不再瞬移 */
    animate?: boolean;
}) => void;
type ShowToast = (
    content: ElType<HTMLElement>,
    op?: { duration?: number; anchorEl?: HTMLElement; key?: string },
) => void;
type HideToast = (key?: string) => void;

type ToolsItem = {
    cb: (p: {
        tipEl: HTMLElement;
        showTip: ShowTip;
        /** 自动消失的临时提示；下拉弹窗展开时不会显示 */
        showToast: ShowToast;
        hideToast: HideToast;
        /** 订阅下拉弹窗显隐；返回取消订阅函数 */
        onTipVisibleChange: (cb: (visible: boolean) => void) => () => void;
        showA: "left" | "right" | "top" | "bottom";
    }) => ElType<HTMLElement>;
    sizeLimit: {
        maxW: number;
        minW: number;
        maxH: number;
        minH: number;
    };
    selfBackground: boolean; // tool自身是否带背景，否则应为透明
};

type ToastItem = {
    id: number;
    /** 同一 key 的提示更新同一条，而不是再压一条新的 */
    key?: string;
    timer?: number;
};

class Tools {
    tools: Map<string, ToolsItem>;
    private tipEl: HTMLElement = view().el;
    /** OSD 独立成层，不受工具栏在全屏时的隐藏影响 */
    private toastRoot: HTMLElement = view().el;
    /** 当前展开的下拉弹窗；有值时所有临时提示都不显示 */
    private openTip: object | undefined;
    /** OSD 队列，新的在前；列表本身是唯一的 L1，每项只放内容 */
    private toastItems: ToastItem[] = [];
    /** 列表数据要能 structuredClone，DOM 元素单独按 id 存放 */
    private toastEls = new Map<number, ReturnType<typeof view>>();
    private toastHost: ElType<HTMLElement> | undefined;
    private toastList: ReturnType<typeof uScrollList<ToastItem>> | undefined;
    private toastGear: AnimationGear<{ show: number }> | undefined;
    private toastId = 0;
    private toastHideTimer: number | undefined;
    /** 每个弹窗一个隐藏的锚点替身：真实锚点被移除后，弹窗位置不会跟着失效 */
    private anchorProbes = new WeakMap<HTMLElement, HTMLElement>();
    constructor() {
        this.tools = new Map();
    }
    setTipEl(tipEl: HTMLElement) {
        this.tipEl = tipEl;
    }
    setToastRoot(toastRoot: HTMLElement) {
        this.toastRoot = toastRoot;
    }
    registerTool(
        name: string,
        tool: ToolsItem["cb"],
        op?: { selfBackground?: ToolsItem["selfBackground"]; sizeLimit?: Partial<ToolsItem["sizeLimit"]> },
    ) {
        this.tools.set(name, {
            cb: tool,
            selfBackground: op?.selfBackground ?? false,
            sizeLimit: {
                minH: op?.sizeLimit?.minH ?? 0,
                minW: op?.sizeLimit?.minW ?? 0,
                maxH: op?.sizeLimit?.maxH ?? Infinity,
                maxW: op?.sizeLimit?.maxW ?? Infinity,
            },
        });
    }
    /** 弹窗对应的隐藏锚点替身；替身常驻工具栏层，真实按钮被移除后仍能保持位置 */
    private getAnchorProbe(el: ElType<HTMLElement>) {
        let probe = this.anchorProbes.get(el.el);
        if (probe) return probe;
        probe = document.createElement("div");
        probe.dataset.anchorProbe = "1";
        probe.style.position = "fixed";
        probe.style.pointerEvents = "none";
        probe.style.opacity = "0";
        probe.style.margin = "0";
        probe.style.padding = "0";
        probe.style.border = "0";
        this.anchorProbes.set(el.el, probe);
        return probe;
    }
    /** 下拉弹窗和临时提示共用同一套锚点定位 */
    private place(
        el: ElType<HTMLElement>,
        anchorEl: HTMLElement | ElType<HTMLElement>,
        showA: "left" | "right" | "top" | "bottom",
        animate = false,
        rootEl: HTMLElement = this.tipEl,
    ) {
        const anchorNode = anchorEl instanceof HTMLElement ? anchorEl : anchorEl.el;
        const probe = this.getAnchorProbe(el);
        // 锚点已经不在页面里时沿用替身上一次的位置，避免弹窗跳到 (0, 0)
        if (anchorNode.isConnected) {
            const rect = anchorNode.getBoundingClientRect();
            const tipRect = rootEl.getBoundingClientRect();
            const scale = uiScale > 0 ? uiScale : 1;
            // 锚点替身自己带过渡，弹窗跟着它连续移动；首次出现时直接落到目标位置
            probe.style.transition =
                animate && el.el.style.display !== "none" ? "left 180ms ease-out, top 180ms ease-out" : "none";
            probe.style.left = `${(rect.left - tipRect.left) / scale}px`;
            probe.style.top = `${(rect.top - tipRect.top) / scale}px`;
            probe.style.width = `${Math.max(1, rect.width / scale)}px`;
            probe.style.height = `${Math.max(1, rect.height / scale)}px`;
        }
        const anchorname = `--${crypto.randomUUID()}`;
        probe.style.setProperty("anchor-name", anchorname);
        // 先写名字再挂进 DOM，锚点才能在当前帧内被解析；弹窗必须在替身之后
        if (probe.parentElement !== rootEl || probe.nextSibling !== el.el) {
            probe.remove();
            rootEl.insertBefore(probe, el.el);
        }
        // 上一次关闭可能把弹窗锁定在固定坐标，重新打开时交回锚点定位
        for (const key of ["left", "top", "right", "bottom"]) el.el.style.removeProperty(key);
        el.style({
            positionAnchor: anchorname,
            ...(showA === "left"
                ? {
                      positionArea: "left center",
                  }
                : showA === "right"
                  ? {
                        positionArea: "right center",
                    }
                  : showA === "top"
                    ? {
                          positionArea: "top center",
                      }
                    : {
                          positionArea: "bottom center",
                      }),
        });
    }
    /**
     * 缩放原点对准实际锚点按钮：沿弹窗靠锚点的那条边，另一轴取按钮中心。
     * 靠边的弹窗会被浏览器平移，不能再用固定的 `top center`。
     */
    private setOrigin(el: ElType<HTMLElement>, showA: "left" | "right" | "top" | "bottom") {
        const probe = this.anchorProbes.get(el.el);
        if (!probe) return;
        const node = el.el;
        // 弹出瞬间 scale 为 0、display 还是 none，直接量会得到零尺寸；
        // 临时按完整尺寸量一次，绘制前恢复
        const prevDisplay = node.style.display;
        const prevScale = node.style.scale;
        const prevOpacity = node.style.opacity;
        node.style.display = "block";
        node.style.scale = "1";
        node.style.opacity = "0";
        const rect = node.getBoundingClientRect();
        const anchorRect = probe.getBoundingClientRect();
        // transform-origin 用元素的局部坐标，祖先 zoom 不会作用到这里；先换回局部尺寸
        const scale = uiScale > 0 ? uiScale : 1;
        const width = rect.width / scale;
        const height = rect.height / scale;
        const anchorX = (anchorRect.left + anchorRect.width / 2 - rect.left) / scale;
        const anchorY = (anchorRect.top + anchorRect.height / 2 - rect.top) / scale;
        const origin =
            showA === "bottom"
                ? `${anchorX}px 0px`
                : showA === "top"
                  ? `${anchorX}px ${height}px`
                  : showA === "right"
                    ? `0px ${anchorY}px`
                    : `${width}px ${anchorY}px`;
        node.style.transformOrigin = origin;
        node.style.display = prevDisplay;
        node.style.scale = prevScale;
        node.style.opacity = prevOpacity;
    }
    /** 关闭时锁定当前视觉位置；之后锚点元素被移除也不会跳到别处 */
    private freeze(el: ElType<HTMLElement>, rootEl: HTMLElement = this.tipEl) {
        const node = el.el;
        if (node.style.display === "none") return;
        const prevScale = node.style.scale;
        const prevOpacity = node.style.opacity;
        node.style.scale = "1";
        node.style.opacity = "0";
        const rect = node.getBoundingClientRect();
        node.style.scale = prevScale;
        node.style.opacity = prevOpacity;
        node.style.removeProperty("position-anchor");
        node.style.removeProperty("position-area");
        node.style.removeProperty("right");
        node.style.removeProperty("bottom");
        // 弹窗在带 zoom 的浮层里，left/top 也要换回局部坐标
        const tipRect = rootEl.getBoundingClientRect();
        const scale = uiScale > 0 ? uiScale : 1;
        node.style.left = `${(rect.left - tipRect.left) / scale}px`;
        node.style.top = `${(rect.top - tipRect.top) / scale}px`;
    }
    /** 临时提示的 L1：列表本身负责毛玻璃、padding 和 gap；位置按第一项触发时的锚点计算 */
    private ensureToast() {
        if (this.toastHost && this.toastList && this.toastGear) {
            return { host: this.toastHost, list: this.toastList, gear: this.toastGear };
        }

        const host = view("y")
            .style({
                position: "fixed",
                width: "fit-content",
                height: "fit-content",
                padding: `${sSize2.padding}px`,
                ...gGlassStyle.bg,
                borderRadius: `${gRadius.container}px`,
                display: "none",
                pointerEvents: "none",
            })
            .addInto(this.toastRoot);

        const list = uScrollList<ToastItem>({
            itemSize: OSD_HEIGHT,
            gap: OSD_GAP,
            containerSize: {
                min: OSD_HEIGHT,
                max: OSD_HEIGHT * OSD_MAX_VISIBLE + OSD_GAP * (OSD_MAX_VISIBLE - 1),
            },
            direction: "down",
            crossSize: OSD_WIDTH,
            listCrossSize: "100%",
            keyExtractor: (item) => String(item.id),
            renderItem: (item) => this.toastEls.get(item.id) ?? view(),
            bufferSize: 1,
            animationDuration: OSD_ANIMATION_DURATION,
            empty: "",
        });
        host.add(list.el);

        const gear = createAnimationGear<{ show: number }>(
            { show: 0 },
            { transition: { duration: 280, map: (x) => timingFunction.easeOut(x) } },
        );
        gear.addState("show", { show: 1 }, ["hide"]);
        gear.addState("hide", { show: 0 }, ["show"]);
        gear.setUpdateCallback((state) => {
            if (state.show === 0) host.style({ display: "none" });
            else host.style({ display: "flex", opacity: `${state.show}`, scale: `${state.show}` });
        });
        gear.moveTo("hide", 0);

        this.toastHost = host;
        this.toastList = list;
        this.toastGear = gear;
        return { host, list, gear };
    }

    private createToastItem(content: ElType<HTMLElement>) {
        return view("x")
            .style({
                width: "100%",
                height: "100%",
                alignItems: "center",
                flexShrink: "0",
            })
            .add(content);
    }

    private syncToastList() {
        const { host, list } = this.ensureToast();
        // 只有超出可视条目时才需要接收滚轮 / 拖拽，否则保持点击穿透
        host.style({ pointerEvents: this.toastItems.length > OSD_MAX_VISIBLE ? "auto" : "none" });
        list.setList(this.toastItems.slice());
    }

    private scheduleToastHide(item: ToastItem, duration: number) {
        if (item.timer !== undefined) clearTimeout(item.timer);
        item.timer = window.setTimeout(() => {
            item.timer = undefined;
            this.removeToast(item);
        }, duration);
    }

    private removeToast(item: ToastItem) {
        if (!this.toastItems.includes(item)) return;
        if (item.timer !== undefined) {
            clearTimeout(item.timer);
            item.timer = undefined;
        }
        this.toastItems = this.toastItems.filter((candidate) => candidate !== item);
        this.syncToastList();
        this.toastEls.delete(item.id);
        if (this.toastItems.length === 0) this.hideToastHost();
    }

    /** 最后一条淡出动画结束后再隐藏 L1，期间有新提示则取消隐藏 */
    private hideToastHost() {
        if (this.toastHideTimer !== undefined) clearTimeout(this.toastHideTimer);
        this.toastHideTimer = window.setTimeout(() => {
            this.toastHideTimer = undefined;
            if (this.toastItems.length > 0) return;
            if (!this.toastHost || !this.toastGear) return;
            this.freeze(this.toastHost, this.toastRoot);
            this.toastGear.moveTo("hide");
        }, OSD_ANIMATION_DURATION);
    }

    /** 打开下拉弹窗前收起全部提示，避免两个浮层同时出现 */
    private hideToastNow() {
        if (this.toastHideTimer !== undefined) {
            clearTimeout(this.toastHideTimer);
            this.toastHideTimer = undefined;
        }
        for (const item of this.toastItems) {
            if (item.timer !== undefined) {
                clearTimeout(item.timer);
                item.timer = undefined;
            }
        }
        const hadItems = this.toastItems.length > 0;
        if (hadItems) {
            this.toastItems = [];
            this.syncToastList();
            this.toastEls.clear();
        }
        if (!this.toastHost || !this.toastGear) return;
        if (hadItems) this.freeze(this.toastHost, this.toastRoot);
        this.toastGear.moveTo("hide", 0);
    }

    private hideToast(key?: string) {
        if (key === undefined) {
            this.hideToastNow();
            return;
        }
        const item = this.toastItems.find((candidate) => candidate.key === key);
        if (item) this.removeToast(item);
    }

    private showToast(
        content: ElType<HTMLElement>,
        op?: { duration?: number; key?: string; anchorEl?: HTMLElement; side?: "left" | "right" | "top" | "bottom" },
    ) {
        // 下拉弹窗展开时不弹临时提示，避免和面板抢同一块位置
        if (this.openTip) return;

        const { host, list, gear } = this.ensureToast();
        const key = op?.key;
        const existing = key === undefined ? undefined : this.toastItems.find((item) => item.key === key);
        const first = this.toastItems.length === 0;

        let item: ToastItem;
        if (existing) {
            const el = this.toastEls.get(existing.id);
            el?.clear().add(content);
            // 更新也算一次新提示，移到最上面并重新计时
            this.toastItems = [existing, ...this.toastItems.filter((candidate) => candidate !== existing)];
            item = existing;
        } else {
            item = {
                id: ++this.toastId,
                key,
            };
            this.toastEls.set(item.id, this.createToastItem(content));
            this.toastItems = [item, ...this.toastItems];
        }

        this.syncToastList();
        // 新提示 / 更新的提示都在顶部，滚回顶部保证能看到
        list.scrollTo(0, false);

        if (first) {
            if (op?.anchorEl) this.place(host, op.anchorEl, op.side ?? "bottom", false, this.toastRoot);
            gear.moveTo("show");
            if (op?.anchorEl) this.setOrigin(host, op.side ?? "bottom");
        } else {
            gear.moveTo("show");
        }

        this.scheduleToastHide(item, op?.duration ?? 2400);
    }
    /** 不经过具体工具弹窗的全局临时提示；AI 消息等桌面级通知使用 */
    showToastGlobal(content: ElType<HTMLElement>, op?: { duration?: number; key?: string; anchorEl?: HTMLElement }) {
        this.showToast(content, { duration: op?.duration, key: op?.key, anchorEl: op?.anchorEl });
    }

    getTool(name: string) {
        const tool = this.tools.get(name);
        if (!tool) return undefined;
        let launchEl: HTMLElement | null = null;
        /** 标识这个工具的下拉弹窗；多个工具中只有一个是展开的 */
        const tipToken = {};
        const tipel = (() => {
            let show = false;
            const el = view()
                .style({
                    position: "fixed",
                    width: "fit-content",
                    height: "fit-content",
                })
                .style(
                    tool.selfBackground
                        ? {}
                        : {
                              padding: `${sSize2.padding}px`,
                              ...gGlassStyle.bg,
                              borderRadius: `${gRadius.container}px`,
                          },
                )
                .addInto(this.tipEl)
                .bindSet((s) => {
                    if (s === "show") {
                        show = true;
                    } else if (s === "hide") {
                        show = false;
                    } else {
                        show = !show;
                    }
                })
                .bindGet(() => show);
            return el;
        })().sv("hide");
        const gear = createAnimationGear<{ show: number }>(
            { show: 0 },
            { transition: { duration: 280, map: (x) => timingFunction.easeOut(x) } },
        );
        gear.addState("show", { show: 1 }, ["hide"]);
        gear.addState("hide", { show: 0 }, ["show"]);
        gear.setUpdateCallback((state) => {
            if (state.show === 0) {
                tipel.style({ display: "none" });
            } else {
                // 工具下拉用缩放 + 透明度即可；加了 blur 反而让层级不明显，合成开销也高
                tipel.style({ display: "block", opacity: `${state.show}`, scale: `${state.show}` });
            }
        });
        gear.moveTo("hide", 0);

        const tipVisibleListeners = new Set<(visible: boolean) => void>();
        let tipVisible = false;
        const setTipVisible = (visible: boolean) => {
            if (tipVisible === visible) return;
            tipVisible = visible;
            tipel.sv(visible ? "show" : "hide");
            gear.moveTo(visible ? "show" : "hide");
            for (const cb of tipVisibleListeners) cb(visible);
        };

        // todo 回收
        // 只响应合成 click：原生 click 由下方「输入聚合层」吞掉（其注册早于本监听），永远到不了元素处理器；
        // 这里再显式忽略一次作为契约，避免日后代码重排回到「合成 click 打开弹窗 → 原生 click 立刻关闭」的
        // 点击无反应（点击不开弹窗的工具如 apps 不受影响，evdev 来源本来就没有原生事件）
        window.addEventListener(
            "click",
            (e) => {
                if (e.isTrusted) return;
                const target = e.target as HTMLElement;
                if (tipel.gv === true && !tipel.el.contains(target)) {
                    if (launchEl?.contains(target)) e.stopImmediatePropagation();
                    setTipVisible(false);
                    if (this.openTip === tipToken) this.openTip = undefined;
                }
            },
            { capture: true },
        );
        return {
            getEl: (showA: "left" | "right" | "top" | "bottom") => {
                const el = tool.cb({
                    tipEl: tipel.el,
                    showTip: (s) => {
                        const state = s?.state || "toggle";
                        const next = state === "show" ? true : state === "hide" ? false : !(tipel.gv === true);
                        const anchorEl = s?.anchorEl ? pack(s.anchorEl).el : el;
                        if (next) {
                            this.hideToastNow();
                            this.openTip = tipToken;
                            this.place(tipel, anchorEl, showA, s?.animate === true && tipVisible);
                            setTipVisible(true);
                            this.setOrigin(tipel, showA);
                        } else {
                            // 关闭只按当前画面收缩，不再切到调用方给的新锚点
                            this.freeze(tipel);
                            setTipVisible(false);
                            if (this.openTip === tipToken) this.openTip = undefined;
                        }
                    },
                    showToast: (content, op) => {
                        const anchorEl = op?.anchorEl ? pack(op.anchorEl).el : launchEl;
                        this.showToast(content, {
                            duration: op?.duration,
                            key: op?.key,
                            anchorEl: anchorEl ?? undefined,
                            side: showA,
                        });
                    },
                    hideToast: (key) => this.hideToast(key),
                    onTipVisibleChange: (cb) => {
                        tipVisibleListeners.add(cb);
                        return () => tipVisibleListeners.delete(cb);
                    },
                    showA,
                });
                launchEl = el.el;
                return el;
            },
        };
    }
}

/** 全局窗口身份：服务端 handle */
type MWinId = WinHandle;

type ViewTransform = {
    x: number;
    y: number;
    scale: number;
    opacity: number;
    /** 特殊屏淡出时的模糊量（px），普通屏为 0 */
    blur: number;
};

type ViewScreen = {
    readonly id: string;
    /** 顶层窗口，按底到顶的顺序；子窗口不在这里 */
    winIds: MWinId[];
    /** 这张屏上次聚焦的窗口；退出总览/搜索时按 `focus` 轴选屏后优先还给它 */
    focusWindow?: MWinId;
    empty: boolean;
    /** 启动台：固定在最右的应用图标屏，和空桌面一样不参与全局预览 */
    launchpad: boolean;
    /** 全局置顶窗口的专用屏：窗口在常规模式固定覆盖在舞台上，滑向空桌面/启动台时跟随本卡片滑出 */
    pinned?: boolean;
    /** 待拉取远端窗口的屏：始终排在最旧一端，拉取后才进入最近使用排序 */
    pendingRemote?: boolean;
    /** 自动拉取的远端窗口屏：排在待拉取之后、常规屏之前，用户停留到这张屏后再回到常规排序 */
    background?: boolean;
    /** 最近一次停留满缓冲期、成为当前屏的顺序，重排时从小到大（旧的到新的） */
    used: number;
    el: ElType<HTMLElement>;
    gear: AnimationGear<ViewTransform>;
    /** 卡片当前变换（渲染缓存）：只由 gear 写入（构造初值 + update 回调镜像），其余代码一律只读 */
    visual: ViewTransform;
    /** 卡片布局落点（渲染缓存）：只由 applyScreenLayout 写入，gear 负责追它 */
    target: ViewTransform;
    /** 预览展开时这张卡片的接力方式：跟手线性 / 定时去 grid / 打断后回线性 */
    pullMode: "tracked" | "grid" | "linear";
};

function topWin(screen: ViewScreen | undefined): MWinId | undefined {
    return screen?.winIds[screen.winIds.length - 1];
}

type OverviewLayout = {
    cards: ViewScreen[];
    targets: Map<string, ViewTransform>;
    cols: number;
    cardWidth: number;
    cardHeight: number;
    gap: number;
};

const SCREEN_TRANSITION = { duration: 320, map: timingFunction.easeOut };
/** 按键/按钮打开、收起搜索栏不做过渡，直接跳到端点；手势仍按行程跟手 */
const LAUNCHER_KEY_TRANSITION = { duration: 0, map: timingFunction.linear };
/** 不在聚焦虚拟屏上的窗口目标帧率；server 按输出刷新率取最接近的整数因数 */
const BACKGROUND_WINDOW_FPS = 30;
/** 三指横滑位移倍率默认值；设置窗口可调 */
const DEFAULT_GESTURE_GAIN = 4;
/** 切屏后重排新旧顺序的延迟默认值（毫秒）；设置窗口可调 */
const DEFAULT_REORDER_DELAY = 3000;
/** 总览卡片间距（CSS px） */
const OVERVIEW_GAP = 24;
/** 过了这段纵向进度就不再绑定 level，用固定时长把整排重排到 grid；它同时是「进入全局模式」的判定阈值 */
const OVERVIEW_GRID_HANDOFF = 0.8;
/** 跨过接力点后的固定重排动画；与手势速度无关，避免不同速度下观感差异过大 */
const OVERVIEW_GRID_TRANSITION = { duration: 200, map: timingFunction.easeOut };
/** 聚焦面板比卡片略大 */
const FOCUS_PANEL_SCALE = 1.04;
/** 聚焦面板边框线宽（CSS px，再乘界面缩放）：按面板缩放逐帧补偿，屏幕像素恒定 */
const FOCUS_PANEL_BORDER = 4;
/** 三指手势每个轴各自生效前的死区（CSS px）；横竖两轴独立，不锁定方向 */
const GESTURE_AXIS_DEADZONE = 12;
/** 三指上下滑从常规到全局预览的完整行程，按可用高度比例 */
const OVERVIEW_SWIPE_DISTANCE = 0.25;
/** 三指下拉展开启动器输入框的完整行程，按可用高度比例 */
const LAUNCHER_SWIPE_DISTANCE = 0.2;
/** 全局预览时启动器距工作区顶部（CSS px） */
const OVERVIEW_LAUNCHER_TOP = 12;
/** 全局预览 grid 顶部为启动器留出的高度 */
const OVERVIEW_TOP_INSET = OVERVIEW_LAUNCHER_TOP + LAUNCHER_SHELL_HEIGHT + 24;

/** 启动器两条连续路径：n-h-t 线与 n-t 直连 */
type LauncherRoute = "line" | "direct";

type LauncherBinding =
    | { kind: "line"; level: number }
    | { kind: "direct"; from: "n" | "t"; to: "n" | "t"; progress: number };

type LauncherController = {
    /** 由纵轴驱动：路径决定 level 怎么映射到搜索栏位置 */
    setLevel(level: number, route: LauncherRoute): void;
    isVisible(): boolean;
    blur(): void;
    /** 打开搜索栏并聚焦输入 */
    open(): void;
    /** 关闭搜索栏；全局预览中只失焦，启动器本身保持可见 */
    close(): void;
    /** 搜索框里是否有内容；全局预览的 ←/→、Enter 据此决定是移动屏还是交给搜索 */
    hasText(): boolean;
    /** 把按键文字插进搜索框（全局预览里搜索框没聚焦时，其它按键交给搜索） */
    insertText(text: string): void;
    /** Copilot 键：未展开时打开，有输入时交给 AI，空输入时收起 */
    copilot(): void;
    setAiHandler(handler: SearchAiHandler | undefined): void;
    /** 供后续处理器/AI 面板接入 */
    readonly search: SearchEngine;
    setStageSize(height: number): void;
    /** 舞台铺满视口时顶部工具栏仍覆盖在 stage 上，总览/搜索栏要额外下移这么多 */
    setTopInset(px: number): void;
    /** 桌面 UI 缩放；内部按缩放后的局部像素计算位置 */
    setUiScale(scale: number): void;
};

/** 三指横滑的当前倍率 */
let gestureSwitchGain = DEFAULT_GESTURE_GAIN;
/** 当前切屏重排延迟（毫秒） */
let reorderDelay = DEFAULT_REORDER_DELAY;

function normalizeGestureGain(value: unknown) {
    const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_GESTURE_GAIN;
    return Math.min(10, Math.max(1, n));
}

function normalizeReorderDelay(value: unknown) {
    const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_REORDER_DELAY;
    return Math.min(10000, Math.max(300, n));
}

function clampNumber(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
}

function sameTransform(a: ViewTransform, b: ViewTransform) {
    return (
        Math.abs(a.x - b.x) < 0.5 &&
        Math.abs(a.y - b.y) < 0.5 &&
        Math.abs(a.scale - b.scale) < 0.001 &&
        a.opacity === b.opacity &&
        a.blur === b.blur
    );
}

/** 输入法控制层在下方创建；焦点回调可能早于此时，统一走可选链 */
let ime: ImeController | undefined;
/**
 * 窗口共享的输入法目标：远端镜像窗口是内部窗口，但文本焦点、光标和上屏都在源设备，
 * 这里按内部窗口 id 找到对应的远端窗口。
 */
type RemoteImeTarget = {
    /** 窗口共享 hub 里的 key */
    key: string;
    /** 镜像内容区在视口里的位置，用于摆放输入法候选窗 */
    frame(): ImeWindowFrame | undefined;
    /** 镜像窗口获得焦点：让源客户端同步获得键盘/文本焦点 */
    focus(): void;
    /** 镜像窗口失焦：源端释放该窗口的键盘焦点（焦点全局唯一） */
    blur(): void;
};
let remoteImeTargetOf: (id: MWinId) => RemoteImeTarget | undefined = () => undefined;
/** 虚拟键盘在输入法之后创建；锁屏/解锁回调可能更早 */
let vkb: FullKeyboardHandle | undefined;
/** 触控板页激活时把触屏映射成触控板 */
let keyboardTouchpad: TouchpadMode | undefined;
/** 顶栏虚拟键盘按钮；打开状态需要同步高亮 */
let vkbToolEl: ElType<HTMLElement> | undefined;

function updateVirtualKeyboardTool() {
    if (!vkbToolEl) return;
    const open = vkb?.isOpen() ?? false;
    vkbToolEl.style({
        background: open ? "#ffffff" : "transparent",
        boxShadow: open ? gShadowStyle.panel : "none",
    });
}

class ViewData {
    /** 所有虚拟屏，从左到右；启动台永远最右，空桌面在它左边，置顶屏在空桌面左边 */
    private screens: ViewScreen[] = [];
    private win2Screen = new Map<MWinId, ViewScreen>();
    /** 已下发的窗口帧率上限，避免每次布局都重复 notify */
    private appliedFrameRates = new Map<MWinId, number | null>();
    /** 被远程拉取的窗口渲染帧率；共享期间覆盖按屏幕状态算出的值 */
    private readonly streamingFrameRates = new Map<MWinId, number>();
    /** 当前聚焦的窗口 handle，键盘按它反查客户端下发 */
    focusHandle: MWinId | undefined;
    /** 桌面模式（总览/搜索/锁屏）是否接管了键盘，退出时由它决定要不要补焦点 */
    private overlayHeldKeys = false;

    /**
     * 纵轴：桌面模式/预览进度。`<0` 只影响启动器，`>=0` 是预览进度。
     * 启动器自己解释负半段，桌面布局只看 `max(0, level)`，所以路径不影响屏。
     */
    private readonly levelGear: AnimationGear<{ v: number }>;
    /** 横轴：连续虚拟屏下标；整数表示停稳在某张屏 */
    private readonly focusGear: AnimationGear<{ v: number }>;
    private levelValue = 0;
    private focusValue = 0;
    /** 离散命令的目标；指针、键盘路由用 target，不用半动画中的视觉值 */
    private levelTarget = 0;
    private focusTarget = 0;
    /**
     * 启动器当前路径：`line` 是 n-h-t，`direct` 是 n-t。
     * 桌面布局不读它；它只决定 level 怎么映射到启动器位置，以及手势接管后继续走哪条。
     */
    private launcherRoute: LauncherRoute = "line";
    /** 从 t 程序化退出时回 n 还是 h；只有 direct 进入 t 才记 n */
    private tOrigin: "n" | "h" = "h";

    /** 预览里的聚焦面板：只画外部边框线，位置由 focus 连续插值 */
    private readonly focusPanelEl: ElType<HTMLElement>;
    private readonly focusPanelGear: AnimationGear<{ opacity: number }>;
    /** 面板锚点切换的补差：插值卡片换人（屏回收、下标瞬移）时把差值记下，320ms 衰减到 0 */
    private readonly panelOffsetGear: AnimationGear<{ dx: number; dy: number; ds: number }>;
    private panelOffset = { dx: 0, dy: 0, ds: 0 };
    private panelLastTarget: { x: number; y: number; scale: number } | undefined;
    private panelAnchor: string | undefined;
    /** 置顶窗口从“跟随聚焦面板”过渡到自己的屏卡片：0 面板，1 卡片 */
    private readonly pinnedCardGear: AnimationGear<{ v: number }>;
    private pinnedCardMix = 0;
    /** grid 是否已经接力：置顶窗口落卡片、聚焦面板显隐共用一个触发点 */
    private gridHandoffOn = false;
    private launcher?: LauncherController;

    private usedSeq = 0;
    private nextId = 1;
    private reorderTimer: Cancel | undefined;
    /** 启动槽的屏投影：启动控制器创建后接入；构造期首次渲染先用空表 */
    private launchSlotViews: () => LaunchSlotView[] = () => [];
    private launchHeld: (winid: MWinId) => boolean = () => false;
    private chromeCallback?: () => void;
    /** 手势中两轴实时变化时更轻量的工具栏回调：只算显示/隐藏，不重排窗口 */
    private chromeProgressCallback?: () => void;
    private chromeInsets = { top: 0, bottom: 0, left: 0, right: 0 };
    private stageWidth = 1;
    private stageHeight = 1;
    private gesture:
        | {
              /** swipe = 三指手势（两轴）；wheel = 滚轮切屏（只接管横轴） */
              mode: "swipe" | "wheel";
              startLevel: number;
              startFocus: number;
              totalX: number;
              totalY: number;
          }
        | undefined;

    constructor() {
        this.createEmptyScreen();
        this.createLaunchpadScreen();
        this.focusTarget = 0;
        this.focusValue = 0;
        this.focusPanelEl = view()
            .style({
                position: "absolute",
                left: "0",
                top: "0",
                width: "100%",
                height: "100%",
                transformOrigin: "0 0",
                pointerEvents: "none",
                // 面板始终在所有卡片下面；窗口层已隔离成独立层叠上下文
                zIndex: "-1",
                opacity: "0",
                willChange: "transform, opacity",
                borderRadius: "calc((var(--window-radius, 18px) + 2px) * var(--desktop-ui-scale, 1))",
                // 只画外部边框线，不填充
                background: "transparent",
                boxSizing: "border-box",
                borderStyle: "solid",
                borderColor: "#fff",
            })
            .data({ "desktop-ui": "focus-panel" })
            .addInto(windowEl);
        this.focusPanelGear = createAnimationGear({ opacity: 0 }, { transition: OVERVIEW_GRID_TRANSITION });
        this.focusPanelGear.setUpdateCallback((value) => {
            this.focusPanelEl.style({ opacity: `${value.opacity}` });
        });
        this.panelOffsetGear = createAnimationGear({ dx: 0, dy: 0, ds: 0 }, { transition: SCREEN_TRANSITION });
        this.panelOffsetGear.setUpdateCallback((offset) => {
            this.panelOffset = offset;
            this.writePanel();
        });
        this.pinnedCardGear = createAnimationGear({ v: 0 }, { transition: OVERVIEW_GRID_TRANSITION });
        this.pinnedCardGear.setUpdateCallback(({ v }) => {
            this.pinnedCardMix = v;
            this.renderWindowSlots();
        });
        this.levelGear = createAnimationGear({ v: 0 }, { transition: SCREEN_TRANSITION });
        this.levelGear.setUpdateCallback(({ v }) => {
            this.levelValue = v;
            this.applyAxes();
        });
        this.focusGear = createAnimationGear({ v: 0 }, { transition: SCREEN_TRANSITION });
        this.focusGear.setUpdateCallback(({ v }) => {
            this.focusValue = v;
            this.applyAxes();
        });
        this.render(false);
    }

    get launchpadScreen() {
        return this.screens.find((s) => s.launchpad);
    }

    /** 全局置顶窗口共用的专用屏；没有置顶窗口时不存在 */
    get pinnedScreen() {
        return this.screens.find((s) => s.pinned);
    }

    /** 是否属于置顶窗口栈（子窗口跟随父窗口一起置顶） */
    isPinnedWindow(winid: MWinId) {
        const screen = this.win2Screen.get(rootWindow(winid));
        return screen?.pinned === true;
    }

    /** 置顶窗口的固定覆盖是否还在舞台上：当前屏是空桌面/启动台时，它们跟随置顶卡片滑出视口 */
    private get pinnedOverlayOnStage() {
        const screen = this.currentScreen();
        return screen !== undefined && !screen.empty && !screen.launchpad;
    }

    get gestureActive() {
        return this.gesture !== undefined;
    }

    /** 命令落点是不是全局预览（levelTarget 过阈值）；离散命令的开合方向和幂等判断用它，不看动画中的视觉值 */
    get overview() {
        return this.levelTarget >= OVERVIEW_GRID_HANDOFF;
    }

    /** 按 level 实时值判定的全局模式：到排 grid 的阈值就算进入，与 grid 接力同一时刻，置顶卡片落位用它 */
    get overviewLive() {
        return this.levelValue >= OVERVIEW_GRID_HANDOFF;
    }

    /** 全局模式生效中：命令落点已是全局，或 level 已经过排 grid 的阈值；快捷键判断走它 */
    get overviewActive() {
        return this.overview || this.overviewLive;
    }

    /** 从全局模式选屏时 focus 直接定位：屏已按 grid 铺开，不该再播放线性布局的横向滑动 */
    private get overviewGridMode() {
        return this.overviewLive;
    }

    /** 0 = 常规，1 = 全局预览；手势途中取实时值 */
    get overviewProgress() {
        return clampNumber(this.levelValue, 0, 1);
    }

    setLauncher(launcher: LauncherController) {
        this.launcher = launcher;
        this.launcher.setLevel(this.levelValue, this.launcherRoute);
    }

    toggleLauncher() {
        if (this.overviewActive) return;
        this.requestLauncherLevel(this.levelTarget <= -0.5 ? 0 : -1);
    }

    /** 启动器请求一个离散的常规/搜索位置；路径固定回 n-h-t 线 */
    requestLauncherLevel(target: number) {
        if (this.overviewActive) return;
        this.cancelGesture();
        if (this.launcherRoute === "direct") {
            // 直连途中请求搜索：走完到 n，再折回 n-h-t 线
            this.animateLevel(0, true, () => this.finishLevelSettle(0));
            this.render(true);
            return;
        }
        this.levelTarget = clampNumber(target, -1, 0);
        // 按键/按钮开关搜索只走启动器，动画缩短；手势松手仍走 animateLevel 的常规吸附
        this.render(true, LAUNCHER_KEY_TRANSITION);
    }

    /** 当前稳定屏下标；离散位置，不使用动画中的小数 */
    private currentIndex() {
        if (this.screens.length === 0) return 0;
        return clampNumber(Math.round(this.focusTarget), 0, this.screens.length - 1);
    }

    private currentScreen() {
        return this.screens[this.currentIndex()];
    }

    private get currentId() {
        return this.currentScreen()?.id ?? "";
    }

    /** 所有结构变化都通过这里改 focus，避免下标随 splice 漂移 */
    private setFocusById(id: string | undefined, animate = false) {
        const index = id === undefined ? -1 : this.screens.findIndex((s) => s.id === id);
        const target = clampNumber(index >= 0 ? index : this.currentIndex(), 0, Math.max(0, this.screens.length - 1));
        this.focusTarget = target;
        if (!animate) {
            this.focusValue = target;
            this.focusGear.moveTo({ v: target }, 0);
            return;
        }
        const running = this.focusGear.getRunningAnimation();
        if (running.isRunning && running.toValue.v === target) return;
        if (!running.isRunning && Math.abs(this.focusValue - target) < 0.001) {
            this.focusValue = target;
            return;
        }
        // 停稳后再同步一次工具栏：切到/切离全屏屏时，显示/隐藏发生在轴动画之后
        this.focusGear.moveTo({ v: target }, { ...SCREEN_TRANSITION, onComplete: () => this.chromeCallback?.() });
    }

    private animateLevel(target: number, animate = true, onComplete?: () => void, transition = SCREEN_TRANSITION) {
        this.levelTarget = target;
        const running = this.levelGear.getRunningAnimation();
        if (!animate) {
            const same = Math.abs(this.levelValue - target) < 0.001;
            this.levelValue = target;
            this.levelGear.moveTo({ v: target }, 0);
            // 已经在目标上的重算不算一次过渡，不能重置 tOrigin
            if (!same) onComplete?.();
            return;
        }
        if (running.isRunning && running.toValue.v === target) return;
        // 已经在目标上就不要重新起一段 1→1 的动画；否则完成回调会重置 tOrigin
        if (!running.isRunning && Math.abs(this.levelValue - target) < 0.001) {
            this.levelValue = target;
            return;
        }
        // moveTo 会把 onComplete 写进传入的 transition；克隆一份，避免污染共享的 SCREEN_TRANSITION
        this.levelGear.moveTo({ v: target }, onComplete ? { ...transition, onComplete } : transition);
    }

    /** 只允许当前虚拟屏里的窗口接收指针，滚动同理；置顶窗口的覆盖在舞台上时所有屏都接收 */
    isCurrentWin(winid: MWinId) {
        if (this.isPinnedWindow(winid)) return this.pinnedOverlayOnStage;
        return this.win2Screen.get(winid)?.id === this.currentId;
    }

    /**
     * 只有聚焦虚拟屏上的窗口跟随输出刷新率，其余屏上的窗口压到接近 30Hz。
     * 置顶窗口的覆盖在舞台上时可见，跟随输出刷新率；滑出到空桌面/启动台后同非当前屏。
     * 屏幕切换、窗口增删/移动都会经过 applyAxes，这里只做差分下发。
     */
    private targetWindowFrameRate(handle: MWinId, screen: ViewScreen): number | null {
        return (
            this.streamingFrameRates.get(handle) ??
            (screen.id === this.currentId || (screen.pinned && this.pinnedOverlayOnStage)
                ? null
                : BACKGROUND_WINDOW_FPS)
        );
    }

    /** 窗口当前帧率上限；null 跟随输出刷新率，内部/远端窗口返回 undefined */
    windowFrameRate(handle: MWinId): number | null | undefined {
        if (internalWindows.has(handle) || !server.server.windows.get(handle)) return undefined;
        const screen = this.win2Screen.get(handle);
        if (!screen) return undefined;
        return this.appliedFrameRates.has(handle)
            ? this.appliedFrameRates.get(handle)
            : this.targetWindowFrameRate(handle, screen);
    }

    private syncWindowFrameRates() {
        let changed = false;
        for (const [handle, screen] of this.win2Screen) {
            // 桌面内部窗口没有 Wayland surface，不需要也不能下发帧率
            if (internalWindows.has(handle) || !server.server.windows.get(handle)) continue;
            const fps = this.targetWindowFrameRate(handle, screen);
            if (this.appliedFrameRates.get(handle) === fps) continue;
            this.appliedFrameRates.set(handle, fps);
            server.server.notify("window.setFrameRate", handle, fps);
            changed = true;
        }
        for (const handle of this.appliedFrameRates.keys()) {
            if (!this.win2Screen.has(handle)) {
                this.appliedFrameRates.delete(handle);
                changed = true;
            }
        }
        if (changed) notifyDesktopViewChanged();
    }

    /** 共享窗口可能已经移到远端显示器、不在本地屏上，此时直接下发帧率上限 */
    setStreamingFrameRate(handle: MWinId, fps: number | null): void {
        if (fps === null) this.streamingFrameRates.delete(handle);
        else this.streamingFrameRates.set(handle, fps);
        if (!this.win2Screen.has(handle)) {
            this.appliedFrameRates.set(handle, fps);
            server.server.notify("window.setFrameRate", handle, fps);
            return;
        }
        this.syncWindowFrameRates();
    }

    screenOf(winid: MWinId) {
        return this.win2Screen.get(winid);
    }

    /** 按 id 找虚拟屏（ScreenPort 适配用） */
    screenById(id: ScreenId): ViewScreen | undefined {
        return this.screens.find((s) => s.id === id);
    }

    /** 当前虚拟屏最上层的窗口；空桌面/启动台没有窗口 */
    currentWinId() {
        return topWin(this.currentScreen());
    }

    /** 视图状态（当前屏/总览）变化后回调，用来同步全屏时工具栏的避让 */
    setChromeCallback(cb: () => void) {
        this.chromeCallback = cb;
    }

    /** 手势中两轴每帧变化时回调，不重排窗口，只让工具栏跟随偏移立刻显示/隐藏 */
    setChromeProgressCallback(cb: () => void) {
        this.chromeProgressCallback = cb;
    }

    /** 工具栏在 stage 内的占位；总览 grid 和搜索栏会用它避开工具栏 */
    setChromeInsets(insets: { top: number; bottom: number; left: number; right: number }) {
        const prev = this.chromeInsets;
        if (
            prev.top === insets.top &&
            prev.bottom === insets.bottom &&
            prev.left === insets.left &&
            prev.right === insets.right
        )
            return;
        this.chromeInsets = { ...insets };
        this.launcher?.setTopInset(insets.top);
        // 总览 grid 和搜索栏都依赖 insets；当前就在预览里时要立刻重排
        this.applyAxes();
    }

    setStageSize(width: number, height: number) {
        if (width <= 0 || height <= 0) return;
        if (Math.abs(width - this.stageWidth) < 0.5 && Math.abs(height - this.stageHeight) < 0.5) return;
        this.stageWidth = width;
        this.stageHeight = height;
        this.launcher?.setStageSize(height);
        this.cancelGesture();
        this.render(false);
    }

    private createScreen(kind: "empty" | "launchpad" | "app" | "pinned", startFrom?: ViewTransform) {
        const id = `view-${this.nextId++}`;
        const el = createScreenEl(id, () => {
            if (this.overviewActive) this.selectFromOverview(id);
        });
        const start = startFrom ? { ...startFrom } : { x: this.stageWidth, y: 0, scale: 1, opacity: 1, blur: 0 };
        const gear = createAnimationGear<ViewTransform>(start, { transition: SCREEN_TRANSITION });
        const screen: ViewScreen = {
            id,
            winIds: [],
            empty: kind === "empty",
            launchpad: kind === "launchpad",
            pinned: kind === "pinned",
            used: 0,
            el,
            gear,
            visual: { ...start },
            target: { ...start },
            pullMode: "tracked",
        };
        // 从指定位置出现时先把 DOM 放到那里，避免第一帧从错误位置闪一下
        applyScreenTransform(el, start);
        gear.setUpdateCallback((value) => {
            // visual 的唯一写入口：gear 的当前值镜像到缓存，供只读方（面板插值、窗口槽）逐帧取
            screen.visual = value;
            applyScreenTransform(el, value);
            this.renderWindowSlots();
            this.refreshOverviewReparentedRaster(value);
            this.applyPanel();
        });
        el.on("pointerdown", (e) => this.beginOverviewCardDrag(e, screen));
        return screen;
    }

    private createEmptyScreen() {
        const screen = this.createScreen("empty");
        // 空桌面始终在启动台左边
        const launchpadIndex = this.screens.findIndex((s) => s.launchpad);
        if (launchpadIndex >= 0) this.screens.splice(launchpadIndex, 0, screen);
        else this.screens.push(screen);
        return screen;
    }

    private createLaunchpadScreen() {
        const screen = this.createScreen("launchpad");
        this.screens.push(screen);
        return screen;
    }

    /** 启动动画先占一个应用屏；窗口创建后通过 attachWindowToScreen 绑定 */
    addPendingAppScreen() {
        this.cancelGesture();
        const screen = this.createAppScreen();
        this.setOverview(false, false);
        this.setFocusById(screen.id, true);
        this.scheduleReorder();
        this.render(true);
        return screen;
    }

    /** 把真实窗口绑到启动动画预先创建的应用屏；选项供原地转换的待拉取 mask 用 */
    attachWindowToScreen(
        winid: MWinId,
        screen: ViewScreen,
        options: { focus?: boolean; used?: boolean; keepOverview?: boolean } = {},
    ) {
        this.cancelGesture();
        screen.empty = false;
        if (!screen.winIds.includes(winid)) screen.winIds.push(winid);
        if (options.used !== false) screen.used = ++this.usedSeq;
        this.win2Screen.set(winid, screen);
        // 待拉取 mask 可能只是在总览里原地换内容，不能把总览一起关掉
        if (!options.keepOverview) this.setOverview(false, false);
        if (options.focus !== false) this.setFocusById(screen.id, true);
        this.scheduleReorder();
        this.render(options.focus !== false);
        return screen;
    }

    /**
     * 待拉取远端窗口占一张新屏，插在待拉取屏组的最右端（整体仍在所有应用屏左边）。
     * 不切屏、不聚焦、不动画，避免远端列表变化打断本机操作。
     */
    addPendingWindowScreen(winid: MWinId) {
        this.cancelGesture();
        const screen = this.createScreen("app");
        const anchor = this.currentId;
        let index = this.screens.findIndex((s) => !s.pendingRemote);
        if (index < 0) index = this.screens.length;
        screen.pendingRemote = true;
        screen.used = 0;
        screen.winIds.push(winid);
        this.win2Screen.set(winid, screen);
        this.screens.splice(index, 0, screen);
        this.setFocusById(anchor, false);
        this.render(false);
        return screen;
    }

    /**
     * 自动拉取的远端窗口占一张后台屏：排在待拉取屏之后、常规屏之前，
     * 不切屏、不聚焦、不动画，也不进最近使用排序；用户真正停留在它上面后才转成常规屏。
     */
    addBackgroundWindowScreen(winid: MWinId) {
        this.cancelGesture();
        const screen = this.createScreen("app");
        const anchor = this.currentId;
        screen.background = true;
        screen.used = ++this.usedSeq;
        screen.winIds.push(winid);
        this.win2Screen.set(winid, screen);
        // 屏序不变量：[待拉取…][后台…][常规…][置顶][空桌面][启动台]。
        // 待拉取屏可能刚被提升、还没重排到位，所以按最后一个待拉取屏定位。
        let index = -1;
        for (let i = this.screens.length - 1; i >= 0; i--) {
            if (this.screens[i].pendingRemote) {
                index = i + 1;
                break;
            }
        }
        if (index < 0) {
            index = this.screens.findIndex(
                (s) => !s.pendingRemote && !s.background && !s.pinned && !s.empty && !s.launchpad,
            );
        }
        if (index < 0) index = this.specialScreenIndex();
        this.screens.splice(index, 0, screen);
        this.setFocusById(anchor, false);
        this.render(false);
        this.scheduleReorder();
        return screen;
    }

    /** 待拉取屏拉取后转为普通屏：进入最近使用排序 */
    promotePendingScreen(screen: ViewScreen) {
        if (!screen.pendingRemote) return;
        screen.pendingRemote = false;
        screen.background = false;
        screen.used = ++this.usedSeq;
        this.scheduleReorder();
    }

    /** 镜像被别的设备接管/取消订阅：退回待拉取屏，重新排到最旧一端 */
    demotePendingScreen(screen: ViewScreen) {
        if (screen.pendingRemote) return;
        screen.pendingRemote = true;
        screen.background = false;
        screen.used = 0;
        if (this.currentId === screen.id) this.blurAll();
        this.scheduleReorder();
    }

    /** 托盘面板关闭时回收没有窗口的应用屏 */
    discardPendingScreen(screen: ViewScreen) {
        if (screen.winIds.length > 0) return;
        this.removeScreen(screen);
    }

    /**
     * 新窗口占用右侧的空桌面；空桌面自动补到最右。
     * 有父窗口时子窗口不占屏，直接挂到父窗口所在的屏上。
     * `focus: false` 用于后台屏上的子窗口：不切屏、不关预览。
     */
    addWindowScreen(winid: MWinId, parent?: MWinId, options: { focus?: boolean } = {}) {
        this.cancelGesture();
        const parentScreen = parent === undefined ? undefined : this.win2Screen.get(parent);
        if (parentScreen) {
            this.win2Screen.set(winid, parentScreen);
            if (options.focus !== false) {
                // 子窗口出现时把视图切到父窗口所在屏（它可能在其他虚拟屏上）
                this.setOverview(false, false);
                this.setFocusById(parentScreen.id, true);
                this.render(true);
            } else {
                this.render(false);
            }
            return parentScreen;
        }
        let empty = this.screens.find((s) => s.empty);
        if (!empty) empty = this.createEmptyScreen();
        empty.empty = false;
        if (!empty.winIds.includes(winid)) empty.winIds.push(winid);
        empty.used = ++this.usedSeq;
        this.win2Screen.set(winid, empty);
        // 占用空桌面后就地转成应用屏：挪回应用屏区末端，保持屏序不变量
        const from = this.screens.indexOf(empty);
        if (from >= 0) this.screens.splice(from, 1);
        this.screens.splice(this.specialScreenIndex(), 0, empty);
        this.createEmptyScreen();
        this.setOverview(false, false);
        this.setFocusById(empty.id, true);
        this.scheduleReorder();
        this.render(true);
        return empty;
    }

    /**
     * 屏序不变量：[应用屏（含待拉取）…][置顶屏][空桌面][启动台]。
     * 新应用屏/置顶屏一律插在特殊屏（置顶屏、空桌面、启动台）之前，与最近使用重排的结果一致；
     * 置顶窗口的固定覆盖以置顶卡片为界，应用屏一旦越过置顶屏就会被当成空桌面一侧。
     */
    private specialScreenIndex() {
        const index = this.screens.findIndex((s) => s.pinned || s.empty || s.launchpad);
        return index >= 0 ? index : this.screens.length;
    }

    /** 在应用屏区末端（置顶屏/空桌面/启动台之前）插一张新的应用屏；`atIndex` 用于退出置顶时原地换成普通屏 */
    private createAppScreen(startFrom?: ViewTransform, atIndex?: number) {
        const screen = this.createScreen("app", startFrom);
        const index =
            atIndex === undefined ? this.specialScreenIndex() : Math.max(0, Math.min(atIndex, this.screens.length));
        this.screens.splice(index, 0, screen);
        screen.used = ++this.usedSeq;
        return screen;
    }

    /** 在空桌面左边插一张置顶窗口专用屏 */
    private createPinnedScreen(startFrom?: ViewTransform) {
        const screen = this.createScreen("pinned", startFrom);
        this.screens.splice(this.specialScreenIndex(), 0, screen);
        screen.used = ++this.usedSeq;
        return screen;
    }

    /** 全局模式下切换窗口的置顶状态；进入/退出都不退出预览 */
    togglePinnedWindow(winid: MWinId) {
        if (!this.overviewActive) return;
        const screen = this.win2Screen.get(winid);
        if (!screen) return;
        if (screen.pinned) this.unpinWindow(winid);
        else this.pinWindow(winid);
    }

    /** 把窗口放进共用的置顶屏；放不下（覆盖超限）时不加入 */
    private pinWindow(winid: MWinId) {
        const source = this.win2Screen.get(winid);
        if (!source || source.pendingRemote) return;
        this.cancelGesture();
        let target = this.pinnedScreen;
        const created = target === undefined;
        if (!target) target = this.createPinnedScreen(source.visual);
        if (!this.moveWindowToScreen(winid, target, undefined, true)) {
            if (created) this.removeScreen(target);
            return;
        }
        this.render(true);
    }

    /** 退出置顶：窗口原地换成新的应用屏，置顶屏回收，预览保持打开 */
    private unpinWindow(winid: MWinId) {
        const source = this.win2Screen.get(winid);
        if (!source?.pinned) return;
        this.cancelGesture();
        const sourceIndex = this.screens.indexOf(source);
        const target = this.createAppScreen(source.visual, sourceIndex >= 0 ? sourceIndex : undefined);
        if (!this.moveWindowToScreen(winid, target)) {
            this.removeScreen(target);
            return;
        }
        this.render(true);
    }

    /**
     * 把窗口移到另一张虚拟屏。目标屏放不下（覆盖超限）时返回 false，窗口留在原屏。
     * 目标屏是空桌面时，它会变成应用屏，并在右边补一个新的空桌面。
     * `allowPinned` 只给置顶流程用：普通移动/拖放不能把窗口放进置顶屏。
     */
    moveWindowToScreen(winid: MWinId, target: ViewScreen, at?: { x: number; y: number }, allowPinned = false): boolean {
        const source = this.win2Screen.get(winid);
        if (!source || source.pendingRemote || source === target || target.launchpad || target.pendingRemote)
            return false;
        if (target.pinned && !allowPinned) return false;
        const el = windowElement(winid);
        const width = el?.offsetWidth ?? 0;
        const height = el?.offsetHeight ?? 0;
        const oldLeft = el?.offsetLeft ?? 0;
        const oldTop = el?.offsetTop ?? 0;
        // 全局拖放时用指针位置当落点，否则沿用窗口原来的屏内位置
        const area = windowManager.workArea();
        const minX = area.left;
        const minY = area.top;
        const maxX = Math.max(minX, area.left + area.width - width);
        const maxY = Math.max(minY, area.top + area.height - height);
        const spot = this.findFreeSpot(target, winid, {
            x: Math.min(Math.max(minX, at?.x ?? oldLeft), maxX),
            y: Math.min(Math.max(minY, at?.y ?? oldTop), maxY),
            w: width,
            h: height,
        });
        if (!spot) return false;

        const wasEmpty = target.empty;
        if (wasEmpty) target.empty = false;

        const index = source.winIds.indexOf(winid);
        if (index >= 0) source.winIds.splice(index, 1);
        this.win2Screen.set(winid, target);
        if (!target.winIds.includes(winid)) target.winIds.push(winid);
        target.used = ++this.usedSeq;
        this.moveWindowStackToScreen(winid, target);
        const moved = windowElement(winid);
        if (moved) {
            moved.style.left = `${Math.round(spot.x)}px`;
            moved.style.top = `${Math.round(spot.y)}px`;
            moveChildWindows(winid, Math.round(spot.x) - oldLeft, Math.round(spot.y) - oldTop);
        }
        if (wasEmpty) this.createEmptyScreen();
        if (source.winIds.length === 0 && !source.empty && !source.launchpad) {
            this.removeScreen(source, target);
        }
        this.setFocusById(target.id, !this.overview);
        if (this.overview) {
            // 预览里屏幕还缩放着，窗口会在缩小状态下重新绘制；退出预览后要再挂一次
            overviewReparentedWindows.add(winid);
        }
        this.focusWin(winid);
        this.scheduleReorder();
        this.render(true);
        return true;
    }

    /**
     * 把窗口挪到一张新的应用屏。`force` 为 true 时即使独占一屏也换屏；
     * 否则只在源屏还有其它窗口时换屏。
     */
    moveWindowToNewScreen(winid: MWinId, force = false): ViewScreen | undefined {
        const source = this.win2Screen.get(winid);
        if (!source || (!force && source.winIds.length <= 1)) return undefined;
        // 启动流程占着的窗口由启动收尾决定落屏；现在换屏会连启动面板一起搬走
        if (inLaunchFlow(winid)) return undefined;
        const target = this.createAppScreen();
        if (!this.moveWindowToScreen(winid, target)) {
            this.removeScreen(target);
            return undefined;
        }
        return target;
    }

    private moveWindowStackToScreen(winid: MWinId, target: ViewScreen) {
        // DOM 不搬：每个窗口的舞台槽自己换屏，这里只同步逻辑归属
        for (const [child, parent] of windowParents) {
            if (parent !== winid) continue;
            this.win2Screen.set(child, target);
            this.moveWindowStackToScreen(child, target);
        }
    }

    private findFreeSpot(screen: ViewScreen, winid: MWinId, rect: ScreenRect): ScreenRect | undefined {
        const area = windowManager.workArea();
        const minX = area.left;
        const minY = area.top;
        const maxX = area.left + area.width;
        const maxY = area.top + area.height;
        const fits = (x: number, y: number) =>
            x >= minX &&
            y >= minY &&
            // 窗口本身比可用区还大时允许溢出，只保证左上角在可用区内
            (rect.w > area.width || x + rect.w <= maxX) &&
            (rect.h > area.height || y + rect.h <= maxY) &&
            !rectOverlapsTooMuch(screen, winid, { x, y, w: rect.w, h: rect.h });
        if (fits(rect.x, rect.y)) return rect;
        const cx = Math.round(minX + (area.width - rect.w) / 2);
        const cy = Math.round(minY + (area.height - rect.h) / 2);
        if (fits(cx, cy)) return { x: cx, y: cy, w: rect.w, h: rect.h };
        const step = 48;
        for (let y = minY; y <= maxY - rect.h; y += step) {
            for (let x = minX; x <= maxX - rect.w; x += step) {
                if (fits(x, y)) return { x, y, w: rect.w, h: rect.h };
            }
        }
        return undefined;
    }

    /**
     * 给正在 resize 的窗口找一个覆盖冲突最少的层序。
     * 返回插入位置（0 最底，others.length 最顶）；没有任何零冲突层序时返回 undefined。
     */
    chooseOrderForRect(winid: MWinId, rect: ScreenRect): number | undefined {
        const screen = this.win2Screen.get(winid);
        if (!screen) return 0;
        const others = screen.winIds.filter((id) => id !== winid);
        const rects = new Map<MWinId, ScreenRect>();
        for (const id of others) {
            const other = windowLocalRect(id);
            if (other) rects.set(id, other);
        }
        let bestIndex = 0;
        let bestScore = Number.POSITIVE_INFINITY;
        for (let k = 0; k <= others.length; k++) {
            let score = 0;
            // 窗口在下面这些窗口之上：窗口压住它们
            for (let j = 0; j < k; j++) {
                const other = rects.get(others[j]);
                if (other && coveredRatio(rect, other) > OVERLAP_LIMIT) score++;
            }
            // 窗口在上面这些窗口之下：它们合计压住窗口
            const covered: ScreenRect[] = [];
            for (let j = k; j < others.length; j++) {
                const other = rects.get(others[j]);
                if (!other) continue;
                const x1 = Math.max(rect.x, other.x);
                const y1 = Math.max(rect.y, other.y);
                const x2 = Math.min(rect.x + rect.w, other.x + other.w);
                const y2 = Math.min(rect.y + rect.h, other.y + other.h);
                if (x2 > x1 && y2 > y1) covered.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
            }
            if (covered.length > 0 && unionArea(covered) / Math.max(1, rect.w * rect.h) > OVERLAP_LIMIT) {
                score++;
            }
            if (score < bestScore) {
                bestScore = score;
                bestIndex = k;
            }
        }
        return bestScore === 0 ? bestIndex : undefined;
    }

    /** 把窗口放到指定的层序位置，并同步舞台槽层序 */
    applyWinOrder(winid: MWinId, index: number) {
        const screen = this.win2Screen.get(winid);
        if (!screen) return;
        const others = screen.winIds.filter((id) => id !== winid);
        const next = [...others.slice(0, index), winid, ...others.slice(index)];
        if (next.every((id, i) => screen.winIds[i] === id)) return;
        screen.winIds = next;
        this.renderWindowSlots();
    }

    /**
     * 预览把屏缩小后，期间搬到这张屏的窗口是按缩小尺寸绘制/栅格化的；
     * 屏回到 1x 后重新挂一次元素，让它们按当前缩放重新栅格化（否则顶栏文字会发虚）。
     */
    private refreshOverviewReparentedRaster(value: ViewTransform) {
        if (this.overview || Math.abs(value.scale - 1) > 0.001) return;
        let dirty = false;
        for (const winid of overviewReparentedWindows) {
            const el = windowElement(winid);
            const slot = el ? windowSlots.get(el) : undefined;
            if (!el || !slot) continue;
            // 重新 append 一次，让缩小期间栅格化的内容按 1x 重新绘制
            slot.add(el);
            overviewReparentedWindows.delete(winid);
            dirty = true;
        }
        if (dirty) this.renderWindowSlots();
    }

    private suppressOverviewClickUntil = 0;

    /** 全局预览里拖动卡片：把这张屏最上层的窗口拖到指针下的另一张屏 */
    private beginOverviewCardDrag(e: PointerEvent, source: ViewScreen) {
        if (
            !this.overviewActive ||
            e.button !== 0 ||
            source.launchpad ||
            source.pinned ||
            source.pendingRemote ||
            source.winIds.length === 0
        )
            return;
        if (
            (e.target as HTMLElement | null)?.closest(
                "[data-desktop-ui='window-close'], [data-desktop-ui='window-pin'], [data-desktop-ui='window-unsubscribe']",
            )
        )
            return;
        const startX = e.clientX;
        const startY = e.clientY;
        let moved = false;
        let target: ViewScreen | undefined;
        const clearHighlight = () => {
            for (const screen of this.screens) screen.el.el.removeAttribute("data-drop-target");
        };
        const onMove = (ev: PointerEvent) => {
            if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
            moved = true;
            target = this.screenAtPoint(ev.clientX, ev.clientY, source);
            for (const screen of this.screens) {
                screen.el.el.toggleAttribute("data-drop-target", screen === target);
            }
        };
        const cleanup = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
        };
        const onUp = (ev: PointerEvent) => {
            cleanup();
            clearHighlight();
            if (!moved) return;
            this.suppressOverviewClickUntil = performance.now() + 250;
            if (ev.type === "pointercancel" || !target) return;
            const winid = topWin(source);
            if (!winid) return;
            // 目标卡片的视觉矩形换算回屏内坐标；窗口中心跟随松手位置
            const rect = target.el.el.getBoundingClientRect();
            const stageWidth = windowEl.el.offsetWidth;
            const stageHeight = windowEl.el.offsetHeight;
            const scaleX = rect.width / Math.max(1, stageWidth);
            const scaleY = rect.height / Math.max(1, stageHeight);
            const el = windowElement(winid);
            const width = el?.offsetWidth ?? 0;
            const height = el?.offsetHeight ?? 0;
            this.moveWindowToScreen(winid, target, {
                x: (ev.clientX - rect.left) / Math.max(0.0001, scaleX) - width / 2,
                y: (ev.clientY - rect.top) / Math.max(0.0001, scaleY) - height / 2,
            });
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
    }

    private screenAtPoint(x: number, y: number, exclude?: ViewScreen) {
        let best: ViewScreen | undefined;
        let bestZ = Number.NEGATIVE_INFINITY;
        for (const screen of this.screens) {
            if (screen === exclude || screen.launchpad || screen.pinned || screen.pendingRemote) continue;
            const rect = screen.el.el.getBoundingClientRect();
            if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) continue;
            const z = Number(screen.el.el.style.zIndex) || 0;
            if (z > bestZ) {
                bestZ = z;
                best = screen;
            }
        }
        return best;
    }

    /**
     * 父子关系变化（`window.changed` 的 parent 差分）：
     * 子窗口搬到父窗口的屏，或取消父关系后重新占一个空桌面。
     * 只调整视图数据；元素搬动由调用方按返回的屏去做。
     */
    reparentWindow(winid: MWinId, parent: MWinId | undefined): ViewScreen | undefined {
        const screen = this.win2Screen.get(winid);
        const parentScreen = parent === undefined ? undefined : this.win2Screen.get(parent);
        if (parentScreen !== undefined) {
            if (screen !== undefined && screen !== parentScreen) {
                this.detachFromScreen(winid, screen, parentScreen);
            }
            this.win2Screen.set(winid, parentScreen);
            return parentScreen;
        }
        if (screen?.winIds.includes(winid)) return screen;
        return this.addWindowScreen(winid);
    }

    /** 把顶层窗口从屏里摘掉；屏空了就回收。子窗口的映射由调用方维护。 */
    private detachFromScreen(winid: MWinId, screen: ViewScreen, fallback?: ViewScreen) {
        const index = screen.winIds.indexOf(winid);
        if (index >= 0) screen.winIds.splice(index, 1);
        this.win2Screen.delete(winid);
        if (screen.winIds.length === 0 && !screen.empty && !screen.launchpad) {
            this.removeScreen(screen, fallback);
        }
    }

    /** 撤掉一张虚拟屏；当前屏落到 fallback */
    private removeScreen(screen: ViewScreen, fallback?: ViewScreen) {
        this.cancelGesture();
        const index = this.screens.indexOf(screen);
        if (index < 0) return;
        const wasCurrent = screen.id === this.currentId;
        const anchor = this.currentId;
        for (const [other, mapped] of this.win2Screen) {
            if (mapped === screen) this.win2Screen.delete(other);
        }
        screen.gear.moveTo(screen.visual, 0);
        screen.el.remove();
        this.screens.splice(index, 1);
        if (wasCurrent) {
            const next = fallback ?? this.screens[Math.min(index, this.screens.length - 1)] ?? this.screens[0];
            if (next) {
                this.setFocusById(next.id, false);
                const top = topWin(next);
                if (top) this.focusWin(top);
                else this.blurAll();
            }
        } else {
            // 删除的屏在当前屏左边时，当前屏下标会左移；按 id 重新对齐
            this.setFocusById(anchor, false);
        }
        this.render(this.overview);
    }

    /**
     * 切到某个虚拟屏。缓冲期内 `screens` 的空间顺序不变，只改当前屏；
     * 到点后把当前屏记为一次使用，再按最近使用顺序重排。
     * 途经的屏不算使用，否则连续切几屏会把中间屏也算成更新的。
     */
    setCurrentScreen(id: string, animate = true, instantFocus = false) {
        const screen = this.screens.find((s) => s.id === id);
        if (!screen) return;
        this.cancelGesture();
        // 从全局模式选屏：focus 直接定位，不播放横向滑动；level 的出预览动画照常
        const instant = animate && (instantFocus || this.overviewGridMode);
        this.setFocusById(screen.id, animate && !instant);
        // setFocusById 的 0 时长轴回调会让聚焦面板按补差滑向新卡，这里再把它直接贴到目标卡片
        if (instant) this.applyPanel(true);
        const target = this.screenFocus(screen);
        if (target !== undefined) this.focusWin(target);
        else this.blurAll();
        this.scheduleReorder();
        this.render(animate);
    }

    /** 沿当前顺序跳到左边/右边的虚拟屏 */
    moveCurrent(delta: number, animate = true) {
        const index = this.currentIndex() + delta;
        const screen = this.screens[index];
        if (!screen) return;
        this.setCurrentScreen(screen.id, animate);
    }

    jumpToWin(winid: MWinId) {
        const screen = this.win2Screen.get(winid);
        if (!screen) return;
        // 搜索选中具体窗口：让它成为该屏记忆的焦点，setCurrentScreen 会按记忆聚焦
        screen.focusWindow = winid;
        const fromOverview = this.overviewActive;
        this.setOverview(false);
        this.setCurrentScreen(screen.id, true, fromOverview);
    }

    /** 搜索栏用：当前全部虚拟屏（含空桌面、启动台），按空间顺序 */
    listScreens() {
        return this.screens.map((screen) => {
            let title = "空桌面";
            let kind: "empty" | "launchpad" | "window" = "empty";
            let appid = "";
            if (screen.launchpad) {
                title = "启动台";
                kind = "launchpad";
            } else if (screen.winIds.length > 0) {
                kind = "window";
                const top = screen.winIds[screen.winIds.length - 1];
                title =
                    screen.winIds.length > 1
                        ? `${this.windowTitle(top)} +${screen.winIds.length - 1}`
                        : this.windowTitle(top);
                appid = internalWindows.has(top) ? "桌面窗口" : server.server.windows.get(top)?.appid || "";
            }
            return {
                id: screen.id,
                title,
                kind,
                appid,
                current: screen.id === this.currentId,
            };
        });
    }

    /** 搜索栏用：占着虚拟屏的窗口，包含设置、文件选择器等内部窗口 */
    listWindows() {
        const out: {
            handle: MWinId;
            title: string;
            appid: string;
            screenId: string;
            current: boolean;
            /** 互联设备窗口的本地镜像 */
            remote: boolean;
        }[] = [];
        for (const screen of this.screens) {
            for (const handle of screen.winIds) {
                const internal = internalWindows.get(handle);
                const info = internal ? undefined : server.server.windows.get(handle);
                out.push({
                    handle,
                    title: internal ? internal.title : info?.title || info?.appid || "窗口",
                    appid: internal ? "桌面窗口" : info?.appid || "",
                    screenId: screen.id,
                    current: screen.id === this.currentId,
                    remote: /^remote-(window|pending):/.test(handle),
                });
            }
        }
        return out;
    }

    /** 发布给 AI 的桌面布局快照；id 仍是本机 id，由发布器加设备前缀 */
    desktopViewSnapshot(): LocalDesktopView {
        const windows: LocalDesktopView["windows"] = [];
        const desktopPid = (globalThis as { process?: { pid?: number } }).process?.pid;
        const windowKind = (handle: MWinId): DesktopWindowKind => {
            if (pendingRemoteMaskByWindowId.has(handle)) return "pending-remote";
            if (handle.startsWith("remote-window:")) return "remote";
            if (internalWindows.has(handle)) return "internal";
            return "wayland";
        };
        for (const screen of this.screens) {
            for (const handle of screen.winIds) {
                const internal = internalWindows.get(handle);
                const info = internal ? undefined : server.server.windows.get(handle);
                const kind = windowKind(handle);
                const pid = kind === "internal" ? desktopPid : kind === "wayland" ? info?.pid : undefined;
                const frameRate = kind === "wayland" ? this.windowFrameRate(handle) : undefined;
                windows.push({
                    id: handle,
                    title: internal ? internal.title : info?.title || info?.appid || "窗口",
                    appId: internal ? "桌面窗口" : info?.appid || "",
                    kind,
                    ...(pid !== undefined ? { pid } : {}),
                    ...(frameRate !== undefined ? { frameRate } : {}),
                });
            }
        }
        const focusedRoot = this.focusHandle === undefined ? undefined : rootWindow(this.focusHandle);
        return {
            screens: this.screens.map((screen) => ({
                id: screen.id,
                kind: screen.launchpad ? "launchpad" : screen.empty ? "empty" : screen.pinned ? "pinned" : "workspace",
                windowIds: [...screen.winIds],
            })),
            windows,
            currentScreen: this.currentId,
            focusedWindow: focusedRoot !== undefined && this.win2Screen.has(focusedRoot) ? focusedRoot : null,
            locked: state.getState() === "lock",
        };
    }

    /** AI 聚焦动作：切到窗口所在虚拟屏并聚焦；置顶屏不切当前屏，锁屏时拒绝 */
    focusWindowFromRegistry(winid: MWinId) {
        if (state.getState() !== "normal") throw new Error("锁屏时不能聚焦窗口");
        const root = rootWindow(winid);
        if (pendingRemoteMaskByWindowId.has(root)) throw new Error("待拉取窗口还不能聚焦");
        if (!internalWindows.has(root) && !server.server.windows.get(root)) throw new Error("窗口还不存在");
        const screen = this.win2Screen.get(root);
        if (screen === undefined) throw new Error("窗口不存在");
        const fromOverview = this.overviewActive;
        this.setOverview(false);
        this.requestLauncherLevel(0);
        if (screen.pinned) {
            this.focusWin(root);
            return;
        }
        screen.focusWindow = root;
        this.setCurrentScreen(screen.id, true, fromOverview);
    }

    switchScreen(id: string) {
        const fromOverview = this.overviewActive;
        this.setOverview(false);
        this.setCurrentScreen(id, true, fromOverview);
    }

    /** Super+D：切到空桌面；已经在空桌面时回到最近使用的应用屏 */
    toggleEmptyScreen() {
        const empty = this.screens.find((s) => s.empty);
        if (!empty) return;
        if (this.currentId !== empty.id) {
            this.switchScreen(empty.id);
            return;
        }
        const previous = this.screens
            .filter((s) => !s.empty && !s.launchpad && !s.pinned && !s.pendingRemote)
            .sort((a, b) => b.used - a.used)[0];
        if (previous) this.switchScreen(previous.id);
    }

    private windowTitle(winid: MWinId) {
        if (internalWindows.has(winid)) return internalWindows.get(winid)?.title || "桌面窗口";
        const info = server.server.windows.get(winid);
        return info?.title || info?.appid || "窗口";
    }

    closeWin(winid: MWinId) {
        overviewReparentedWindows.delete(winid);
        const screen = this.win2Screen.get(winid);
        if (!screen) return undefined;
        // 子窗口只从父窗口的屏里摘掉自己：父窗口和虚拟屏都还在，焦点回到父窗口
        if (!screen.winIds.includes(winid)) {
            this.win2Screen.delete(winid);
            if (this.focusHandle === winid) {
                const parent = windowParents.get(winid);
                if (parent !== undefined) this.focusWin(parent);
                else this.blurAll();
            }
            return undefined;
        }
        this.cancelGesture();
        this.win2Screen.delete(winid);
        const winIndex = screen.winIds.indexOf(winid);
        screen.winIds.splice(winIndex, 1);
        // 随窗口一起消失的子窗口映射（只摘这棵子树，不影响同屏其它窗口）
        const removeChildren = (parent: MWinId) => {
            for (const [child, mappedParent] of windowParents) {
                if (mappedParent !== parent) continue;
                this.win2Screen.delete(child);
                removeChildren(child);
            }
        };
        removeChildren(winid);
        // 屏里还有别的窗口：只换焦点，不回收屏
        if (screen.winIds.length > 0) {
            if (this.focusHandle === winid) {
                const top = topWin(screen);
                if (top) this.focusWin(top);
                else this.blurAll();
            }
            this.applyAxes();
            return undefined;
        }

        const index = this.screens.indexOf(screen);
        const wasCurrent = screen.id === this.currentId;
        const anchor = this.currentId;
        screen.gear.moveTo(screen.visual, 0);
        screen.el.remove();
        this.screens.splice(index, 1);

        let next: ViewScreen | undefined;
        if (wasCurrent) {
            // 优先回上一个应用，没有就落到右边（通常是空桌面）
            next = this.screens[Math.min(index - 1, this.screens.length - 1)] ?? this.screens[0];
            if (next) {
                this.setFocusById(next.id, !this.overview);
                const top = topWin(next);
                if (top) this.focusWin(top);
                else this.blurAll();
                this.scheduleReorder();
            }
        } else {
            // 屏在当前屏左边时下标会左移
            this.setFocusById(anchor, false);
            if (this.focusHandle === winid) this.blurAll();
        }
        this.render(this.overview || wasCurrent);
        return next;
    }

    /**
     * 进入/退出全局预览。离散命令只改纵轴目标：
     * - 进入：搜索栏可见（稳定 n）走 n-t 直连，隐藏（h）走 n-h-t 线；
     * - 退出：t 是从直连进来的走 t-n，否则 t-h。
     */
    setOverview(on: boolean, animate = true) {
        if (this.overview === on) return;
        this.cancelGesture();
        if (on) {
            if (this.launcherRoute === "line") {
                const running = this.levelGear.getRunningAnimation();
                if (!running.isRunning && Math.abs(this.levelValue + 1) < 0.001) {
                    // 稳定在 n：切到直连，数值从 -1 映射到 0，搜索栏位置不变
                    this.switchLauncherRoute("direct");
                }
            }
            this.cancelReorder();
            cursor.setLocalShape(undefined);
            this.animateLevel(1, animate, () => this.finishLevelSettle(1));
        } else {
            if (this.launcherRoute === "line") {
                const running = this.levelGear.getRunningAnimation();
                if (this.tOrigin === "n" && !running.isRunning && Math.abs(this.levelValue - 1) < 0.001) {
                    this.switchLauncherRoute("direct");
                }
            }
            this.scheduleReorder();
            this.animateLevel(0, animate, () => this.finishLevelSettle(0));
        }
        this.syncOverviewChrome();
        this.render(animate);
    }

    toggleOverview() {
        this.setOverview(!this.overview);
    }

    /** 启动器路径切换时换算 level，保证搜索栏视觉不跳 */
    private switchLauncherRoute(next: LauncherRoute) {
        if (this.launcherRoute === next) return;
        if (next === "direct") {
            // 只从稳定 n（line -1）切过来；h(0) 不应走直连
            this.levelValue = clampNumber(this.levelValue, 0, 1);
            this.levelTarget = clampNumber(this.levelTarget, 0, 1);
        } else {
            // 直连只在 n/t 两个端点结算
            this.levelValue = this.levelValue >= 0.5 ? 1 : -1;
            this.levelTarget = this.levelTarget >= 0.5 ? 1 : -1;
        }
        this.launcherRoute = next;
        this.levelGear.moveTo({ v: this.levelValue }, 0);
        this.launcher?.setLevel(this.levelValue, next);
    }

    /** 纵轴落定：直连的临时数值折回 n-h-t 线，稳定态永远在线上 */
    private finishLevelSettle(target: number) {
        if (this.launcherRoute === "direct") {
            if (target >= 0.5) {
                this.tOrigin = "n";
                this.launcherRoute = "line";
                this.levelValue = 1;
                this.levelTarget = 1;
            } else {
                this.launcherRoute = "line";
                this.levelValue = -1;
                this.levelTarget = -1;
            }
            this.levelGear.moveTo({ v: this.levelValue }, 0);
            this.launcher?.setLevel(this.levelValue, this.launcherRoute);
        } else {
            this.levelValue = target;
            this.levelTarget = target;
            if (target >= 0.5) this.tOrigin = "h";
        }
        this.applyAxes();
        // 纵轴落定后再算一次工具栏：进入/退出全局预览后全屏状态可能变了
        this.chromeCallback?.();
        // 落回常规时焦点跟当前屏：总览/搜索里切过屏的在这里补，快速进出没走到 restore 的也覆盖。
        // 微任务延后到本轮结构变化（切屏/新窗口）都提交完，按最终的当前屏算
        if (this.levelTarget === 0) queueMicrotask(() => this.commitScreenFocus());
    }

    private syncOverviewChrome() {
        windowEl.el.toggleAttribute("data-overview", this.overviewActive);
    }

    private selectFromOverview(id: string) {
        if (performance.now() < this.suppressOverviewClickUntil) return;
        this.commitOverviewSelection(id);
    }

    /** 键盘确认预览里的聚焦屏：直接退出预览并切过去 */
    selectCurrentFromOverview() {
        this.commitOverviewSelection(this.currentId);
    }

    private commitOverviewSelection(id: string) {
        const screen = this.screens.find((s) => s.id === id);
        if (!screen) return;
        // 选中的卡片就是退出时要跟随的焦点屏；从全局模式选屏时 focus 直接定位，滑动交给出预览动画
        this.setOverview(false);
        this.setCurrentScreen(screen.id, true, true);
    }

    /**
     * 预览里用键盘左右移动聚焦面板。
     * 预览完全展开时搜索栏接管键盘，这里只改焦点轴，不把客户端焦点抢回来。
     */
    moveOverviewFocus(delta: number) {
        if (!this.overviewActive) {
            this.moveCurrent(delta);
            return;
        }
        const index = clampNumber(this.currentIndex() + delta, 0, Math.max(0, this.screens.length - 1));
        const screen = this.screens[index];
        if (!screen || index === this.currentIndex()) return;
        this.cancelGesture();
        this.setFocusById(screen.id, true);
        this.render(true);
    }

    /**
     * 手势/滚轮驱动起手，接管横轴（`wheel` 模式只接管横轴，纵轴保持命令落点）。
     * 三指起手优先于滚轮：滚轮驱动中起三指，先按最近屏落定滚轮的中间值再接手。
     */
    startGesture(mode: "swipe" | "wheel" = "swipe") {
        if (this.gesture?.mode === "wheel" && mode === "swipe") this.endGesture();
        // 预览里也允许起手，用来识别三指下滑退出
        if (this.gesture || (!this.overview && this.screens.length < 2)) return false;
        // 起手清掉上一次导航的在途重排定时器：两轴交给手势后不能被瞬拉，松手/命令重新计时
        this.cancelReorder();
        // 横轴以命令目标为基准：切屏动画没结束时起手，不把“当前屏”停在半路
        this.focusValue = this.focusTarget;
        this.focusGear.moveTo({ v: this.focusTarget }, 0);
        if (mode === "swipe") {
            // 纵轴从当前视觉接管：进行中的预览/搜索动画不跳到终点，手势沿当前路径继续
            this.levelGear.moveTo({ v: this.levelValue }, 0);
        }
        windowEl.el.toggleAttribute("data-gesture", true);
        this.gesture = {
            mode,
            startLevel: this.levelValue,
            startFocus: this.focusValue,
            totalX: 0,
            totalY: 0,
        };
        return true;
    }

    /** 把纵向位移换算成连续模式坐标，跨过 0 后改用搜索栏的行程；dy 已去死区 */
    private levelFromSwipe(startLevel: number, dy: number) {
        let level = clampNumber(startLevel, -1, 1);
        let remain = -dy; // 正数向上
        const upDistance = this.overviewSwipeDistance();
        const downDistance = this.launcherSwipeDistance();
        // 最多跨两段：[-1,0] 与 [0,1]
        for (let segment = 0; segment < 2 && remain !== 0; segment++) {
            const up = remain > 0;
            const useOverviewDistance = up ? level >= 0 : level > 0;
            const distance = useOverviewDistance ? upDistance : downDistance;
            const boundary = up ? (level >= 0 ? 1 : 0) : level > 0 ? 0 : -1;
            const need = Math.abs(boundary - level) * distance;
            if (Math.abs(remain) <= need) {
                level += remain / distance;
                remain = 0;
                break;
            }
            remain -= Math.sign(remain) * need;
            level = boundary;
            if ((up && level >= 1) || (!up && level <= -1)) {
                level = up ? 1 : -1;
                break;
            }
        }
        return clampNumber(level, -1, 1);
    }

    /** 直连被手势接管时 level 直接是 0..1，不再有负半段 */
    private levelFromDirectSwipe(startLevel: number, dy: number) {
        const travel = this.overviewSwipeDistance();
        return clampNumber(startLevel - dy / travel, 0, 1);
    }

    private overviewSwipeDistance() {
        return Math.max(120, this.stageHeight * OVERVIEW_SWIPE_DISTANCE);
    }

    private launcherSwipeDistance() {
        return Math.max(100, this.stageHeight * LAUNCHER_SWIPE_DISTANCE);
    }

    /** 轴起点死区：净位移先扣掉 `GESTURE_AXIS_DEADZONE`，三指手势和滚轮切屏同口径 */
    private axisAfterDeadzone(total: number) {
        return Math.sign(total) * Math.max(0, Math.abs(total) - GESTURE_AXIS_DEADZONE);
    }

    /** 横轴位移（CSS px）换算成屏下标步长；三指手势和滚轮切屏同口径 */
    private focusStepsFromPx(px: number) {
        return (px * gestureSwitchGain) / Math.max(1, this.stageWidth);
    }

    /**
     * 横轴的唯一写入口：三指手势和滚轮切屏共用。
     * 横轴在常规和预览里实时改选中屏；搜索叠加里仍松手才提交。
     * 桌面（搜索栏/总览/锁屏）已经接管键盘时只改选择，不抢客户端焦点。
     */
    private driveFocus(focus: number) {
        focus = clampNumber(focus, 0, Math.max(0, this.screens.length - 1));
        this.focusValue = focus;
        // 0 时长写值；applyAxes 在回调里读到新值
        this.focusGear.moveTo({ v: focus }, 0);
        const nextIndex = clampNumber(Math.round(focus), 0, this.screens.length - 1);
        if (this.levelValue >= 0 && nextIndex !== this.currentIndex()) {
            this.focusTarget = nextIndex;
            if (!this.overlayHeldKeys) {
                const target = this.screenFocus(this.screens[nextIndex]);
                if (target !== undefined) this.focusWin(target);
                else this.blurAll();
            }
        }
        // 驱动中 overviewProgress 已经变了：立刻让全屏工具栏响应，不等松手
        this.chromeProgressCallback?.();
    }

    moveGesture(dx: number, dy: number) {
        const gesture = this.gesture;
        if (gesture?.mode !== "swipe") return;
        gesture.totalX += dx;
        gesture.totalY += dy;
        const dX = this.axisAfterDeadzone(gesture.totalX);
        const dY = this.axisAfterDeadzone(gesture.totalY);

        const level =
            this.launcherRoute === "direct"
                ? this.levelFromDirectSwipe(gesture.startLevel, dY)
                : this.levelFromSwipe(gesture.startLevel, dY);
        this.levelValue = level;
        this.driveFocus(gesture.startFocus - this.focusStepsFromPx(dX));
        // 纵轴走 0 时长；applyAxes 会同时读到两个轴的新值
        this.levelGear.moveTo({ v: level }, 0);
    }

    /**
     * 滚轮切屏：滚动位移直接驱动横轴，可以停在中间值，抬手（`endGesture`）再吸附最近屏。
     * 方向沿用滚轮约定（正向 = 下一屏），位移换算与三指手势同口径。
     */
    moveWheelGesture(delta: number) {
        const gesture = this.gesture;
        if (gesture?.mode !== "wheel") return;
        gesture.totalX += delta;
        this.driveFocus(gesture.startFocus + this.focusStepsFromPx(this.axisAfterDeadzone(gesture.totalX)));
    }

    endGesture() {
        const gesture = this.gesture;
        if (!gesture) return;
        this.gesture = undefined;
        windowEl.el.toggleAttribute("data-gesture", false);

        // 横轴：松手按最近位置吸附；常规里 current 到这时才提交
        const targetFocus = clampNumber(Math.round(this.focusValue), 0, this.screens.length - 1);
        const targetScreen = this.screens[targetFocus];
        this.focusTarget = targetFocus;

        if (gesture.mode === "wheel") {
            // 滚轮驱动只接管横轴：纵轴保持命令落点，焦点/重排口径与松手一致
            if (this.levelTarget === 0) this.commitScreenFocus();
            if (this.levelTarget < 0.5) this.scheduleReorder();
            else if (!this.overview) this.cancelReorder();
            if (targetScreen) this.setFocusById(targetScreen.id, true);
            this.applyAxes();
            return;
        }

        // 纵轴：直线按 ±0.5 吸附到 n/h/t；直连只回 n/t
        const targetLevel =
            this.launcherRoute === "direct"
                ? this.levelValue >= 0.5
                    ? 1
                    : 0
                : this.levelValue >= 0.5
                  ? 1
                  : this.levelValue <= -0.5
                    ? -1
                    : 0;
        const wasOverview = this.overview;
        // 只有落回常规才提交 Wayland 焦点；总览/搜索里由搜索栏接管键盘，松手只改选择
        if (targetLevel === 0) this.commitScreenFocus();
        this.levelTarget = targetLevel;
        if (targetLevel >= 0.5) {
            if (!wasOverview) this.cancelReorder();
        } else {
            this.scheduleReorder();
        }
        this.syncOverviewChrome();

        this.animateLevel(targetLevel, true, () => this.finishLevelSettle(targetLevel));
        if (
            this.launcherRoute === "direct" &&
            !this.levelGear.getRunningAnimation().isRunning &&
            Math.abs(this.levelValue - targetLevel) < 0.001
        ) {
            this.finishLevelSettle(targetLevel);
        }
        if (targetScreen) this.setFocusById(targetScreen.id, true);
        this.applyAxes();
    }

    private cancelGesture() {
        const gesture = this.gesture;
        if (!gesture) return;
        this.gesture = undefined;
        windowEl.el.toggleAttribute("data-gesture", false);
        // 停在当前视觉，不跳到命令目标；后续 render/命令会从这里继续吸附
        this.levelGear.moveTo({ v: this.levelValue }, 0);
        this.focusGear.moveTo({ v: this.focusValue }, 0);
        this.launcher?.setLevel(this.levelValue, this.launcherRoute);
        this.applyAxes();
        // 起手清过定时器：手势被命令打断也要重新计时，否则这次停留就不会重排了
        this.scheduleReorder();
    }

    private scheduleReorder() {
        this.cancelReorder();
        this.reorderTimer = delay(reorderDelay, () => {
            this.reorderTimer = undefined;
            this.reorder();
        });
    }

    private cancelReorder() {
        if (this.reorderTimer !== undefined) {
            this.reorderTimer();
            this.reorderTimer = undefined;
        }
    }

    /** 缓冲到点：当前屏记为一次使用，按最近使用重排，不需要动画 */
    private reorder() {
        if (this.overview) return;
        // render(false) 会把两轴瞬拉到目标，两轴在飞时重排就是跳变：导航手势全程跟手
        // （0 时长写值检测不到 running，单列），启动器滑动等是轴动画。手势起手已清定时器，
        // 这里的手势分支是兜底（结构变化也可能在手势中途排上定时器）。其余时刻都能安全重排：
        // 当前屏视觉不动，焦点/光标按 id 与 grab 口径重映射，按住/拖拽/缩放不必让位
        if (
            this.gesture ||
            this.levelGear.getRunningAnimation().isRunning ||
            this.focusGear.getRunningAnimation().isRunning
        ) {
            this.scheduleReorder();
            return;
        }
        const current = this.currentScreen();
        const anchor = this.currentId;
        // 待拉取屏不算一次使用：没拉取的远端窗口始终停在最旧一端
        if (current && !current.pendingRemote) {
            current.used = ++this.usedSeq;
            // 用户真正停留到自动拉取的屏：转成常规屏，进入最近使用排序
            current.background = false;
        }
        const empty = this.screens.find((s) => s.empty);
        const pinned = this.screens.find((s) => s.pinned);
        const launchpad = this.screens.find((s) => s.launchpad);
        const rank = (screen: ViewScreen) => (screen.pendingRemote ? 0 : screen.background ? 1 : 2);
        const ordered = this.screens
            .filter((s) => !s.empty && !s.launchpad && !s.pinned)
            .toSorted((a, b) => rank(a) - rank(b) || a.used - b.used);
        // 置顶屏固定在空桌面左边，不参与最近使用重排
        if (pinned) ordered.push(pinned);
        if (empty) ordered.push(empty);
        if (launchpad) ordered.push(launchpad);
        const changed = ordered.some((s, i) => s !== this.screens[i]);
        this.screens = ordered;
        // 重排会改所有屏的下标；按 id 把 focus 对齐回同一张屏
        this.setFocusById(anchor, false);
        if (changed) this.render(false);
    }

    private normalTargets(focus = this.focusValue) {
        const targets = new Map<string, ViewTransform>();
        this.screens.forEach((screen, index) => {
            targets.set(screen.id, {
                x: (index - focus) * this.stageWidth,
                y: 0,
                scale: 1,
                opacity: 1,
                blur: 0,
            });
        });
        return targets;
    }

    /**
     * 总览 grid：所有虚拟屏都参与，新的从右往左、再从上往下铺。
     * 行列数按屏幕宽高比估算，卡片保持虚拟屏比例。
     */
    private overviewLayout(): OverviewLayout {
        const cards = this.screens.slice().reverse();
        const targets = new Map<string, ViewTransform>();
        const count = cards.length;
        if (count === 0) return { cards, targets, cols: 1, cardWidth: 0, cardHeight: 0, gap: 0 };

        const insets = this.chromeInsets;
        const aspect = this.stageWidth / this.stageHeight;
        const cols = clampNumber(Math.round(Math.sqrt(count * aspect)), 1, count);
        const rows = Math.ceil(count / cols);
        const padding = Math.max(12, Math.min(this.stageWidth, this.stageHeight) * 0.04);
        const gap = Math.min(OVERVIEW_GAP, padding);
        // 舞台始终铺满视口，工具栏占位不会缩小 stage，总览要自己让开工具栏
        const leftBound = insets.left;
        const topBound = insets.top;
        const availableWidth = Math.max(1, this.stageWidth - insets.left - insets.right);
        const availableHeight = Math.max(1, this.stageHeight - topBound - insets.bottom);
        const topInset = OVERVIEW_TOP_INSET;
        const gridAreaHeight = Math.max(1, availableHeight - topInset);
        const cellWidth = (availableWidth - padding * 2 - gap * (cols - 1)) / cols;
        const cellHeight = (gridAreaHeight - padding * 2 - gap * (rows - 1)) / rows;
        const scale = Math.max(0.03, Math.min(cellWidth / this.stageWidth, cellHeight / this.stageHeight));
        const cardWidth = this.stageWidth * scale;
        const cardHeight = this.stageHeight * scale;
        const gridWidth = cols * cardWidth + (cols - 1) * gap;
        const gridHeight = rows * cardHeight + (rows - 1) * gap;
        const left = leftBound + (availableWidth - gridWidth) / 2;
        const top = topBound + topInset + (gridAreaHeight - gridHeight) / 2;

        cards.forEach((screen, index) => {
            const row = Math.floor(index / cols);
            const gridCol = cols - 1 - (index % cols);
            targets.set(screen.id, {
                x: left + gridCol * (cardWidth + gap),
                y: top + row * (cardHeight + gap),
                scale,
                opacity: 1,
                blur: 0,
            });
        });
        return { cards, targets, cols, cardWidth, cardHeight, gap };
    }

    /**
     * 两轴 -> 屏 target -> 屏 gear 的唯一路径：手势跟手、按键/按钮的轴动画、松手吸附都走同一条。
     * 0.8 之前按 level/focus 逐帧线性跟踪，运动由两轴提供（0 时长跟位）；跨过 0.8 后每张屏用固定 200ms
     * 重排到 grid，之后不再跟随 level；拉回 0.8 以下时从当前视觉按上一动画剩余时间回线性（可打断）。
     * 停稳后的结构变化（新增/回收屏、置顶）才给 320ms 过渡。
     */
    private applyScreenLayout(instant = false) {
        const p = clampNumber(this.levelValue, 0, 1);
        const normal = this.normalTargets(this.focusValue);
        const layout = this.overviewLayout();
        const grid = layout.targets;
        const hidden = { x: -this.stageWidth * 2, y: 0, scale: 1, opacity: 0, blur: 0 };
        const handoff = OVERVIEW_GRID_HANDOFF;
        const gridScale = layout.cards.length > 0 ? layout.cardWidth / this.stageWidth : 1;
        const scale = 1 + (gridScale - 1) * Math.min(1, p / handoff);
        const rowScale = p < handoff ? scale : gridScale;
        const rowGap = OVERVIEW_GAP * (p < handoff ? Math.min(1, p * 4) : 1);
        const centerX = this.stageWidth / 2;
        const centerY = this.stageHeight / 2;
        // 手势或两轴动画在飞：按帧跟踪，运动由两轴提供；停稳后是结构变化，走 320ms
        const axesMoving =
            this.gesture !== undefined ||
            this.levelGear.getRunningAnimation().isRunning ||
            this.focusGear.getRunningAnimation().isRunning;

        for (const screen of this.screens) {
            const from = normal.get(screen.id) ?? hidden;
            const linear = {
                x: centerX + (from.x - centerX) * rowScale + (from.x / this.stageWidth) * rowGap,
                y: centerY + (from.y - centerY) * rowScale,
                scale: rowScale,
                opacity: from.opacity,
                blur: from.blur,
            };

            if (p >= handoff) {
                const target = grid.get(screen.id) ?? linear;
                if (instant) {
                    screen.pullMode = "grid";
                    screen.target = target;
                    screen.gear.moveTo(target, 0);
                    continue;
                }
                if (screen.pullMode !== "grid") {
                    // 过接力点：固定时长排成 grid，之后不再跟随 level
                    screen.pullMode = "grid";
                    screen.target = target;
                    screen.gear.moveTo(target, OVERVIEW_GRID_TRANSITION);
                    continue;
                }
                // grid 里结构变化（新增/回收屏、置顶）重新落位；level 变化不再跟随
                if (sameTransform(screen.target, target)) continue;
                screen.target = target;
                screen.gear.moveTo(target, SCREEN_TRANSITION);
                continue;
            }

            if (instant) {
                screen.pullMode = "tracked";
                screen.target = linear;
                screen.gear.moveTo(linear, 0);
                continue;
            }
            if (screen.pullMode === "grid") {
                // 从 grid 动画中途打断回线性：按上一帧剩余时间续接
                screen.pullMode = "linear";
                const running = screen.gear.getRunningAnimation();
                const rest = running.isRunning ? running.remainingTime : OVERVIEW_GRID_TRANSITION.duration;
                screen.target = linear;
                screen.gear.moveTo(linear, rest);
                continue;
            }
            if (screen.pullMode === "linear") {
                const running = screen.gear.getRunningAnimation();
                if (running.isRunning && running.remainingTime > 0) {
                    screen.target = linear;
                    screen.gear.moveTo(linear, running.remainingTime);
                    continue;
                }
            }
            screen.pullMode = "tracked";
            if (axesMoving) {
                screen.target = linear;
                screen.gear.moveTo(linear, 0);
                continue;
            }
            // 停稳布局：目标没变就不起新动画；视觉没跟上（动画被中止）才补一段
            const changed = !sameTransform(screen.target, linear);
            screen.target = linear;
            if (!changed && (screen.gear.getRunningAnimation().isRunning || sameTransform(screen.visual, linear)))
                continue;
            screen.gear.moveTo(linear, SCREEN_TRANSITION);
        }
    }

    /** 聚焦面板的位置从两张焦点卡片的当前视觉插值；缩放取卡片本身，不含面板外扩 */
    private focusCardTransform() {
        const p = clampNumber(this.focusValue, 0, this.screens.length - 1);
        const i0 = Math.floor(p);
        const i1 = Math.min(this.screens.length - 1, Math.ceil(p));
        const t = p - i0;
        const a = this.screens[i0].visual;
        const b = this.screens[i1].visual;
        return {
            x: a.x + (b.x - a.x) * t,
            y: a.y + (b.y - a.y) * t,
            scale: a.scale + (b.scale - a.scale) * t,
        };
    }

    /**
     * 置顶窗口的舞台坐标：
     * - 常规模式：固定覆盖在舞台上，不随虚拟屏滑动，但以置顶卡片为界——置顶卡片还在舞台
     *   右侧（工作区、置顶屏）时保持固定，滑向空桌面/启动台后跟随置顶卡片滑出视口；
     * - 离开常规后跟随聚焦面板（锚点同取面板与置顶卡片的较左者）；
     * - 进入 grid 后移动到自己的屏卡片。
     */
    private pinnedOverlayTransform(screen: ViewScreen): ViewTransform {
        const panel = this.focusCardTransform();
        const card = screen.visual;
        const t = clampNumber(this.pinnedCardMix, 0, 1);
        // 锚点取面板与置顶卡片的较左者：工作区上卡片在舞台右侧，锚点就是面板（固定覆盖）；
        // 空桌面/启动台上卡片滑到舞台左侧，锚点跟着卡片滑出
        const anchorX = Math.min(panel.x, card.x);
        return {
            x: anchorX + (card.x - anchorX) * t,
            y: panel.y + (card.y - panel.y) * t,
            scale: panel.scale + (card.scale - panel.scale) * t,
            opacity: 1,
            blur: 0,
        };
    }

    /**
     * 进出 grid 的跟随量一起走：置顶窗口离开聚焦面板落到自己的屏卡片，聚焦面板显隐。
     * 两者都不做独立动画，跟着 grid 的接力/回线动画。
     */
    private syncGridHandoff(instant: boolean) {
        // 与 grid 接力同一阈值：手势、按键、按钮都在 level 到 0.8 时发生
        const onCard = this.overviewLive;
        if (onCard === this.gridHandoffOn) return;
        this.gridHandoffOn = onCard;
        const target = onCard ? 1 : 0;
        if (instant) {
            this.pinnedCardMix = target;
            this.pinnedCardGear.moveTo({ v: target }, 0);
            this.focusPanelGear.moveTo({ opacity: target }, 0);
            return;
        }
        // 和 grid 重排动画同步：打断时按剩余时间续接
        const screen = this.pinnedScreen;
        const running = screen?.gear.getRunningAnimation();
        const duration = running?.isRunning ? Math.max(0, running.remainingTime) : OVERVIEW_GRID_TRANSITION.duration;
        this.pinnedCardGear.moveTo({ v: target }, duration);
        this.focusPanelGear.moveTo({ opacity: target }, duration);
    }

    /**
     * 聚焦面板位置从两张焦点卡片的当前视觉插值，跟着 grid 重排动画一起走。
     * 插值对象换人（屏回收、focus 下标瞬移）时位置会跳：把差值记进补差并 320ms 衰减，
     * 期间面板贴着目标走——屏回收时面板原地不动，卡片滑到它下面。
     */
    private applyPanel(instant = false) {
        if (!this.focusPanelEl || this.screens.length === 0) return;
        const value = this.focusCardTransform();
        const panelScale = value.scale * FOCUS_PANEL_SCALE;
        const target = {
            x: value.x - (this.stageWidth * (panelScale - value.scale)) / 2,
            y: value.y - (this.stageHeight * (panelScale - value.scale)) / 2,
            scale: panelScale,
        };
        const p = clampNumber(this.focusValue, 0, this.screens.length - 1);
        const i0 = Math.floor(p);
        const i1 = Math.min(this.screens.length - 1, Math.ceil(p));
        const anchor = `${this.screens[i0]?.id ?? ""}|${this.screens[i1]?.id ?? ""}|${this.screens.length}`;
        const reanchor = this.panelAnchor !== undefined && this.panelAnchor !== anchor;
        this.panelAnchor = anchor;
        const last = this.panelLastTarget;
        this.panelLastTarget = target;
        if (instant || this.gesture !== undefined || reanchor) {
            // 换锚点：面板保持已画位置，差值交给补差衰减；瞬时布局/手势直接贴住
            const keep = !instant && this.gesture === undefined && last !== undefined;
            const dx = keep ? this.panelOffset.dx + (last.x - target.x) : 0;
            const dy = keep ? this.panelOffset.dy + (last.y - target.y) : 0;
            const ds = keep ? this.panelOffset.ds + (last.scale - target.scale) : 0;
            this.panelOffsetGear.moveTo({ dx, dy, ds }, 0);
            if (keep) this.panelOffsetGear.moveTo({ dx: 0, dy: 0, ds: 0 }, SCREEN_TRANSITION);
        }
        this.writePanel();
    }

    /** 面板 DOM = 插值目标 + 补差；线宽/圆角跟着缩放走 */
    private writePanel() {
        const target = this.panelLastTarget;
        if (!target) return;
        const scale = Math.max(0.01, target.scale + this.panelOffset.ds);
        const border = FOCUS_PANEL_BORDER / scale;
        this.focusPanelEl.style({
            transform: `translate3d(${target.x + this.panelOffset.dx}px, ${
                target.y + this.panelOffset.dy
            }px, 0) scale(${scale})`,
            // 线宽按面板缩放逐帧补偿，再乘界面缩放：屏幕像素恒定，不随卡片缩小变细
            borderWidth: `calc(${border}px * var(--desktop-ui-scale, 1))`,
            // 圆角 = 线宽 + 原圆角：内圈圆角不被线宽吃掉，否则内角看着是直角
            borderRadius: `calc((${border}px + var(--window-radius, 18px) + 2px) * var(--desktop-ui-scale, 1))`,
        });
    }

    /**
     * 屏上窗口槽当前的 transform：与 renderWindowSlots 写 DOM 的判定链唯一
     * （置顶屏走置顶面板插值，其余跟屏的 visual）。命中检测用它合成窗口视口矩形，
     * 屏幕上窗口在哪，数据说它就在哪。
     */
    slotTransformOf(screen: ViewScreen): ViewTransform {
        if (screen.pinned) {
            const pinned = this.pinnedScreen;
            const overlay = pinned ? this.pinnedOverlayTransform(pinned) : undefined;
            if (overlay) return overlay;
        }
        return screen.visual;
    }

    /**
     * 窗口的舞台槽：每个窗口独立拿屏的 transform，不再继承屏 DOM。
     * 屏内坐标仍是布局真相，这里只把它们映射到舞台，并按屏分组分配 z。
     */
    renderWindowSlots() {
        const overviewVisual = this.overviewProgress > 0;
        const activeId = this.currentId;
        // 置顶窗口在所有窗口之上；它自己的卡片只是预览里的落点
        const slotBaseOf = (screen: ViewScreen) => {
            const base = overviewVisual ? (screen.id === activeId ? 2000 : 1000) : screen.id === activeId ? 1000 : 0;
            return screen.pinned ? 3000 : base;
        };
        const slotTops = new Map<string, number>();
        for (const screen of this.screens) {
            const slotBase = slotBaseOf(screen);
            let order = 0;
            for (const id of screen.winIds) {
                for (const stackId of windowStackOrder(id)) {
                    const el = windowElement(stackId);
                    const slot = el ? windowSlots.get(el) : undefined;
                    if (!slot) continue;
                    // 启动动画还没收尾：这段 transform 归 launch 所有
                    if (isWindowLaunching(stackId)) {
                        order++;
                        continue;
                    }
                    const frame = windowFrameOf(stackId);
                    if (slot.el.dataset.windowScreen !== screen.id) slot.data({ "window-screen": screen.id });
                    slot.el.toggleAttribute("data-pinned-window", screen.pinned === true);
                    applyScreenTransform(slot, this.slotTransformOf(screen));
                    // 换层过渡中仍停在飞入层，模糊到顶后才落回屏内层叠
                    const held = frame?.layerHold === true || this.launchHeld(stackId);
                    slot.style({ zIndex: `${held ? LAUNCH_FLIGHT_SLOT_Z : slotBase + 1 + order}` });
                    order++;
                }
            }
            slotTops.set(screen.id, order);
        }
        // 还没有真实窗口的启动外壳：槽由屏的 visual 驱动，overview/切屏都能精确跟随
        for (const item of this.launchSlotViews()) {
            const screen = this.screenById(item.screenId);
            if (!screen) continue;
            // 已经嵌入/停稳后，外壳或正在淡出的 frame 都跟着屏走，总览缩放精确继承
            if (!item.followsView) continue;
            applyScreenTransform(item.slot, screen.visual);
            // 飞入阶段固定在视口坐标，压过所有屏；桌面接管后回到所在屏的层叠里，
            // 置顶窗口仍然在所有窗口之上。换层过渡期间仍停在飞入层，等模糊到顶
            const z = item.flightLayer ? LAUNCH_FLIGHT_SLOT_Z : slotBaseOf(screen) + 1 + (slotTops.get(screen.id) ?? 0);
            item.slot.style({ zIndex: `${z}` });
        }
        // 屏/窗口的层叠和位置都写完了：指针下的窗口和热区可能已经换了，排一次光标同步
        scheduleCursorSync();
    }

    /** 唯一的布局出口：两轴当前值 -> 屏 target -> DOM，启动器/面板/关闭按钮透明度一起更新 */
    private applyAxes(instant = false) {
        this.applyScreenLayout(instant);
        this.syncGridHandoff(instant);
        const overviewVisual = this.overviewProgress > 0;
        const activeId = this.currentId;
        for (const screen of this.screens) {
            // 卡片按组排序；窗口槽的 z 在 renderWindowSlots 里跟着同一组 base 分配
            const base = overviewVisual ? (screen.id === activeId ? 2000 : 1000) : screen.id === activeId ? 1000 : 0;
            screen.el.style({ zIndex: `${base}` });
        }
        this.renderWindowSlots();
        this.syncWindowFrameRates();
        this.launcher?.setLevel(this.levelValue, this.launcherRoute);
        this.applyPanel(instant);
        windowEl.el.toggleAttribute("data-overview", this.overviewActive);
        windowEl.el.style.setProperty("--overview-close-opacity", `${this.overviewProgress}`);
    }

    /** 启动槽的屏投影接入点（启动控制器创建后调用） */
    setLaunchProjection(slots: () => LaunchSlotView[], held: (winid: MWinId) => boolean) {
        this.launchSlotViews = slots;
        this.launchHeld = held;
    }

    /** 停稳后的屏位置：用命令目标算，不读动画中的当前值 */
    committedScreenTransform(screen: ViewScreen) {
        if (this.overview) return this.overviewLayout().targets.get(screen.id);
        return this.normalTargets(this.focusTarget).get(screen.id);
    }

    /** 目标屏是否就是当前屏 */
    isCurrentScreen(screen: ViewScreen) {
        return screen.id === this.currentId;
    }

    /** 屏和两轴都停稳了吗；启动动画用它决定什么时候嵌入虚拟屏 */
    isScreenSettled(screen: ViewScreen) {
        if (this.focusGear.getRunningAnimation().isRunning) return false;
        if (this.levelGear.getRunningAnimation().isRunning) return false;
        if (screen.gear.getRunningAnimation().isRunning) return false;
        return (
            Math.abs(screen.visual.x - screen.target.x) < 0.5 &&
            Math.abs(screen.visual.y - screen.target.y) < 0.5 &&
            Math.abs(screen.visual.scale - screen.target.scale) < 0.001
        );
    }

    render(animate = true, levelTransition = SCREEN_TRANSITION) {
        // 工具栏避让只随显式状态变化算一次，不跟两轴的每一帧
        this.chromeCallback?.();
        // 手势中 moveGesture 直接写两轴；其它状态变化只重算布局，不再起新的轴动画
        if (this.gesture) {
            this.applyAxes(!animate);
            notifyDesktopViewChanged();
            return;
        }
        const target = this.levelTarget;
        // 线路径的 tOrigin 由发起这次过渡的命令/手势负责；render 的补算不能改写它
        const onComplete = this.launcherRoute === "direct" ? () => this.finishLevelSettle(target) : undefined;
        this.animateLevel(target, animate, onComplete, levelTransition);
        if (
            this.launcherRoute === "direct" &&
            !this.levelGear.getRunningAnimation().isRunning &&
            Math.abs(this.levelValue - target) < 0.001
        ) {
            this.finishLevelSettle(target);
        }
        const running = this.focusGear.getRunningAnimation();
        if (!animate) {
            this.focusValue = this.focusTarget;
            this.focusGear.moveTo({ v: this.focusTarget }, 0);
        } else if (!(running.isRunning && running.toValue.v === this.focusTarget)) {
            // 已经在目标上就不起补间：空转的轴动画会被布局当成两轴在飞，把结构变化的滑动压成跳变
            if (!running.isRunning && Math.abs(this.focusValue - this.focusTarget) < 0.001) {
                this.focusValue = this.focusTarget;
            } else {
                this.focusGear.moveTo({ v: this.focusTarget }, SCREEN_TRANSITION);
            }
        }
        this.applyAxes(!animate);
        notifyDesktopViewChanged();
    }

    /** 确保目标窗口持有键盘焦点；已经是焦点就不重复下发（对齐当前屏这类补焦点路径用） */
    ensureFocusWin(winid: MWinId) {
        if (this.focusHandle === winid) return;
        this.focusWin(winid);
    }

    focusWin(winid: MWinId) {
        // 锁屏期间客户端不得持有键盘焦点，也不改焦点记账：解锁后要把焦点还给锁屏前的窗口
        if (state.getState() !== "normal") return;
        // 待拉取 mask 不是可操作窗口：切到它的屏也算空焦点（清掉可能已关闭的旧焦点）
        if (pendingRemoteMaskByWindowId.has(winid)) {
            if (this.focusHandle !== undefined) this.blurAll();
            return;
        }
        this.launcher?.blur();
        // 模态对话框存在时不能把焦点交给它下面的窗口：聚焦最内层的模态子窗口
        winid = this.modalTarget(winid);
        const internal = internalWindows.has(winid);
        // 被远端占用的窗口按本地新窗口（mask）对待：只做本地激活外观，
        // 键盘焦点仅归远端驱动，不给源客户端发 focus/blur
        const masked = !internal && sourceMasks.has(winid);
        if (!internal && !server.server.windows.get(winid)) {
            console.warn("cant find window", winid);
            return;
        }
        // 换焦点先放掉上一个远端镜像：焦点全局唯一，源端窗口跟着释放
        const previous = this.focusHandle;
        if (previous !== undefined && previous !== winid) remoteImeTargetOf(previous)?.blur();
        this.focusHandle = winid;
        // 每张屏记住自己最后聚焦的窗口；退出总览/搜索时按 focus 轴选屏后还给它
        const screen = this.win2Screen.get(rootWindow(winid)) ?? this.win2Screen.get(winid);
        if (screen !== undefined) screen.focusWindow = winid;
        this.raiseWindow(winid);
        for (const [id, win] of internalWindows) {
            win.setActive(id === winid);
        }
        for (const [id, frame] of clientWindowFrames) {
            frame.el.el.toggleAttribute("data-active", id === winid);
        }
        // 目标聚焦、其余失焦，全部经 server 下发；内部窗口没有 Wayland 焦点，只清掉客户端焦点；
        // mask 的源窗口仅归远端，本地既不给 focus 也不打扰它的远端会话
        for (const info of server.server.windows.list()) {
            if (masked && info.handle === winid) continue;
            if (!internal && info.handle === winid) {
                server.server.notify("window.focus", info.handle);
                clipboard?.offer(info.handle);
            } else server.server.notify("window.blur", info.handle);
        }
        // 远端镜像窗口虽然也是内部窗口，但文本焦点在源客户端：交给输入法接管按键，
        // 并让源客户端跟着获得键盘/文本焦点（否则输入法查询不到 text-input）。
        // mask 的文本焦点在远端的输入法上，本地不接管
        const remoteIme = internal ? remoteImeTargetOf(winid) : undefined;
        if ((internal && !remoteIme) || masked) void ime?.blur();
        else void ime?.focus(winid);
        remoteIme?.focus();
        notifyDesktopViewChanged();
    }

    /** 把窗口所在栈提到屏内最上层；子窗口跟随父窗口一起提升 */
    private raiseWindow(winid: MWinId) {
        const root = rootWindow(winid);
        const screen = this.win2Screen.get(root);
        if (!screen) return;
        // 提升后会压住上层窗口太多时不提升，形成隐式置顶
        const rootIndex = screen.winIds.indexOf(root);
        const rootRect = rootIndex >= 0 ? windowLocalRect(root) : undefined;
        if (rootRect) {
            for (let i = rootIndex + 1; i < screen.winIds.length; i++) {
                const other = windowLocalRect(screen.winIds[i]);
                if (!other) continue;
                if (coveredRatio(rootRect, other) > OVERLAP_LIMIT) return;
            }
        }
        // 焦点所在的父链：同一层里这条链最后提升，被聚焦的对话框才会在兄弟之上
        const focusPath = new Set<MWinId>();
        for (let cur: MWinId | undefined = winid; cur !== undefined; cur = windowParents.get(cur)) focusPath.add(cur);
        const raise = (id: MWinId) => {
            // 只有顶层窗口在 winIds 里；子窗口仍要重新 append，否则父窗口提升后会把子窗口压到下面
            const index = screen.winIds.indexOf(id);
            if (index >= 0 && index !== screen.winIds.length - 1) {
                screen.winIds.splice(index, 1);
                screen.winIds.push(id);
            }
            const children = [...windowParents].flatMap(([child, parent]) => (parent === id ? [child] : []));
            children.sort((a, b) => Number(focusPath.has(a)) - Number(focusPath.has(b)));
            for (const child of children) raise(child);
        };
        raise(root);
        this.renderWindowSlots();
    }

    /** 把顶层窗口按到屏内最下层；子窗口仍在它上面 */
    sendWinToBottom(winid: MWinId) {
        const root = rootWindow(winid);
        const screen = this.win2Screen.get(root);
        if (!screen) return;
        const index = screen.winIds.indexOf(root);
        if (index < 0) return;
        if (index > 0) {
            screen.winIds.splice(index, 1);
            screen.winIds.unshift(root);
        }
        // 整个窗口栈一起沉到最底：父窗口在前，子窗口依次跟在它后面
        this.renderWindowSlots();
    }

    /** 沿模态子窗口链往下找：焦点落在最内层的模态对话框上 */
    private modalTarget(winid: MWinId): MWinId {
        let cur = winid;
        for (;;) {
            let next: MWinId | undefined;
            for (const [child, parent] of windowParents) {
                if (parent === cur && modalWindows.has(child)) {
                    next = child;
                    break;
                }
            }
            if (next === undefined) return cur;
            cur = next;
        }
    }

    /** 只有 Wayland 窗口才有输入法上下文，内部窗口的文本输入由 DOM 自己处理 */
    getWaylandFocus() {
        return this.focusHandle !== undefined && !isInternalWindow(this.focusHandle) ? this.focusHandle : undefined;
    }

    /** 输入法真正接管的目标：Wayland 窗口，以及窗口共享的远端镜像窗口 */
    getImeFocus() {
        if (this.focusHandle === undefined) return undefined;
        if (!isInternalWindow(this.focusHandle) || remoteImeTargetOf(this.focusHandle) !== undefined) {
            return this.focusHandle;
        }
        return undefined;
    }

    private launcherBinding(): LauncherBinding {
        if (this.launcherRoute === "line") {
            return { kind: "line", level: clampNumber(this.levelValue, -1, 1) };
        }
        const towardT = this.levelTarget >= 0.5;
        const progress = clampNumber(this.levelValue, 0, 1);
        return towardT
            ? { kind: "direct", from: "n", to: "t", progress }
            : { kind: "direct", from: "t", to: "n", progress: 1 - progress };
    }

    /** 只读状态快照：testMode 的 `__mydeTest.state()` 用，测试直接断言窗口管理结果 */
    snapshot() {
        const area = windowManager.workArea();
        return {
            stage: { width: this.stageWidth, height: this.stageHeight },
            available: { x: area.left, y: area.top, width: area.width, height: area.height },
            screens: this.screens.map((screen) => ({
                id: screen.id,
                windows: [...screen.winIds],
                empty: screen.empty,
                launchpad: screen.launchpad,
                pinned: screen.pinned === true,
                pendingRemote: screen.pendingRemote === true,
                background: screen.background === true,
                used: screen.used,
                current: screen.id === this.currentId,
                visual: { ...screen.visual },
                target: { ...screen.target },
            })),
            current: this.currentId,
            focus: this.focusHandle,
            axis: {
                level: this.levelValue,
                levelTarget: this.levelTarget,
                focus: this.focusValue,
                focusTarget: this.focusTarget,
                launcherRoute: this.launcherRoute,
            },
            overview: this.overview,
            overviewProgress: this.overviewProgress,
            launches: launchCtl.states().map((state) => ({
                appid: state.appid,
                screen: state.screen,
                phase: state.phase,
                frame: state.winHandle,
                replacing: state.replacing,
                revealed: state.revealed,
            })),
            overviewFocus: this.overview || this.overviewProgress > 0 ? this.currentId : undefined,
            gesture: this.gesture
                ? {
                      mode: this.gesture.mode,
                      level: this.levelValue,
                      startLevel: this.gesture.startLevel,
                      totalX: this.gesture.totalX,
                      totalY: this.gesture.totalY,
                      horizontalMode: this.overviewProgress > 0 ? ("overview" as const) : ("screens" as const),
                      offset: (this.currentIndex() - this.focusValue) * this.stageWidth,
                      focusPos: this.focusValue,
                      launcherBinding: this.launcherBinding(),
                  }
                : undefined,
            launcher: this.launcher
                ? {
                      binding: this.launcherBinding(),
                      visible: this.launcher.isVisible(),
                      focused: isLauncherInputFocused(),
                  }
                : undefined,
            windows: [...this.win2Screen].map(([handle, screen]) => {
                const info = server.server.windows.get(handle);
                const rect = windowLocalRect(handle);
                const frame = windowFrameOf(handle);
                const clientFrame = frame && !frame.internal ? frame : undefined;
                const pid =
                    frame?.internal === true ? (globalThis as { process?: { pid?: number } }).process?.pid : info?.pid;
                return {
                    handle,
                    screen: screen.id,
                    clientId: info?.clientId ?? "",
                    pid,
                    frameRate: this.windowFrameRate(handle),
                    appid: clientFrame?.appid ?? info?.appid ?? "",
                    title: this.windowTitle(handle),
                    rect: rect ? { ...rect } : undefined,
                    maximized: info?.states.maximized ?? (frame?.internal ? frame.semantic.maximized : false),
                    fullscreen: info?.states.fullscreen ?? false,
                    parent: windowParents.get(handle),
                    modal: modalWindows.has(handle),
                    pinned: screen.pinned === true,
                    /** 渲染轴的盒/整框过渡正在跑（可能发生在启动收尾之后） */
                    resizing: frame?.box.gear?.getRunningAnimation().isRunning ?? false,
                    /** 已经拿到客户端首帧的真实 surface 尺寸（此前是占位尺寸） */
                    painted: frame?.painted ?? false,
                };
            }),
        };
    }

    /** 测试复位：取消手势、退出预览、回到空桌面（窗口由调用方先关掉） */
    resetView() {
        this.cancelGesture();
        this.setOverview(false, false);
        this.cancelReorder();
        this.launcherRoute = "line";
        this.tOrigin = "h";
        this.levelValue = 0;
        this.levelTarget = 0;
        this.levelGear.moveTo({ v: 0 }, 0);
        this.focusPanelGear.moveTo({ opacity: 0 }, 0);
        this.gridHandoffOn = false;
        this.pinnedCardMix = 0;
        this.pinnedCardGear.moveTo({ v: 0 }, 0);
        const empty = this.screens.find((screen) => screen.empty);
        if (empty) this.setFocusById(empty.id, false);
        this.render(false);
        this.cancelReorder();
    }

    /** 测试夹具：把窗口直接放到指定屏的坐标，跳过空位和覆盖检查 */
    placeWindow(winid: MWinId, screenId: string, x: number, y: number) {
        const target = this.screens.find((screen) => screen.id === screenId);
        const source = this.win2Screen.get(winid);
        if (!target || !source || target.launchpad) return false;
        if (source !== target) {
            const index = source.winIds.indexOf(winid);
            if (index >= 0) source.winIds.splice(index, 1);
            this.win2Screen.set(winid, target);
            if (!target.winIds.includes(winid)) target.winIds.push(winid);
            this.moveWindowStackToScreen(winid, target);
            if (source.winIds.length === 0 && !source.empty && !source.launchpad) this.removeScreen(source, target);
            if (target.empty) {
                target.empty = false;
                this.createEmptyScreen();
            }
            target.used = ++this.usedSeq;
        }
        setWindowPosition(winid, x, y);
        this.setFocusById(target.id, false);
        this.render(false);
        return true;
    }

    blurAll() {
        this.releaseLocalFocus();
        for (const info of server.server.windows.list()) {
            server.server.notify("window.blur", info.handle);
        }
    }

    /** 清掉本地焦点记账（不下发 Wayland）：远端抢占、锁屏等场景共用 */
    private releaseLocalFocus() {
        const previous = this.focusHandle;
        this.focusHandle = undefined;
        for (const win of internalWindows.values()) {
            win.setActive(false);
        }
        for (const frame of clientWindowFrames.values()) frame.el.el.removeAttribute("data-active");
        void ime?.blur();
        // 镜像失焦回传：源端窗口跟着释放，允许空焦点
        if (previous !== undefined) remoteImeTargetOf(previous)?.blur();
        notifyDesktopViewChanged();
    }

    /**
     * 远端设备开始驱动这个窗口（互联全局抢占）：本地整桌让出焦点（允许无焦点），
     * wayland 键盘焦点给被驱动窗口——同一 client 的两个窗口不能各占一份焦点，seat 只有一个。
     * 本地用户再点击任意窗口就抢回来；锁屏期间不接受。
     */
    remoteDriveWin(winid: MWinId): boolean {
        if (state.getState() !== "normal") return false;
        if (!server.server.windows.get(winid)) return false;
        this.releaseLocalFocus();
        for (const info of server.server.windows.list()) {
            if (info.handle === winid) {
                server.server.notify("window.focus", info.handle);
                clipboard?.offer(info.handle);
            } else server.server.notify("window.blur", info.handle);
        }
        return true;
    }

    /** 远端释放这个窗口（镜像失焦）：源端窗口失焦，本地保持空焦点 */
    remoteReleaseWin(winid: MWinId) {
        server.server.notify("window.blur", winid);
    }

    /** 桌面模式开始接管键盘：让客户端全部失焦（core 在 leave 前补 release） */
    beginOverlayKeyboard() {
        // 已经接管过也要重失焦：中途可能又被点击/启动流程选中过窗口
        this.overlayHeldKeys = true;
        this.blurAll();
    }

    /** 这张屏上次聚焦的窗口；窗口已经不在就退回最上层 */
    private screenFocus(screen: ViewScreen): MWinId | undefined {
        if (screen.pendingRemote) return undefined;
        const remembered = screen.focusWindow;
        if (remembered !== undefined && this.win2Screen.get(remembered) === screen) return remembered;
        return topWin(screen);
    }

    /**
     * 常规态下键盘焦点跟当前屏走：选中屏变了、离开桌面模式后，把焦点还给该屏记忆的窗口。
     * 桌面（搜索/总览/锁屏）正持有键盘时不抢，交还由 restoreWaylandFocus 负责。
     */
    private commitScreenFocus() {
        if (state.getState() !== "normal" || this.overlayHeldKeys) return;
        const screen = this.screens[this.currentIndex()];
        const target = screen === undefined ? undefined : this.screenFocus(screen);
        if (target === undefined) this.blurAll();
        else this.ensureFocusWin(target);
    }

    /**
     * 桌面模式（总览/搜索栏/锁屏）结束后，按 `focus` 轴选中的屏把焦点还给该屏记忆的窗口。
     * 已有焦点说明点击/启动流程已经选中了窗口，不再抢；仍在总览或搜索里时也不提前还。
     */
    restoreWaylandFocus() {
        // 锁屏期间不还焦点：客户端必须保持失焦，等解锁时统一补
        if (state.getState() !== "normal") return;
        // 没真正接管过键盘（例如启动器开到一半就退出）时不补：客户端从头到尾都有焦点
        if (!this.overlayHeldKeys) return;
        if (this.overview || this.levelTarget <= -0.5) return;
        this.overlayHeldKeys = false;
        if (this.focusHandle !== undefined) return;
        const screen = this.screens[this.currentIndex()];
        if (screen === undefined) return;
        const target = this.screenFocus(screen);
        if (target !== undefined) this.focusWin(target);
    }
}

/** 在窗口层里创建一屏；窗口和空桌面共用这一层，只通过 transform 移动/缩放 */
function createScreenEl(id: string, onClick: () => void) {
    const el = view()
        .style({
            position: "absolute",
            left: "0",
            top: "0",
            width: "100%",
            height: "100%",
            transformOrigin: "0 0",
            // 只能是 transform：will-change 里出现 opacity / filter 会让这一屏成为 backdrop root，
            // 屏内窗口的 ext_background_effect 就看不到壁纸和下层窗口了（模糊整块失效）。
            willChange: "transform",
            overflow: "hidden",
        })
        .data({ "view-id": id })
        .on("click", (e) => {
            e.stopPropagation();
            onClick();
        });
    windowEl.add(el);
    return el;
}

function applyScreenTransform(el: ElType<HTMLElement>, value: ViewTransform) {
    // 停稳在当前屏时不要留一个恒等 transform，避免每个窗口槽都常驻合成层
    const identity = Math.abs(value.x) < 0.001 && Math.abs(value.y) < 0.001 && Math.abs(value.scale - 1) < 0.0001;
    el.style({
        // 屏幕内容整体被预览缩放；覆盖层用倒数抵消，保持固定视觉尺寸
        "--view-inv-scale": `${1 / Math.max(value.scale, 0.0001)}`,
        transform: identity ? "none" : `translate3d(${value.x}px, ${value.y}px, 0) scale(${value.scale})`,
        opacity: `${value.opacity}`,
        filter: value.blur > 0 ? `blur(${value.blur}px)` : "none",
    });
}

/** ViewData 的 frame 几何查询面：ViewScreen 渲染对象收在适配器里，外部只看 id 与变换 */
class ViewDataScreenPort implements ScreenPort {
    constructor(private readonly view: ViewData) {}

    screenIdOf(winid: MWinId): ScreenId | undefined {
        return this.view.screenOf(winid)?.id;
    }

    committedTransform(screenId: ScreenId): ScreenTransform | undefined {
        const screen = this.view.screenById(screenId);
        return screen ? this.view.committedScreenTransform(screen) : undefined;
    }

    layoutTarget(screenId: ScreenId): ScreenTransform | undefined {
        return this.view.screenById(screenId)?.target;
    }

    visualTransform(screenId: ScreenId): ScreenTransform | undefined {
        return this.view.screenById(screenId)?.visual;
    }

    isScreenSettled(screenId: ScreenId): boolean {
        const screen = this.view.screenById(screenId);
        return screen ? this.view.isScreenSettled(screen) : false;
    }

    viewTakeoverActive(): boolean {
        return this.view.gestureActive || this.view.overview;
    }

    addPendingAppScreen(): ScreenId {
        return this.view.addPendingAppScreen().id;
    }

    attachWindowToScreen(
        winid: WinHandle,
        screenId: ScreenId,
        options?: { focus?: boolean; used?: boolean; keepOverview?: boolean },
    ): void {
        const screen = this.view.screenById(screenId);
        if (screen) this.view.attachWindowToScreen(winid, screen, options);
    }

    setCurrentScreen(screenId: ScreenId, animate?: boolean): void {
        this.view.setCurrentScreen(screenId, animate);
    }

    isCurrentScreen(screenId: ScreenId): boolean {
        const screen = this.view.screenById(screenId);
        return screen ? this.view.isCurrentScreen(screen) : false;
    }

    discardPendingScreen(screenId: ScreenId): void {
        const screen = this.view.screenById(screenId);
        if (screen) this.view.discardPendingScreen(screen);
    }
}

/** 在窗口层创建完成后再实例化；之前的函数只在运行时访问它 */
let viewData!: ViewData;
/** frame 几何的屏幕查询面：外部只看 id 与变换，ViewScreen 渲染对象收在适配器里 */
let screenPort!: ScreenPort;
/** 启动状态机：桌面副作用经 LaunchHost 注入，屏幕语义经 ScreenPort */
let launchCtl!: LaunchController;

interface WindowCenterConfig {
    enabled: boolean;
    viewport: {
        x: number;
        y: number;
        width: number;
        height: number;
    };
}

class WindowCenterManager {
    private config: WindowCenterConfig = {
        enabled: true,
        viewport: { x: 0, y: 0, width: 0, height: 0 },
    };
    private windowElements = new Map<string, HTMLElement>();
    private pausedWindows = new Set<string>();
    private shouldCenter?: (windowId: string) => boolean;

    setViewport(x: number, y: number, width: number, height: number, recenter = true) {
        this.config.viewport = { x, y, width, height };
        if (recenter) this.recenterAll();
    }

    setViewportFromElement(element: HTMLElement) {
        const rect = element.getBoundingClientRect();
        this.setViewport(rect.left, rect.top, rect.width, rect.height);
    }

    addWindow(windowId: string, element: HTMLElement) {
        element.setAttribute("data-window-id", windowId);
        this.windowElements.set(windowId, element);
        if (this.config.enabled) {
            this.centerWindow(windowId);
        }
    }

    removeWindow(windowId: string) {
        if (this.windowElements.delete(windowId)) {
            this.pausedWindows.delete(windowId);
        }
    }

    pauseCentering(windowId: string) {
        this.pausedWindows.add(windowId);
    }

    resumeCentering(windowId: string) {
        this.pausedWindows.delete(windowId);
        if (this.config.enabled) {
            this.centerWindow(windowId);
        }
    }

    isPaused(windowId: string): boolean {
        return this.pausedWindows.has(windowId);
    }

    /** 这个窗口的尺寸变化后是否会自动居中（可用区只有一个窗口时） */
    willCenter(windowId: string) {
        return this.shouldCenter ? this.shouldCenter(windowId) : true;
    }

    setEnabled(enabled: boolean) {
        this.config.enabled = enabled;
        if (enabled) {
            this.recenterAll();
        }
    }

    isEnabled(): boolean {
        return this.config.enabled;
    }

    /** 按当前可用区和窗口外框尺寸算居中位置；启动动画也用它对齐 */
    centeredPosition(windowWidth: number, windowHeight: number) {
        const { x, y, width, height } = this.config.viewport;
        return {
            left: Math.round(x + (width - windowWidth) / 2),
            top: Math.round(y + (height - windowHeight) / 2),
        };
    }

    setShouldCenter(fn: (windowId: string) => boolean) {
        this.shouldCenter = fn;
    }

    centerWindow(windowId: string) {
        if (this.shouldCenter && !this.shouldCenter(windowId)) return;
        const element = this.windowElements.get(windowId);
        const box = windowFrameOf(windowId)?.boxSource.current;
        if (!element && !box) return;
        // 尺寸/位置都走几何轴缓存（offsetWidth/Height 是强制回流），位置写入也回收进几何轴
        const width = box?.width ?? element?.offsetWidth ?? 0;
        const height = box?.height ?? element?.offsetHeight ?? 0;
        const position = this.centeredPosition(width, height);
        if (windowFrameOf(windowId)) setWindowPosition(windowId, position.left, position.top);
        else if (element) {
            element.style.left = `${position.left}px`;
            element.style.top = `${position.top}px`;
        }
    }

    /** 尺寸变化后自动居中；用户拖动/缩放过的窗口保持原位置 */
    centerWindowIfAuto(windowId: string) {
        if (!this.config.enabled || this.pausedWindows.has(windowId)) return;
        this.centerWindow(windowId);
    }

    private recenterAll() {
        if (!this.config.enabled) return;
        for (const windowId of this.windowElements.keys()) {
            if (!this.pausedWindows.has(windowId)) {
                this.centerWindow(windowId);
            }
        }
    }
}

const windowCenterManager = new WindowCenterManager();

const planteData: Plant[] = [
    {
        id: "0",
        posi: "top",
        items: [
            { id: "showAllView" },
            { id: "search" },
            { id: "launchpad" },
            { id: "ai" },
            { id: "blank" },
            { id: "mediaControl" },
            { id: "tray" },
            { id: "clipboard" },
            { id: "blue" },
            { id: "network" },
            { id: "connect" },
            { id: "power" },
            { id: "volume" },
            { id: "brightness" },
            { id: "ime" },
            { id: "virtualKeyboard" },
            { id: "login" },
            { id: "notifications" },
            { id: "clock" },
        ],
        glow: true,
    },
    {
        id: "1",
        posi: "bottom",
        items: [{ id: "startMenuFullScreen" }, { id: "apps" }],
        glow: false,
    },
];

const tools = new Tools();

// 全局记录当前鼠标坐标（与页面视口坐标系一致）
const mousePos = { x: 0, y: 0 } as { x: number; y: number };

type PointerHit = { handle: WinHandle; clientId: string };

/** 指针当前命中的客户端窗口；窗口关闭时据此立即清掉光标焦点 */
let pointerTarget: PointerHit | undefined;

/** 光标实例是否已经创建；ViewData 构造时的首次布局早于光标初始化 */
let cursorReady = false;
/** 是否已经为下一帧排了光标同步 */
let cursorSyncScheduled = false;

/**
 * 一次按压序列的归属：
 * - `client`：已经交给 server，后续 move/up 都用 `hit` 的 handle 和局部坐标；
 * - `desktop`：落在桌面 UI 或桌面自己接管，后续 move 不再转发给客户端。
 *   客户端 grab 的按钮集合由 server 管理，这里只在桌面自己的按压上记按钮。
 */
type PointerRoute = { kind: "client"; hit: PointerHit } | { kind: "desktop"; buttons: Set<number> };
const pointerRoutes = new Map<string, PointerRoute>();

/** 触摸点 pointerId → 按下时命中的客户端窗口；整段触摸序列固定在这个窗口上 */
const touchRoutes = new Map<number, PointerHit>();

function pointerKey(p: PointerEvent) {
    return `${p.pointerType || "mouse"}:${p.pointerId ?? 1}`;
}

/** 窗口 xdg 内容区在视口里的矩形（CSS px） */
type ViewportRect = { left: number; top: number; width: number; height: number };

/**
 * 窗口 xdg 内容区在视口里的矩形，由窗口管理数据合成：
 * frame 外框盒（内联样式是几何真相，读它不触发布局）+ 语义栏高 → 槽内内容区，
 * 再经窗口槽的屏变换（与 renderWindowSlots 写 DOM 同一条判定链）映射到视口。
 * 不做 DOM 布局测量——指针每次移动都要命中检测，逐窗口 getBoundingClientRect 会强制回流。
 * 启动飞行中的窗口槽 transform 归 launch 动画（恒等/跟屏之间切换），退回 DOM 测量。
 */
function xdgViewportRect(info: WindowInfo): ViewportRect | undefined {
    const el = render.getXdgSurfaceEle(info.renderId);
    if (!el) return undefined;
    if (!isWindowLaunching(info.handle)) {
        const frame = clientWindowFrames.get(info.handle);
        const box = frame ? (frame.boxSource.current ?? currentFrameBox(frame)) : undefined;
        const screen = viewData.screenOf(info.handle);
        if (frame && box && screen) {
            const area = frame.semantic.contentArea(box);
            return screenRectOf(viewData.slotTransformOf(screen), {
                left: box.left + area.left,
                top: box.top + area.top,
                width: area.width,
                height: area.height,
            });
        }
    }
    return el.getBoundingClientRect();
}

/**
 * 视口坐标 → 窗口元素（几何原点）局部逻辑坐标。
 * 矩形宽高按几何尺寸归一化：盒动画拉伸期间内容被 scale 拉满内容区，单纯 ÷ scale 会把坐标
 * 按新盒放大到旧 surface 之外；稳定时两者等价（矩形宽 = 几何宽 × scale）。
 */
function toSurfaceLocal(info: WindowInfo, p: { x: number; y: number }) {
    const rect = xdgViewportRect(info);
    if (!rect) return undefined;
    return {
        x: ((p.x - rect.left) * info.rect.w) / Math.max(0.0001, rect.width),
        y: ((p.y - rect.top) * info.rect.h) / Math.max(0.0001, rect.height),
    };
}

/** 视口坐标 → 命中窗口的 surface-local 逻辑坐标；窗口已关闭时返回 undefined */
function pointerLocal(hit: PointerHit, p: { x: number; y: number }) {
    const info = server.server.windows.get(hit.handle);
    return info ? toSurfaceLocal(info, p) : undefined;
}

/** 正在用鼠标拖拽缩放的窗口 id；期间指针事件不转发给 Wayland 客户端 */
let resizingWindowId: string | undefined;

class trigger {
    private cbs: (() => undefined | true)[] = [];
    on(cb: () => undefined | true) {
        this.cbs.push(cb);
    }
    fire() {
        for (const cb of this.cbs) {
            const once = cb();
            if (once === true) break;
        }
    }
}

type StateMachineOnCallback<next extends string> = (op: {
    nextTrigger: (t: next) => void;
    leave: (cb: () => void) => void;
}) => void;

class stateMachine<T extends string, subT extends T> {
    private nowState: T | undefined;
    private onCallbacks = new Map<string, StateMachineOnCallback<T>>();
    private leaveFuns = new Map<T, () => void>();
    private x: Record<T, { next: { t?: trigger; n: subT }[] }>;

    constructor(x: typeof this.x) {
        this.x = x;

        for (const [k, v] of Object.entries(x) as [T, { next: { t?: trigger; n: T }[] }][]) {
            const hasT = new Set<trigger>();
            for (const n of v.next) {
                if (n.t && hasT.has(n.t)) {
                    console.error(`State ${k} has multiple transitions for the same trigger.`);
                } else {
                    if (n.t) hasT.add(n.t);
                }
            }
        }

        for (const [k, v] of Object.entries(x) as [T, { next: { t?: trigger; n: T }[] }][]) {
            for (const n of v.next) {
                if (n.t) {
                    n.t.on(() => {
                        if (this.nowState === k) {
                            this.setState(n.n);
                            return true;
                        }
                        return undefined;
                    });
                }
            }
        }
    }

    setState(s: T) {
        if (this.nowState === undefined || this.x[this.nowState].next.find((n) => n.n === s)) {
            const old = this.nowState;
            for (const [k, v] of this.leaveFuns)
                if (k !== s) {
                    v();
                    this.leaveFuns.delete(k);
                }
            // 先落状态再跑回调：回调里的 getState() 守卫要读到新状态
            if (this.x[s].next.length === 0) this.nowState = undefined;
            else this.nowState = s;
            this.onCallbacks.get(s)?.({
                nextTrigger: (x) => this.setState(x),
                leave: (cb) => {
                    this.leaveFuns.set(s, cb);
                },
            });
            console.log(`${s} ${old} -> ${this.nowState}`);
        } else {
            console.error(`Invalid state transition from ${this.nowState} to ${s}`);
        }
    }
    getState() {
        return this.nowState;
    }
    on(bindState: T, cb: StateMachineOnCallback<(typeof this.x)[T]["next"][number]["n"]>) {
        this.onCallbacks.set(bindState, cb);
    }
}

const dyj电源键 = new trigger();
const state = new stateMachine({
    normal: { next: [{ t: dyj电源键, n: "lock" }] },
    lock: { next: [{ n: "normal" }] },
});
const stateLock = new stateMachine({
    xipin: { next: [{ t: dyj电源键, n: "lock" }] },
    lock: {
        // out：指纹验证成功时从时钟界面直接解锁；密码界面仍走 passwd
        next: [{ t: dyj电源键, n: "xipin" }, { n: "passwd" }, { n: "out" }],
    },
    passwd: {
        next: [
            { n: "lock" },
            { n: "out" },
            {
                n: "passwd", // 用于输入密码时不断回到自己以延长定时器
            },
        ],
    },
    out: { next: [] },
});

/** 测试/mock 默认关闭空闲自动锁屏；其它自动锁屏（合盖、挂起、锁屏后自动息屏）仍默认开启。手动 Super+L 不受影响 */
let autoLockEnabled = true;
let idleAutoLockEnabled = !testMode;
/** 空闲检测；registry 建好后创建 */
let idleTracker: IdleTracker | undefined;

/** 退出桌面的按键：Super+Shift+E 或 Ctrl+Alt+Delete。
 * 在输入聚合层判定，早于桌面 UI 和状态机，页面部分逻辑失效时仍能退出。 */
const EXIT_KEY = {
    e: MInputMap.mapKeyCode("KeyE"),
    delete: MInputMap.mapKeyCode("Delete"),
    meta: [MInputMap.mapKeyCode("MetaLeft"), MInputMap.mapKeyCode("MetaRight")],
    shift: [MInputMap.mapKeyCode("ShiftLeft"), MInputMap.mapKeyCode("ShiftRight")],
    ctrl: [MInputMap.mapKeyCode("ControlLeft"), MInputMap.mapKeyCode("ControlRight")],
    alt: [MInputMap.mapKeyCode("AltLeft"), MInputMap.mapKeyCode("AltRight")],
};

/** 虚拟屏切换：Super+← 去右屏、Super+→ 去左屏，Super+Tab 开关全局预览 */
const DESKTOP_BINDINGS: KeyBinding[] = [
    { code: "ArrowLeft", meta: true },
    { code: "ArrowRight", meta: true },
    { code: "KeyD", meta: true },
    { code: "Tab", meta: true },
];

/** 当前聚焦窗口全屏：Super+F */
const FULLSCREEN_BINDINGS: KeyBinding[] = [{ code: "KeyF", meta: true }];

/** 当前聚焦窗口最大化：Super+↑ */
const MAXIMIZE_BINDINGS: KeyBinding[] = [{ code: "ArrowUp", meta: true }];

/** 当前聚焦窗口恢复（退出全屏或最大化）：Super+↓ */
const RESTORE_BINDINGS: KeyBinding[] = [{ code: "ArrowDown", meta: true }];

/** 关闭当前聚焦窗口：Alt+F4 */
const CLOSE_BINDINGS: KeyBinding[] = [{ code: "F4", alt: true }];

/** 顶部启动器：Alt+Space 拉出/收起 */
const LAUNCHER_BINDINGS: KeyBinding[] = [{ code: "Space", alt: true }];

/**
 * Copilot 键：键盘固件通常发 Shift+Super+F23，部分实现只发 F23。
 * 浏览器统一落到 `F23`，这里忽略修饰键，避免不同固件组合漏判。
 */
function isCopilotKey(e: KeyboardEvent) {
    return e.code === "F23";
}

/** 锁屏：Super+L */
const LOCK_BINDINGS: KeyBinding[] = [{ code: "KeyL", meta: true }];

class Timer {
    private timerId: number | undefined;
    private onxcb: () => void = () => {};
    private delay = 0;
    end = true;
    constructor(delay: number) {
        this.delay = delay;
    }
    reset() {
        clearTimeout(this.timerId);
    }
    on(cb: () => void) {
        this.onxcb = cb;
    }
    start() {
        this.end = false;
        clearTimeout(this.timerId);
        this.timerId = window.setTimeout(() => {
            this.onxcb();
            this.end = true;
            clearTimeout(this.timerId);
        }, this.delay);
    }
}

function mouseMove(x: number, y: number, p?: PointerEvent) {
    // 更新全局鼠标坐标
    mousePos.x = x;
    mousePos.y = y;
    cursor.move(x, y);
    dragIcon.move(x, y);
    // 保留指针身份，按下时的归属才能按 pointerId 对上（触屏多指各自独立）
    sendPointerEvent(
        "move",
        new PointerEvent("pointermove", {
            clientX: x,
            clientY: y,
            pointerType: p?.pointerType || "mouse",
            pointerId: p?.pointerId ?? 1,
            isPrimary: p?.isPrimary ?? true,
        }),
    );
    // 指针移开surface或软件后恢复默认光标，重新进入时恢复对应客户端记忆的光标；
    // 归属判断与按下/抬起、布局同步共用同一口径
    refreshPointerCursor();
}

/** 统一的窗口圆形控制按钮：白色圆底 + 图标，压在任意窗口内容上都能看清 */
function createWindowControlButton(op: {
    size: number;
    icon: HTMLElement | { el: HTMLElement };
    ui: string;
    title?: string;
    onClick: () => void;
}) {
    const btn = button(op.icon)
        .style({
            width: `${op.size}px`,
            height: `${op.size}px`,
            padding: "0",
            border: "none",
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(255, 255, 255, 0.92)",
            boxShadow: "0 1px 4px #00000055",
            cursor: "pointer",
            zIndex: "10",
        })
        .data({ "desktop-ui": op.ui });
    if (op.title) btn.el.title = op.title;
    btn.on("click", (e) => {
        // 预览里父级点击是跳转窗口；按钮自己先截断，避免触发跳转
        e.stopPropagation();
        op.onClick();
    });
    return btn;
}

/** 统一的窗口关闭按钮：白色圆底 + 叉号，压在任意窗口内容上都能看清 */
function createWindowCloseButton(op: { size: number; onClick: () => void }) {
    return createWindowControlButton({
        size: op.size,
        icon: getIconXEl("cross", { size: Math.round(op.size * 0.55) }),
        ui: "window-control",
        onClick: op.onClick,
    });
}

/** 全局预览右上角一排窗口控制按钮：从右往左按索引排开 */
function overviewWindowControlStyle(index: number) {
    return {
        position: "absolute" as const,
        top: "calc(10px * var(--desktop-ui-scale, 1) * var(--view-inv-scale, 1))",
        right: `calc(${10 + index * 30}px * var(--desktop-ui-scale, 1) * var(--view-inv-scale, 1))`,
        transformOrigin: "top right",
        transform: "scale(calc(var(--desktop-ui-scale, 1) * var(--view-inv-scale, 1)))",
        zIndex: "30",
    };
}

/**
 * 全局预览里窗口右上角的关闭按钮。
 * 挂在窗口元素上，虚拟屏以后放多个窗口时每个窗口仍各自定位；
 * 卡片整体按预览比例缩小，这里用 `--view-inv-scale` 抵消，同时乘上桌面 UI 缩放，
 * 让按钮在任何缩放和卡片大小下都保持固定的视觉尺寸。
 */
function createOverviewWindowCloseButton(onClose: () => void) {
    return createWindowCloseButton({ size: 24, onClick: onClose })
        .style(overviewWindowControlStyle(0))
        .data({ "desktop-ui": "window-close" });
}

/** 全局预览里的置顶按钮：在关闭按钮左边，只在预览里出现 */
function createOverviewWindowPinButton(winid: MWinId) {
    const icon = getIconXEl("pin", { size: 14, width: 16, height: 16 });
    icon.el.dataset.windowPinIcon = "1";
    // 钉子斜放，和常见的置顶图标一致
    const svg = icon.el.querySelector("svg");
    if (svg) svg.style.transform = "rotate(45deg)";
    return createWindowControlButton({
        size: 24,
        icon: icon.el,
        ui: "window-pin",
        title: "全局置顶",
        onClick: () => viewData.togglePinnedWindow(winid),
    })
        .style(overviewWindowControlStyle(1))
        .data({ "desktop-ui": "window-pin" });
}

/** 全局预览里的取消订阅按钮：在置顶按钮左边，只用于远程窗口 */
function createOverviewWindowUnsubscribeButton(onUnsubscribe: () => void) {
    return createWindowControlButton({
        size: 24,
        icon: getIconXEl("connect", { size: 14, width: 16, height: 16 }).el,
        ui: "window-unsubscribe",
        title: "取消订阅",
        onClick: onUnsubscribe,
    })
        .style(overviewWindowControlStyle(2))
        .data({ "desktop-ui": "window-unsubscribe" });
}

/** 全局预览里每张卡片的图标 + 标题角标；只在该窗口存在时登记 */
const overviewWindowBadges = new Map<MWinId, OverviewWindowBadge>();
/** 角标固定视觉宽度上限，避免卡片较窄时压到右上角的窗口控制按钮 */
const OVERVIEW_BADGE_MAX_WIDTH = 160;

type OverviewWindowBadge = {
    el: ElType<HTMLElement>;
    setTitle(title: string): void;
    /** 接管传入的节点；调用方需要给副本，避免把窗口标题栏里的图标搬走 */
    setIconNode(node: HTMLElement | undefined): void;
    setIconUrl(src: string | undefined, name?: string): void;
};

/**
 * 全局预览中窗口卡片左上角的图标和标题。
 * 和置顶/关闭按钮一样挂在窗口元素上，用 `--view-inv-scale` 抵消卡片缩放，
 * 只随预览进度淡入淡出，卡片缩小时保持固定视觉大小。
 */
function createOverviewWindowBadge(op: {
    title: string;
    icon?: HTMLElement | { el: HTMLElement };
    /** 远端窗口：窗口图标后面再跟一个连接图标 */
    remote?: boolean;
}) {
    const scaleFactor = "var(--desktop-ui-scale, 1) * var(--view-inv-scale, 1)";
    const iconBox = view("x").style({
        width: "16px",
        height: "16px",
        flexShrink: "0",
        display: "none",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
    });
    const remoteBox = view("x").style({
        width: "16px",
        height: "16px",
        flexShrink: "0",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
    });
    remoteBox.add(getIconXEl("connect", { size: 14, width: 16, height: 16 }));
    const titleEl = txt("").style({
        ...gTextStyle.captionStrong,
        color: gTextStyle.color.primary,
        lineHeight: "16px",
        minWidth: "0",
        flexShrink: "1",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
    });
    const el = view("x")
        .data({ "desktop-ui": "window-overview-badge" })
        .style({
            position: "absolute",
            top: `calc(10px * ${scaleFactor})`,
            left: `calc(10px * ${scaleFactor})`,
            transformOrigin: "top left",
            transform: `scale(calc(${scaleFactor}))`,
            display: "flex",
            alignItems: "center",
            gap: "6px",
            boxSizing: "border-box",
            height: "24px",
            maxWidth: `${OVERVIEW_BADGE_MAX_WIDTH}px`,
            padding: "0 10px 0 6px",
            borderRadius: "12px",
            background: "rgba(255, 255, 255, 0.92)",
            boxShadow: "0 1px 4px #00000055",
            zIndex: "30",
            pointerEvents: "none",
        })
        .add(op.remote ? [iconBox, remoteBox, titleEl] : [iconBox, titleEl]);

    function setTitle(title: string) {
        const text = title || "窗口";
        titleEl.sv(text);
        el.el.title = text;
    }
    function setIconNode(node: HTMLElement | undefined) {
        iconBox.clear();
        iconBox.style({ display: node ? "flex" : "none" });
        if (node) iconBox.add(node);
    }
    function setIconUrl(src: string | undefined, name?: string) {
        if (!src) {
            setIconNode(undefined);
            return;
        }
        setIconNode(image(src, name || "").style({ width: "100%", height: "100%", objectFit: "contain" }).el);
    }

    setTitle(op.title);
    if (op.icon) {
        const source = op.icon instanceof HTMLElement ? op.icon : op.icon.el;
        const clone = source.cloneNode(true) as HTMLElement;
        // 内部窗口的图标通常是 20px 的盒子，角标里按 16px 显示
        clone.style.zoom = "0.8";
        setIconNode(clone);
    }
    return { el, setTitle, setIconNode, setIconUrl };
}

// ── 鼠标缩放窗口 ─────────────────────────────────────────────────────────────────────────────
// 窗口四周铺一圈透明热区（8 个方向），按住后按鼠标位移改 DOM 尺寸；Wayland 客户端窗口再同步
// window.setSize，让客户端按新尺寸重绘。窗口没有标题栏/边框，热区贴边覆盖在内容上。
type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

const RESIZE_EDGE_SIZE = 6;
const RESIZE_CORNER_SIZE = 14;
/** 热区跨在窗口边界上时露在窗口外的比例，0.5 为居中 */
const RESIZE_OUTSIDE_RATIO = 0.5;

/** 热区是桌面 UI；窗口本身不缩放，只让热区尺寸跟随界面缩放 */
function uiSized(px: number) {
    return `calc(${px}px * var(--desktop-ui-scale, 1))`;
}

// 拖拽预览尺寸走样式表 !important：渲染层在客户端提交时会直接写 xdg surface 元素的 inline 宽高，
// 普通 inline 样式会被它盖掉，加 !important 才能稳定显示桌面自己的预览，抬手后再摘掉属性
addStyle({
    "[data-launcher-input] input::placeholder": {
        color: gTextStyle.color.muted,
    },
    "[data-resize-preview]": {
        width: "var(--resize-preview-width) !important",
        height: "var(--resize-preview-height) !important",
    },
    // 服务端装饰：标题栏和主体都放在 [data-frame-decor] 里，圆角、阴影、裁剪由同一个 DOM 负责。
    // --frame-radius 由 content 创建时按布局坐标系写入：
    // - overlay（本地/mask）不在 zoom 里，值是缩放后的视觉圆角；
    // - column（远端）在 inner 的 zoom 里，值是逻辑圆角。
    "[data-frame-content][data-decorated] [data-frame-decor]": {
        boxShadow: gShadowStyle.window,
        borderRadius: "var(--frame-radius)",
        overflow: "hidden",
    },
    // 客户端 buffer 可能带自绘阴影/装饰；popup 已迁到装饰层外，这里只裁根 surface。
    "[data-frame-content][data-decorated] [data-client-surface]": {
        overflow: "hidden",
    },
    "[data-client-frame][data-active] [data-frame-content][data-decorated] [data-frame-decor]": {
        boxShadow: "0 16px 48px #00000044",
    },
    "[data-internal-window] [data-frame-content][data-decorated][data-active] [data-frame-decor]": {
        boxShadow: "0 16px 48px #00000044",
    },
    // 最大化的内容与工作区边缘齐平：无圆角、无外阴影。客户端窗口和远端窗口共用同一规则
    "[data-frame-content][data-decorated][data-maximized] [data-frame-decor]": {
        borderRadius: "0",
        boxShadow: "none !important",
    },
    // 标题栏由 view("x") 的 inline display:flex 创建，隐藏/显示要用 !important 压过它
    "[data-client-frame] [data-client-titlebar]": {
        display: "none !important",
    },
    "[data-frame-content][data-decorated] [data-client-titlebar]": {
        display: "flex !important",
    },
    // 远端窗口没有客户端自绘标题栏时，内容里的通用标题栏不占位
    "[data-internal-window] [data-frame-content]:not([data-decorated]) [data-client-titlebar]": {
        display: "none !important",
    },
    // 桌面自建的内部窗口没有标题栏，关闭按钮同样随预览进度隐藏
    "[data-internal-window] [data-desktop-ui='window-control']": {
        opacity: "calc(1 - var(--overview-close-opacity, 0))",
        transition: "opacity 120ms ease-out",
    },
    "[data-gesture] [data-internal-window] [data-desktop-ui='window-control']": {
        transition: "none",
    },
    // 总览里隐藏缩放热区，避免缩小后挡住窗口缩略图
    "[data-overview] [data-desktop-ui='resize-handle']": {
        display: "none",
    },
    // 全屏/最大化窗口没有可拖拽的边框；否则热区会盖住标题栏按钮扩大的命中区
    "[data-fullscreen] [data-desktop-ui='resize-handle']": {
        display: "none",
    },
    "[data-client-frame][data-maximized] [data-desktop-ui='resize-handle']": {
        display: "none",
    },
    // 内部窗口最大化由 frame 统一处理缩放热区；圆角/阴影由内容读取 frame 状态自己处理
    "[data-internal-window][data-maximized] [data-desktop-ui='resize-handle']": {
        display: "none",
    },
    // 舞台槽本身透明，只有窗口接收指针；overview 里连窗口也关掉，点击整张卡片只用于切换
    "[data-window-slot] > *": {
        pointerEvents: "auto",
    },
    "[data-overview] [data-window-slot] > *": {
        pointerEvents: "none",
    },
    // 总览里卡片上的内容不再接收指针（启动面板等仍挂在卡片里）
    "[data-overview] [data-view-id] > *": {
        pointerEvents: "none",
    },
    // 拖到另一张卡片上时高亮目标屏
    "[data-view-id][data-drop-target]": {
        outline: "2px solid #00aaff",
        outlineOffset: "-2px",
    },
    // 卡片关闭按钮只在全局预览里出现，且要抢在内容禁指针之上
    "[data-desktop-ui='window-close']": {
        opacity: "var(--overview-close-opacity, 0)",
        pointerEvents: "none",
        transition: "opacity 120ms ease-out",
    },
    // 置顶按钮和关闭按钮同进同出
    "[data-desktop-ui='window-pin'], [data-desktop-ui='window-unsubscribe']": {
        opacity: "var(--overview-close-opacity, 0)",
        pointerEvents: "none",
        transition: "opacity 120ms ease-out",
    },
    // 全局预览卡片的图标 + 标题角标跟窗口控制按钮一起淡入淡出
    "[data-desktop-ui='window-overview-badge']": {
        opacity: "var(--overview-close-opacity, 0)",
        transition: "opacity 120ms ease-out",
    },
    // 手势中直接跟 level，不再叠加过渡，避免和手指错拍
    "[data-gesture] [data-desktop-ui='window-close'], [data-gesture] [data-desktop-ui='window-pin'], [data-gesture] [data-desktop-ui='window-unsubscribe'], [data-gesture] [data-desktop-ui='window-overview-badge']":
        {
            transition: "none",
        },
    // 源窗口遮罩卡片只在正常视图里接收点击；全局预览交给屏卡片切屏
    "[data-desktop-ui='remote-source-mask-card']": {
        pointerEvents: "auto",
    },
    "[data-overview] [data-desktop-ui='remote-source-mask-card']": {
        pointerEvents: "none",
    },
    // 待拉取 mask 的拉取按钮在总览里也能直接点；其它内容仍交给卡片切屏
    "[data-overview] [data-window-slot] [data-desktop-ui='pending-pull']": {
        pointerEvents: "auto",
    },
    "[data-overview] [data-view-id] [data-desktop-ui='window-close'], [data-overview] [data-view-id] [data-desktop-ui='window-pin'], [data-overview] [data-view-id] [data-desktop-ui='window-unsubscribe']":
        {
            pointerEvents: "auto",
        },
    "[data-overview] [data-window-slot] [data-desktop-ui='window-close'], [data-overview] [data-window-slot] [data-desktop-ui='window-pin'], [data-overview] [data-window-slot] [data-desktop-ui='window-unsubscribe']":
        {
            pointerEvents: "auto",
        },
    // 已置顶：按钮反色，表示再次点击会退出
    "[data-pinned-window] [data-desktop-ui='window-pin']": {
        background: "#111 !important",
    },
    "[data-pinned-window] [data-desktop-ui='window-pin'] [data-window-pin-icon]": {
        filter: "invert(1)",
    },
});

const resizeCursors: Record<ResizeEdge, string> = {
    n: "ns-resize",
    s: "ns-resize",
    e: "ew-resize",
    w: "ew-resize",
    ne: "nesw-resize",
    sw: "nesw-resize",
    nw: "nwse-resize",
    se: "nwse-resize",
};

/** 每个窗口的缩放热区；总览时隐藏，避免缩小后挡住窗口缩略图 */
const windowResizeHandles = new Map<string, ElType<HTMLElement>[]>();
/** 刚结束缩放、等客户端按新尺寸提交的窗口；期间 window.changed 不覆盖拖拽预览 */
const resizeSettleTimers = new Map<string, Cancel>();

/** 指针目标对应的缩放光标；总览、最大化/全屏窗口不出缩放光标 */
function resizeCursorForTarget(target: EventTarget | null): string | undefined {
    const handle = target instanceof Element ? target.closest<HTMLElement>("[data-resize-cursor]") : undefined;
    if (!handle || viewData.overview) return undefined;
    const windowId = handle.closest<HTMLElement>("[data-window-id]")?.dataset.windowId;
    if (windowId !== undefined) {
        // 有自己的缩放适配器（mask/远端镜像）时按适配器判断；源窗口在远端的最大化/全屏不算数
        const adapter = windowResizeAdapters.get(windowId);
        if (adapter && !adapter.canResize()) return undefined;
    }
    const info = windowId === undefined ? undefined : server.server.windows.get(windowId);
    if (info?.states.maximized || info?.states.fullscreen) return undefined;
    return handle.dataset.resizeCursor;
}

/** 指针下的热区形状；热区随窗口关闭/隐藏时用来恢复光标 */
function syncResizeCursorAt(x = mousePos.x, y = mousePos.y) {
    cursor.setLocalShape(resizeCursorForTarget(document.elementFromPoint(x, y)));
}

/**
 * 指针不动时，指针下的内容也会变（切虚拟屏、进出总览、窗口增删）。
 * 浏览器只在指针位置变化时重新派发 hover，这里按当前布局重新判定指针归属和
 * 覆盖层形状，光标不用等下一次移动才更新。
 */
function syncCursorUnderPointer() {
    if (!cursorReady || viewData.gestureActive || resizingWindowId !== undefined) return;
    refreshPointerCursor();
    syncResizeCursorAt();
}

/**
 * 布局变化后把光标同步排到下一帧：那一帧开始时上一帧的布局已经落定，
 * 切屏动画里也不在动画回调中强制一次 layout；连续变化只排一次。
 */
function scheduleCursorSync() {
    if (cursorSyncScheduled || !cursorReady) return;
    cursorSyncScheduled = true;
    requestAnimationFrame(() => {
        cursorSyncScheduled = false;
        syncCursorUnderPointer();
    });
}

// 热区悬停统一在 window 上按目标判定：pointerout 先于 pointerover 触发，若离开热区时
// 直接复位，相邻热区之间会经过 default 形状，resize 形状之间的旋转过渡就丢了
window.addEventListener("pointerover", (e) => {
    if (resizingWindowId !== undefined) return;
    cursor.setLocalShape(resizeCursorForTarget(e.target));
});
window.addEventListener("pointerout", (e) => {
    if (resizingWindowId !== undefined) return;
    cursor.setLocalShape(resizeCursorForTarget(e.relatedTarget));
});

function removeResizeHandles(windowId: string) {
    for (const handle of windowResizeHandles.get(windowId) ?? []) handle.remove();
    windowResizeHandles.delete(windowId);
    const timer = resizeSettleTimers.get(windowId);
    if (timer !== undefined) {
        timer();
        resizeSettleTimers.delete(windowId);
    }
    if (resizingWindowId === windowId) {
        resizingWindowId = undefined;
        syncResizeCursorAt();
    } else if (resizingWindowId === undefined) {
        // 非拖拽时热区被移除（窗口关闭/隐藏），指针下可能已经没有热区
        syncResizeCursorAt();
    }
}

/**
 * 窗口自己的缩放适配器。
 * 有适配器的窗口（远端镜像）拖拽只写位置并发出尺寸请求，宽高等窗口自己的 commit；
 * 没有适配器的本地客户端窗口走 configure，内部窗口直接写 DOM。
 */
type WindowResizeAdapter = {
    /** false 时不出缩放光标、不允许开始拖拽（最大化/全屏） */
    canResize(): boolean;
    /** 拖拽中只请求尺寸；位置由通用缩放逻辑写 */
    requestSize(target: WindowBox): void;
    /** 抬手时把最后一次请求发出去 */
    flushSize?(): void;
    /**
     * 窗口自己的尺寸信息（远端窗口从源窗口同步）。
     * 可用区等桌面限制由窗口管理统一加，这里只提供窗口内容自己的 min/max。
     */
    sizeHints?(): {
        content: WindowSize;
        scale: number;
        decorated: boolean;
        minSize?: WindowSize;
        maxSize?: WindowSize;
    };
};

/** 按窗口 id 注册的缩放适配器；没有的窗口沿用原来的 wayland/内部窗口分支 */
const windowResizeAdapters = new Map<string, WindowResizeAdapter>();

/**
 * 不是 Wayland 客户端、但需要响应通用窗口状态命令（最大化/全屏/恢复）的窗口。
 * 远端镜像在这里把命令转成自己的模式切换；桌面快捷键和全屏判断不再为它单独分支。
 */
type WindowStateAdapter = {
    state(): WindowState;
    maximize(): void;
    toggleMaximize(): void;
    toggleFullscreen(): void;
    restore(): void;
    /** 可用区/输出变化后重排（全屏/最大化窗口） */
    relayout?(): void;
};

const windowStateAdapters = new Map<string, WindowStateAdapter>();

/**
 * 给窗口元素加一圈缩放热区。
 * `wayland` 为 true 时，拖拽中通过 `window.setSize` 把逻辑尺寸下发给客户端；否则只改 DOM 尺寸
 * （设置窗口这类桌面自己创建的窗口）。
 */
function addResizeHandles(el: HTMLElement, windowId: string, wayland: boolean, contentEl: HTMLElement = el) {
    removeResizeHandles(windowId);

    const handles: ElType<HTMLElement>[] = [];
    const edges: ResizeEdge[] = ["n", "s", "w", "e", "nw", "ne", "sw", "se"];
    for (const edge of edges) {
        const corner = edge.length === 2;
        const size = corner ? RESIZE_CORNER_SIZE : RESIZE_EDGE_SIZE;
        const handle = view()
            .style({
                position: "absolute",
                zIndex: corner ? "10" : "9",
                touchAction: "none",
            })
            .data({ "resize-cursor": resizeCursors[edge], "resize-edge": edge, "desktop-ui": "resize-handle" });

        // 热区跨在窗口边界上：内外各占一半，避免靠边的客户端内容被整条挡住；
        // 边热区贯通整条边，角热区最后添加且层级更高，盖住交叠处
        if (corner) {
            const offset = uiSized(-size * RESIZE_OUTSIDE_RATIO);
            if (edge.includes("n")) handle.style({ top: offset });
            if (edge.includes("s")) handle.style({ bottom: offset });
            if (edge.includes("w")) handle.style({ left: offset });
            if (edge.includes("e")) handle.style({ right: offset });
            handle.style({ width: uiSized(size), height: uiSized(size) });
        } else if (edge === "n" || edge === "s") {
            const offset = uiSized(-size * RESIZE_OUTSIDE_RATIO);
            handle.style(edge === "n" ? { top: offset } : { bottom: offset });
            handle.style({ left: "0px", right: "0px", height: uiSized(size) });
        } else {
            const offset = uiSized(-size * RESIZE_OUTSIDE_RATIO);
            handle.style(edge === "w" ? { left: offset } : { right: offset });
            handle.style({ top: "0px", bottom: "0px", width: uiSized(size) });
        }

        handle.on("pointerdown", (e) => beginWindowResize(e, edge, el, windowId, wayland, contentEl));

        handle.addInto(el);
        handles.push(handle);
    }
    windowResizeHandles.set(windowId, handles);
}

function beginWindowResize(
    e: PointerEvent,
    edge: ResizeEdge,
    el: HTMLElement,
    windowId: string,
    wayland: boolean,
    contentEl: HTMLElement = el,
) {
    if (e.button !== 0 || e.isPrimary === false || viewData.overview || resizingWindowId !== undefined) return;
    // 被远端占用的窗口：本地是 mask（按本地新窗口走），手动缩放只写本地盒子（适配器），源客户端不参与
    const masked = sourceMasks.has(windowId);
    const waylandMode = wayland && !masked;
    const adapter = windowResizeAdapters.get(windowId);
    if (adapter && !adapter.canResize()) return;
    const info = waylandMode ? server.server.windows.get(windowId) : undefined;
    if (waylandMode && (!info || info.states.maximized || info.states.fullscreen)) return;

    // 热区属于桌面覆盖层：阻止冒泡，窗口层的 down/up 就不会转发给客户端
    e.stopPropagation();
    e.preventDefault();
    viewData.focusWin(windowId);
    cursor.setLocalShape(resizeCursors[edge]);

    // 手动调整过尺寸后不再自动居中，和拖动窗口一致
    windowCenterManager.pauseCentering(windowId);
    const internalFrame = internalWindowFrames.get(windowId);
    if (internalFrame) internalFrame.userSized = true;
    // 子窗口被手动摆过位置后，不再自动回到父窗口正中
    if (windowParents.has(windowId)) childWindowPinned.add(windowId);
    const settleTimer = resizeSettleTimers.get(windowId);
    if (settleTimer !== undefined) {
        settleTimer();
        resizeSettleTimers.delete(windowId);
        // 上一次缩放的预览还压着客户端几何：先摘掉，新的拖拽从客户端实际尺寸开始
        el.removeAttribute("data-resize-preview");
        el.style.removeProperty("--resize-preview-width");
        el.style.removeProperty("--resize-preview-height");
    }

    const scale = info?.scale || 1;
    const parentRect = el.parentElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const rect = el.getBoundingClientRect();
    // 服务端装饰的窗口：热区在 frame 上，尺寸按内容算（标题栏不参与 configure）
    const contentRect = contentEl === el ? rect : contentEl.getBoundingClientRect();
    const start = {
        left: rect.left - parentRect.left,
        top: rect.top - parentRect.top,
        width: contentRect.width,
        height: contentRect.height,
    };
    const startX = e.clientX;
    const startY = e.clientY;
    // 逻辑尺寸按整数下发；DOM 尺寸是逻辑尺寸 × scale，避免缩放后窗口尺寸抖动。
    // 客户端 set_min_size / set_max_size（远端则来自源窗口）和桌面兜底、可用区一起由窗口管理夹取。
    const hints = adapter?.sizeHints?.();
    const layoutScale = hints?.scale ?? (info ? scale : uiScale > 0 ? uiScale : 1);
    const layoutSpec = createWindowLayoutSpec({
        content: hints?.content ?? { width: 1, height: 1 },
        scale: layoutScale,
        decorated: hints?.decorated ?? (info ? info.decorated : true),
        minSize: hints?.minSize ?? info?.minSize,
        maxSize: hints?.maxSize ?? info?.maxSize,
    });
    const limits = windowManager.limits(layoutSpec);
    const minWidth = limits.min.width * layoutScale;
    const minHeight = limits.min.height * layoutScale;
    const maxWidth = limits.max.width * layoutScale;
    const maxHeight = limits.max.height * layoutScale;

    resizingWindowId = windowId;

    let rafId = 0;
    let pendingSize: { width: number; height: number } | undefined;
    let resized = false;
    let resizeBlockedByOverlap = false;
    let desired: { left: number; top: number; width: number; height: number } | undefined;

    function flushSize() {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = 0;
        }
        if (pendingSize) {
            server.server.notify("window.setSize", windowId, pendingSize);
            pendingSize = undefined;
        }
    }

    function onPointerMove(ev: PointerEvent) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        let left = start.left;
        let top = start.top;
        let width = start.width;
        let height = start.height;
        if (edge.includes("e")) width += dx;
        if (edge.includes("s")) height += dy;
        if (edge.includes("w")) {
            width -= dx;
            left += dx;
        }
        if (edge.includes("n")) {
            height -= dy;
            top += dy;
        }

        if (width > maxWidth) {
            if (edge.includes("w")) left = start.left + start.width - maxWidth;
            width = maxWidth;
        }
        if (height > maxHeight) {
            if (edge.includes("n")) top = start.top + start.height - maxHeight;
            height = maxHeight;
        }
        if (width < minWidth) {
            if (edge.includes("w")) left = start.left + start.width - minWidth;
            width = minWidth;
        }
        if (height < minHeight) {
            if (edge.includes("n")) top = start.top + start.height - minHeight;
            height = minHeight;
        }

        // 不越出窗口可用区（顶部工具栏等）；边界同样由窗口管理夹取
        const clamped = windowManager.clampContentBox({ left, top, width, height }, layoutSpec);
        left = clamped.left;
        top = clamped.top;
        width = clamped.width;
        height = clamped.height;

        // 缩放时先改层序，让覆盖冲突最少；没有零冲突层序才停在最后一个合法尺寸
        const overlapFrame = wayland ? clientWindowFrames.get(windowId) : undefined;
        const outerHeight = height + (overlapFrame ? overlapFrame.semantic.restoredBar : 0);
        if (!windowParents.has(windowId)) {
            const order = viewData.chooseOrderForRect(windowId, { x: left, y: top, w: width, h: outerHeight });
            if (order === undefined) {
                resizeBlockedByOverlap = true;
                desired = { left, top, width, height };
                return;
            }
            viewData.applyWinOrder(windowId, order);
        }
        resizeBlockedByOverlap = false;

        if (waylandMode) {
            // 协议出口：内容视觉尺寸 → 客户端逻辑尺寸，换算由应用窗口侧的包装器做
            const logical = windowFrameOf(windowId)?.semantic.toClientLogical({ width, height }, scale) ?? {
                width: Math.max(1, Math.round(width / scale)),
                height: Math.max(1, Math.round(height / scale)),
            };
            width = logical.width * scale;
            height = logical.height * scale;
            pendingSize = logical;
            // 指针事件可能远高于刷新率，configure 每帧最多发一次
            if (!rafId) {
                rafId = requestAnimationFrame(() => {
                    rafId = 0;
                    if (pendingSize) {
                        server.server.notify("window.setSize", windowId, pendingSize);
                        pendingSize = undefined;
                    }
                });
            }
        } else {
            width = Math.round(width);
            height = Math.round(height);
        }

        resized = true;
        // mask 走适配器分支（下面的 else）：setClientFramePosition 被回流守门挡着，不能写
        const frame = waylandMode ? clientWindowFrames.get(windowId) : undefined;
        if (frame) {
            // 位置随指针走；尺寸等客户端提交后由渲染层回调同步，避免外框/阴影提前变大
            setClientFramePosition(frame, left, top);
        } else {
            // mask/适配器接管期绕开回流守门，经几何轴写位置（缓存不漂、内容层跟随）
            writeWindowBoxPosition(windowId, el, left, top);
            if (adapter) {
                // 远端镜像：尺寸由源窗口自己的 commit 决定，这里只发请求。
                adapter.requestSize({ left, top, width, height });
            } else if (wayland) {
                el.setAttribute("data-resize-preview", "");
                el.style.setProperty("--resize-preview-width", `${width}px`);
                el.style.setProperty("--resize-preview-height", `${height}px`);
            } else {
                // 内部窗口：外框写入走几何轴广播，内容层（inner 重排等）订阅跟随
                const frame = windowFrameOf(windowId);
                if (frame) {
                    frame.boxSource.write({
                        left: Math.round(left),
                        top: Math.round(top),
                        width: Math.round(width),
                        height: Math.round(height),
                    });
                } else {
                    el.style.width = `${width}px`;
                    el.style.height = `${height}px`;
                }
            }
        }
    }

    function finish(ev?: PointerEvent) {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        adapter?.flushSize?.();
        if (waylandMode) {
            flushSize();
            if (resized) {
                // 客户端按新尺寸 commit 之前，忽略中间 configure 的 window.changed 覆盖预览尺寸
                const settle = delay(250, () => {
                    resizeSettleTimers.delete(windowId);
                    const current = server.server.windows.get(windowId);
                    const surfaceEl = current ? render.getXdgSurfaceEle(current.renderId) : undefined;
                    if (current && surfaceEl) {
                        // 摘掉预览，以客户端实际提交的几何为准（客户端可能夹到自己的最小/最大值）
                        surfaceEl.removeAttribute("data-resize-preview");
                        surfaceEl.style.removeProperty("--resize-preview-width");
                        surfaceEl.style.removeProperty("--resize-preview-height");
                        const frame = clientWindowFrames.get(windowId);
                        if (frame) {
                            if (frame.semantic.serverDecorated)
                                applyFrameSurfaceSize(frame, undefined, undefined, false);
                            else
                                setClientFrameLayout(
                                    frame,
                                    current.rect.w * current.scale,
                                    current.rect.h * current.scale,
                                    { animate: false },
                                );
                        } else
                            pack(surfaceEl).style({
                                width: `${current.rect.w * current.scale}px`,
                                height: `${current.rect.h * current.scale}px`,
                            });
                    }
                });
                resizeSettleTimers.set(windowId, settle);
            }
        }
        // 缩放被同屏窗口挡住，又确实想变大：挪到新虚拟屏后再按目标尺寸下发
        if (
            !windowParents.has(windowId) &&
            resizeBlockedByOverlap &&
            desired &&
            (viewData.screenOf(windowId)?.winIds.length ?? 0) > 1
        ) {
            const moved = viewData.moveWindowToNewScreen(windowId);
            if (moved) {
                const stageWidth = windowEl.el.offsetWidth;
                const stageHeight = windowEl.el.offsetHeight;
                const width = Math.min(desired.width, stageWidth);
                const height = Math.min(desired.height, stageHeight);
                const left = Math.max(0, Math.min(desired.left, stageWidth - width));
                const top = Math.max(0, Math.min(desired.top, stageHeight - height));
                if (wayland) {
                    server.server.notify("window.setSize", windowId, {
                        width: Math.max(1, Math.round(width / scale)),
                        height: Math.max(1, Math.round(height / scale)),
                    });
                } else if (adapter) {
                    writeWindowBoxPosition(windowId, el, left, top);
                    adapter.requestSize({ left, top, width, height });
                    adapter.flushSize?.();
                } else {
                    // 内部窗口：外框写入走几何轴广播，内容层订阅跟随
                    const innerFrame = windowFrameOf(windowId);
                    if (innerFrame) {
                        innerFrame.boxSource.write({
                            left: Math.round(left),
                            top: Math.round(top),
                            width: Math.round(width),
                            height: Math.round(height),
                        });
                    } else {
                        el.style.width = `${Math.round(width)}px`;
                        el.style.height = `${Math.round(height)}px`;
                        el.style.left = `${Math.round(left)}px`;
                        el.style.top = `${Math.round(top)}px`;
                    }
                }
                const frame = clientWindowFrames.get(windowId);
                if (frame) setClientFramePosition(frame, left, top);
                resized = true;
            }
        }
        resizingWindowId = undefined;
        // 抬手时指针可能还停在热区上：按当前热区恢复缩放光标，否则回到客户端光标
        syncResizeCursorAt(ev?.clientX ?? mousePos.x, ev?.clientY ?? mousePos.y);
        refreshPointerCursor();
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
}

/**
 * 把窗口元素放进某个虚拟屏。
 * `center=false` 用于子窗口：它由父子关系定位（`placeChildWindow`），
 * 不参与视口居中，也不跟随视口变化重排。
 */
function addWindow(screen: ViewScreen, el: HTMLElement, windowId?: string, center = true) {
    const slot = ensureWindowSlot(el);
    slot.data({ "window-screen": screen.id });
    slot.add(el);

    pack(el).style({
        position: "absolute",
    });

    if (windowId) {
        if (center) windowCenterManager.addWindow(windowId, el);
        else el.setAttribute("data-window-id", windowId);
    }
    if (viewData) viewData.renderWindowSlots();
}

// ── 服务端装饰（xdg-decoration）────────────────────────────────────────────────
// 窗口内容仍是 render 的 xdg 元素；外面包一层 frame 负责标题栏、阴影和缩放热区。
// 客户端没有协商 server_side（decorated=false）时 frame 只剩内容，行为与以前一致。

/** 双击标题栏最大化：两次按下的最大间隔；按下后位移不超过这个值仍算点击 */
const TITLEBAR_DOUBLE_CLICK_MS = 450;
const TITLEBAR_CLICK_MOVE_TOLERANCE = 6;

/** 普通窗口的默认尺寸（逻辑 px）：客户端给出几何前的占位，也是没有尺寸记忆时的恢复值 */
const DEFAULT_WINDOW_WIDTH = 800;
const DEFAULT_WINDOW_HEIGHT = 600;

/**
 * 一个窗口的内容：服务端装饰外壳（标题栏、阴影、圆角）和主体（xdg / canvas）拼在一起。
 * 无服务端装饰时就是客户端自己的 xdg / canvas。启动 mask、远端 canvas、
 * 远端 mask 都作为不同的 content 换进 frame，各自决定跟盒方式（拉伸或重排）。
 */
type FrameMode = "normal" | "maximized" | "fullscreen";

/** 盒动画宿主（机器在 frame_box）：写外框时顺带拉伸内容 */
type WindowBoxHost = BoxHost;

const clientWindowFrames = new Map<WinHandle, ClientWindowFrame>();
/** 桌面内部窗口的 frame：外框/盒动画/最大化状态都在这里，内容不自己管理 */
const internalWindowFrames = new Map<MWinId, InternalWindowFrame>();
const clientFrameByRenderId = new Map<string, ClientWindowFrame>();
/** 上一次标题栏点击（没有拖动）；用于在没有原生 dblclick 的合成输入下判断双击 */
let lastTitlebarClick: { handle: WinHandle; time: number; x: number; y: number } | undefined;

function isTitlebarDoubleClick(handle: WinHandle, x: number, y: number): boolean {
    const last = lastTitlebarClick;
    return (
        last !== undefined &&
        last.handle === handle &&
        performance.now() - last.time <= TITLEBAR_DOUBLE_CLICK_MS &&
        Math.abs(x - last.x) <= TITLEBAR_CLICK_MOVE_TOLERANCE &&
        Math.abs(y - last.y) <= TITLEBAR_CLICK_MOVE_TOLERANCE
    );
}

function recordTitlebarClick(handle: WinHandle, x: number, y: number): void {
    lastTitlebarClick = { handle, time: performance.now(), x, y };
}

// ── 父子窗口 ──────────────────────────────────────────────────────────────────────────
// 官方桌面默认一个顶层窗口占一张虚拟屏，但虚拟屏允许窗口堆叠；
// 子窗口（对话框）不占屏，叠在父窗口所在屏的上面。父子关系来自 xdg_toplevel.set_parent，
// 模态提示来自 xdg-dialog-v1；桌面自己的内部窗口（文件选择器）也走同一套映射。

/** 子窗口 → 父窗口；键和值都可能是客户端 handle 或 `internal:*` */
const windowParents = new Map<MWinId, MWinId>();
/** 模态子窗口；存在时父窗口的指针/滚动/键盘都被挡住 */
const modalWindows = new Set<MWinId>();
/** 用户拖动/缩放过位置的子窗口：不再自动居中覆盖父窗口 */
const childWindowPinned = new Set<MWinId>();
/** 预览缩放期间被搬到别的虚拟屏的窗口：屏回到 1x 后要重新挂一次，避免沿用缩小尺寸的栅格 */
const overviewReparentedWindows = new Set<MWinId>();

/** 沿 parent 链找到顶层窗口（对话框的父窗口是应用主窗口，不是别的对话框） */
function rootWindow(winid: MWinId): MWinId {
    let cur = winid;
    for (;;) {
        const parent = windowParents.get(cur);
        if (parent === undefined) return cur;
        cur = parent;
    }
}

/** 子窗口在父链里的深度：命中测试与层叠顺序都按「深的先」 */
function windowDepth(winid: MWinId): number {
    let depth = 0;
    let cur = windowParents.get(winid);
    while (cur !== undefined) {
        depth++;
        cur = windowParents.get(cur);
    }
    return depth;
}

/** 窗口和它的全部子窗口：深度优先，父窗口在前、子窗口按创建顺序跟在后面 */
function windowStackOrder(winid: MWinId): MWinId[] {
    const list: MWinId[] = [];
    const visit = (id: MWinId) => {
        list.push(id);
        for (const [child, parent] of windowParents) {
            if (parent === id) visit(child);
        }
    };
    visit(winid);
    return list;
}

/**
 * 窗口按层叠顺序排列：同一屏内按 winIds 的顶到底，子窗口再排在父窗口之上。
 * 指针/滚动命中必须按这个顺序第一个命中者先得，否则同客户端的父窗口会吃掉对话框的事件。
 */
function windowsTopFirst() {
    return server.server.windows.list().toSorted((a, b) => {
        // 置顶窗口永远先参与命中；否则在别的屏上会被层级比较漏到后面
        const aPinned = viewData.isPinnedWindow(a.handle);
        const bPinned = viewData.isPinnedWindow(b.handle);
        if (aPinned !== bPinned) return aPinned ? -1 : 1;
        const screen = viewData.screenOf(a.handle);
        if (screen && screen === viewData.screenOf(b.handle)) {
            const ai = screen.winIds.indexOf(a.handle);
            const bi = screen.winIds.indexOf(b.handle);
            if (ai >= 0 && bi >= 0 && ai !== bi) return bi - ai;
        }
        return windowDepth(b.handle) - windowDepth(a.handle);
    });
}

/** 客户端窗口与内部窗口共用的 DOM 取得方式 */
function windowFrameOf(winid: MWinId): WindowFrame | undefined {
    return clientWindowFrames.get(winid) ?? internalWindowFrames.get(winid);
}

function windowElement(winid: MWinId): HTMLElement | undefined {
    return windowFrameOf(winid)?.el.el ?? internalWindows.get(winid)?.el.el;
}

/**
 * 每个窗口一个舞台坐标槽：槽本身铺满舞台，只做屏的 transform/裁剪，
 * 窗口仍在槽里用屏内坐标布局。这样窗口不再继承卡片 DOM，但布局代码不用换坐标系。
 */
const windowSlots = new Map<HTMLElement, ElType<HTMLElement>>();

function ensureWindowSlot(el: HTMLElement) {
    let slot = windowSlots.get(el);
    if (slot) return slot;
    slot = view()
        .style({
            position: "absolute",
            left: "0",
            top: "0",
            width: "100%",
            height: "100%",
            transformOrigin: "0 0",
            overflow: "hidden",
            pointerEvents: "none",
        })
        .data({ "window-slot": "" })
        .addInto(windowEl);
    windowSlots.set(el, slot);
    return slot;
}

function removeWindowSlot(el: HTMLElement) {
    const slot = windowSlots.get(el);
    if (!slot) return;
    windowSlots.delete(el);
    if (el.parentElement === slot.el) el.remove();
    slot.remove();
}

/**
 * 位置跟随、尺寸另有属主时的外框位置写入：走几何轴（缓存跟着更新、广播给内容），
 * mask/适配器接管期也用它——回流守门挡的是客户端写入，这里绕开守门直接写自己的盒。
 * 没有 frame 的元素退回直写样式。
 */
function writeWindowBoxPosition(winid: MWinId, el: HTMLElement, left: number, top: number) {
    const frame = windowFrameOf(winid);
    const box = frame ? (frame.boxSource.current ?? currentFrameBox(frame)) : undefined;
    if (frame && box) {
        frame.boxSource.write({ left: Math.round(left), top: Math.round(top), width: box.width, height: box.height });
        return;
    }
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
}

function setWindowPosition(winid: MWinId, left: number, top: number): void {
    const frame = clientWindowFrames.get(winid);
    if (frame) {
        setClientFramePosition(frame, left, top);
        return;
    }
    const internal = internalWindows.get(winid);
    if (internal) writeWindowBoxPosition(winid, internal.el.el, left, top);
}

/** 覆盖阈值：交集面积 ÷ 较小窗口面积 */
const OVERLAP_LIMIT = 0.8;

type ScreenRect = { x: number; y: number; w: number; h: number };

function windowLocalRect(winid: MWinId): ScreenRect | undefined {
    // 几何轴缓存即真相；没有 frame 的元素退回读元素
    const box = windowFrameOf(winid)?.boxSource.current;
    if (box) return { x: box.left, y: box.top, w: box.width, h: box.height };
    const el = windowElement(winid);
    if (!el) return undefined;
    return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
}

function intersectionArea(a: ScreenRect, b: ScreenRect): number {
    const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
    const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return ix * iy;
}

/** 多个矩形的并集面积；用于“被多个上层窗口合计盖住多少” */
function unionArea(rects: ScreenRect[]): number {
    if (rects.length === 0) return 0;
    const xs = [...new Set(rects.flatMap((r) => [r.x, r.x + r.w]))].sort((a, b) => a - b);
    let area = 0;
    for (let i = 0; i < xs.length - 1; i++) {
        const x0 = xs[i];
        const x1 = xs[i + 1];
        if (x1 <= x0) continue;
        const intervals: [number, number][] = [];
        for (const rect of rects) {
            if (rect.x < x1 && rect.x + rect.w > x0) intervals.push([rect.y, rect.y + rect.h]);
        }
        intervals.sort((a, b) => a[0] - b[0]);
        let length = 0;
        let start = Number.NaN;
        let end = Number.NaN;
        for (const [a, b] of intervals) {
            if (Number.isNaN(start)) {
                start = a;
                end = b;
            } else if (a > end) {
                length += end - start;
                start = a;
                end = b;
            } else if (b > end) {
                end = b;
            }
        }
        if (!Number.isNaN(start)) length += end - start;
        area += (x1 - x0) * length;
    }
    return area;
}

function overlapRatio(a: ScreenRect, b: ScreenRect): number {
    const inter = intersectionArea(a, b);
    if (inter <= 0) return 0;
    return inter / Math.max(1, Math.min(a.w * a.h, b.w * b.h));
}

/** upper 压住 lower 的比例：交集 ÷ lower 面积；只看上层对下层的遮挡 */
function coveredRatio(upper: ScreenRect, lower: ScreenRect): number {
    return intersectionArea(upper, lower) / Math.max(1, lower.w * lower.h);
}

/** 这块矩形（会放到最上层）放进 screen 后，是否把其它窗口压住过多 */
function rectOverlapsTooMuch(screen: ViewScreen | undefined, winid: MWinId, rect: ScreenRect): boolean {
    if (!screen) return false;
    for (const other of screen.winIds) {
        if (other === winid) continue;
        const r = windowLocalRect(other);
        if (r && coveredRatio(rect, r) > OVERLAP_LIMIT) return true;
    }
    return false;
}

type DodgeMove = { id: MWinId; x: number; y: number };

/**
 * 规划同屏其它窗口的平移，让它们不被 movingRect 压住。
 * 只改位置不改尺寸；有窗口挪不开（被固定或屏内没有空位）时整次规划失败，返回 undefined。
 */
function planDodges(screen: ViewScreen, moving: MWinId, movingRect: ScreenRect): DodgeMove[] | undefined {
    const positions = new Map<MWinId, ScreenRect>();
    for (const id of screen.winIds) {
        const rect = windowLocalRect(id);
        if (rect) positions.set(id, rect);
    }
    // moving 自己的矩形由 movingRect 代表，不参与“躲到哪”的碰撞检查
    positions.delete(moving);

    const moves: DodgeMove[] = [];
    const movingIndex = screen.winIds.indexOf(moving);
    for (const id of screen.winIds) {
        if (id === moving) continue;
        const current = positions.get(id);
        if (!current) continue;
        // 移动窗口在对方下面时不推对方；覆盖只看上层压住下层
        if (movingIndex >= 0 && movingIndex < screen.winIds.indexOf(id)) continue;
        const covered = coveredRatio(movingRect, current);
        if (covered <= OVERLAP_LIMIT) continue;
        const info = server.server.windows.get(id);
        if (info?.states.maximized || info?.states.fullscreen) return undefined;
        const spot = findDodgeSpot(screen, movingRect, current, positions, id);
        if (!spot) return undefined;
        positions.set(id, spot);
        moves.push({ id, x: spot.x, y: spot.y });
    }
    return moves;
}

function findDodgeSpot(
    screen: ViewScreen,
    moving: ScreenRect,
    self: ScreenRect,
    positions: Map<MWinId, ScreenRect>,
    selfId: MWinId,
): ScreenRect | undefined {
    const area = windowManager.workArea();
    const minX = area.left;
    const minY = area.top;
    const maxX = area.left + area.width;
    const maxY = area.top + area.height;
    const clampX = (x: number) => Math.min(Math.max(minX, Math.round(x)), Math.max(minX, maxX - self.w));
    const clampY = (y: number) => Math.min(Math.max(minY, Math.round(y)), Math.max(minY, maxY - self.h));
    const candidates: ScreenRect[] = [
        { x: clampX(moving.x - self.w), y: self.y, w: self.w, h: self.h },
        { x: clampX(moving.x + moving.w), y: self.y, w: self.w, h: self.h },
        { x: self.x, y: clampY(moving.y - self.h), w: self.w, h: self.h },
        { x: self.x, y: clampY(moving.y + moving.h), w: self.w, h: self.h },
    ];
    const selfIndex = screen.winIds.indexOf(selfId);
    const ok = (rect: ScreenRect) => {
        if (overlapRatio(rect, moving) > 0) return false;
        for (const [id, other] of positions) {
            if (id === selfId) continue;
            // 按层级判断：上层压住下层太多才算冲突
            const otherIndex = screen.winIds.indexOf(id);
            const bad =
                selfIndex > otherIndex
                    ? coveredRatio(rect, other) > OVERLAP_LIMIT
                    : coveredRatio(other, rect) > OVERLAP_LIMIT;
            if (bad) return false;
        }
        return true;
    };
    let best: ScreenRect | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const candidate of candidates) {
        if (!ok(candidate)) continue;
        const distance = (candidate.x - self.x) ** 2 + (candidate.y - self.y) ** 2;
        if (distance < bestDistance) {
            bestDistance = distance;
            best = candidate;
        }
    }
    if (best) return best;

    // 四个方向都被挡住时，再按网格找最近的空位
    const step = 48;
    for (let y = minY; y <= maxY - self.h; y += step) {
        for (let x = minX; x <= maxX - self.w; x += step) {
            const candidate = { x, y, w: self.w, h: self.h };
            if (!ok(candidate)) continue;
            const distance = (candidate.x - self.x) ** 2 + (candidate.y - self.y) ** 2;
            if (distance < bestDistance) {
                bestDistance = distance;
                best = candidate;
            }
        }
    }
    return best;
}

function applyDodges(moves: DodgeMove[]) {
    for (const move of moves) {
        const current = windowLocalRect(move.id);
        if (!current) continue;
        setWindowPosition(move.id, move.x, move.y);
        moveChildWindows(move.id, move.x - current.x, move.y - current.y);
    }
}

/** 最大化窗口按最底层算：是否被同屏上层窗口合计盖住超过阈值 */
function maximizeCoveredByOthers(winid: MWinId): boolean {
    const screen = viewData.screenOf(winid);
    if (!screen) return false;
    const area = windowManager.workArea();
    const maxRect: ScreenRect = { x: area.left, y: area.top, w: area.width, h: area.height };
    const covered: ScreenRect[] = [];
    for (const other of screen.winIds) {
        if (other === winid) continue;
        const rect = windowLocalRect(other);
        if (!rect) continue;
        const x1 = Math.max(maxRect.x, rect.x);
        const y1 = Math.max(maxRect.y, rect.y);
        const x2 = Math.min(maxRect.x + maxRect.w, rect.x + rect.w);
        const y2 = Math.min(maxRect.y + maxRect.h, rect.y + rect.h);
        if (x2 > x1 && y2 > y1) covered.push({ x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    }
    if (covered.length === 0) return false;
    return unionArea(covered) / Math.max(1, maxRect.w * maxRect.h) > OVERLAP_LIMIT;
}

/**
 * 把子窗口摆在父窗口正中并夹在舞台内。父/子尺寸会多次变化（客户端提交前是 1×1），
 * 所以调用方在 created、尺寸变化和父子变化后都会再调一次；用户拖过之后不再自动摆。
 */
function placeChildWindow(winid: MWinId, force = false): void {
    const parent = windowParents.get(winid);
    if (parent === undefined) return;
    if (!force && childWindowPinned.has(winid)) return;
    const frame = clientWindowFrames.get(winid);
    const state = frame ? launchCtl.stateForFrame(frame) : undefined;
    // 飞行中：落点归启动轨道（offset 是动画值不能读），按目标尺寸算落点重瞄
    const target = state ? frame?.boxTarget : undefined;
    const self = windowElement(winid);
    const width = target ? target.width : (self?.offsetWidth ?? 0);
    const height = target ? target.height : (self?.offsetHeight ?? 0);
    const landing = childLandingRect(parent, width, height);
    if (!landing) return;
    if (state) {
        launchCtl.retargetLanding(state, landing.left, landing.top);
        return;
    }
    if (!self) return;
    setWindowPosition(winid, landing.left, landing.top);
}

/** 父窗口拖动时子窗口跟着走（对话框一般贴着父窗口动） */
function moveChildWindows(parent: MWinId, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    for (const [child, p] of windowParents) {
        if (p !== parent) continue;
        const frame = windowFrameOf(child);
        const state = frame ? launchCtl.stateForFrame(frame) : undefined;
        if (state) {
            // 飞行中：落点整体平移保持相对父窗的偏移，轨迹终点 live 跟随
            launchCtl.shiftLanding(state, dx, dy);
        } else {
            const el = windowElement(child);
            if (!el) continue;
            const box = windowFrameOf(child)?.boxSource.current;
            setWindowPosition(child, (box?.left ?? el.offsetLeft) + dx, (box?.top ?? el.offsetTop) + dy);
        }
        moveChildWindows(child, dx, dy);
    }
}

/** 该窗口下面是否压着模态子窗口（递归：模态对话框里再开对话框） */
function hasModalChild(winid: MWinId): boolean {
    for (const [child, parent] of windowParents) {
        if (parent !== winid) continue;
        if (modalWindows.has(child)) return true;
        if (hasModalChild(child)) return true;
    }
    return false;
}

/** 当前虚拟屏里最内层的模态子窗口；它挡住同屏的下层窗口与桌面点击 */
function modalWindowInCurrentScreen(): MWinId | undefined {
    let top: MWinId | undefined;
    for (const child of modalWindows) {
        if (!viewData.isCurrentWin(child)) continue;
        if (top === undefined || windowDepth(child) > windowDepth(top)) top = child;
    }
    return top;
}

/** 点击被模态挡住的父窗口：聚到对话框并闪一下边框，说明点击被它接管 */
function flashWindow(winid: MWinId): void {
    const el = windowElement(winid);
    if (!el) return;
    el.style.outline = "2px solid #00aaff88";
    el.style.outlineOffset = "-2px";
    delay(160, () => {
        el.style.outline = "";
        el.style.outlineOffset = "";
    });
}

/**
 * 父子关系变化（`window.created` 与 `window.changed` 的 parent 差分）：
 * 子窗口搬进父窗口的屏、停止视口居中、改成客户端自选尺寸；取消父关系则重新占一屏。
 */
function applyWindowParent(winid: MWinId, parent: MWinId | undefined): void {
    if (windowParents.get(winid) === parent) return;
    if (parent === undefined) {
        windowParents.delete(winid);
        const screen = viewData.reparentWindow(winid, undefined);
        const frame = clientWindowFrames.get(winid);
        if (frame && screen) {
            launchCtl.dropAsChild(winid);
            addWindow(screen, frame.el.el, winid, true);
            setClientFramePosition(frame, wino.l, wino.t);
        }
        return;
    }
    windowParents.set(winid, parent);
    const screen = viewData.reparentWindow(winid, parent);
    const frame = clientWindowFrames.get(winid);
    if (!frame || !screen) return;
    // parent 可能晚于 window.created 才到：还在启动飞行就换轨到「从父窗中心起飞」；
    // 已经落定的窗口只重摆不重飞
    const launching = launchCtl.stateForFrame(frame) !== undefined;
    if (launching) launchCtl.dropAsChild(winid);
    // 子窗口不参与视口居中，元素搬到父窗口所在的屏（同屏时是空操作）
    windowCenterManager.removeWindow(winid);
    const slot = ensureWindowSlot(frame.el.el);
    slot.data({ "window-screen": screen.id });
    slot.add(frame.el.el);
    frame.el.style({ position: "absolute" });
    viewData.renderWindowSlots();
    // 已经映射过的窗口重发一次 configure 0×0，让客户端按子窗口语义重新选自己的固有尺寸
    const applied = appliedState.get(winid);
    server.server.notify(
        applied !== undefined && applied.w > 0 && applied.h > 0 ? "window.setSize" : "window.setBox",
        winid,
        { width: 0, height: 0 },
    );
    if (launching) {
        const info = server.server.windows.get(winid);
        if (info) {
            beginChildLaunch(frame, parent, {
                name: info.title || info.appid || "窗口",
                appid: info.appid,
                content: launchTargetContentSize(info),
                screen,
            });
        }
    }
    placeChildWindow(winid, true);
    viewData.focusWin(winid);
}

/** 模态提示变化；变成模态时把焦点从父窗口收到对话框上 */
function applyWindowModal(winid: MWinId, modal: boolean): void {
    if (modal) modalWindows.add(winid);
    else modalWindows.delete(winid);
    if (modal && viewData.focusHandle === windowParents.get(winid)) viewData.focusWin(winid);
}

/**
 * 服务端装饰标题栏的视觉高度和窗口状态都归 `WindowSemantic`（应用窗口侧），
 * 这里不再做任何栏高计算；frame 的几何路径里没有 ±栏。
 * `semantic.bar` 是当前占用，`semantic.restoredBar` 是按「恢复后」的占用
 * （退出全屏的尺寸计算不能参考当前是否全屏）。
 */

/** 视觉按钮固定 22px；最大化时只放大透明点击区，不改变图标和圆底的大小 */

/**
 * 用最近一次实际提交的 surface 尺寸重算 frame：
 * 宽高 = surface 显示尺寸 + 标题栏。由渲染层在画布尺寸写入 DOM 的同一时刻触发，
 * 不用 ResizeObserver，避免回调晚一帧。
 */
/**
 * 同步真实外框尺寸。启动和自动 resize 期间只更新目标、由动画写盒；
 * 其余情况直接写，或者走一段整框过渡（最大化、全屏、客户端自己改尺寸等）。
 * `allowAnimate=false` 用于手动缩放收尾，避免把手动结果再接一段自动动画。
 */
function applyFrameSurfaceSize(frame: ClientWindowFrame, width?: number, height?: number, allowAnimate = true) {
    // 被远端占用的窗口：本地 frame 由 mask 自己管，源客户端的尺寸变化不能带动它
    if (clientBackflowBlocked(frame.handle)) return;
    if (width !== undefined) frame.surfaceWidth = Math.max(1, width);
    if (height !== undefined) frame.surfaceHeight = Math.max(1, height);
    if (width === undefined && height === undefined) {
        // 服务端 buffer 尺寸可能包含客户端阴影，外框跟内部 surface DOM 走
        const content = frameContentDisplaySize(frame);
        if (content.width > 1 && content.height > 1) {
            frame.surfaceWidth = Math.max(1, content.width);
            frame.surfaceHeight = Math.max(1, content.height);
        }
    }
    // 真实目标外框；盒动画的终点总是它。内容 → 外框的换算（服务器栏）由包装器做
    frame.boxTarget = frame.semantic.toOuterSize({ width: frame.surfaceWidth, height: frame.surfaceHeight });
    // 盒动画进行中（含飞行）：只更新尺寸目标、打断重开（恒定时长）
    if (frame.box.gear) {
        if (frame.box.target) {
            frame.box.target = {
                ...frame.box.target,
                width: frame.boxTarget.width,
                height: frame.boxTarget.height,
            };
            retargetFrameLayout(frame);
        }
        // 内容的真实尺寸可能刚在同一个任务里更新：立刻按当前盒重算拉伸，
        // 不等下一次动画回调，避免中间一帧按旧尺寸溢出或留边
        const box = currentFrameBox(frame);
        if (box) writeFrameBox(frame, box.left, box.top, box.width, box.height);
        return;
    }
    const from = currentFrameBox(frame);
    if (allowAnimate && from && canAnimateFrameLayout(frame)) {
        const target = { left: from.left, top: from.top, width: frame.boxTarget.width, height: frame.boxTarget.height };
        if (Math.abs(from.width - target.width) > 0.5 || Math.abs(from.height - target.height) > 0.5) {
            startFrameLayoutTransition(frame, target);
            return;
        }
    }
    const outer = frame.semantic.toOuterSize({ width: frame.surfaceWidth, height: frame.surfaceHeight });
    writeFrameBoxSize(frame, outer.width, outer.height);
    settleFrameContentStretch(frame);
    // 自动 resize 不靠 ResizeObserver 发现尺寸变化：写完盒就自己判断要不要居中
    windowCenterManager.centerWindowIfAuto(frame.handle);
}

/** 当前盒的目标位置：动画中取目标，静止时取已经写进 DOM 的矩形 */
function currentFrameTargetPosition(frame: ClientWindowFrame) {
    if (frame.box.target) return { left: frame.box.target.left, top: frame.box.target.top };
    const box = currentFrameBox(frame);
    return box ? { left: box.left, top: box.top } : undefined;
}

/**
 * 进入最大化/全屏前记下尺寸和位置，恢复时不用再猜。
 * 尺寸总记（窗口稳定后）；位置只记用户摆过的窗口（已暂停居中），
 * 仍自动居中的窗口恢复后继续交给居中管理器，避免用旧的左上角把恢复出来的新尺寸放偏。
 */
function rememberFrameRestoreState(frame: ClientWindowFrame, info: WindowInfo) {
    // 启动动画里的位置/尺寸不代表用户意图；等窗口稳定后再次最大化时再记
    if (frame.pending || frame.launching || frame.box.gear) {
        frame.restorePosition = undefined;
        frame.restoreSize = undefined;
        return;
    }
    frame.restoreSize = currentFrameLogicalSize(frame, info);
    frame.restorePosition = windowCenterManager.isPaused(frame.handle) ? currentFrameTargetPosition(frame) : undefined;
}

/**
 * 当前窗口的内容逻辑尺寸。桌面对最大化的恢复会先改 `appliedState`，
 * 客户端可能还没提交；没有已应用尺寸时退回客户端几何或外框/缩放。
 */
function currentFrameLogicalSize(frame: ClientWindowFrame, info: WindowInfo) {
    const applied = appliedState.get(frame.handle);
    const scale = info.scale || applied?.scale || 1;
    const width = applied?.w || info.rect.w || Math.round(frame.surfaceWidth / scale);
    const height = applied?.h || info.rect.h || Math.round(frame.surfaceHeight / scale);
    return { width: Math.max(1, width), height: Math.max(1, height) };
}

/** 取出记忆的恢复尺寸；没有记忆时用默认窗口尺寸 */
function takeRestoreSize(frame: ClientWindowFrame) {
    const saved = frame.restoreSize;
    frame.restoreSize = undefined;
    return saved ?? { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
}

/** 退出最大化/全屏：按记忆尺寸恢复布局，再按记忆位置或居中摆放 */
function restoreClientFrame(frame: ClientWindowFrame, info: WindowInfo) {
    const size = takeRestoreSize(frame);
    setClientFrameLayout(frame, size.width * info.scale, size.height * info.scale);
    restoreFramePosition(frame);
    return size;
}

/**
 * 恢复后是否交给居中管理器。只看本窗口和同屏窗口数：
 * 桌面主动最大化时 server 里的 maximized 要等命令下发才更新，不能拿它判断动画目标。
 */
function frameWillAutoCenter(frame: ClientWindowFrame) {
    if (frame.semantic.maximized || frame.semantic.fullscreen || !windowCenterManager.isEnabled()) return false;
    const screen = viewData.screenOf(frame.handle);
    return (screen?.winIds.length ?? 0) <= 1;
}

/** 退出最大化/全屏：有记忆就回到原位置并固定住；没有则保持原来的恢复后居中 */
function restoreFramePosition(frame: ClientWindowFrame) {
    const saved = frame.restorePosition;
    frame.restorePosition = undefined;
    const width = frame.boxTarget?.width ?? frame.el.el.offsetWidth;
    const height = frame.boxTarget?.height ?? frame.el.el.offsetHeight;
    if (!saved) {
        // 一直自动居中的窗口：动画目标也按恢复后的尺寸居中，避免先缩在左上角再跳到中间
        const centered = frameWillAutoCenter(frame);
        if (frame.box.gear && frame.box.target) frame.box.centered = centered;
        const position = centered ? windowCenterManager.centeredPosition(width, height) : { left: wino.l, top: wino.t };
        setClientFramePosition(frame, position.left, position.top);
        return;
    }
    // 记忆位置是显式位置：像用户手动摆过一样固定住，后续尺寸变化也不再自动居中
    windowCenterManager.pauseCentering(frame.handle);
    // 正在跑的整框动画按这个位置走；结束后也不把居中交还回去
    frame.box.centered = false;
    frame.box.pausedCentering = false;
    // 恢复后的窗口可能比原来大，位置贴边时收回可用区
    const position = windowManager.clampPosition({ left: saved.left, top: saved.top, width, height });
    setClientFramePosition(frame, position.left, position.top);
}

/** 结束盒动画：撤掉预览，回到真实尺寸并恢复自动居中 */
function releaseFrameBox(frame: WindowFrame) {
    // 启动期的位置轨道到此为止（通常已冻结在目标中心）；之后的位置动画按目标走
    frame.box.positionOf = undefined;
    if (frame.internal) {
        // 子窗口的盒已经落在 placeChildWindow 落点上，不动；
        // 顶层内部窗口收尾落回正常尺寸并恢复居中
        if (!windowParents.has(frame.handle)) {
            const size = internalWindowNormalSize(frame);
            if (size) {
                frame.surfaceWidth = size.width;
                frame.surfaceHeight = size.height;
                const position = windowCenterManager.centeredPosition(size.width, size.height);
                writeFrameBox(frame, position.left, position.top, size.width, size.height);
            }
        }
        windowCenterManager.resumeCentering(frame.handle);
        return;
    }
    frame.body.removeAttribute("data-resize-preview");
    frame.body.style.removeProperty("--resize-preview-width");
    frame.body.style.removeProperty("--resize-preview-height");
    frame.body.style.left = "0px";
    applyClientFrameChrome(frame);
    applyFrameSurfaceSize(frame, undefined, undefined, false);
    // 启动途中进入全屏：启动盒动画是按窗口中心收缩的，收尾时要把全屏窗口钉回输出左上角
    if (frame.semantic.fullscreen) setClientFramePosition(frame, 0, 0);
    windowCenterManager.resumeCentering(frame.handle);
    windowCenterManager.centerWindow(frame.handle);
}

/** 自动 resize 是否该走动画：手动拖拽走自己的路径；盒动画进行中由调用方打断重开 */
function canAnimateFrameLayout(frame: ClientWindowFrame) {
    if (frame.pending || frame.box.gear) return false;
    if (resizingWindowId === frame.handle || resizeSettleTimers.has(frame.handle)) return false;
    return clientWindowFrames.has(frame.handle);
}

/** 整框动画是否按当前尺寸逐帧居中；全屏和已暂停居中的窗口按目标位置走 */
function frameLayoutCentered(frame: ClientWindowFrame, center: boolean) {
    return center && !windowCenterManager.isPaused(frame.handle) && windowCenterManager.willCenter(frame.handle);
}

/** 本地客户端窗口的 BoxHost：写外框时顺带拉伸内容 */
function frameBoxHost(frame: WindowFrame): WindowBoxHost {
    return {
        handle: frame.handle,
        current: () => frame.boxSource.current ?? currentFrameBox(frame),
        write: (box) => writeFrameBox(frame, box.left, box.top, box.width, box.height, "transition"),
        centeredPosition: (width, height) => windowCenterManager.centeredPosition(width, height),
        pauseCentering: (handle) => windowCenterManager.pauseCentering(handle),
        resumeCentering: (handle) => windowCenterManager.resumeCentering(handle),
    };
}

/** 自动 resize：盒动画走完整框过渡，内容只拉伸实时内容，新 buffer 到了直接换（硬切） */
function startFrameLayoutTransition(frame: ClientWindowFrame, target: WindowBox, center = true) {
    const from = currentFrameBox(frame);
    if (!from) return;
    startWindowBoxTransition(frameBoxHost(frame), frame.box, target, {
        // 全屏必须铺到 0,0：不能按窗口可用区（工具栏内缩）重新居中；
        // 已暂停居中的窗口（用户摆过、刚从最大化/全屏恢复）也按目标位置走
        centered: frameLayoutCentered(frame, center),
        pauseCentering: !windowCenterManager.isPaused(frame.handle),
        onFinish: () => finishFrameLayoutTransition(frame),
    });
}

/** 自动 resize 重新瞄准：位置/尺寸变了就按剩余时间走完 */
function retargetFrameLayout(frame: ClientWindowFrame) {
    retargetWindowBoxTransition(frameBoxHost(frame), frame.box);
}

/** 取消自动 resize（关闭/回收时）：只清理状态，不写最终尺寸 */
function cancelFrameLayoutTransition(frame: WindowFrame) {
    cancelWindowBoxTransition(frame.box);
    frame.box.positionOf = undefined;
}

/** 自动 resize 结束：盒停在这次的目标 */
function finishFrameLayoutTransition(frame: ClientWindowFrame) {
    frame.body.style.left = "0px";
    applyClientFrameChrome(frame);
    // 目标是桌面这次请求的盒；客户端还没按目标提交时不能从 body 反推回去，
    // 否则会把已经动画到的最大化/全屏盒缩回旧内容尺寸。
    const target = frame.boxTarget;
    if (target) {
        writeFrameBoxSize(frame, target.width, target.height);
        const content = frame.semantic.toContentSize(target);
        frame.surfaceWidth = content.width;
        frame.surfaceHeight = content.height;
    }
    settleFrameContentStretch(frame);
    windowCenterManager.centerWindowIfAuto(frame.handle);
}

/**
 * 桌面主动设定内容尺寸（最大化/恢复/全屏/界面缩放）。
 * 自动 resize 时改内容尺寸并起一段位置+尺寸的整框过渡，内容拉伸实时内容、新 buffer 到了硬切；
 * 紧随其后的 setClientFramePosition 会把目标位置补进来。
 */
function setClientFrameLayout(
    frame: ClientWindowFrame,
    contentWidth: number,
    contentHeight: number,
    opts: { fullscreen?: boolean; animate?: boolean } = {},
) {
    // mask 替换期间本地 frame 的位置/尺寸只由 mask 自己写
    if (clientBackflowBlocked(frame.handle)) return;
    const fullscreen = opts.fullscreen ?? false;
    const animate = opts.animate !== false && canAnimateFrameLayout(frame);
    frame.semantic.fullscreen = fullscreen;
    const width = Math.max(1, contentWidth);
    const height = Math.max(1, contentHeight);
    frame.body.style.left = "0px";
    // body 的实际尺寸由渲染层按客户端提交的 window geometry 写；这里只写目标盒。
    // 提前把 body 改成目标尺寸会让「已画内容按实际尺寸拉伸」失去基准，过渡时出现空隙/闪烁。
    applyClientFrameChrome(frame);
    frame.surfaceWidth = width;
    frame.surfaceHeight = height;
    // 内容 → 外框的换算（服务器栏）由包装器做
    const outer = frame.semantic.toOuterSize({ width, height });
    frame.boxTarget = outer;

    // 过渡中又改了布局：打断重开（恒定时长），只更新目标尺寸
    if (frame.box.gear) {
        if (frame.box.target) {
            frame.box.target = { ...frame.box.target, width: outer.width, height: outer.height };
            // 动画还在跑时也要按这次布局的语义决定是否居中：
            // 从恢复居中的动画切进全屏，如果继续居中，全屏尺寸会被放到可用区中心（顶部冒出去）
            frame.box.centered = frameLayoutCentered(frame, !fullscreen);
            retargetFrameLayout(frame);
        }
        return;
    }
    if (animate) {
        const from = currentFrameBox(frame);
        // 尺寸没变就不做整框过渡，避免重复布局时内容闪一下
        if (from && (Math.abs(from.width - outer.width) > 0.5 || Math.abs(from.height - outer.height) > 0.5)) {
            startFrameLayoutTransition(frame, { left: from.left, top: from.top, ...outer }, !fullscreen);
            return;
        }
    }
    writeFrameBoxSize(frame, outer.width, outer.height);
    settleFrameContentStretch(frame);
    windowCenterManager.centerWindowIfAuto(frame.handle);
}

function setClientFramePosition(frame: ClientWindowFrame, left: number, top: number) {
    if (clientBackflowBlocked(frame.handle)) return;
    // 整框动画中的位置也是动画目标的一部分：直接写内联位置会先跳到终点，下一帧又被打回动画值
    if (frame.box.gear && frame.box.target) {
        if (Math.abs(frame.box.target.left - left) > 0.01 || Math.abs(frame.box.target.top - top) > 0.01) {
            frame.box.target = { ...frame.box.target, left, top };
            retargetFrameLayout(frame);
        }
        return;
    }
    writeFrameBoxPosition(frame, Math.round(left), Math.round(top));
}

function updateClientFrameIcon(frame: ClientWindowFrame, appid: string) {
    frame.icon.clear();
    if (!appid) {
        overviewWindowBadges.get(frame.handle)?.setIconNode(undefined);
        return;
    }
    void (async () => {
        const desk = await desktopApp(appid);
        const path = desk ? await MSysApi.getDesktopIcon(desk.icon || "", { theme: setting.get("icon.theme") }) : "";
        // await 期间 appid 可能又变了
        if (frame.appid !== appid) return;
        const badge = overviewWindowBadges.get(frame.handle);
        if (!path) {
            badge?.setIconNode(undefined);
            return;
        }
        frame.icon.add(
            image(path, desk?.name || appid).style({
                width: "100%",
                height: "100%",
                objectFit: "contain",
            }),
        );
        badge?.setIconUrl(path, desk?.name || appid);
    })().catch(() => {});
}

function updateClientFrameInfo(frame: ClientWindowFrame, info: WindowInfo) {
    const title = info.title || info.appid || "窗口";
    frame.title.sv(title);
    overviewWindowBadges.get(frame.handle)?.setTitle(title);
    if (frame.appid !== info.appid) {
        frame.appid = info.appid;
        updateClientFrameIcon(frame, info.appid);
    }
}

function beginClientFrameMove(
    frame: ClientWindowFrame,
    handle: WinHandle,
    e: PointerEvent,
    onClick?: (up: PointerEvent) => void,
    onMoved?: () => void,
) {
    viewData.focusWin(handle);
    windowCenterManager.pauseCentering(handle);
    // 子窗口被拖走后不再自动回到父窗口正中
    if (windowParents.has(handle)) childWindowPinned.add(handle);
    const startX = e.clientX;
    const startY = e.clientY;
    const rect = frame.el.el.getBoundingClientRect();
    const parentRect = frame.el.el.parentElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const origLeft = rect.left - parentRect.left;
    const origTop = rect.top - parentRect.top;
    let lastLeft = Math.round(origLeft);
    let lastTop = Math.round(origTop);
    let dragged = false;

    function onPointerMove(ev: PointerEvent) {
        if (
            !dragged &&
            (Math.abs(ev.clientX - startX) > TITLEBAR_CLICK_MOVE_TOLERANCE ||
                Math.abs(ev.clientY - startY) > TITLEBAR_CLICK_MOVE_TOLERANCE)
        ) {
            dragged = true;
        }
        const area = windowManager.workArea();
        const width = frame.el.el.offsetWidth;
        const height = frame.el.el.offsetHeight;
        const maxX = Math.max(area.left, area.left + area.width - width);
        const maxY = Math.max(area.top, area.top + area.height - height);
        const left = Math.min(Math.max(area.left, Math.round(ev.clientX - startX + origLeft)), maxX);
        const top = Math.min(Math.max(area.top, Math.round(ev.clientY - startY + origTop)), maxY);
        if (!windowParents.has(handle)) {
            const screen = viewData.screenOf(handle);
            if (screen) {
                const moves = planDodges(screen, handle, { x: left, y: top, w: width, h: height });
                if (!moves) return;
                applyDodges(moves);
            }
        }
        writeFrameBoxPosition(frame, left, top);
        moveChildWindows(handle, left - lastLeft, top - lastTop);
        lastLeft = left;
        lastTop = top;
    }
    function cleanup() {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerCancel);
    }
    function onPointerUp(ev: PointerEvent) {
        cleanup();
        if (dragged) onMoved?.();
        else onClick?.(ev);
    }
    function onPointerCancel() {
        cleanup();
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerCancel, { once: true });
}

/** 本地内容构建器的桌面行为注入（聚焦/关闭/双击/拖动/popup 宿主） */
const localFrameContentDeps: LocalFrameContentDeps = {
    toggleMaximize: (handle) => {
        viewData.focusWin(handle);
        toggleMaximizeWindow(handle);
    },
    close: (handle) => server.server.notify("window.close", handle),
    consumeTitlebarClick: (handle, x, y) => {
        const doubleClick = isTitlebarDoubleClick(handle, x, y);
        lastTitlebarClick = undefined;
        return doubleClick;
    },
    beginMove: (frame, handle, e) =>
        beginClientFrameMove(frame, handle, e, (up) => recordTitlebarClick(handle, up.clientX, up.clientY)),
    setPopupHost: (renderId, host) => render.setPopupHost(renderId, host),
};

/**
 * 远端 mask 的内容：自己的标题栏 + 居中卡片。它替换本地 content，
 * 移动/最大化/恢复只改本地 frame，不回写源客户端。
 */
function createRemoteMaskContent(
    frame: ClientWindowFrame,
    state: SourceWindowMask,
    onTakeBack: () => void,
    op?: { child?: boolean },
): {
    content: ClientFrameContent;
    title: ElType<HTMLElement>;
    detail: ElType<HTMLElement>;
    video: ElType<HTMLElement>;
    perf: ElType<HTMLElement>;
} {
    // 子窗口的遮罩没有最大化：子窗口不参与最大化/全屏，只保留关闭（接管）按钮
    const child = op?.child === true;
    const icon = view()
        .style({ width: "18px", height: "18px", flexShrink: "0", display: "flex", alignItems: "center" })
        .add(getIconXEl("connect", { size: 18, width: 20, height: 20 }));
    const panel = createRemoteMaskPanel(state, onTakeBack);
    const content = createClientFrameContent({
        title: "",
        icon,
        body: panel.body.el,
        layout: "overlay",
        decorated: true,
        maximizeControl: !child,
        onToggleMaximize: () => {
            if (!child) toggleMaskMode(state.windowId);
        },
        onClose: onTakeBack,
        onTitlebarPointerDown: (e) => {
            if (e.button !== 0) return;
            const doubleClick = isTitlebarDoubleClick(state.windowId, e.clientX, e.clientY);
            lastTitlebarClick = undefined;
            if ((e.target as HTMLElement).closest("button, input, select, textarea")) return;
            e.stopPropagation();
            if (doubleClick) {
                if (!child) toggleMaskMode(state.windowId);
                return;
            }
            beginClientFrameMove(
                frame,
                state.windowId,
                e,
                (up) => recordTitlebarClick(state.windowId, up.clientX, up.clientY),
                () => updateMaskNormalBox(state.windowId),
            );
        },
    });
    return { content, title: content.title, detail: panel.detail, video: panel.video, perf: panel.perf };
}

function createClientWindowFrame(info: WindowInfo, content: HTMLElement, birth: WindowBox): ClientWindowFrame {
    const el = view()
        .data({ "client-frame": "", "client-window": info.handle })
        .style({
            position: "absolute",
            boxSizing: "border-box",
            // 建立一个本窗口的层叠上下文：标题栏/热区的 z-index 只在本窗口内生效，
            // 不能盖到 DOM 顺序更靠上的其它窗口；用 z-index 而不是 isolation，
            // 避免窗口成为 backdrop root 后标题栏的 backdrop-filter 看不到后面的桌面。
            zIndex: "0",
            // 出生契约：位置+大小一次写全，任何时刻读外框盒都是完整矩形
            left: `${birth.left}px`,
            top: `${birth.top}px`,
            width: `${birth.width}px`,
            height: `${birth.height}px`,
        });
    const semantic = new WindowSemantic(() => windowManager.titlebarHeight());
    semantic.appDecorated = info.decorated;
    let frame!: ClientWindowFrame;
    frame = {
        handle: info.handle,
        el,
        header: view(),
        icon: view(),
        title: txt(""),
        content: { el: view(), decor: view(), body: content },
        body: content,
        controls: [],
        maximizeIcon: view(),
        restoreIcon: view(),
        semantic,
        appid: "",
        renderId: info.renderId,
        surfaceWidth: 1,
        surfaceHeight: 1,
        box: { centered: false, pausedCentering: false },
        ...createFrameGeometry(() => frame),
    };
    setFrameContent(frame, createLocalFrameContent(frame, info.handle, content, localFrameContentDeps));
    updateClientFrameInfo(frame, info);
    applyClientFrameChrome(frame);
    syncClientFrameMaximized(frame, info.states.maximized);
    clientFrameByRenderId.set(info.renderId, frame);
    // 出生契约：内容还没有几何时保持出生盒（真实尺寸由启动/占位线随后接管），
    // 这时对齐内容只会把小盒截胡成 1×1；内容已有几何（客户端先提交）才直接对齐
    const measured = frameContentDisplaySize(frame);
    if (measured.width > 1 && measured.height > 1) applyFrameSurfaceSize(frame);
    semantic.paintedSize = { width: frame.surfaceWidth, height: frame.surfaceHeight };
    return frame;
}

/**
 * 从启动第一帧就存在的 frame 元素和 mask；标题栏、窗口按钮等客户端到达后再补。
 * 窗口到达只填 content/handle，元素不换，渲染轴因此从头到尾是同一个。
 */
function createPendingWindowFrame(
    name: string,
    appid: string | undefined,
    iconSrc: string | undefined,
    onCancel: () => void,
): ClientWindowFrame & { killBtn: ElType<HTMLElement>; closeBtn: ElType<HTMLElement> } {
    const el = view().data({ "client-frame": "", "pending-frame": "" }).style({
        position: "absolute",
        boxSizing: "border-box",
        zIndex: "0",
        // intro 播完后由启动动画显示；此前只显示 intro 图标
        opacity: "0",
    });
    const mask = createLaunchPanel(name, iconSrc, onCancel, onCancel);
    mask.panel.data({ "desktop-ui": "pending-frame" });
    mask.panel.style({
        position: "absolute",
        left: "0",
        top: "0",
        width: "100%",
        height: "100%",
        zIndex: "7",
        opacity: "1",
    });
    el.add(mask.panel);
    const semantic = new WindowSemantic(() => windowManager.titlebarHeight());
    let frame!: ClientWindowFrame & { killBtn: ElType<HTMLElement>; closeBtn: ElType<HTMLElement> };
    frame = {
        handle: "",
        el,
        header: view(),
        icon: view(),
        title: txt(name || appid || ""),
        content: { el: mask.panel, decor: mask.panel, body: mask.panel.el },
        body: mask.panel.el,
        controls: [],
        maximizeIcon: view(),
        restoreIcon: view(),
        semantic,
        appid: appid ?? "",
        renderId: "",
        surfaceWidth: 1,
        surfaceHeight: 1,
        box: { centered: false, pausedCentering: false },
        ...createFrameGeometry(() => frame),
        launching: true,
        pending: true,
        mask: mask.panel,
        maskSetIcon: mask.setIcon,
        killBtn: mask.killBtn,
        closeBtn: mask.closeBtn,
    };
    return frame;
}

function jump2Win(winid: MWinId) {
    viewData.jumpToWin(winid);
}

/** 远端窗口结果在点击设备本地跳转：优先已有镜像，否则跳到待拉取窗口 */
function jumpToRemoteWindowResult(deviceId: string, windowId: string): boolean {
    const key = `${deviceId}/${windowId}`;
    const handles = new Set(viewData.listWindows().map((win) => win.handle));
    for (const handle of [`remote-window:${key}`, `remote-pending:${key}`]) {
        if (handles.has(handle)) {
            jump2Win(handle);
            return true;
        }
    }
    return false;
}

// ── 桌面自己的 DOM 窗口 ────────────────────────────────────────────────────────────────────────
// 设置窗口、文件选择器不是 Wayland 客户端，但参与虚拟桌面、总览、聚焦和关闭，
// 与客户端窗口走同一套 ViewData / WindowCenterManager 逻辑；带 parent 的内部窗口
// 和客户端子窗口一样，不占屏、叠在父窗口上（文件选择器就挂在发起请求的应用上）。
const SETTINGS_WINDOW_ID = "internal:settings";

type InternalWindowContent = {
    el: ElType<HTMLElement>;
    dispose?: () => void;
};

type InternalWindowHandle = {
    el: ElType<HTMLElement>;
    close(): void;
    /** 客户端样式标题栏的最大化/恢复状态 */
    setMaximized?(maximized: boolean): void;
};

type InternalWindowOptions = {
    id: string;
    title: string;
    icon?: HTMLElement | { el: HTMLElement };
    width: number;
    height: number;
    /**
     * 父窗口（客户端 handle 或别的内部窗口）：有父窗口时不占虚拟屏，
     * 覆盖在父窗口所在屏的上面，并随父窗口移动。文件选择器用它挂到发起请求的应用上。
     */
    parent?: MWinId;
    /** 模态：挡住父窗口的指针/滚动/键盘，直到本窗口关闭 */
    modal?: boolean;
    /** 是否显示桌面绘制的标题栏；客户端自绘装饰的窗口应设为 false */
    header?: boolean;
    /** 是否显示桌面绘制的关闭按钮；客户端自绘装饰的窗口由内容自己的按钮关闭 */
    closeButton?: boolean;
    /** 用客户端窗口样式的标题栏（最大化/恢复 + 关闭），供远端窗口镜像使用 */
    clientTitlebar?: boolean;
    /** 客户端样式标题栏的最大化/恢复按钮 */
    onToggleMaximize?: () => void;
    /** 内部窗口支持最大化/恢复：外框动画、圆角和缩放热区都由 frame 统一处理 */
    maximizable?: boolean;
    /** 普通关闭按钮的行为；缺省直接关闭内部窗口 */
    onRequestClose?: () => void;
    /** 全局预览卡片上关闭按钮的行为；缺省和普通关闭一致 */
    onOverviewClose?: () => void;
    /** 已有内容（远端窗口镜像）：标题栏和主体都已经拼好，内部窗口只提供外壳 */
    content?: ClientFrameContent;
    /**
     * 全局预览角标。远端窗口显示「窗口图标 + 连接图标」：窗口图标异步解析，
     * 拿不到时只显示连接图标；`pendingRemote` 也走这一支加角标。
     */
    overviewBadge?: { remote?: boolean; icon?: () => Promise<string | undefined> };
    /** 自带出场动画（远程镜像等）：不走统一 frame 启动 */
    launch?: false;
    /** 启动起飞点（视口矩形，如点击的图标位）；缺省可用中心 64×64 */
    launchFrom?: LaunchRect;
    build?(host: { inner: ElType<HTMLDivElement>; close: () => void }): InternalWindowContent;
    /** 关闭前调用，例如取消尚未结束的文件选择请求 */
    onClose?(): void;
    /** 窗口完全回收后调用，例如显示下一个排队请求 */
    onClosed?(): void;
    /**
     * 待拉取远端窗口：占一张待拉取虚拟屏，不切屏、不聚焦，
     * 也没有拖动/缩放/关闭/总览按钮；尺寸和状态由远端窗口元数据驱动。
     */
    pendingRemote?: boolean;
    /** 挂到已有虚拟屏（镜像原地替换待拉取 mask 时用）；缺省新建屏 */
    screen?: ViewScreen;
    /** 打开后是否聚焦，默认 true；待拉取 mask 为 false */
    focus?: boolean;
    /** 是否交给自动居中，默认 true；待拉取 mask 自己按源尺寸摆位 */
    center?: boolean;
    /**
     * 自动拉取的远端镜像：占后台屏（待拉取之后、常规屏之前），
     * 不切屏、不聚焦、不关预览、不动画。
     */
    background?: boolean;
};

/** 内部窗口由桌面绘制的标题栏高度（逻辑 px；视觉高度再乘 desktop-ui-scale） */
const INTERNAL_WINDOW_HEADER_HEIGHT = 48;
/** 内部窗口离可用区边缘的最小留白（视觉 px） */
const INTERNAL_WINDOW_MARGIN = 12;

function openInternalWindow(op: InternalWindowOptions): InternalWindowHandle | undefined {
    if (!op.pendingRemote && !op.background && viewData.overview) viewData.setOverview(false);
    if (internalWindows.has(op.id)) {
        jump2Win(op.id);
        const existing = internalWindows.get(op.id);
        return existing ? { el: existing.el, close: existing.close, setMaximized: existing.setMaximized } : undefined;
    }

    // 父窗口已经不存在时退化成独立窗口，避免对话框挂在一个已关闭的应用上
    let parent = op.parent === undefined ? undefined : rootWindow(op.parent);
    if (parent !== undefined && !internalWindows.has(parent) && !server.server.windows.get(parent)) parent = undefined;

    const screen = op.screen
        ? viewData.attachWindowToScreen(op.id, op.screen, {
              focus: !op.pendingRemote && op.background !== true && op.focus !== false,
              used: !op.pendingRemote && op.background !== true,
              keepOverview: op.pendingRemote === true || op.background === true,
          })
        : op.pendingRemote
          ? viewData.addPendingWindowScreen(op.id)
          : viewData.addWindowScreen(op.id, parent, { focus: op.background !== true });
    if (parent !== undefined) {
        windowParents.set(op.id, parent);
        if (op.modal) modalWindows.add(op.id);
    }
    const prebuilt = op.content;
    // 普通内部窗口的外框由 frame 用显式 px 管理；预构建窗口（远端镜像）自己按内容尺寸排
    const initialSize = prebuilt ? undefined : internalWindowSize({ width: op.width, height: op.height });
    const root = view("y")
        .data({ "internal-window": op.id })
        .style({
            position: "absolute",
            ...(initialSize
                ? { width: `${initialSize.width}px`, height: `${initialSize.height}px` }
                : {
                      width: `calc(${op.width}px * var(--desktop-ui-scale, 1))`,
                      height: `calc(${op.height}px * var(--desktop-ui-scale, 1))`,
                      maxWidth: `calc(var(--window-work-area-width, 100vw) - ${INTERNAL_WINDOW_MARGIN * 2}px)`,
                      maxHeight: `calc(var(--window-work-area-height, 100vh) - ${INTERNAL_WINDOW_MARGIN * 2}px)`,
                  }),
            borderRadius: "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))",
            background: "rgba(245, 245, 245, 0.97)",
            backdropFilter: "blur(18px)",
            boxShadow: "0 12px 40px #00000033",
            boxSizing: "border-box",
        });
    // 内容单独裁剪圆角；根节点不裁剪，缩放热区才能跨到窗口外
    const clip = view().style({
        position: "absolute",
        inset: "0",
        borderRadius: "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))",
        overflow: "hidden",
    });
    root.add(clip);
    // 外层窗口尺寸用视觉 px（居中/拖动/缩放沿用通用窗口逻辑）；内容在内层按屏幕缩放放大
    const inner = view("y").style({
        width: "100%",
        height: "100%",
        position: "relative",
        color: "#111",
        fontFamily: "sans-serif",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        zoom: "var(--desktop-ui-scale, 1)",
    });
    clip.add(inner);

    let frame: InternalWindowFrame | undefined;

    function closeWindow() {
        const entry = internalWindows.get(op.id);
        if (!entry) return;
        const pending = pendingRemoteMaskByWindowId.get(op.id);
        if (pending) {
            pendingRemoteMasks.delete(pending.key);
            pendingRemoteMaskByWindowId.delete(op.id);
        }
        if (frame) {
            cancelWindowBoxTransition(frame.box);
            internalWindowFrames.delete(op.id);
            windowStateAdapters.delete(op.id);
            launchCtl.dropInternal(op.id);
        }
        internalWindows.delete(op.id);
        overviewWindowBadges.delete(op.id);
        op.onClose?.();
        // closeWin 里要按父窗口恢复焦点，映射在它之后清
        viewData.closeWin(op.id);
        windowParents.delete(op.id);
        modalWindows.delete(op.id);
        childWindowPinned.delete(op.id);
        windowCenterManager.removeWindow(op.id);
        removeResizeHandles(op.id);
        entry.dispose?.();
        removeWindowSlot(entry.el.el);
        entry.el.remove();
        op.onClosed?.();
    }

    const content: InternalWindowContent = prebuilt ?? op.build?.({ inner, close: closeWindow }) ?? { el: view() };
    const requestClose = op.onRequestClose ?? closeWindow;
    const toggleMaximize = op.onToggleMaximize ?? (op.maximizable ? () => toggleMaximizeWindow(op.id) : undefined);

    const closeBtn = createWindowCloseButton({
        size: 24,
        onClick: requestClose,
    }).style({
        position: "absolute",
        top: "12px",
        right: "12px",
        zIndex: "20",
    });

    // 远端窗口镜像：标题栏改成和客户端窗口一致的样子，最大化/恢复按钮也一致
    let setMaximized: ((maximized: boolean) => void) | undefined;
    let header: ElType<HTMLElement>;
    if (prebuilt) {
        header = prebuilt.titlebar ?? view();
        const maximizeIcon = prebuilt.maximizeIcon;
        const restoreIcon = prebuilt.restoreIcon;
        setMaximized = (maximized) => {
            maximizeIcon?.style({ display: maximized ? "none" : "flex" });
            restoreIcon?.style({ display: maximized ? "flex" : "none" });
        };
    } else if (op.clientTitlebar) {
        const bar = createClientTitlebar({
            title: op.title,
            icon: op.icon,
            headerStyle: CLIENT_FRAME_TITLEBAR_STYLE,
            titleStyle: CLIENT_FRAME_TITLE_STYLE,
            onToggleMaximize: () => toggleMaximize?.(),
            onClose: () => requestClose(),
        });
        header = bar.header;
        setMaximized = bar.setMaximized;
    } else {
        const headerTitle = txt(op.title).style({
            ...gTextStyle.title,
            flex: "1",
            minWidth: "0",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
        });
        header = view("x")
            .style({
                height: `${INTERNAL_WINDOW_HEADER_HEIGHT}px`,
                alignItems: "center",
                gap: "10px",
                padding: "0 46px 0 16px",
                flexShrink: "0",
                borderBottom: "1px solid #00000012",
                boxSizing: "border-box",
                minWidth: "0",
            })
            .add([...(op.icon ? [op.icon] : []), headerTitle]);
    }
    header.data({ "internal-window-header": "" });

    // 预构建内容自带装饰（标题栏/圆角/阴影）；内部窗口外壳只提供槽和缩放热区
    if (prebuilt) {
        root.style({ background: "transparent", backdropFilter: "none", boxShadow: "none", borderRadius: "0" });
        clip.style({ borderRadius: "0", overflow: "visible" });
    }

    let maximized = false;
    let active = false;
    const setActive = (next: boolean) => {
        active = next;
        if (prebuilt) {
            prebuilt.el.el.toggleAttribute("data-active", next);
            return;
        }
        // 装饰由内容自己决定；frame 只把最大化/激活状态传过来
        root.style({
            boxShadow: maximized ? "none" : next ? "0 16px 48px #00000044" : "0 12px 40px #0000002a",
        });
    };
    setActive(false);

    if (!prebuilt) {
        const setHeaderMaximized = setMaximized;
        setMaximized = (next) => {
            maximized = next;
            setHeaderMaximized?.(next);
            const radius = next ? "0px" : "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))";
            root.el.toggleAttribute("data-maximized", next);
            root.style({
                borderRadius: radius,
                boxShadow: next ? "none" : active ? "0 16px 48px #00000044" : "0 12px 40px #0000002a",
            });
            clip.style({ borderRadius: radius });
        };
    }

    if (prebuilt) {
        inner.add([prebuilt.el, ...(op.closeButton === false ? [] : [closeBtn])]);
    } else {
        inner.add([
            ...(op.header === false ? [] : [header]),
            content.el,
            ...(op.closeButton === false ? [] : [closeBtn]),
        ]);
    }
    if (!op.pendingRemote) root.on("pointerdown", () => viewData.focusWin(op.id));

    // 标题栏拖动。拖动后暂停自动居中，避免父容器变化时把窗口拽回中间。
    // 待拉取 mask 的标题栏只是显示，不参与拖动；位置不跟随源窗口，也不允许本机修改。
    if (!op.pendingRemote)
        header.on("pointerdown", (e) => {
            if ((e.target as HTMLElement).closest("button, input, select, textarea")) return;
            if (op.clientTitlebar && toggleMaximize && e.button === 0) {
                if (isTitlebarDoubleClick(op.id, e.clientX, e.clientY)) {
                    e.preventDefault();
                    lastTitlebarClick = undefined;
                    toggleMaximize();
                    return;
                }
            }
            windowCenterManager.pauseCentering(op.id);
            if (windowParents.has(op.id)) childWindowPinned.add(op.id);
            const startX = e.clientX;
            const startY = e.clientY;
            let moved = false;
            const rect = root.el.getBoundingClientRect();
            const parentRect = root.el.parentElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
            const origLeft = rect.left - parentRect.left;
            const origTop = rect.top - parentRect.top;
            let lastLeft = Math.round(origLeft);
            let lastTop = Math.round(origTop);

            function onPointerMove(ev: PointerEvent) {
                if (Math.abs(ev.clientX - startX) > TITLEBAR_CLICK_MOVE_TOLERANCE) moved = true;
                if (Math.abs(ev.clientY - startY) > TITLEBAR_CLICK_MOVE_TOLERANCE) moved = true;
                const left = Math.round(ev.clientX - startX + origLeft);
                const top = Math.round(ev.clientY - startY + origTop);
                writeWindowBoxPosition(op.id, root.el, left, top);
                moveChildWindows(op.id, left - lastLeft, top - lastTop);
                lastLeft = left;
                lastTop = top;
            }
            function cleanup() {
                window.removeEventListener("pointermove", onPointerMove);
                window.removeEventListener("pointerup", cleanup);
                window.removeEventListener("pointercancel", cleanup);
                if (!moved && op.clientTitlebar && toggleMaximize) {
                    recordTitlebarClick(op.id, startX, startY);
                }
            }
            window.addEventListener("pointermove", onPointerMove);
            window.addEventListener("pointerup", cleanup, { once: true });
            window.addEventListener("pointercancel", cleanup, { once: true });
        });

    internalWindows.set(op.id, {
        el: root,
        title: op.title,
        setActive,
        close: requestClose,
        setMaximized,
        dispose: content.dispose,
    });
    addWindow(screen, root.el, op.id, parent === undefined && op.center !== false);
    frame = createInternalWindowFrame(op, root, inner);
    internalWindowFrames.set(op.id, frame);
    const entry = internalWindows.get(op.id);
    if (entry) entry.frame = frame;
    // 初始外框转成显式 px；未手动 resize 时 applyUiScale 会按逻辑尺寸重新写
    writeFrameBox(frame, root.el.offsetLeft, root.el.offsetTop, root.el.offsetWidth, root.el.offsetHeight);
    if (!prebuilt) {
        // 内容订阅几何轴：和 mask 一样是重排型跟盒——内容根铺满逻辑盒，内部布局自己重排。
        // 内部窗口的标题栏在内容里，frame 级没有栏，内容根就是整个外框的逻辑投影
        frame.boxSource.subscribe((box) => {
            const scale = uiScale > 0 ? uiScale : 1;
            pack(inner.el).style({
                width: `${Math.max(1, box.width / scale)}px`,
                height: `${Math.max(1, box.height / scale)}px`,
            });
        });
        if (op.maximizable) installInternalWindowMaximize(frame);
        // 内部窗口走统一 frame 启动（与普通窗口同一入口）：顶层从来源/可用中心、
        // 带 parent 的（文件选择器等）从父窗中心起飞。自绘 DOM 一开始就完整（painted），
        // 空 mask 在支配交接时直接开替换
        if (!op.pendingRemote && op.launch !== false) {
            const launch = {
                name: op.title,
                appid: undefined,
                content: { width: frame.surfaceWidth, height: frame.surfaceHeight },
                screen,
                from: op.launchFrom,
            };
            if (parent !== undefined) beginChildLaunch(frame, parent, launch);
            else beginTopLevelLaunch(frame, launch);
        }
    }
    if (!op.pendingRemote) {
        addResizeHandles(root.el, op.id, false);
        // 子窗口不在总览里单独成卡，关闭按钮由父窗口那张卡负责
        if (parent === undefined) {
            createOverviewWindowCloseButton(op.onOverviewClose ?? closeWindow).addInto(root.el);
            createOverviewWindowPinButton(op.id).addInto(root.el);
        } else placeChildWindow(op.id, true);
    }
    // 顶层内部窗口都有预览角标；待拉取远端窗口不能操作，但也有图标和标题
    if (parent === undefined) {
        const badge = createOverviewWindowBadge({
            title: op.title,
            // 远端角标的第一个图标由 overviewBadge.icon 异步解析，不用内容里的连接图标
            icon: op.overviewBadge ? undefined : op.icon,
            remote: op.overviewBadge?.remote === true,
        });
        overviewWindowBadges.set(op.id, badge);
        badge.el.addInto(root.el);
        if (op.overviewBadge?.icon) {
            const load = op.overviewBadge.icon;
            void load()
                .then((src) => {
                    if (src && overviewWindowBadges.get(op.id) === badge) badge.setIconUrl(src, op.title);
                })
                .catch(() => {});
        }
    }
    if (op.pendingRemote !== true && op.background !== true && op.focus !== false) viewData.focusWin(op.id);
    return { el: root, close: closeWindow, setMaximized };
}

function createInternalWindowFrame(
    op: InternalWindowOptions,
    root: ElType<HTMLDivElement>,
    inner: ElType<HTMLDivElement>,
): InternalWindowFrame {
    const width = Math.max(1, root.el.offsetWidth);
    const height = Math.max(1, root.el.offsetHeight);
    // 预构建内容（远端镜像/待拉取 mask）自己按内容尺寸排盒：最大化/全屏要盖过工具栏占位
    const contentOwned = op.content !== undefined;
    // 内部窗口没有服务器栏（内容自带标题栏布局），语义只记状态；内容按布局重排，不订阅拉伸
    const semantic = new WindowSemantic(() => windowManager.titlebarHeight());
    return {
        handle: op.id,
        el: root,
        body: inner.el,
        semantic,
        boxSource: new FrameBoxSource(
            (box) =>
                root.style({
                    left: `${box.left}px`,
                    top: `${box.top}px`,
                    width: `${box.width}px`,
                    height: `${box.height}px`,
                    ...(contentOwned ? { maxWidth: "none", maxHeight: "none" } : {}),
                }),
            () => currentWindowBox(root.el),
        ),
        surfaceWidth: width,
        surfaceHeight: height,
        box: { centered: false, pausedCentering: false },
        internal: true,
        logicalSize: { width: op.width, height: op.height },
        // 预构建内容的尺寸由内容自己管理（镜像跟源窗口、mask 跟源尺寸），不随界面缩放重写
        userSized: contentOwned,
        contentOwned,
        wasPaused: false,
        painted: true,
        pending: false,
    };
}

/** 普通内部窗口按逻辑尺寸算外框（视觉 px，已按可用区留白夹住） */
function internalWindowSize(logical: { width: number; height: number }): { width: number; height: number } {
    const area = windowManager.workArea();
    return {
        width: Math.min(
            Math.max(1, area.width - INTERNAL_WINDOW_MARGIN * 2),
            Math.max(1, Math.round(logical.width * uiScale)),
        ),
        height: Math.min(
            Math.max(1, area.height - INTERNAL_WINDOW_MARGIN * 2),
            Math.max(1, Math.round(logical.height * uiScale)),
        ),
    };
}

function internalWindowNormalSize(frame: InternalWindowFrame): { width: number; height: number } | undefined {
    if (frame.userSized) return undefined;
    return internalWindowSize(frame.logicalSize);
}

function internalFrameHost(frame: InternalWindowFrame): WindowBoxHost {
    return {
        handle: frame.handle,
        current: () => frame.boxSource.current ?? currentWindowBox(frame.el.el),
        write: (box) => writeFrameBox(frame, box.left, box.top, box.width, box.height, "transition"),
        centeredPosition: (width, height) => windowCenterManager.centeredPosition(width, height),
    };
}

/** 最大化/恢复的外框动画由 frame 处理；装饰由内容按状态自己更新 */
function setInternalFrameMaximized(frame: InternalWindowFrame, next: boolean) {
    if (frame.semantic.maximized === next || frame.launching) return;
    const host = internalFrameHost(frame);
    frame.semantic.maximized = next;
    // 只把状态交给内容；圆角、阴影等装饰由内容自己更新
    internalWindows.get(frame.handle)?.setMaximized?.(next);
    if (next) {
        frame.restoreBox = currentWindowBox(frame.el.el) ?? {
            left: frame.el.el.offsetLeft,
            top: frame.el.el.offsetTop,
            width: frame.el.el.offsetWidth,
            height: frame.el.el.offsetHeight,
        };
        frame.wasPaused = windowCenterManager.isPaused(frame.handle);
        windowCenterManager.pauseCentering(frame.handle);
        const area = windowManager.workArea();
        startWindowBoxTransition(
            host,
            frame.box,
            { left: area.left, top: area.top, width: area.width, height: area.height },
            {
                onFinish: () => {
                    if (!frame.wasPaused) windowCenterManager.resumeCentering(frame.handle);
                },
            },
        );
        return;
    }
    const restore = frame.restoreBox;
    if (!restore) return;
    windowCenterManager.pauseCentering(frame.handle);
    const normalSize = frame.userSized ? undefined : internalWindowNormalSize(frame);
    const width = normalSize?.width ?? restore.width;
    const height = normalSize?.height ?? restore.height;
    // 自动居中的窗口恢复后在当前可用区重新居中；用户摆过位置的窗口回原位置
    const target = frame.wasPaused
        ? { ...restore, width, height }
        : { ...windowCenterManager.centeredPosition(width, height), width, height };
    startWindowBoxTransition(host, frame.box, target, {
        onFinish: () => {
            if (!frame.wasPaused) windowCenterManager.resumeCentering(frame.handle);
        },
    });
}

function installInternalWindowMaximize(frame: InternalWindowFrame) {
    const applyArea = () => {
        const area = windowManager.workArea();
        const wasPaused = windowCenterManager.isPaused(frame.handle);
        windowCenterManager.pauseCentering(frame.handle);
        startWindowBoxTransition(
            internalFrameHost(frame),
            frame.box,
            { left: area.left, top: area.top, width: area.width, height: area.height },
            {
                onFinish: () => {
                    if (!wasPaused) windowCenterManager.resumeCentering(frame.handle);
                },
            },
        );
    };
    windowStateAdapters.set(frame.handle, {
        state: () => (frame.semantic.maximized ? "maximized" : "normal"),
        maximize: () => setInternalFrameMaximized(frame, true),
        toggleMaximize: () => setInternalFrameMaximized(frame, !frame.semantic.maximized),
        toggleFullscreen: () => {},
        restore: () => setInternalFrameMaximized(frame, false),
        relayout: () => {
            if (frame.semantic.maximized) applyArea();
        },
    });
}

function openSettingsWindow(source?: { rect?: LaunchRect; iconSrc?: string }) {
    openInternalWindow({
        id: SETTINGS_WINDOW_ID,
        title: "设置",
        icon: getIconXEl("settings", { size: 18, width: 20, height: 20 }),
        width: 760,
        height: 540,
        // 从面板/搜索打开时从图标位起飞；缺省可用中心（与普通窗口同一入口）
        launchFrom: source?.rect,
        // 客户端样式标题栏：最大化/恢复 + 关闭，和 Wayland 窗口一致
        clientTitlebar: true,
        closeButton: false,
        maximizable: true,
        build: ({ inner }) => {
            const settingsContent = createSettingsContent({
                getIconTheme: () => setting.get("icon.theme") || "breeze",
                setIconTheme: (theme) => setting.set("icon.theme", theme),
                getWallpaper: (slot) => wallpaper.src(slot),
                isDefaultWallpaper: (slot) => wallpaper.isDefault(slot),
                getWallpaperError: (slot) => wallpaper.error(slot),
                chooseWallpaper: (slot) => openWallpaperChooser(slot),
                resetWallpaper: (slot) => wallpaper.reset(slot),
                subscribeWallpaper: (callback) => wallpaper.subscribe(callback),
                getWindowRadius: () => windowRadius,
                setWindowRadius,
                getImePanelPreedit: () => (imeSetting.nget("panelPreedit") ?? "auto") as ImePanelPreeditMode,
                setImePanelPreedit: (mode) => imeSetting.nset("panelPreedit", mode),
                getCenterWindows: () => desktopSetting.nget("centerWindows") ?? true,
                setCenterWindows: (enabled) => {
                    desktopSetting.nset("centerWindows", enabled);
                    windowCenterManager.setEnabled(enabled);
                },
                getScreencastPicker: () => desktopSetting.nget("screencastPicker") ?? false,
                setScreencastPicker: (enabled) => desktopSetting.nset("screencastPicker", enabled),
                getDockVisible: () => desktopSetting.nget("dock") ?? true,
                setDockVisible: (visible) => setDockVisible(visible),
                getScale: () => screenManager.getScale(),
                setScale: (scale) => screenManager.setScale(scale),
                scaleFollowsHost: () => screenManager.scaleFollowsHost(),
                getResolution: () => screenManager.getResolution(),
                getResolutions: () => screenManager.getResolutions(),
                setResolution: (width, height) => screenManager.setResolution(width, height),
                getRefreshRate: () => screenManager.getRefreshRate(),
                getRefreshRates: () => screenManager.getRefreshRates(),
                setRefreshRate: (refreshRate) => screenManager.setRefreshRate(refreshRate),
                screenModeAvailable: () => MSysApi.display.supports("screen-mode"),
                getColorDisplays: () => getColorDisplays(),
                getColorDisplaysReady: () => isColorsReady(),
                initColorDisplays: () => initColors(),
                subscribeColorDisplays: (callback) => subscribeColors(callback),
                setColorTemperature: (id, value) => setColorTemperature(id, value),
                setRgbGain: (id, gain) => setRgbGain(id, gain),
                getColorLutPath: (id) => getColorLutPath(id),
                getColorLutError: (id) => getColorLutError(id),
                chooseColorLut: (id) => openColorLutChooser(id),
                clearColorLut: (id) => clearColorLut(id),
                getBatteryReport: () => perfLog?.batteryReport() ?? null,
                subscribeBatteryLog: (callback) => perfLog?.subscribe(callback) ?? (() => {}),
                inputDevicesAvailable: inputDevicesAvailable(),
                listInputDevices,
                subscribeInputDevices,
                getInputDeviceConfig: (id, kind) => inputDeviceConfig(id, kind),
                setInputDeviceConfig: (id, _kind, patch) => saveInputDeviceConfig(id, patch),
                getSwitchGestureGain: () => gestureSwitchGain,
                setSwitchGestureGain: (gain) => {
                    gestureSwitchGain = normalizeGestureGain(gain);
                    desktopSetting.nset("switchGestureGain", gestureSwitchGain);
                },
                getReorderDelay: () => reorderDelay,
                setReorderDelay: (delay) => {
                    reorderDelay = normalizeReorderDelay(delay);
                    desktopSetting.nset("reorderDelay", reorderDelay);
                },
                getIdleLockMs: () => getIdleLockMs(),
                setIdleLockMs: (ms) => setIdleLockMs(ms),
                inputMethodAvailable: !!MSysApi.inputMethod,
                connectAvailable: !!myde.MConnect,
                getConnectEnabled,
                setConnectEnabled: (enabled) => {
                    void setConnectEnabled(enabled);
                },
                getConnectId: () => connect.getId(),
                resetConnectId: async () => {
                    const ok = await confirm("重设本机 ID 会重新加载桌面，现有互联设备需要重新配对，继续？");
                    if (!ok) return;
                    try {
                        connect.refreshId();
                    } catch (error) {
                        pushConnectLog({
                            level: "error",
                            message: `重设本机 ID 失败：${connectErrorMessage(error)}`,
                        });
                        throw error;
                    }
                    location.reload();
                },
                listConnectDevices,
                forgetConnectDevice,
                setConnectRemember: (targetId, remember) => connect.setRemember(targetId, remember),
                connectDevice,
                disconnectDevice,
                testConnectLatency: (targetId) => connect.testLatency(targetId),
                testConnectSpeed: (targetId) => connect.testSpeed(targetId),
                getConnectDetails: (targetId) => connect.getConnectionDetails(targetId),
                getConnectLog: () => connectLogs,
                subscribeConnectLog,
                clearConnectLog,
                fileShareAvailable: fileShareEnvironment.available,
                getFileShareEnabled,
                setFileShareEnabled,
                getFileShareMountpoint: () => fileShareMountpoint,
                getFileShareExports,
                setFileShareExports,
                chooseDirectory: () => openDirectoryChooser(),
                createConnectPairing,
                subscribeConnect,
                restartDesktop: async () => {
                    const ok = await confirm("重启桌面会关闭所有窗口，继续？");
                    if (ok) location.reload();
                },
                getAgentStatus: () => agentServer.status(),
                subscribeAgentStatus: (callback) => agentServer.onStatus(() => callback()),
                modalHost: inner.el,
            });
            return { el: settingsContent.el, dispose: settingsContent.dispose };
        },
    });
}

const FILE_CHOOSER_WINDOW_ID = "internal:file-chooser";
const fileChooserQueue: FileChooserRequest[] = [];

/**
 * portal 请求里的 `parent_window` 是应用用 xdg-foreign 导出的句柄；
 * 解析不到时退回当前聚焦的窗口，让选择器至少贴着用户眼前的应用。
 */
function fileChooserParent(request: FileChooserRequest): MWinId | undefined {
    const exported = request.parentWindow ? server.server.windows.lookupExport(request.parentWindow) : undefined;
    if (exported !== undefined) return rootWindow(exported);
    const focused = viewData.focusHandle;
    if (focused === undefined) return undefined;
    return rootWindow(focused);
}

/** 文件选择器左侧固定的设备位置；设备文件树没挂上时不提供，免得指向不存在的目录 */
function fileChooserDevicePlaces(): FileChooserPlace[] {
    if (!fileShareEnvironment.available || !fileShare.mounted) return [];
    return deviceFilePlaces(
        fileShareMountpoint,
        connect.getConnections().map((connection) => ({
            targetId: connection.targetId,
            name: connection.remoteDeviceName === "unknown" ? connection.targetId : connection.remoteDeviceName,
            connected: connection.connected,
        })),
    );
}

function createDesktopFileChooser(request: FileChooserRequest, close: () => void) {
    return createFileChooserContent({ request, close, places: fileChooserDevicePlaces() });
}

function openFileChooserWindow(request: FileChooserRequest) {
    if (internalWindows.has(FILE_CHOOSER_WINDOW_ID)) {
        fileChooserQueue.push(request);
        return;
    }
    openInternalWindow({
        id: FILE_CHOOSER_WINDOW_ID,
        title: fileChooserTitle(request),
        icon: fileChooserHeaderIcon(request),
        width: 860,
        height: 580,
        parent: fileChooserParent(request),
        // portal 声明 non-modal 时不要挡住应用
        modal: request.modal,
        onClose: () => {
            void request.cancel();
        },
        onClosed: () => {
            const next = fileChooserQueue.shift();
            if (next) openFileChooserWindow(next);
        },
        build: ({ close }) => {
            const content = createDesktopFileChooser(request, close);
            return { el: content.el, dispose: content.dispose };
        },
    });
}

MSysApi.portal?.on("fileChooser.request", (request) => {
    try {
        openFileChooserWindow(request);
    } catch (error) {
        console.error("[file-chooser] 打开失败:", error);
        void request.cancel();
    }
});

/** 选择器的宿主依赖按请求现取，uiScale 要跟随当前缩放。 */
function sharePickerHost(): SharePickerHost {
    return {
        server: server.server,
        render,
        mount: mainEl,
        uiScale,
        leaveOverview: () => viewData.setOverview(false),
    };
}

MSysApi.portal?.on("screencast.request", async (request) => {
    try {
        // 默认不做限制、不弹选择器：multiple 给全部源，否则整屏。设置里可以开启选择器。
        if (!(desktopSetting.nget("screencastPicker") ?? false)) {
            const sources = automaticScreenCastSources(request, sharePickerHost());
            const result = await request.accept(sources, { allowAnyType: true });
            if (!result.ok) console.warn("[screencast] 默认录制失败:", result.error);
            return;
        }
        const sources = await chooseShareSources(request, "screencast", sharePickerHost());
        if (!sources || sources.length === 0) {
            await request.cancel();
            return;
        }
        // 等选择器从合成结果里消失，避免录进第一帧。
        await new Promise((resolve) => setTimeout(resolve, 120));
        const result = await request.accept(sources);
        if (!result.ok) console.warn("[screencast] 启动失败:", result.error);
    } catch (error) {
        console.error("[screencast] 处理请求失败:", error);
        await request.fail(String(error));
    }
});

/** 远程输入按目标窗口内容区的当前逻辑尺寸换算，窗口移动/缩放后仍然对得上。 */
function remoteInputTarget(handle: WinHandle): RemoteInputTarget {
    return {
        handle,
        size: () => {
            const info = server.server.windows.get(handle);
            if (!info) return undefined;
            // 概览里窗口元素被缩放/错位，getBoundingClientRect 不再是 surface 尺寸。
            if (!viewData.overview && !viewData.gestureActive) {
                const element = render.getXdgSurfaceEle(info.renderId);
                const rect = element?.getBoundingClientRect();
                if (rect && rect.width > 0 && rect.height > 0) {
                    const scale = info.scale || 1;
                    return { width: rect.width / scale, height: rect.height / scale };
                }
            }
            return { width: info.rect.w, height: info.rect.h };
        },
    };
}

/**
 * 整屏控制的输入落点：把远程事件送进桌面的本地输入管线。
 *
 * 不自己命中窗口，而是和本机输入一样走 `dispatchInput`：面板/启动器、窗口标题栏
 * 拖动和缩放、桌面快捷键都能用，指针和键盘落到桌面当前真正聚焦的窗口。
 * 代价是使用 `seat0`，远程指针会和本机光标共享位置和焦点。
 */
function createRemoteDesktopInputSink(): RemoteInputRouter {
    const size = () => ({ width: window.innerWidth, height: window.innerHeight });
    const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
    let x = Math.round(window.innerWidth / 2);
    let y = Math.round(window.innerHeight / 2);
    let hasPoint = false;
    const buttons = new Set<number>();
    const keys = new Set<number>();
    const touches = new Map<number, { pointerId: number; primary: boolean }>();
    let primaryTouch: number | undefined;
    let nextTouchId = 2;

    const moveTo = (px: number, py: number) => {
        x = Math.min(window.innerWidth - 1, Math.max(0, Math.round(px)));
        y = Math.min(window.innerHeight - 1, Math.max(0, Math.round(py)));
        hasPoint = true;
        dispatchInput({
            kind: "pointer",
            type: "move",
            x,
            y,
            button: 0,
            pointerType: "mouse",
            pointerId: 1,
            isPrimary: true,
            source: "evdev",
        });
    };

    const moveToRatio = (nx: number, ny: number) => {
        const { width, height } = size();
        moveTo(clamp(nx) * width, clamp(ny) * height);
    };

    const pointerButton = (button: number, state: "pressed" | "released") => {
        const domButton = BTN_TO_BUTTON[button];
        if (domButton === undefined) return;
        if (state === "pressed") {
            if (buttons.has(button)) return;
            buttons.add(button);
        } else if (!buttons.delete(button)) {
            return;
        }
        dispatchInput({
            kind: "pointer",
            type: state === "pressed" ? "down" : "up",
            x,
            y,
            button: domButton,
            pointerType: "mouse",
            pointerId: 1,
            isPrimary: true,
            source: "evdev",
        });
    };

    const wheel = (deltaX: number, deltaY: number, extra?: Partial<UniPointerEvent>) => {
        dispatchInput({
            kind: "pointer",
            type: "wheel",
            x,
            y,
            deltaX,
            deltaY,
            deltaMode: 0,
            source: "evdev",
            ...extra,
        });
    };

    const key = (keycode: number, state: "pressed" | "released") => {
        if (state === "pressed") keys.add(keycode);
        else keys.delete(keycode);
        dispatchInput({
            kind: "key",
            type: state === "pressed" ? "down" : "up",
            code: keycode,
            repeat: false,
            source: "evdev",
        });
    };

    const touch = (event: Extract<RemoteInputEvent, { kind: "touch" }>) => {
        if (event.phase === "up") {
            const contact = touches.get(event.slot);
            if (!contact) return;
            touches.delete(event.slot);
            if (primaryTouch === event.slot) primaryTouch = undefined;
            dispatchInput({
                kind: "pointer",
                type: "up",
                x,
                y,
                button: 0,
                pointerType: "touch",
                pointerId: contact.pointerId,
                isPrimary: contact.primary,
                source: "evdev",
            });
            return;
        }
        if (event.x === undefined || event.y === undefined) return;
        moveToRatio(event.x, event.y);
        if (event.phase === "down") {
            const primary = primaryTouch === undefined;
            if (primary) primaryTouch = event.slot;
            const contact = { pointerId: nextTouchId++, primary };
            touches.set(event.slot, contact);
            dispatchInput({
                kind: "pointer",
                type: "down",
                x,
                y,
                button: 0,
                pointerType: "touch",
                pointerId: contact.pointerId,
                isPrimary: contact.primary,
                source: "evdev",
            });
            return;
        }
        const contact = touches.get(event.slot);
        if (!contact) return;
        dispatchInput({
            kind: "pointer",
            type: "move",
            x,
            y,
            button: 0,
            pointerType: "touch",
            pointerId: contact.pointerId,
            isPrimary: contact.primary,
            source: "evdev",
        });
    };

    return {
        handle(event) {
            switch (event.kind) {
                case "pointerMove": {
                    if (event.space === "absolute") {
                        moveToRatio(event.x, event.y);
                        return;
                    }
                    const { width, height } = size();
                    const base = hasPoint ? { x, y } : { x: width / 2, y: height / 2 };
                    moveTo(base.x + event.dx * width, base.y + event.dy * height);
                    return;
                }
                case "pointerButton":
                    pointerButton(event.button, event.state);
                    return;
                case "pointerAxis": {
                    const { width, height } = size();
                    wheel(event.dx * width, event.dy * height, {
                        wheelSource: "continuous",
                        wheelEnd: event.finish === true,
                    });
                    return;
                }
                case "pointerAxisDiscrete": {
                    const delta = event.steps * WHEEL_STEP;
                    const value120 = event.steps * 120;
                    const horizontal = event.axis === "horizontal";
                    wheel(horizontal ? delta : 0, horizontal ? 0 : delta, {
                        wheelSource: "wheel",
                        wheelDevice: "mouse",
                        wheelStepsX: horizontal ? event.steps : 0,
                        wheelStepsY: horizontal ? 0 : event.steps,
                        value120X: horizontal ? value120 : 0,
                        value120Y: horizontal ? 0 : value120,
                    });
                    return;
                }
                case "key":
                    key(event.keycode, event.state);
                    return;
                case "text":
                    return;
                case "touch":
                    touch(event);
                    return;
            }
        },
        release() {
            for (const button of [...buttons]) pointerButton(button, "released");
            buttons.clear();
            for (const keycode of [...keys]) key(keycode, "released");
            keys.clear();
            for (const slot of [...touches.keys()]) touch({ kind: "touch", phase: "up", target: 0, slot });
        },
    };
}

/**
 * 远程控制：共享并控制用户选中的整块屏幕或那一个窗口。
 *
 * 窗口模式走 seat1，和本机 seat0 的指针/键盘焦点隔离；整屏模式复用桌面自己的输入
 * 管线（seat0），面板、窗口装饰、快捷键都和本机一致。选择源本身就是本次会话的授权，
 * 应用关闭会话、选中窗口销毁时结束。
 */
MSysApi.portal?.on("remoteDesktop.request", async (request) => {
    try {
        const sources = await chooseShareSources(request, "remote", sharePickerHost());
        const source = sources?.[0];
        if (!source || (source.type === "window" && !source.id)) {
            await request.cancel();
            return;
        }
        // 等选择器从合成结果里消失，避免录进第一帧。
        await new Promise((resolve) => setTimeout(resolve, 120));

        const handle = source.type === "window" ? source.id : undefined;
        let router: RemoteInputRouter;
        if (handle) {
            // Chromium/Electron 会忽略第二把 seat，只 bind seat0；这时回退到 seat0，
            // 否则远程输入会静默丢光。GTK/Firefox/Qt 会同时 bind 两把，优先 seat1 隔离本机焦点。
            const inputSeats = await server.server.request("window.inputSeats", handle);
            const seat = inputSeats.includes("seat1") ? "seat1" : "seat0";
            router = createRemoteInputRouter(server.server, remoteInputTarget(handle), { seat });
        } else {
            router = createRemoteDesktopInputSink();
        }
        const result = await request.accept({
            sources: [source],
            devices: request.devices,
            allowAnyType: true,
            onInput: (event) => router.handle(event),
        });
        if (!result.ok) {
            console.warn("[remote] 启动失败:", result.error);
            router.release();
            return;
        }
        let stopped = false;
        let offStop: (() => void) | undefined;
        let offWindow: (() => void) | undefined;
        const cleanup = () => {
            stopped = true;
            offStop?.();
            offWindow?.();
            offStop = undefined;
            offWindow = undefined;
            router.release();
        };
        offStop = result.session.onStop(cleanup);
        // onStop 在会话已经结束时同步回调；这时不要再挂一个永远不清理的窗口监听。
        if (!stopped && handle) {
            offWindow = server.server.on("window.closed", (closed) => {
                if (closed !== handle) return;
                router.release();
                void result.session.stop();
            });
        }
    } catch (error) {
        console.error("[remote] 处理请求失败:", error);
        await request.fail(String(error));
    }
});

/** 设置窗口里的壁纸选择：复用桌面的文件选择器，只列出图片 */
function openWallpaperChooser(slot: WallpaperSlot) {
    const request: FileChooserRequest = {
        id: `wallpaper:${slot}`,
        appId: "myde.desktop",
        parentWindow: "",
        modal: true,
        title: slot === "desktop" ? "选择桌面壁纸" : "选择锁屏壁纸",
        mode: "open",
        acceptLabel: "选择",
        multiple: false,
        directory: false,
        filters: [{ name: "图片", rules: [{ kind: "mime", pattern: "image/*" }] }],
        choices: [],
        currentName: "",
        files: [],
        cancel: async () => {},
        fail: async () => {},
        onCancel: () => () => {},
        accept: async (selection) => {
            const path = selection.paths[0];
            if (!path) return { ok: false, error: "没有选择图片" };
            try {
                await wallpaper.setPath(slot, path);
                return { ok: true };
            } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
        },
    };
    openInternalWindow({
        id: `internal:wallpaper-chooser:${slot}`,
        title: fileChooserTitle(request),
        icon: fileChooserHeaderIcon(request),
        width: 860,
        height: 580,
        parent: SETTINGS_WINDOW_ID,
        modal: true,
        onClose: () => {
            void request.cancel();
        },
        build: ({ close }) => {
            const content = createDesktopFileChooser(request, close);
            return { el: content.el, dispose: content.dispose };
        },
    });
}

/** 设置窗口里的 3D LUT 选择：复用桌面的文件选择器，只列 .cube */
function openColorLutChooser(displayId: string) {
    const name = getColorDisplay(displayId)?.name;
    const request: FileChooserRequest = {
        id: `color-lut:${displayId}`,
        appId: "myde.desktop",
        parentWindow: "",
        modal: true,
        title: name ? `选择 ${name} 的 3D LUT（.cube）` : "选择 3D LUT（.cube）",
        mode: "open",
        acceptLabel: "加载",
        multiple: false,
        directory: false,
        filters: [{ name: "3D LUT", rules: [{ kind: "glob", pattern: "*.cube" }] }],
        choices: [],
        currentName: "",
        files: [],
        cancel: async () => {},
        fail: async () => {},
        onCancel: () => () => {},
        accept: async (selection) => {
            const path = selection.paths[0];
            if (!path) return { ok: false, error: "没有选择文件" };
            try {
                await applyColorLutPath(displayId, path);
                return { ok: true };
            } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : String(error) };
            }
        },
    };
    openInternalWindow({
        id: `internal:color-lut-chooser:${displayId}`,
        title: fileChooserTitle(request),
        icon: fileChooserHeaderIcon(request),
        width: 860,
        height: 580,
        parent: SETTINGS_WINDOW_ID,
        modal: true,
        onClose: () => {
            void request.cancel();
        },
        build: ({ close }) => {
            const content = createDesktopFileChooser(request, close);
            return { el: content.el, dispose: content.dispose };
        },
    });
}

/** 设置里选择共享目录：复用桌面文件选择器的目录模式。 */
function openDirectoryChooser(): Promise<string | null> {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        const request: FileChooserRequest = {
            id: `share-dir:${Date.now()}`,
            appId: "myde.desktop",
            parentWindow: "",
            modal: true,
            title: "选择要共享的文件夹",
            mode: "open",
            acceptLabel: "选择",
            multiple: false,
            directory: true,
            filters: [],
            choices: [],
            currentName: "",
            files: [],
            cancel: async () => {},
            fail: async () => {},
            onCancel: () => () => finish(null),
            accept: async (selection) => {
                const path = selection.paths[0];
                if (!path) return { ok: false, error: "没有选择文件夹" };
                finish(path);
                return { ok: true };
            },
        };
        openInternalWindow({
            id: `internal:share-dir-chooser:${request.id}`,
            title: fileChooserTitle(request),
            icon: fileChooserHeaderIcon(request),
            width: 860,
            height: 580,
            parent: SETTINGS_WINDOW_ID,
            modal: true,
            onClose: () => {
                void request.cancel();
                finish(null);
            },
            build: ({ close }) => {
                const content = createDesktopFileChooser(request, close);
                return { el: content.el, dispose: content.dispose };
            },
        });
    });
}

type AppIconLaunchInfo = {
    name: string;
    appid?: string;
    icon?: () => Promise<string | undefined>;
    /** 启动前收起所在弹窗（开始菜单、顶部快捷应用） */
    onLaunch?: () => void;
    /** 展开后的程序参数 */
    args?: string[];
};

function appLauncher(
    iconPath: () => Promise<string>,
    name: string,
    exec: string,
    env?: Record<string, string>,
    appid?: string,
    onLaunch?: () => void,
    args?: string[],
) {
    const p = appIconEl(exec, env, { name, appid, icon: iconPath, onLaunch, args });
    loadAppIcon(p, iconPath, name);
    return p;
}

/** 只创建应用图标容器，图标由调用方在需要时再加载 */
function appIconEl(exec?: string, env?: Record<string, string>, launch?: AppIconLaunchInfo) {
    const p = view().style({
        width: "48px",
        height: "48px",
        borderRadius: "12px",
        padding: "6px",
        overflow: "hidden",
        background: "#ffffff",
        flexShrink: 0,
    });
    if (exec !== undefined) {
        p.on("click", () => {
            launch?.onLaunch?.();
            launchApp({
                exec,
                args: launch?.args,
                env,
                name: launch?.name || exec,
                appid: launch?.appid,
                icon: launch?.icon,
                sourceEl: p.el,
            });
        });
    }
    return p;
}

const rasterizedIconCache = new Map<string, Promise<string>>();

/**
 * 把 SVG 图标提前画成位图。
 * 直接使用 SVG 时，每次滚动进视口或缩放都要重新光栅化，复杂图标会明显掉帧。
 */
function rasterizeIcon(url: string, size: number): Promise<string> {
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const pixel = Math.max(1, Math.round(size * dpr));
    const cacheKey = `${url}:${pixel}`;
    const cached = rasterizedIconCache.get(cacheKey);
    if (cached) return cached;

    const task = (async () => {
        try {
            const blob = await (await fetch(url)).blob();
            if (blob.type !== "image/svg+xml" && !url.startsWith("data:image/svg+xml")) {
                return url;
            }
            const img = new Image();
            img.decoding = "async";
            img.src = url;
            await img.decode();

            const canvas = document.createElement("canvas");
            canvas.width = pixel;
            canvas.height = pixel;
            const ctx = canvas.getContext("2d");
            if (!ctx) return url;

            // 与原 object-fit: cover 一致，保持比例并裁掉多余部分
            const iw = img.naturalWidth || pixel;
            const ih = img.naturalHeight || pixel;
            const scale = Math.max(pixel / iw, pixel / ih);
            const w = iw * scale;
            const h = ih * scale;
            ctx.drawImage(img, (pixel - w) / 2, (pixel - h) / 2, w, h);

            // toDataURL 同步完成，比 canvas.toBlob（隐藏/后台窗口下可能等约 1s）稳定得多
            return canvas.toDataURL("image/png");
        } catch {
            return url;
        }
    })();
    rasterizedIconCache.set(cacheKey, task);
    return task;
}

function loadAppIcon(
    p: ReturnType<typeof appIconEl>,
    iconPath: () => Promise<string>,
    name: string,
    op?: { rasterSize?: number },
) {
    return iconPath()
        .then(async (iconPath) => {
            if (!iconPath) return;
            const src = op?.rasterSize === undefined ? iconPath : await rasterizeIcon(iconPath, op.rasterSize);
            // 记下原始图标：启动动画要放大显示，用低分辨率位图会糊
            image(src, name)
                .data({ "icon-src": iconPath })
                .attr({ loading: "lazy", decoding: "async", draggable: false })
                .style({
                    width: "100%",
                    height: "100%",
                    objectFit: "cover",
                })
                .addInto(p);
        })
        .catch(() => {});
}

// ── 应用启动动画 ─────────────────────────────────────────────────────────────
// 从图标启动时先在图标位置出现白色面板，下压回弹后跟着新虚拟屏飞入并放大，
// 最后嵌进虚拟屏，等真实窗口出现再替换。屏幕位置每帧从 ViewScreen.visual 读取，
// 所以切屏、总览缩放等变化都会被面板实时跟踪。

type AppLaunchRequest = {
    exec: string;
    /** 展开后的程序参数（见 desktop_exec） */
    args?: string[];
    env?: Record<string, string>;
    name: string;
    appid?: string;
    icon?: () => Promise<string | undefined>;
    sourceEl?: HTMLElement;
    sourceRect?: LaunchRect;
    iconSrc?: string;
    /** 启动定位：动画起点（视口矩形）与落点（屏内左上）；缺省保持图标起飞、居中落点 */
    position?: LaunchPositioning;
};

/** launchApp 指定了落点的窗口：落点就是它的位置，不参与自动居中 */
const launchPlacedWindows = new Set<MWinId>();

/**
 * 窗口还在启动流程里（面板占位或替换中）。
 * 这时它暂时住在启动面板里，换屏会把面板/窗口一起搬走并回收启动屏，等收尾时再换。
 */
function inLaunchFlow(winid: MWinId): boolean {
    for (const state of launchCtl.states()) {
        if (state.winHandle === winid) return true;
    }
    return false;
}

/** 窗口对应的启动 frame：客户端窗口在 clientWindowFrames，内部窗口在 internalWindowFrames */
function isWindowLaunching(winid: MWinId): boolean {
    return windowFrameOf(winid)?.launching === true;
}

let launchLayer: ElType<HTMLElement> | undefined;
let closeLayer: ElType<HTMLElement> | undefined;

function ensureCloseLayer() {
    if (closeLayer) return closeLayer;
    closeLayer = view()
        .style({
            position: "absolute",
            inset: "0",
            overflow: "hidden",
            pointerEvents: "none",
            // 和虚拟屏同层附近，但在所有屏之上；关闭的窗口不再属于任何屏
            zIndex: "3",
        })
        .addInto(windowElWarp);
    return closeLayer;
}

function fullStageSize() {
    return {
        width: windowEl.el.offsetWidth || window.innerWidth,
        height: windowEl.el.offsetHeight || window.innerHeight,
    };
}

function elementRect(el: HTMLElement): LaunchRect {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function sourceIconSrc(el: HTMLElement | undefined) {
    const img = el?.querySelector("img");
    // 图标位里是列表用的光栅化小图，启动动画优先用原始图标（SVG/大图），放大才清晰
    return img?.getAttribute("data-icon-src") || img?.getAttribute("src") || undefined;
}

function ensureLaunchLayer() {
    if (launchLayer) return launchLayer;
    launchLayer = view()
        .style({
            position: "fixed",
            inset: "0",
            overflow: "hidden",
            pointerEvents: "none",
            // 在工具栏/搜索栏之上、锁屏和光标之下
            zIndex: "25",
        })
        .addInto(mainEl);
    return launchLayer;
}

/** 启动目标内容尺寸（视觉 px）：客户端几何或默认占位，乘输出缩放 */
function launchTargetContentSize(info: WindowInfo) {
    const scale = info.scale || screenManager.getScale() || 1;
    return {
        width: Math.max(1, Math.round((info.rect.w || DEFAULT_WINDOW_WIDTH) * scale)),
        height: Math.max(1, Math.round((info.rect.h || DEFAULT_WINDOW_HEIGHT) * scale)),
    };
}

/** 启动期空 mask 白面板：飞行/生长期间盖住内容（防抢帧），首帧/接管后由替换线渐隐撤除 */
function attachLaunchMask(frame: WindowFrame) {
    const mask = view().data({ "desktop-ui": "pending-frame" }).style({
        position: "absolute",
        inset: "0",
        zIndex: "7",
        opacity: "1",
        background: "#fff",
        borderRadius: "inherit",
    });
    frame.el.add(mask);
    frame.mask = mask;
    frame.launching = true;
    frame.pending = false;
}

/** 子窗口落点：父窗中心对齐、舞台内 clamp（placeChildWindow 的同一条规则） */
function childLandingRect(parent: MWinId, width: number, height: number) {
    const parentEl = windowElement(parent);
    if (!parentEl || width <= 0 || height <= 0) return undefined;
    const stageWidth = windowEl.el.offsetWidth;
    const stageHeight = windowEl.el.offsetHeight;
    if (stageWidth <= 0 || stageHeight <= 0) return undefined;
    const left = parentEl.offsetLeft + (parentEl.offsetWidth - width) / 2;
    const top = parentEl.offsetTop + (parentEl.offsetHeight - height) / 2;
    return {
        left: Math.min(Math.max(0, left), Math.max(0, stageWidth - width)),
        top: Math.min(Math.max(0, top), Math.max(0, stageHeight - height)),
    };
}

/** 子窗口出生盒（屏内坐标）：父窗中心 64×64 */
function childBirthBox(parent: MWinId): WindowBox | undefined {
    const parentEl = windowElement(parent);
    if (!parentEl) return undefined;
    return {
        left: parentEl.offsetLeft + (parentEl.offsetWidth - 64) / 2,
        top: parentEl.offsetTop + (parentEl.offsetHeight - 64) / 2,
        width: 64,
        height: 64,
    };
}

/** 子窗口飞行起点（视口矩形）：父窗中心 64×64 */
function childStartRect(parent: MWinId): LaunchRect | undefined {
    const parentEl = windowElement(parent);
    if (!parentEl) return undefined;
    const rect = elementRect(parentEl);
    return {
        left: rect.left + rect.width / 2 - 32,
        top: rect.top + rect.height / 2 - 32,
        width: 64,
        height: 64,
    };
}

/** 启动目标记账：内容尺寸 → surface + boxTarget（统一目标源），首帧前白底过渡；返回外框 */
function setLaunchTarget(frame: WindowFrame, content: WindowSize): WindowSize {
    frame.surfaceWidth = Math.max(1, content.width);
    frame.surfaceHeight = Math.max(1, content.height);
    const outer = frame.semantic.toOuterSize({ width: frame.surfaceWidth, height: frame.surfaceHeight });
    frame.boxTarget = outer;
    if (!frame.painted) {
        frame.el.el.style.background = "#fff";
        frame.el.el.style.borderRadius = "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))";
    }
    return outer;
}

/** frame 启动的公共入参：客户端给 WindowInfo 换算的尺寸，内部窗口给自绘内容的尺寸 */
type FrameLaunchOptions = {
    name: string;
    appid: string | undefined;
    /** 目标内容尺寸（视觉 px）；外框由窗口语义换算 */
    content: WindowSize;
    screen: ViewScreen;
    /** 起飞点（视口矩形，如点击的图标位）；缺省可用中心 64×64 */
    from?: LaunchRect;
    /** 显式落点（最终外框盒，屏内坐标）；缺省按内容外框自动居中 */
    to?: WindowBox;
    /** 内容一开始就完整（远端镜像的拉取等待页）：不盖 launch 白 mask，直接露出 */
    bare?: boolean;
};

/**
 * 顶层窗口的 frame 启动（客户端直建 / 设置这类自绘内部窗口共用）：
 * 从来源矩形或可用中心 64×64 小盒起飞，空 mask 白面板盖住内容（防抢帧），
 * 落点=自动居中（`to` 显式落点优先），首帧/接管后 mask 自管渐隐。
 * 切屏/摆屏照旧——启动轨道每帧跟踪屏，屏在后面滑。
 */
function beginTopLevelLaunch(frame: WindowFrame, opts: FrameLaunchOptions) {
    if (opts.bare) {
        // 没有白 mask 要替换：内容一开始就完整，落定后由替换线直接收尾
        frame.launching = true;
        frame.pending = false;
    } else {
        attachLaunchMask(frame);
    }
    const outer = opts.to ?? setLaunchTarget(frame, opts.content);
    const center = windowCenterManager.centeredPosition(64, 64);
    const start = opts.from ?? { left: center.left, top: center.top, width: 64, height: 64 };
    const state = launchCtl.begin(
        frame,
        opts.name,
        undefined,
        start,
        "",
        opts.appid,
        outer.width,
        outer.height,
        opts.to ? { to: { left: opts.to.left, top: opts.to.top } } : undefined,
        { intro: false, screen: opts.screen.id },
    );
    state.winHandle = frame.handle;
    // 启动期间外框由盒动画写，别让自动居中按动画尺寸不停改位置
    windowCenterManager.pauseCentering(frame.handle);
}

/**
 * 子窗口（对话框）的 frame 启动（客户端对话框 / 文件选择器这类内部对话框共用）：
 * 从父窗中心 64×64 小盒起飞，落点 = placeChildWindow（父心对齐 + 舞台 clamp），
 * 尺寸晚到时按新尺寸重算落点（retargetLanding）。mask 同顶层：空 mask 白面板。
 */
function beginChildLaunch(frame: WindowFrame, parent: MWinId, opts: FrameLaunchOptions) {
    if (opts.bare) {
        // 没有白 mask 要替换（远端子镜像）：内容一开始就完整，落定后由替换线直接收尾
        frame.launching = true;
        frame.pending = false;
    } else {
        attachLaunchMask(frame);
    }
    const outer = setLaunchTarget(frame, opts.content);
    const start = childStartRect(parent);
    const landing = childLandingRect(parent, outer.width, outer.height);
    if (!start || !landing) return;
    const state = launchCtl.begin(
        frame,
        opts.name,
        undefined,
        start,
        "",
        opts.appid,
        outer.width,
        outer.height,
        { to: landing },
        { intro: false, screen: opts.screen.id },
    );
    state.winHandle = frame.handle;
}

/**
 * 窗口刚创建时先用 WindowInfo 算出显示尺寸，不等首帧 surface：
 * 内容逻辑尺寸乘输出缩放，服务端装饰再加标题栏高度。
 */
function prepareLaunchWindowSize(frame: ClientWindowFrame, info: WindowInfo) {
    const content = launchTargetContentSize(info);
    frame.surfaceWidth = content.width;
    frame.surfaceHeight = content.height;
    // 统一目标源：applyFrameSurfaceSize 把真实外框写进 frame.boxTarget，启动/盒动画都读它
    applyFrameSurfaceSize(frame);
    if (!frame.painted) {
        // 首帧提交前面板是白色，窗口也用白底过渡，交叉淡入时不会露出透明空洞
        frame.el.el.style.background = "#fff";
        frame.el.el.style.borderRadius = "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))";
    }
}

function createLaunchPanel(name: string, iconSrc: string | undefined, onKill: () => void, onClose: () => void) {
    const iconLetter = txt((name.trim()[0] || "?").toUpperCase()).style({
        ...gTextStyle.display,
        fontSize: "28px",
        color: gTextStyle.color.secondary,
    });
    const iconImg = ele("img")
        .style({ width: "100%", height: "100%", objectFit: "contain", display: "none" })
        .attr({ alt: "", draggable: false });
    const iconBox = view().style({
        width: "70%",
        height: "70%",
        maxWidth: "calc(96px * var(--desktop-ui-scale, 1))",
        maxHeight: "calc(96px * var(--desktop-ui-scale, 1))",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: "0",
    });
    iconBox.add([iconLetter, iconImg]);

    // 白色底和图标单独一层，替换窗口时和窗口一起淡出，最后面板本身是透明的
    const cover = view().style({
        position: "absolute",
        inset: "0",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#fff",
        borderRadius: "inherit",
    });
    cover.add(iconBox);

    const panel = view()
        .style({
            position: "absolute",
            boxSizing: "border-box",
            pointerEvents: "none",
            borderRadius: "calc(var(--window-radius, 18px) * var(--desktop-ui-scale, 1))",
            transformOrigin: "50% 50%",
            willChange: "left, top, width, height, transform",
        })
        .add(cover);

    // 两个固定 DOM，各自绑定事件，不按状态重新指派：
    // 窗口还没出现时是 kill，窗口出现后换成 close（发给客户端）
    const killBtn = createWindowCloseButton({ size: 26, onClick: onKill }).style({
        position: "absolute",
        top: "10px",
        right: "10px",
        display: "none",
        pointerEvents: "auto",
    });
    const closeBtn = createWindowCloseButton({ size: 26, onClick: onClose }).style({
        position: "absolute",
        top: "10px",
        right: "10px",
        display: "none",
        pointerEvents: "auto",
    });
    panel.add([killBtn, closeBtn]);

    const setIcon = (src: string | undefined) => {
        if (!src) return;
        iconImg.attr({ src });
        iconImg.style({ display: "block" });
        iconLetter.style({ display: "none" });
    };
    setIcon(iconSrc);

    return { panel, cover, iconImg, iconLetter, killBtn, closeBtn, setIcon };
}

/** 启动入口：所有应用启动都经过这里。source 用于让动画从点击的图标开始 */
function launchApp(req: AppLaunchRequest) {
    const sourceRect = req.sourceRect ?? (req.sourceEl ? elementRect(req.sourceEl) : undefined);
    const stage = fullStageSize();
    const rect = resolveLaunchStart(req.position, sourceRect, stage);
    const initialIcon = req.iconSrc ?? sourceIconSrc(req.sourceEl);
    const scale = screenManager.getScale();
    let state!: PendingLaunch;
    // 渲染轴从第一帧就存在：frame 元素和遮罩先建好，窗口到达只换 content
    const frame = createPendingWindowFrame(req.name, req.appid, initialIcon, () => void launchCtl.cancel(state));
    state = launchCtl.begin(
        frame,
        req.name,
        initialIcon,
        rect,
        req.exec,
        req.appid,
        DEFAULT_WINDOW_WIDTH * scale,
        DEFAULT_WINDOW_HEIGHT * scale,
        req.position,
    );
    if (!initialIcon && req.icon) {
        void req
            .icon()
            .then((src) => launchCtl.setIcon(state, src))
            .catch(() => {});
    }

    // 启动失败/提前退出：没有窗口就保留占位面板，并立即露出取消按钮
    void launchCtl.spawn(state, req.exec, req.args ?? [], req.env);
}

/** 客户端窗口到达：填进从启动就存在的 frame，只换 content，元素和盒都不换 */
function attachWindowToLaunch(state: PendingLaunch, info: WindowInfo, winEl: HTMLElement) {
    const frame = state.frame;
    if (frame.internal) return;
    state.winHandle = info.handle;
    frame.handle = info.handle;
    frame.renderId = info.renderId;
    frame.semantic.appDecorated = info.decorated;
    frame.pending = false;
    frame.el.data({ "client-window": info.handle });
    frame.el.el.removeAttribute("data-pending-frame");
    clientWindowFrames.set(info.handle, frame);
    clientFrameByRenderId.set(info.renderId, frame);

    frame.body = winEl;
    // 启动 mask 还要做首帧淡出，保留成兄弟节点，等内容替换完成后再由 launch 自己移除
    setFrameContent(frame, createLocalFrameContent(frame, info.handle, winEl, localFrameContentDeps), true);
    updateClientFrameInfo(frame, info);
    applyClientFrameChrome(frame);
    syncClientFrameMaximized(frame, info.states.maximized);
    prepareLaunchWindowSize(frame, info);
    // kill 换成 close：两个固定 DOM 各自绑定，不重新指派事件
    frame.killBtn?.style({ display: "none", pointerEvents: "none" });
    frame.closeBtn?.style({ display: "flex", pointerEvents: "auto" });
    windowCenterManager.addWindow(frame.handle, frame.el.el);
    // 启动期间外框由盒动画写，别让自动居中按动画尺寸不停改位置
    windowCenterManager.pauseCentering(frame.handle);
    // 内容刚填进来时盒可能还在飞行：订阅时的 followNow 已按当前盒拉伸过一次，
    // 避免第一帧以自然尺寸溢出
}

async function killProcessTree(pid: number) {
    try {
        const tree = await MSysApi.appControl.getPidTree(pid);
        const kill = (item: { pid: number; children: typeof tree.children }) => {
            for (const child of item.children) kill(child);
            try {
                MSysApi.appControl.getPid(item.pid).kill();
            } catch {
                /* 已经退出 */
            }
        };
        kill(tree);
    } catch {
        /* 进程表里已经找不到 */
    }
}

/**
 * 指针目标是否属于桌面 UI（而不是 Wayland 客户端内容）。
 * 工具栏弹窗、IME 候选窗、锁屏都在窗口层之外；内部窗口、窗口关闭按钮、缩放热区带标记。
 */
function isDesktopUiTarget(target: Element | null | undefined): boolean {
    if (!target) return true;
    if (!windowEl.el.contains(target)) return true;
    return target.closest("[data-internal-window], [data-desktop-ui]") !== null;
}

function desktopUiUnderPoint(x: number, y: number, target?: EventTarget | null) {
    return isDesktopUiTarget(target instanceof Element ? target : document.elementFromPoint(x, y));
}

/** 当前指针位置下命中的客户端窗口；被桌面 UI 盖住时为空 */
function pointerHits(p: { x: number; y: number; target?: EventTarget | null }): PointerHit[] {
    if (viewData.overview || viewData.gestureActive || resizingWindowId !== undefined) return [];
    if (desktopUiUnderPoint(p.x, p.y, p.target)) return [];

    const hits: PointerHit[] = [];
    const handled = new Set<string>();
    for (const info of windowsTopFirst()) {
        // 只有当前虚拟屏接收指针；相邻屏在滑动动画中也可能进入视口
        if (!viewData.isCurrentWin(info.handle)) continue;
        // 被远端显示器占用的源窗口由遮罩接管，本地指针不要穿透到客户端
        if (sourceMasks.has(info.handle)) continue;
        // 模态对话框挡住的父窗口（及祖先）不接收指针
        if (hasModalChild(info.handle)) continue;
        // 每个客户端只处理第一个命中的窗口；子窗口按 depth 排在父窗口前面
        if (handled.has(info.clientId)) continue;
        // 视口矩形由窗口管理数据合成（外框盒 + 槽的屏变换），不逐窗口读布局；
        // popup 可超出外框，这里不做盒预筛，超界命中交给 hitTest
        const local = toSurfaceLocal(info, p);
        if (!local) continue;
        // 交给 wayland 的完整几何命中检测：popup 超出顶层窗口范围时也能命中
        // todo 指针离开窗口时下发 wl_pointer.leave（待 server 提供），见 xdg 域 hitTest 的未命中分支
        if (!server.server.windows.hitTest(info.handle, local)) continue;
        handled.add(info.clientId);
        hits.push({ handle: info.handle, clientId: info.clientId });
    }
    return hits;
}

/**
 * 指针当前归属的窗口：光标记忆的唯一判断口径，与输入路由一致。
 * 按住期间沿用按下时的归属（隐式 grab），布局变化（切屏/重排/mask）不中途换判；
 * 没有按压才按坐标重判。被远端占用（mask）的窗口不算归属：内容已经不在本机。
 */
function pointerCursorWindow(): string | undefined {
    if (activeDrag !== undefined) return undefined;
    for (const route of pointerRoutes.values()) {
        if (route.kind !== "client") return undefined;
        return sourceMasks.has(route.hit.handle) ? undefined : route.hit.handle;
    }
    for (const hit of touchRoutes.values()) {
        return sourceMasks.has(hit.handle) ? undefined : hit.handle;
    }
    return pointerHits({ x: mousePos.x, y: mousePos.y })[0]?.handle;
}

/** 指针归属变化（移动/按下/抬起/布局变化）后按统一口径刷新光标内容 */
function refreshPointerCursor() {
    cursor.setSurfaceFocus(pointerCursorWindow());
    syncRemoteCursor();
}

/** 触摸板手势落到指针所在客户端窗口 */
function notifyGesture(handle: WinHandle, ev: GestureCommand): void {
    server.server.notify("input.gesture", handle, ev);
}

/**
 * 触摸板手势落到当前指针下的客户端窗口。
 * begin 时返回目标 handle，后续 update/end 必须复用同一个目标，避免手势中途换窗口。
 */
function sendGestureEvent(ev: GestureCommand, x: number, y: number): WinHandle | undefined {
    const hit = pointerHits({ x, y })[0];
    if (debugGesture) console.log("[gesture] send", ev, hit?.handle, { x, y });
    if (!hit) return undefined;
    notifyGesture(hit.handle, ev);
    return hit.handle;
}

/** 桌面坐标 → `dnd.move/drop` 需要的目标窗口 + surface 局部坐标 */
function dndTargetAt(x: number, y: number): { handle: WinHandle; x: number; y: number } | undefined {
    const hit = pointerHits({ x, y })[0];
    if (!hit) return undefined;
    const info = server.server.windows.get(hit.handle);
    const local = info ? toSurfaceLocal(info, { x, y }) : undefined;
    if (!local) return undefined;
    return { handle: hit.handle, x: local.x, y: local.y };
}

function sendPointerTo(hit: PointerHit, type: "move" | "down" | "up", p: PointerEvent) {
    const info = server.server.windows.get(hit.handle);
    if (!info) return;
    const local = toSurfaceLocal(info, p);
    if (!local) return;
    const ev = { type, x: local.x, y: local.y, button: p.button };
    server.server.notify("input.pointer", info.handle, ev);
    if (type === "down") {
        focusClientWindow(info);
    }
}

/**
 * 触摸序列按 `pointerId` 独立路由：down 命中客户端窗口就整段发给它（`input.touch`），
 * move/up 跟着同一个窗口走；落在桌面 UI 上的触摸不产生 Wayland 事件，由模拟的 pointer 事件处理。
 */
function sendTouchPointerEvent(type: "move" | "down" | "up", p: PointerEvent): PointerHit | undefined {
    const id = p.pointerId ?? 1;
    if (type === "down") {
        if (touchRoutes.has(id)) return undefined;
        const hit = pointerHits(p)[0];
        if (!hit) return undefined;
        const local = pointerLocal(hit, p);
        if (!local) return undefined;
        touchRoutes.set(id, hit);
        server.server.notify("input.touch", hit.handle, { type: "down", id, x: local.x, y: local.y });
        const info = server.server.windows.get(hit.handle);
        if (info) focusClientWindow(info);
        pointerTarget = hit;
        return hit;
    }
    const hit = touchRoutes.get(id);
    if (!hit) return undefined;
    if (type === "move") {
        const local = pointerLocal(hit, p);
        if (!local) {
            touchRoutes.delete(id);
            return undefined;
        }
        server.server.notify("input.touch", hit.handle, { type: "move", id, x: local.x, y: local.y });
        pointerTarget = hit;
        return hit;
    }
    server.server.notify("input.touch", hit.handle, { type: "up", id });
    touchRoutes.delete(id);
    return hit;
}

/** 客户端窗口获得焦点：切走同 client 的其它窗口，并收起输入法指针态 */
function focusClientWindow(info: WindowInfo) {
    viewData.focusWin(info.handle);
    ime?.pointerDown();
    for (const other of server.server.windows.list()) {
        if (other.clientId === info.clientId && other.handle !== info.handle) {
            server.server.notify("window.blur", other.handle);
        }
    }
}

/** 触摸拖拽结束时补上触摸点的 up，客户端不会停在按住状态 */
function endTouchRoute(id: number) {
    const hit = touchRoutes.get(id);
    if (!hit) return;
    touchRoutes.delete(id);
    server.server.notify("input.touch", hit.handle, { type: "up", id });
}

/** 取消某个触摸序列（设备移除、息屏等），`cancel` 语义由 server 落成 wl_touch.cancel */
function cancelTouchRoute(id: number) {
    const hit = touchRoutes.get(id);
    if (!hit) return;
    touchRoutes.delete(id);
    server.server.notify("input.touch", hit.handle, { type: "cancel" });
}

type StationDrag = {
    item: ClipboardItem;
    last: { x: number; y: number };
    token?: string;
    ended?: { x: number; y: number };
};
let stationDrag: StationDrag | undefined;

function finishStationDrag(drag: StationDrag, x: number, y: number) {
    if (!drag.token) return;
    const target = dndTargetAt(x, y);
    if (target) server.server.notify("dnd.drop", drag.token, target);
    else server.server.notify("dnd.cancel", drag.token);
}

/** 中转站条目拖出：桌面作为 DnD 源，server 负责目标 offer 和数据转发 */
function handleStationDrag(item: ClipboardItem, phase: "start" | "move" | "end", x: number, y: number) {
    if (phase === "start") {
        const drag: StationDrag = { item, last: { x, y } };
        stationDrag = drag;
        void server.server
            .request("dnd.start", { id: item.id, mimes: item.mimes }, ["copy"])
            .then((token) => {
                if (stationDrag !== drag) {
                    server.server.notify("dnd.cancel", token);
                    return;
                }
                drag.token = token;
                if (drag.ended) {
                    stationDrag = undefined;
                    finishStationDrag(drag, drag.ended.x, drag.ended.y);
                } else {
                    server.server.notify("dnd.move", token, dndTargetAt(drag.last.x, drag.last.y) ?? null);
                }
            })
            .catch((err) => {
                console.error("dnd.start failed:", err);
                if (stationDrag === drag) stationDrag = undefined;
            });
        return;
    }

    const drag = stationDrag;
    if (!drag) return;
    drag.last = { x, y };
    if (phase === "move") {
        if (drag.token) server.server.notify("dnd.move", drag.token, dndTargetAt(x, y) ?? null);
        return;
    }
    if (drag.token) {
        stationDrag = undefined;
        finishStationDrag(drag, x, y);
    } else {
        drag.ended = { x, y };
    }
}

/** 拖拽指针落在中转站弹窗上松手：先读数据入库，再取消源客户端的拖拽会话 */
async function dropDragToStation() {
    const drag = activeDrag;
    if (!drag) return;
    activeDrag = undefined;
    clipboardStationTool?.setDragActive(false);
    let item: ClipboardItem | undefined;
    try {
        item = await clipboard?.add(drag.mimes, (mime) => server.server.request("dnd.read", drag.token, mime), {
            appid: drag.appid,
            seat: drag.seat,
            kind: "drag",
        });
    } finally {
        // 数据已经读完（或读失败）；取消让源客户端退出 drag 状态
        server.server.notify("dnd.cancel", drag.token);
    }
    // 收进中转站的内容直接成为当前剪贴板，用户可以马上粘贴
    if (item) clipboard?.copy(item.id);
}

function sendPointerEvent(type: "move" | "down" | "up", p: PointerEvent): PointerHit | undefined {
    const key = pointerKey(p);

    // 拖拽会话由桌面驱动：不把指针转给源窗口，改发 dnd.move/drop
    if (activeDrag) {
        // 弹窗被收起时，指针移到剪贴板图标上重新展开
        if (type === "move" && clipboardToolEl && clipboardToolEl.contains(document.elementFromPoint(p.x, p.y))) {
            showClipboardTip?.({ state: "show", anchorEl: clipboardToolEl });
        }
        const overStation = clipboardStationTool?.containsPoint(p.x, p.y) ?? false;
        if (overStation && !stationWasHover) stationHoverAt = performance.now();
        stationWasHover = overStation;
        clipboardStationTool?.setDropHover(overStation);
        // 刚自动弹出时指针可能正好在弹窗上；停留一小会儿才当成有意投递
        const stationArmed = overStation && performance.now() - stationHoverAt >= 160;
        if (stationArmed) {
            if (type === "up") {
                if (p.pointerType === "touch") endTouchRoute(p.pointerId ?? 1);
                void dropDragToStation();
                pointerRoutes.delete(key);
                pointerTarget = undefined;
            }
            return undefined;
        }

        const target = dndTargetAt(p.x, p.y);
        if (type === "move") {
            server.server.notify("dnd.move", activeDrag.token, target ?? null);
        } else if (type === "up") {
            // 没有目标也走 drop(null)：让 GTK/Firefox 得到“窗口外释放”而不是取消
            if (p.pointerType === "touch") endTouchRoute(p.pointerId ?? 1);
            server.server.notify("dnd.drop", activeDrag.token, target ?? null);
            activeDrag = undefined;
            clipboardStationTool?.setDragActive(false);
            pointerRoutes.delete(key);
            pointerTarget = undefined;
        }
        return undefined;
    }

    // 触摸屏：每个接触点走 wl_touch，不合成鼠标按键
    if (p.pointerType === "touch") return sendTouchPointerEvent(type, p);

    if (type === "down") {
        let route = pointerRoutes.get(key);
        if (!route) {
            // 第一次按下决定这次指针序列归谁：桌面 UI（desktop）或某个客户端窗口。
            // 一个 seat 同一时刻只能有一个 pointer focus，所以只给最上层命中的 client 发。
            const hit = pointerHits(p)[0];
            if (hit) {
                route = { kind: "client", hit };
                pointerRoutes.set(key, route);
                sendPointerTo(hit, "down", p);
            } else {
                route = { kind: "desktop", buttons: new Set() };
                pointerRoutes.set(key, route);
                // 模态对话框开着时点到了被挡住的父窗口：把注意力收回对话框
                // （点在桌面 UI 上不算，工具栏菜单之类照常响应）
                if (!desktopUiUnderPoint(p.x, p.y, p.target)) {
                    const modal = modalWindowInCurrentScreen();
                    if (modal !== undefined) {
                        viewData.focusWin(modal);
                        flashWindow(modal);
                    }
                }
            }
        } else if (route.kind === "client") {
            // 已经归属某个客户端时，后续按键沿用同一个窗口（隐式 grab）
            sendPointerTo(route.hit, "down", p);
        }

        if (route.kind === "client") {
            pointerTarget = route.hit;
            return route.hit;
        }
        route.buttons.add(p.button ?? 0);
        pointerTarget = undefined;
        return undefined;
    }

    if (type === "move") {
        const route = pointerRoutes.get(key);
        if (route) {
            // 按住期间保持按下时的归属：从客户端开始的拖拽不会因为经过弹窗而断掉，
            // 从桌面 UI 开始的按压也不会把 move 漏给下面的客户端
            if (route.kind === "desktop") {
                pointerTarget = undefined;
                return undefined;
            }
            sendPointerTo(route.hit, "move", p);
            pointerTarget = route.hit;
            return route.hit;
        }
        const hit = pointerHits(p)[0];
        if (hit) sendPointerTo(hit, "move", p);
        pointerTarget = hit;
        return hit;
    }

    const route = pointerRoutes.get(key);
    if (!route) {
        // 没有对应的按下（例如点击落在桌面 UI 上）：不能把抬起漏给客户端
        return undefined;
    }
    if (route.kind === "client") {
        sendPointerTo(route.hit, "up", p);
        pointerTarget = route.hit;
        // 客户端 grab 是否结束由 server 判断；不需要桌面维护按钮集合
        if (server.server.pointerGrab("seat0") === null) pointerRoutes.delete(key);
        return route.hit;
    }
    route.buttons.delete(p.button ?? 0);
    if (route.buttons.size === 0) pointerRoutes.delete(key);
    pointerTarget = undefined;
    return undefined;
}

/** `input.scroll` 需要的字段；real DOM WheelEvent 与统一输入事件都能直接用 */
type ScrollInput = {
    x: number;
    y: number;
    deltaX?: number;
    deltaY?: number;
    deltaMode?: number;
    wheelSource?: "wheel" | "finger" | "continuous";
    value120X?: number;
    value120Y?: number;
    /** 原生 evdev 的滚轮序列结束；转发给 Wayland 客户端时作为 axis_stop */
    wheelEnd?: boolean;
    /** 源设备自然滚动；缺省用全局设置 */
    naturalScroll?: boolean;
    /** 已命中的 DOM 目标；缺省按坐标取（和 inputSim 的命中测试一致） */
    target?: unknown;
};

function sendScrollEvent(p: ScrollInput) {
    if (viewData.overview || viewData.gestureActive || resizingWindowId !== undefined) return;
    // 模态对话框开着时，滚动只发给对话框本身（比命中测试的父子互斥更严）
    const target =
        p.target instanceof Element
            ? p.target
            : p.target instanceof Node
              ? p.target.parentElement
              : document.elementFromPoint(p.x, p.y);
    const modal = modalWindowInCurrentScreen();
    if (modal !== undefined) {
        const modalEl = windowElement(modal);
        if (!modalEl || !(target instanceof Node) || !modalEl.contains(target)) return;
    }
    // 命中目标与指针/触摸/手势/DnD 共用同一聚合判断：桌面 UI、当前屏、mask、模态、每 client 最上层
    for (const hit of pointerHits({ x: p.x, y: p.y, target })) {
        const info = server.server.windows.get(hit.handle);
        if (!info) continue;
        const rect = render.getXdgSurfaceEle(info.renderId)?.getBoundingClientRect();
        if (!rect) continue;
        const scale = info.scale || 1;

        // 行/页模式先换算成像素；触摸板的 delta 本身就是像素
        const unit = p.deltaMode === 1 ? 40 : p.deltaMode === 2 ? window.innerHeight : 1;
        const deltaX = (p.deltaX ?? 0) * unit;
        const deltaY = (p.deltaY ?? 0) * unit;
        const source = p.wheelSource ?? "wheel";

        // wl_pointer.axis 的单位是 surface-local，桌面滚轮的 CSS px 要除回逻辑；
        // value120 是物理滚轮刻度，不随窗口 scale 变化
        server.server.notify("input.scroll", info.handle, {
            deltaX: deltaX / scale,
            deltaY: deltaY / scale,
            deltaZ: 0,
            source,
            value120X: p.value120X ?? (source === "wheel" ? deltaX * 1.2 : undefined),
            value120Y: p.value120Y ?? (source === "wheel" ? deltaY * 1.2 : undefined),
            stop: p.wheelEnd,
            // 触摸板按自然滚动时，手指方向和 axis 方向相反；滚轮不在这里翻转
            relativeDirection: source !== "wheel" && (p.naturalScroll ?? naturalScroll) ? "inverted" : "identical",
        });
    }
}

const setting = MSetting.init({
    version: "0.0.1",
    defaultNsSetting: {},
});

const desktopSetting = MSetting.init({
    version: "0.0.1",
    nameSpace: "desktop",
    defaultNsSetting: {
        centerWindows: true,
        scale: 1,
        /** 触摸板单指移动的指针速度（libinput 速度设置，-1 ~ 1） */
        touchpadSpeed: 0,
        /** 触摸板单指移动的自适应加速（libinput 曲线） */
        touchpadAcceleration: true,
        /** 触摸板双指滚动的速度倍率 */
        touchpadScrollGain: 1,
        /** 触摸板自然滚动（内容跟随手指） */
        naturalScroll: true,
        /** 每台指针设备自己的速度/加速度；新的或未单独设置的设备用上面的触摸板值/默认值 */
        inputDevices: {} as Record<string, Partial<InputDeviceConfig>>,
        /** 三指横滑切屏倍率 */
        switchGestureGain: DEFAULT_GESTURE_GAIN,
        /** 切屏后重排新旧顺序的延迟（毫秒） */
        reorderDelay: DEFAULT_REORDER_DELAY,
        /** 无输入后自动锁屏的时长（毫秒）；0 关闭 */
        idleLockMs: DEFAULT_IDLE_LOCK_MS,
        /** 桌面绘制的窗口圆角（px，视觉值） */
        windowRadius: 18,
        /** 录屏时是否弹出源选择器；关闭时直接给整屏 */
        screencastPicker: false,
        /** 是否显示屏幕底部的 dock 栏（开始菜单与运行应用） */
        dock: true,
        /** 每台显示器的颜色设置；按 display 颜色 API 的 id 保存 */
        screenColor: {} as Record<
            string,
            {
                temperature?: number;
                rgbGain?: { red: number; green: number; blue: number };
                lut?: string;
            }
        >,
        /** 旧版单一色温/3D LUT 设置，仅用于迁移到 screenColor */
        screenColorTemperature: 6500,
        screenColorLut: "",
        /** 本机拥有的搜索优先级规则；远端规则由互联同步 */
        searchPriorityRules: [] as SearchPriorityRule[],
        /** 本机拥有的搜索别名；远端别名由互联同步 */
        searchAliases: [] as SearchAlias[],
        /** 本机搜索 provider 定义；内置 provider 也会在这里保存启用/排序覆盖 */
        searchProviders: [] as SearchProviderDefinition[],
    },
});

const defaultKeyboardSettings: VkbSettings = {
    x: -1,
    y: -1,
    width: 820,
    height: 380,
    page: "keys",
    layout: "minimal",
    fullVariant: "87",
    splitLayout: "top",
    touchpadKeyboard: "none",
    collapsed: false,
    recentEmoji: [],
    recentUnicode: [],
};

const keyboardSetting = MSetting.init({
    version: "0.0.1",
    nameSpace: "keyboard",
    defaultNsSetting: defaultKeyboardSettings,
});

const keyboardSettings: VkbSettingsAccess = {
    get(): VkbSettings {
        return {
            x: keyboardSetting.nget("x"),
            y: keyboardSetting.nget("y"),
            width: keyboardSetting.nget("width"),
            height: keyboardSetting.nget("height"),
            page: keyboardSetting.nget("page"),
            layout: keyboardSetting.nget("layout"),
            fullVariant: keyboardSetting.nget("fullVariant"),
            splitLayout: keyboardSetting.nget("splitLayout"),
            touchpadKeyboard: keyboardSetting.nget("touchpadKeyboard"),
            collapsed: keyboardSetting.nget("collapsed"),
            recentEmoji: keyboardSetting.nget("recentEmoji"),
            recentUnicode: keyboardSetting.nget("recentUnicode"),
        };
    },
    patch(patch: Partial<VkbSettings>) {
        for (const key of Object.keys(patch) as (keyof VkbSettings)[]) {
            keyboardSetting.nset(key, patch[key] as never);
        }
    },
};

const DEFAULT_WINDOW_RADIUS = 18;
function normalizeWindowRadius(value: unknown) {
    const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_WINDOW_RADIUS;
    return Math.min(24, Math.max(0, Math.round(n)));
}
let windowRadius = normalizeWindowRadius(desktopSetting.nget("windowRadius"));
document.documentElement.style.setProperty("--window-radius", `${windowRadius}px`);

type SavedDisplayColor = {
    temperature?: number;
    rgbGain?: { red: number; green: number; blue: number };
    lut?: string;
};
let savedDisplayColors = { ...(desktopSetting.nget("screenColor") ?? {}) };
const colorLutErrors = new Map<string, string>();
/** 设置界面订阅颜色状态变化（显示器增删、当前值） */
const colorListeners = new Set<() => void>();
function notifyColors(): void {
    for (const listener of colorListeners) listener();
}
function saveDisplayColor(id: string, patch: Partial<SavedDisplayColor>): void {
    const entry = { ...(savedDisplayColors[id] ?? {}), ...patch };
    for (const key of Object.keys(entry) as (keyof SavedDisplayColor)[]) {
        if (entry[key] === undefined) delete entry[key];
    }
    const next = { ...savedDisplayColors };
    if (Object.keys(entry).length > 0) next[id] = entry;
    else delete next[id];
    savedDisplayColors = next;
    desktopSetting.nset("screenColor", next);
}

// 未单独保存设置的设备沿用的默认值；触摸板的旧全局设置仍作为新设备的初始值
const touchpadScrollGain = desktopSetting.nget("touchpadScrollGain") ?? 1;
const touchpadAcceleration = desktopSetting.nget("touchpadAcceleration") ?? true;
const touchpadSpeed = normalizePointerSpeed(desktopSetting.nget("touchpadSpeed"));
const naturalScroll = desktopSetting.nget("naturalScroll") ?? true;
/** 每台指针设备自己的设置；key 是设备的 phys（见 inputDeviceKey） */
let savedInputDevices: Record<string, Partial<InputDeviceConfig>> = {
    ...(desktopSetting.nget("inputDevices") ?? {}),
};
/** 设置窗口打开时订阅设备增删 */
const inputDeviceListeners = new Set<() => void>();

function notifyInputDevices(): void {
    for (const listener of inputDeviceListeners) listener();
}

function subscribeInputDevices(callback: () => void): () => void {
    inputDeviceListeners.add(callback);
    return () => inputDeviceListeners.delete(callback);
}

/** 没有单独保存过的设备：触摸板沿用旧的全局触摸板设置，鼠标默认 1:1、不开加速 */
function defaultInputDeviceConfig(kind: InputDeviceKind): InputDeviceConfig {
    if (kind === "touchpad") {
        return {
            speed: touchpadSpeed,
            acceleration: touchpadAcceleration,
            scrollGain: touchpadScrollGain,
            naturalScroll,
        };
    }
    return { speed: 0, acceleration: false, scrollGain: 1, naturalScroll: true };
}

function normalizeScrollGain(value: unknown): number {
    const n = typeof value === "number" && Number.isFinite(value) ? value : 1;
    return Math.min(10, Math.max(0.1, n));
}

/** 读取一台设备当前生效的设置；设置窗口和输入回调共用 */
function inputDeviceConfig(key: string, kind: InputDeviceKind): InputDeviceConfig {
    const base = defaultInputDeviceConfig(kind);
    const saved = savedInputDevices[key];
    if (!saved) return base;
    return {
        speed: normalizePointerSpeed(saved.speed ?? base.speed),
        acceleration: saved.acceleration ?? base.acceleration,
        scrollGain: normalizeScrollGain(saved.scrollGain ?? base.scrollGain),
        naturalScroll: saved.naturalScroll ?? base.naturalScroll,
    };
}

function saveInputDeviceConfig(key: string, patch: Partial<InputDeviceConfig>): void {
    const entry = { ...(savedInputDevices[key] ?? {}) };
    if (patch.speed !== undefined) entry.speed = normalizePointerSpeed(patch.speed);
    if (patch.acceleration !== undefined) entry.acceleration = patch.acceleration;
    if (patch.scrollGain !== undefined) entry.scrollGain = normalizeScrollGain(patch.scrollGain);
    if (patch.naturalScroll !== undefined) entry.naturalScroll = patch.naturalScroll;
    savedInputDevices = { ...savedInputDevices, [key]: entry };
    desktopSetting.nset("inputDevices", savedInputDevices);
}

function inputDeviceDetail(info: DeviceInfo): string {
    const usbId = `${info.vendor.toString(16).padStart(4, "0")}:${info.product.toString(16).padStart(4, "0")}`;
    return info.phys ? `${usbId} · ${info.phys}` : `${usbId} · ${info.path}`;
}

/** 设置里列出的指针设备；同一个 phys 的触摸板和伴随鼠标节点合成一项，优先显示触摸板 */
function listInputDevices(): InputDeviceSettingsInfo[] {
    const byId = new Map<string, InputDeviceSettingsInfo>();
    for (const info of inputApi?.getDevices() ?? []) {
        if (!canPoint(info)) continue;
        const id = inputDeviceKey(info);
        const kind = inputDeviceKind(info);
        const previous = byId.get(id);
        if (previous && !(previous.kind !== "touchpad" && kind === "touchpad")) continue;
        byId.set(id, {
            id,
            name: info.name || info.path,
            kind,
            detail: inputDeviceDetail(info),
        });
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** evdev 设备设置只在桌面自己读设备时有意义；窗口模式由宿主处理指针 */
function inputDevicesAvailable(): boolean {
    return MSysApi.display.getType() === "desktop" && !!inputApi?.isInitialized();
}

/** 桌面自绘 UI 的缩放，跟随屏幕/客户端缩放；窗口模式和 winit 下由宿主 DPR 负责 */
let uiScale = 1;
/** 虚拟屏内窗口共用的布局和尺寸限制；普通/最大化/全屏以及远端镜像都从这里取盒子 */
const windowManager = new WindowLayoutManager();
/** 桌面 UI 元素是否已创建；屏幕缩放可能在初始化期间先到 */
let uiScaleReady = false;
document.documentElement.style.setProperty("--desktop-ui-scale", "1");
gestureSwitchGain = normalizeGestureGain(desktopSetting.nget("switchGestureGain"));
reorderDelay = normalizeReorderDelay(desktopSetting.nget("reorderDelay"));
let idleLockMs = normalizeIdleLockMs(desktopSetting.nget("idleLockMs"));

function getIdleLockMs(): number {
    return idleLockMs;
}

function setIdleLockMs(value: number): void {
    idleLockMs = normalizeIdleLockMs(value);
    desktopSetting.nset("idleLockMs", idleLockMs);
    idleTracker?.refresh();
}

windowCenterManager.setEnabled(desktopSetting.nget("centerWindows"));

const connectSetting = MSetting.init({
    version: "0.0.1",
    nameSpace: "connect",
    defaultNsSetting: {
        enabled: true,
    },
});

const fileShareSetting = MSetting.init({
    version: "0.0.1",
    nameSpace: "fileShare",
    defaultNsSetting: {
        enabled: true,
        exports: [] as ShareExport[],
    },
});

const fileShareEnvironment = MSysApi.fuse.checkEnvironment();

const fileShareMountpoint = (() => {
    const env = MSysApi.getEnv();
    if (env.MYDE_FILE_SHARE_DIR) return env.MYDE_FILE_SHARE_DIR;
    const dir = env.XDG_RUNTIME_DIR;
    return dir ? `${dir.replace(/\/+$/, "")}/myde/devices` : "";
})();

function getFileShareEnabled() {
    return fileShareSetting.nget("enabled") ?? true;
}

function getFileShareExports(): ShareExport[] {
    return fileShareSetting.nget("exports") ?? [];
}

function setFileShareExports(exports: ShareExport[]): void {
    fileShareSetting.nset(
        "exports",
        exports.map((item) => ({ ...item })),
    );
    fileShare.invalidate();
}

function setFileShareEnabled(enabled: boolean): void {
    fileShareSetting.nset("enabled", enabled);
    if (enabled) void fileShare.start();
    else void fileShare.stop();
}

/** 剪贴板出站时把本机路径换成虚拟路径；只依赖导出表，和本机是否挂载设备无关。 */
function shareClipboardPath(localPath: string): string | undefined {
    if (!getFileShareEnabled()) return undefined;
    return mapLocalToVirtual(getFileShareExports(), localPath);
}

const connect = myde.MConnect();
let connectInited = false;

function getConnectEnabled() {
    return connectSetting.nget("enabled") ?? true;
}

async function ensureConnectInited() {
    if (connectInited) return;
    await connect.init();
    connectInited = true;
}

const CONNECT_LOG_LIMIT = 200;
const connectLogs: ConnectLogEntry[] = [];
const connectLogListeners = new Set<() => void>();

function connectLabel(targetId?: string): string {
    if (!targetId) return "互联";
    const connection = connect.getConnection(targetId);
    const name = connection?.remoteDeviceName;
    return name && name !== "unknown" ? name : targetId;
}

function pushConnectLog(entry: Omit<ConnectLogEntry, "time"> & { time?: number }): void {
    connectLogs.push({
        time: entry.time ?? Date.now(),
        level: entry.level,
        targetId: entry.targetId,
        message: entry.message,
    });
    if (connectLogs.length > CONNECT_LOG_LIMIT) {
        connectLogs.splice(0, connectLogs.length - CONNECT_LOG_LIMIT);
    }
    for (const listener of connectLogListeners) listener();
}

function subscribeConnectLog(callback: () => void): () => void {
    connectLogListeners.add(callback);
    return () => connectLogListeners.delete(callback);
}

function clearConnectLog(): void {
    connectLogs.length = 0;
    for (const listener of connectLogListeners) listener();
}

function connectErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function connectDevice(targetId: string): Promise<void> {
    const label = connectLabel(targetId);
    pushConnectLog({ level: "info", targetId, message: `正在连接 ${label}` });
    try {
        await ensureConnectInited();
        await connect.connect(targetId);
    } catch (error) {
        pushConnectLog({
            level: "error",
            targetId,
            message: `连接 ${label} 失败：${connectErrorMessage(error)}`,
        });
        throw error;
    }
}

async function disconnectDevice(targetId: string): Promise<void> {
    const label = connectLabel(targetId);
    pushConnectLog({ level: "info", targetId, message: `正在断开 ${label}` });
    try {
        await connect.disconnect(targetId);
    } catch (error) {
        pushConnectLog({
            level: "error",
            targetId,
            message: `断开 ${label} 失败：${connectErrorMessage(error)}`,
        });
        throw error;
    }
}

// @ts-expect-error
window.dy = () => dyj电源键.fire();

const render = new MUtils.renderToolsHtmlEl();
render.on({
    onToplevelRemove: (wid) => {
        const el = render.getXdgSurfaceEle(wid);
        if (!el) return;
        // 窗口关闭要淡出，最后提交的内容先留着；外框移除时一起清掉
        if (el.closest("[data-client-frame]")) delay(400, () => el.remove());
        else el.remove();
    },
    // 渲染层把 surface 尺寸写进画布的同一任务里同步外框；不用异步的 ResizeObserver
    onXdgSurfaceSize: (xdgId, width, height) => {
        const frame = clientFrameByRenderId.get(xdgId);
        if (!frame) return;
        // 源窗口被远端占用时内容已替换成 mask：源客户端按远端尺寸重绘不能带动本地 frame
        if (clientBackflowBlocked(frame.handle)) return;
        // 记录真正画出来的尺寸（拉伸基准归窗口语义）；目标尺寸可能已经先写了，但拉伸要等这一帧
        frame.semantic.paintedSize = { width: Math.max(1, width), height: Math.max(1, height) };
        frame.surfaceWidth = Math.max(1, width);
        frame.surfaceHeight = Math.max(1, height);
        // 外框尺寸统一以内部 surface DOM 为准；buffer 尺寸只作 fallback，未装饰窗口也不用 window.changed 覆盖
        if (!frame.semantic.fullscreen) applyFrameSurfaceSize(frame);
        else settleFrameContentStretch(frame);
        // 子窗口（对话框）的尺寸由客户端决定，首次拿到真实尺寸后重新在父窗口正中摆一次
        placeChildWindow(frame.handle);
        // 启动面板等到首帧真实尺寸后再替换成窗口
        launchCtl.notifySized(frame);
    },
});
const server = MSysApi.server({ render });
// 剪贴板字节、历史、持久化都在桌面；server 只发事件、按需要数据
clipboard = initClipboard(server.server);

const knownClipboardIds = new Set<string>();
function publishClipboard() {
    const station = clipboard;
    if (!station) return;
    const ids: id<"clipboard[].set[]">[] = [];
    const alive = new Set<string>();
    for (const item of station.items) {
        const itemId = item.id;
        const globalId = makeUserId(localDeviceId, itemId);
        alive.add(itemId);
        rawRegistry.setData(localKey("clipboard[].set[]", globalId), {
            id: globalId,
            mimes: item.mimes,
            text: item.text,
            appid: item.appid,
            seat: item.seat,
            time: item.time,
            kind: item.kind,
            size: item.size,
            origin: item.origin,
        });
        userRegistry.setSetCallback(
            userRegistry.buildVarId("clipboard[].set[].copy", [localDeviceId, globalId]),
            async (value) => {
                if (value) clipboard?.copy(itemId);
            },
        );
        userRegistry.setSetCallback(
            userRegistry.buildVarId("clipboard[].set[].delete", [localDeviceId, globalId]),
            async (value) => {
                if (value) clipboard?.remove(itemId);
            },
        );
        ids.push(globalId as id<"clipboard[].set[]">);
    }
    for (const itemId of knownClipboardIds) {
        if (!alive.has(itemId)) {
            rawRegistry.deleteData(localKey("clipboard[].set[]", makeUserId(localDeviceId, itemId)));
        }
    }
    knownClipboardIds.clear();
    for (const itemId of alive) knownClipboardIds.add(itemId);
    rawRegistry.setData(localKey("clipboard[].set"), ids);
}

// 客户端开始拖拽 → 自动展开中转站弹窗，作为拖拽落点；结束时收起拖拽态
let dragIconToken: string | undefined;
server.server.on("dnd.started", (drag) => {
    activeDrag = drag;
    stationHoverAt = 0;
    stationWasHover = false;
    // 新会话先收起上一次可能残留的图标；本次的图标会随后通过 dnd.icon 到达
    if (dragIconToken !== drag.token) {
        dragIconToken = undefined;
        dragIcon.clear();
    }
    clipboardStationTool?.setDragActive(true);
    showClipboardTip?.({ state: "show", anchorEl: clipboardToolEl });
});
// 源客户端的拖拽图标：叠在光标下显示，不改变光标本身
server.server.on("dnd.icon", (token, icon) => {
    if (!icon) {
        if (dragIconToken === token) {
            dragIconToken = undefined;
            dragIcon.clear();
        }
        return;
    }
    dragIconToken = token;
    dragIcon.show(icon.canvas, icon.size, icon.offset, mousePos.x, mousePos.y);
});
server.server.on("dnd.finished", (token) => {
    if (dragIconToken === token) {
        dragIconToken = undefined;
        dragIcon.clear();
    }
    if (activeDrag?.token !== token) return;
    activeDrag = undefined;
    stationHoverAt = 0;
    stationWasHover = false;
    clipboardStationTool?.setDragActive(false);
});
// 提前启动 xwayland-satellite；每次启动应用前再 await 一次，崩溃后也能重新拉起。
void server.startXwayland();

/** 可用区/输出/界面缩放变化后同步给窗口管理；所有窗口布局都读同一份 */
function syncWindowManagerMetrics() {
    // 舞台铺满视口，窗口可用区再按工具栏缩进
    const stageWidth = windowEl.el.offsetWidth;
    const stageHeight = windowEl.el.offsetHeight;
    const workWidth = Math.max(1, stageWidth - wino.l - wino.r);
    const workHeight = Math.max(1, stageHeight - wino.t - wino.b);
    windowManager.setMetrics({
        workArea: { left: wino.l, top: wino.t, width: workWidth, height: workHeight },
        output: { width: stageWidth, height: stageHeight },
        titlebar: Math.round(CLIENT_TITLEBAR_HEIGHT * uiScale),
    });
    // 内部窗口的 CSS 上限也由窗口管理提供，随可用区/工具栏变化
    const root = document.documentElement.style;
    root.setProperty("--window-work-area-width", `${workWidth}px`);
    root.setProperty("--window-work-area-height", `${workHeight}px`);
}

function windowLayoutSpec(info: WindowInfo, content: WindowSize, frame?: ClientWindowFrame): WindowLayoutSpec {
    return createWindowLayoutSpec({
        content,
        scale: info.scale > 0 ? info.scale : 1,
        decorated: frame ? frame.semantic.serverDecorated : info.decorated,
        minSize: info.minSize,
        maxSize: info.maxSize,
    });
}

/** 最大化：内容和位置由窗口管理给出，返回下发给客户端的逻辑内容尺寸 */
function applyMaximizedFrame(frame: ClientWindowFrame, info: WindowInfo): WindowSize {
    const spec = windowLayoutSpec(info, currentFrameLogicalSize(frame, info), frame);
    const content = windowManager.contentVisual("maximized", spec);
    setClientFrameLayout(frame, content.width, content.height);
    const box = windowManager.box("maximized", spec);
    setClientFramePosition(frame, box.left, box.top);
    return windowManager.content("maximized", spec);
}

/** 全屏：铺满整块输出，工具栏等 chrome 由全屏流程自行处理 */
function applyFullscreenFrame(frame: ClientWindowFrame, info: WindowInfo): WindowSize {
    const spec = windowLayoutSpec(info, currentFrameLogicalSize(frame, info), frame);
    const content = windowManager.contentVisual("fullscreen", spec);
    setClientFrameLayout(frame, content.width, content.height, { fullscreen: true });
    const box = windowManager.box("fullscreen", spec);
    setClientFramePosition(frame, box.left, box.top);
    return windowManager.content("fullscreen", spec);
}

/** server 已更新窗口 DOM 尺寸；最大化/全屏窗口要用新的可用区重新 configure */
function reconfigureMaximizedWindows() {
    requestAnimationFrame(() => {
        let hasFullscreen = false;
        for (const info of server.server.windows.list()) {
            // 远端占用的窗口按远端显示器重排，本地可用区变化不参与
            if (sourceMasks.has(info.handle)) continue;
            if (info.states.fullscreen) {
                hasFullscreen = true;
                continue;
            }
            if (!info.states.maximized) continue;
            const frame = clientWindowFrames.get(info.handle);
            const natural = frame
                ? currentFrameLogicalSize(frame, info)
                : { width: Math.max(1, info.rect.w), height: Math.max(1, info.rect.h) };
            const spec = windowLayoutSpec(info, natural, frame);
            if (frame) applyMaximizedFrame(frame, info);
            server.server.notify("window.maximize", info.handle, windowManager.content("maximized", spec));
        }
        if (hasFullscreen) syncFullscreenWindowBoxes();
    });
}

/** 屏幕信息 + 客户端缩放；缩放写入设置并同步给 wayland server。 */
const screenManager = new ScreenManager({
    display: MSysApi.display,
    getScaleSetting: () => {
        const value = desktopSetting.nget("scale");
        return typeof value === "number" ? value : 1;
    },
    setScaleSetting: (scale) => desktopSetting.nset("scale", scale),
    applyOutput: (output) => server.server.outputs.set(output),
    onScaleChanged: (scale) => applyUiScale(scale),
    onModeChanged: () => {
        reconfigureMaximizedWindows();
        perfLog?.refreshScreen();
        void syncDisplayScreens();
    },
});
void screenManager
    .init()
    .then(() => {
        applyUiScale(screenManager.getScale());
        perfLog?.refreshScreen();
        void syncDisplayScreens();
        // 恢复上次的每屏色温/3D LUT；DDC + wrap 由统一颜色 API 处理
        initColors();
    })
    .catch((e) => console.error("[screen] 初始化失败", e));

/* ------------------------------- 屏幕颜色 ------------------------------- */

let colorsStarted = false;
/** 统一颜色 API 的首次扫描是否结束 */
let colorsReady = false;

function initColors(): void {
    if (colorsStarted) return;
    colorsStarted = true;
    // 测试环境不去读宿主的 i2c/DDC
    if (testMode) {
        colorsReady = true;
        notifyColors();
        return;
    }
    void MSysApi.display
        .initColor()
        .then(async () => {
            await restoreSavedColors();
            colorsReady = true;
            notifyColors();
        })
        .catch((error) => {
            colorsReady = true;
            notifyColors();
            console.warn("[color] 初始化失败", error);
        });
}

function getColorDisplays(): ColorDisplay[] {
    return MSysApi.display.getColorDisplays();
}

function getColorDisplay(id: string): ColorDisplay | undefined {
    return MSysApi.display.getColorDisplay(id);
}

function isColorsReady(): boolean {
    return colorsReady;
}

function subscribeColors(callback: () => void): () => void {
    colorListeners.add(callback);
    const target = MSysApi.display;
    const handler = () => callback();
    target.on("added", handler);
    target.on("removed", handler);
    target.on("changed", handler);
    return () => {
        colorListeners.delete(callback);
        target.off("added", handler);
        target.off("removed", handler);
        target.off("changed", handler);
    };
}

function setColorTemperature(id: string, value: number): void {
    void MSysApi.display
        ?.setColorTemperature(id, value)
        .then((applied) => saveDisplayColor(id, { temperature: applied }))
        .catch((error) => console.warn("[color] 设置色温失败", error));
}

function setRgbGain(id: string, gain: { red: number; green: number; blue: number }): void {
    void MSysApi.display
        ?.setRgbGain(id, gain)
        .then((applied) => saveDisplayColor(id, { rgbGain: applied }))
        .catch((error) => console.warn("[color] 设置 RGB 增益失败", error));
}

function getColorLutPath(id: string): string | undefined {
    return savedDisplayColors[id]?.lut;
}

function getColorLutError(id: string): string | undefined {
    return colorLutErrors.get(id);
}

async function applyColorLutPath(id: string, path: string): Promise<void> {
    const text = await MSysApi.fs.readTextFile(path);
    const lut = parseCubeLut(text);
    await MSysApi.display.setColorPipeline(id, { lut3d: lut });
    colorLutErrors.delete(id);
    saveDisplayColor(id, { lut: path });
    notifyColors();
}

function clearColorLut(id: string): void {
    void MSysApi.display
        .setColorPipeline(id, {})
        .then(() => {
            colorLutErrors.delete(id);
            saveDisplayColor(id, { lut: undefined });
            notifyColors();
        })
        .catch((error) => console.warn("[color] 清除 3D LUT 失败", error));
}

async function restoreSavedColors(): Promise<void> {
    // 兼容旧版全局色温：第一次启动时迁移到主屏
    const legacy = Number(desktopSetting.nget("screenColorTemperature"));
    if (
        Object.keys(savedDisplayColors).length === 0 &&
        Number.isFinite(legacy) &&
        legacy !== DEFAULT_COLOR_TEMPERATURE
    ) {
        const target = getColorDisplays().find((display) => display.capabilities.colorTemperature);
        if (target) {
            try {
                await MSysApi.display.setColorTemperature(target.id, legacy);
                saveDisplayColor(target.id, { temperature: legacy });
            } catch (error) {
                console.warn("[color] 迁移旧色温失败", error);
            }
        }
    }

    for (const [id, saved] of Object.entries(savedDisplayColors)) {
        const display = getColorDisplay(id);
        if (!display) continue;
        try {
            if (saved.temperature !== undefined && display.capabilities.colorTemperature) {
                await MSysApi.display.setColorTemperature(id, saved.temperature);
            }
            if (saved.rgbGain && display.capabilities.rgbGain) {
                await MSysApi.display.setRgbGain(id, saved.rgbGain);
            }
            if (saved.lut && display.capabilities.lut3d) {
                const text = await MSysApi.fs.readTextFile(saved.lut);
                const lut = parseCubeLut(text);
                await MSysApi.display.setColorPipeline(id, { lut3d: lut });
                colorLutErrors.delete(id);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            colorLutErrors.set(id, message);
            console.warn(`[color] 恢复 ${display.name} 的颜色设置失败:`, message);
        }
    }

    // 旧版全局 3D LUT：迁移到第一块支持 LUT 的屏幕
    const legacyLut = (desktopSetting.nget("screenColorLut") ?? "").trim();
    if (legacyLut) {
        const target = getColorDisplays().find((display) => display.capabilities.lut3d);
        if (target) {
            try {
                await applyColorLutPath(target.id, legacyLut);
                desktopSetting.nset("screenColorLut", "");
            } catch (error) {
                console.warn("[color] 迁移旧 3D LUT 失败", error);
            }
        }
    }

    notifyColors();
}

function installDisplayCallbacks(itemId: string) {
    userRegistry.setSetCallback(
        userRegistry.buildVarId("display[].screens[].mode", [localDeviceId, itemId]),
        async (value) => {
            const mode = value as { width?: unknown; height?: unknown; refreshRate?: unknown } | undefined;
            if (!mode || typeof mode.width !== "number" || typeof mode.height !== "number") return;
            try {
                const ok = await screenManager.setResolution(mode.width, mode.height);
                if (ok && typeof mode.refreshRate === "number") {
                    await screenManager.setRefreshRate(mode.refreshRate);
                }
            } catch (error) {
                console.warn("[display] 设置模式失败", error);
            }
        },
    );
    userRegistry.setSetCallback(
        userRegistry.buildVarId("display[].screens[].refreshRate", [localDeviceId, itemId]),
        async (value) => {
            if (typeof value !== "number") return;
            try {
                await screenManager.setRefreshRate(value);
            } catch (error) {
                console.warn("[display] 设置刷新率失败", error);
            }
        },
    );
}

function publishDisplayScreen(itemId: string, screen: { width: number; height: number; refreshRate: number }) {
    rawRegistry.setData(localKey("display[].screens[].mode", itemId), {
        width: screen.width,
        height: screen.height,
    });
    rawRegistry.setData(localKey("display[].screens[].refreshRate", itemId), screen.refreshRate);
}

async function syncDisplayScreens() {
    const ids: id<"display[].screens[]">[] = [];
    if (MSysApi.display.getType() === "desktop") {
        const screens = await MSysApi.display.getScreens().catch(() => []);
        screens.forEach((screen, index) => {
            const itemId = String(index);
            rawRegistry.setData(localKey("display[].screens[]", itemId), {
                id: itemId,
                index,
                name: screen.name,
                modes: (screen.modes ?? []).map((mode) => ({
                    width: mode.width,
                    height: mode.height,
                    refreshRate: mode.refresh_rate,
                })),
                primary: index === 0,
            });
            publishDisplayScreen(itemId, {
                width: screen.width,
                height: screen.height,
                refreshRate: screen.refresh_rate,
            });
            installDisplayCallbacks(itemId);
            ids.push(itemId as id<"display[].screens[]">);
        });
    } else {
        const resolution = screenManager.getResolution();
        const itemId = "0";
        rawRegistry.setData(localKey("display[].screens[]", itemId), {
            id: itemId,
            index: 0,
            name: "window",
            modes: [],
            primary: true,
        });
        publishDisplayScreen(itemId, {
            width: resolution.width,
            height: resolution.height,
            refreshRate: screenManager.getRefreshRate(),
        });
        installDisplayCallbacks(itemId);
        ids.push(itemId as id<"display[].screens[]">);
    }
    rawRegistry.setData(localKey("display[].screens"), ids);
}

// 桌面提供窗口可用空间（surface-local 逻辑尺寸）：工具栏通过内缩体现，stage 本身仍是整块视口
server.server.respond("surfaceBounds.request", () => {
    const rect = windowEl.el.getBoundingClientRect();
    const scale = screenManager.getScale();
    return {
        width: Math.max(1, (rect.width - wino.l - wino.r) / scale),
        height: Math.max(1, (rect.height - wino.t - wino.b) / scale),
    };
});

server.server.on("client.opened", (clientId) => {
    server.server.clients.get(clientId)?.setLogConfig({ receive: [], send: [] });
});
// 光标记忆按窗口保存，window.closed 逐个回收（见下面的关闭处理）

/**
 * 桌面已应用的窗口状态。`window.changed` 是合并事件（rect/states/title/appid 任一变化），
 * 靠这份本地快照差分出「客户端请求 resize / maximize」。
 */
const appliedState = new Map<
    WinHandle,
    {
        w: number;
        h: number;
        maximized: boolean;
        fullscreen: boolean;
        scale: number;
        parent: WinHandle | null;
        modal: boolean;
    }
>();
/** 全屏时临时暂停居中的窗口；退出时只恢复这些，不打断用户手动拖动后的状态 */
const fullscreenCenteringPaused = new Set<WinHandle>();
type SourceMaskEntry = {
    frame: ClientWindowFrame;
    /** 被替换掉的本地内容；取回时原样换回来 */
    localContent: ClientFrameContent;
    /** 进入远端前的本地外框/主体尺寸和状态 */
    box: { left: number; top: number; width: number; height: number };
    surface: { width: number; height: number };
    /** 从最大化/全屏恢复时用的普通尺寸；普通窗口和上面相同 */
    normalBox: { left: number; top: number; width: number; height: number };
    normalSurface: { width: number; height: number };
    decorated: boolean;
    maximized: boolean;
    fullscreen: boolean;
    wasPaused: boolean;
    mode: FrameMode;
    deviceName: string;
    title: ElType<HTMLElement>;
    detail: ElType<HTMLElement>;
    video: ElType<HTMLElement>;
    perf: ElType<HTMLElement>;
    setMode(next: FrameMode): void;
};

/**
 * 正在远端显示器上使用的源窗口 → 本地 mask 内容。frame 的位置/尺寸由 mask 自己管，
 * 源客户端按远端显示器重排时不再带动本地 frame；这个 Map 同时是“该窗口是否被远端占用”的唯一判断。
 */
const sourceMasks = new Map<string, SourceMaskEntry>();

/**
 * 客户端回流的唯一守门：客户端驱动的本地更新，在窗口被远端占用期间一律停写。
 * 被占用（mask）期间原始窗口本地不显示、不触发事件、不接收本机事件，内容只供远端，
 * 本地 frame 归 mask 所有（行为按本地新窗口走）。回流通道清单：
 * - 状态回流 `window.changed`（最大化/全屏/装饰/尺寸）：只记账与恢复点（handler 的 mask 分支）
 * - 几何回流：applyFrameSurfaceSize / writeFrameBox / setClientFrameLayout / setClientFramePosition /
 *   onXdgSurfaceSize / syncFullscreenWindowBoxes / applyUiScale
 * - 移动请求 `window.startMove`（客户端自绘装饰拖动）：由接收方移动镜像，本地不动
 * - 光标回流 `cursor.changed`：applyClientCursorChanged
 */
function clientBackflowBlocked(handle: string): boolean {
    return sourceMasks.has(handle);
}

/** 进入全屏：暂停自动居中，避免可用区变化时把铺满的窗口移到偏移位置 */
function pauseCenteringForFullscreen(handle: WinHandle) {
    if (windowCenterManager.isPaused(handle)) return;
    windowCenterManager.pauseCentering(handle);
    fullscreenCenteringPaused.add(handle);
}

/** 退出全屏：只恢复因全屏而暂停的窗口 */
function resumeCenteringForFullscreen(handle: WinHandle) {
    if (!fullscreenCenteringPaused.delete(handle)) return;
    windowCenterManager.resumeCentering(handle);
}

/** 窗口关闭：先让外框透明度淡出，动画结束再回收虚拟屏并切换过去 */
function closeClientFrameWithFade(wid: WinHandle, frame: ClientWindowFrame) {
    // 关闭优先：停掉自动 resize，避免它继续写已经被搬到关闭层的盒子
    cancelFrameLayoutTransition(frame);

    const connected = frame.el.el.isConnected;
    if (connected) {
        // 先按当前视觉矩形把外框移到关闭层，不再依赖它属于哪个屏/面板；
        // 这样虚拟屏立即回收也不会带走正在淡出的窗口
        const rect = frame.el.el.getBoundingClientRect();
        const layoutWidth = Math.max(1, frame.el.el.offsetWidth);
        const layoutHeight = Math.max(1, frame.el.el.offsetHeight);
        const scale = Math.max(0.0001, rect.width / layoutWidth);
        ensureCloseLayer().add(frame.el);
        removeWindowSlot(frame.el.el);
        frame.el.style({
            left: `${rect.left}px`,
            top: `${rect.top}px`,
            width: `${layoutWidth}px`,
            height: `${layoutHeight}px`,
            transformOrigin: "0 0",
            transform: Math.abs(scale - 1) > 0.001 ? `scale(${scale})` : "none",
            zIndex: "1",
            pointerEvents: "none",
        });
        frame.el.el.style.setProperty("--view-inv-scale", `${1 / scale}`);
        frame.el.el.setAttribute("data-closing", "");
    }
    // 屏立刻回收，窗口自己在关闭层上淡出
    viewData.closeWin(wid);

    const raw = frame.el.el.style.opacity;
    const from = raw === "" ? 1 : Number(raw);
    if (!connected || !(from > 0.01)) {
        removeWindowSlot(frame.el.el);
        frame.el.el.remove();
        return;
    }
    const gear = createAnimationGear({ opacity: from }, { transition: CLOSE_FADE });
    gear.setUpdateCallback(({ opacity }) => {
        frame.el.style({ opacity: `${opacity}`, pointerEvents: "none" });
    });
    gear.moveTo({ opacity: 0 }, CLOSE_FADE, () => {
        frame.el.el.remove();
    });
}

server.server.on("window.created", (info) => {
    console.log(`Client ${info.clientId} created window ${info.handle}`, info.renderId);
    const wid = info.handle;
    const parent = info.parent ?? undefined;
    appliedState.set(wid, {
        w: info.rect.w,
        h: info.rect.h,
        maximized: false,
        fullscreen: false,
        scale: info.scale,
        parent: info.parent,
        modal: info.modal,
    });
    if (parent !== undefined) {
        windowParents.set(wid, parent);
        if (info.modal) modalWindows.add(wid);
    }

    const pending = parent === undefined ? launchCtl.claim(info) : undefined;
    const pendingScreen = pending?.screen ? viewData.screenById(pending.screen) : undefined;
    const screen = pendingScreen
        ? viewData.attachWindowToScreen(wid, pendingScreen)
        : viewData.addWindowScreen(wid, parent);
    if (pending) pending.screen = screen.id;
    // 显式落点的窗口：落点即最终位置，登记后不参与自动居中
    if (pending?.position?.to) launchPlacedWindows.add(wid);
    // biome-ignore lint/style/noNonNullAssertion: 刚刚创建的，一定有
    const winEl = render.getXdgSurfaceEle(info.renderId)!;
    const pendingFrame = pending?.frame;
    const clientPendingFrame = pendingFrame && !pendingFrame.internal ? pendingFrame : undefined;
    // 出生契约：frame 必带位置+大小。子窗口出生在父窗中心 64×64（从父窗中心起飞），
    // 直建出生在可用中心 64×64（从可用中心起飞）；launchApp 的启动路径由 begin 给出生盒
    const centeredBirth: WindowBox = { ...windowCenterManager.centeredPosition(64, 64), width: 64, height: 64 };
    const birth = (parent !== undefined ? childBirthBox(parent) : undefined) ?? centeredBirth;
    const frame = clientPendingFrame ?? createClientWindowFrame(info, winEl, birth);
    if (pending && clientPendingFrame) {
        // 启动 frame 从第一帧就存在：只把 content/handle 填进去，元素和盒都不换
        attachWindowToLaunch(pending, info, winEl);
        addResizeHandles(frame.el.el, wid, true, winEl);
    } else {
        clientWindowFrames.set(wid, frame);
        addWindow(screen, frame.el.el, wid, parent === undefined);
        addResizeHandles(frame.el.el, wid, true, winEl);
        const launch = {
            name: info.title || info.appid || "窗口",
            appid: info.appid,
            content: launchTargetContentSize(info),
            screen,
        };
        if (parent === undefined) {
            // 无来源直建：统一 frame 启动（可用中心 64×64 起飞 + 空 mask，首帧后渐隐）
            beginTopLevelLaunch(frame, launch);
        } else {
            // 子窗口（对话框）：父窗中心 64×64 起飞，落点=placeChildWindow，尺寸晚到再 retarget
            beginChildLaunch(frame, parent, launch);
        }
    }
    // 子窗口不在总览里单独成卡，关闭按钮由父窗口那张卡负责
    if (parent === undefined) {
        createOverviewWindowCloseButton(() => server.server.notify("window.close", wid)).addInto(frame.el);
        createOverviewWindowPinButton(wid).addInto(frame.el);
        const badge = createOverviewWindowBadge({ title: info.title || info.appid || "窗口" });
        overviewWindowBadges.set(wid, badge);
        badge.el.addInto(frame.el);
        // 角标在 frame 建好后才有；补一次图标加载，后续标题/图标变化走 window.changed
        if (frame.appid) updateClientFrameIcon(frame, frame.appid);
    }
    // 初始 configure 给 0×0，尺寸由客户端自己决定（协议允许 0 表示客户端自选）。
    // 启动动画的目标仍是默认 800×600，客户端首帧带真实尺寸后会打断并 retarget，
    // 所以启动中途可能多几次 resize 动画，这是预期行为。
    server.server.notify("window.setBox", wid, { width: 0, height: 0 });
    // 启动中的窗口等启动收尾时再聚焦：创建时客户端还没初始化完，激活会被丢掉
    if (screen && !pending && !inLaunchFlow(wid)) viewData.focusWin(wid);
    if (parent !== undefined) {
        placeChildWindow(wid, true);
        // 客户端提交首帧后尺寸才确定，下一帧再摆一次（用户拖过之后 placeChildWindow 自己会跳过）
        requestAnimationFrame(() => placeChildWindow(wid, true));
    }
});

server.server.on("window.closed", (wid) => {
    console.log(`window ${wid} closed`);
    appliedState.delete(wid);
    // 挂在它上面的桌面内部窗口（文件选择器）一起收掉：否则 internalWindows 留下孤儿，
    // portal 请求也会一直挂着等不到结果
    for (const [child, parent] of [...windowParents]) {
        if (parent !== wid) continue;
        internalWindows.get(child)?.close();
    }
    lastFullscreenBox.delete(wid);
    fullscreenCenteringPaused.delete(wid);
    removeResizeHandles(wid);
    windowCenterManager.removeWindow(wid);
    launchPlacedWindows.delete(wid);
    const frame = clientWindowFrames.get(wid);
    clientWindowFrames.delete(wid);
    overviewWindowBadges.delete(wid);
    if (frame) clientFrameByRenderId.delete(frame.renderId);
    if (frame) closeClientFrameWithFade(wid, frame);
    else viewData.closeWin(wid);
    launchCtl.notifyClosed(wid);
    windowParents.delete(wid);
    modalWindows.delete(wid);
    childWindowPinned.delete(wid);
    // 窗口关闭后它的光标记忆没用了；指针还停在它上面时也立刻回到默认光标，
    // 否则客户端退出流程补发的 hidden 会把光标留成空白
    cursor.forgetWindow(wid);
    if (pointerTarget?.handle === wid) {
        pointerTarget = undefined;
        cursor.setSurfaceFocus(undefined);
    }
    // 按下时归属该窗口的指针序列不再有接收方，后续 move/up 留在桌面
    for (const [key, route] of pointerRoutes) {
        if (route.kind === "client" && route.hit.handle === wid) {
            pointerRoutes.set(key, { kind: "desktop", buttons: new Set() });
        }
    }
    for (const [id, hit] of touchRoutes) {
        if (hit.handle === wid) touchRoutes.delete(id);
    }
    // 窗口消失后指针下换成了别的窗口（或桌面）：下一帧按新布局重判光标
    scheduleCursorSync();
});

server.server.on("window.startMove", (wid) => {
    // 远端显示器上的窗口：拖动由接收方移动镜像，源端本机不能跟着本地鼠标走
    if (clientBackflowBlocked(wid)) return;
    const frame = clientWindowFrames.get(wid);
    if (!frame) return;
    const movingFrame = frame;
    const rect = movingFrame.el.el.getBoundingClientRect();

    windowCenterManager.pauseCentering(wid);
    if (windowParents.has(wid)) childWindowPinned.add(wid);

    const startX = mousePos.x;
    const startY = mousePos.y;

    const parentRect = movingFrame.el.el.parentElement?.getBoundingClientRect() ?? { left: 0, top: 0 };
    const origLeft = rect.left - parentRect.left;
    const origTop = rect.top - parentRect.top;
    let lastLeft = Math.round(origLeft);
    let lastTop = Math.round(origTop);

    function onPointerMove() {
        const area = windowManager.workArea();
        const width = movingFrame.el.el.offsetWidth;
        const height = movingFrame.el.el.offsetHeight;
        const maxX = Math.max(area.left, area.left + area.width - width);
        const maxY = Math.max(area.top, area.top + area.height - height);
        const newLeft = Math.min(Math.max(area.left, Math.round(mousePos.x - startX + origLeft)), maxX);
        const newTop = Math.min(Math.max(area.top, Math.round(mousePos.y - startY + origTop)), maxY);
        if (!windowParents.has(wid)) {
            const screen = viewData.screenOf(wid);
            if (screen) {
                const moves = planDodges(screen, wid, { x: newLeft, y: newTop, w: width, h: height });
                if (!moves) return;
                applyDodges(moves);
            }
        }
        setClientFramePosition(movingFrame, newLeft, newTop);
        moveChildWindows(wid, newLeft - lastLeft, newTop - lastTop);
        lastLeft = newLeft;
        lastTop = newTop;
    }

    function cleanup() {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", onPointerUp);
        window.removeEventListener("pointercancel", onPointerUp);
    }

    function onPointerUp() {
        cleanup();
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, { once: true });
    window.addEventListener("pointercancel", onPointerUp, { once: true });
});

server.server.on("window.changed", (info) => {
    const applied = appliedState.get(info.handle);
    if (!applied) return;
    notifyDesktopViewChanged();
    // 父子关系/模态提示：payload 自包含，靠本地快照差分
    if (applied.parent !== info.parent) {
        applied.parent = info.parent;
        applyWindowParent(info.handle, info.parent ?? undefined);
    }
    if (applied.modal !== info.modal) {
        applied.modal = info.modal;
        applyWindowModal(info.handle, info.modal);
    }
    const frame = clientWindowFrames.get(info.handle);
    // 状态回流归回流守门（clientBackflowBlocked）：只记账与恢复点、同步 mask 标题，
    // 最大化/全屏/装饰/尺寸的源端改动都不驱动本地 frame
    const mask = sourceMasks.get(info.handle);
    if (mask) {
        const title = `${mask.deviceName} · ${info.title || "未命名窗口"}`;
        mask.title.sv(title);
        mask.detail.sv(title);
        overviewWindowBadges.get(info.handle)?.setTitle(title);
        // 远端把窗口切到最大化/全屏时，先按切换前的尺寸记下恢复点，
        // 本地取回时 restoreClientFrame 才能回到原来的大小
        if (
            frame &&
            ((info.states.maximized && !applied.maximized && !applied.fullscreen) ||
                (info.states.fullscreen && !applied.fullscreen && !applied.maximized))
        ) {
            rememberFrameRestoreState(frame, info);
        }
        applied.fullscreen = info.states.fullscreen;
        applied.maximized = info.states.maximized;
        applied.w = info.rect.w;
        applied.h = info.rect.h;
        applied.scale = info.scale;
        return;
    }

    if (frame) {
        updateClientFrameInfo(frame, info);
        syncClientFrameMaximized(frame, info.states.maximized && !info.states.fullscreen);
    }

    // 服务端装饰协商结果变化：标题栏出现/消失会改变 frame 总高，即使内容尺寸没变也要重排
    const decorationChanged = frame !== undefined && frame.semantic.appDecorated !== info.decorated;
    if (frame && decorationChanged) {
        frame.semantic.appDecorated = info.decorated;
        applyClientFrameChrome(frame);
    }

    // 全屏状态变化（由客户端发起）：窗口铺满整块输出，工具栏随之避让
    if (applied.fullscreen !== info.states.fullscreen) {
        applied.fullscreen = info.states.fullscreen;
        if (info.states.fullscreen) {
            // 从普通窗口进全屏才记尺寸和位置；从最大化进入全屏时沿用最大化前记下的值
            if (frame && !applied.maximized) rememberFrameRestoreState(frame, info);
            // 屏幕轴还在移动也要立刻开始隐藏工具栏；先置位，
            // 换屏过程里的 render 会先跑一次 sync，不能让它先播放显示动画
            fullscreenChromeEntering = true;
            fullscreenChromeSawOffset = false;
            // 先暂停居中，再换屏：换屏里的 render 会立刻开始全屏过渡
            pauseCenteringForFullscreen(info.handle);
            // 全屏总是换到新虚拟屏
            viewData.moveWindowToNewScreen(info.handle, true);
            // 最大化与全屏互斥；进入全屏时把本地最大化快照一起收敛，避免走恢复分支
            applied.maximized = info.states.maximized;
            syncFullscreenChrome();
            return;
        }
        // 退出全屏：恢复普通窗口尺寸；若同时切到最大化，下面的最大化分支会再覆盖成铺满
        lastFullscreenBox.delete(info.handle);
        resumeCenteringForFullscreen(info.handle);
        if (!info.states.maximized) {
            const size = frame
                ? restoreClientFrame(frame, info)
                : { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
            server.server.notify("window.unfullscreen", info.handle, size);
        } else {
            const natural = frame
                ? currentFrameLogicalSize(frame, info)
                : { width: Math.max(1, info.rect.w), height: Math.max(1, info.rect.h) };
            const spec = windowLayoutSpec(info, natural, frame);
            if (frame) applyMaximizedFrame(frame, info);
            // 退出全屏恢复到最大化时，模块里的盒子还停在全屏尺寸；这里按可用区重新下发
            server.server.notify("window.unfullscreen", info.handle, windowManager.content("maximized", spec));
        }
        syncFullscreenChrome();
    }

    // 尺寸变化（来自 xdg_surface.set_window_geometry）或输出缩放变化。
    // 全屏窗口的 DOM 尺寸由桌面按输出铺满，不跟随客户端提交的普通几何。
    if (applied.w !== info.rect.w || applied.h !== info.rect.h || applied.scale !== info.scale || decorationChanged) {
        applied.w = info.rect.w;
        applied.h = info.rect.h;
        applied.scale = info.scale;
        // 拖拽缩放期间 DOM 尺寸是桌面自己的预览，等客户端提交或超时后再以客户端几何为准
        const previewingResize = resizingWindowId === info.handle || resizeSettleTimers.has(info.handle);
        if (frame && !previewingResize && !info.states.fullscreen) {
            if (info.states.maximized) {
                applyMaximizedFrame(frame, info);
            } else if (frame.surfaceWidth <= 1 || frame.surfaceHeight <= 1) {
                // 还没拿到内部 surface 尺寸时先用客户端几何占位；之后以实际 DOM 为准
                frame.surfaceWidth = Math.max(1, Math.round(info.rect.w * info.scale));
                frame.surfaceHeight = Math.max(1, Math.round(info.rect.h * info.scale));
                applyFrameSurfaceSize(frame, frame.surfaceWidth, frame.surfaceHeight);
            } else {
                // 几何变化可能只改 set_window_geometry，不触发 buffer 尺寸回调；直接从内部 DOM 再同步一次
                applyFrameSurfaceSize(frame);
            }
        }
        // 子窗口尺寸由客户端决定：几何一变就重新在父窗口正中摆一次（用户拖过则不动）
        if (windowParents.has(info.handle)) placeChildWindow(info.handle);
    }

    // 最大化状态变化（由客户端发起）
    if (applied.maximized !== info.states.maximized) {
        const wasMaximized = applied.maximized;
        applied.maximized = info.states.maximized;
        if (info.states.fullscreen) return;
        if (!frame) return;
        if (info.states.maximized) {
            if (!wasMaximized) rememberFrameRestoreState(frame, info);
            // 最大化按最底层算，被上层盖住才换屏
            viewData.sendWinToBottom(info.handle);
            if (maximizeCoveredByOthers(info.handle)) viewData.moveWindowToNewScreen(info.handle);
            server.server.notify("window.maximize", info.handle, applyMaximizedFrame(frame, info));
        } else {
            // 恢复尺寸是内容逻辑尺寸；DOM 按输出缩放放大
            const size = restoreClientFrame(frame, info);
            server.server.notify("window.unmaximize", info.handle, size);
        }
    }

    // 装饰协商变化时如果窗口正最大化，标题栏占位变了，需要重新给客户端下发可用内容尺寸
    if (decorationChanged && frame && info.states.maximized && !info.states.fullscreen) {
        const previewingResize = resizingWindowId === info.handle || resizeSettleTimers.has(info.handle);
        if (!previewingResize) {
            server.server.notify("window.maximize", info.handle, applyMaximizedFrame(frame, info));
        }
    }

    // 客户端可能在 commit 里用 set_window_geometry 把元素尺寸写回旧值（例如全屏前的最大化尺寸）；
    // 全屏窗口每次变化后都重新铺满输出，避免被工具栏占位部分裁掉
    if (info.states.fullscreen) syncFullscreenWindowBoxes();
});

// 断开时 server 统一补发该客户端全部窗口的 window.closed，上面的 closeWin 已经覆盖

// 桌面根节点固定铺满视口并裁剪溢出：整个桌面不能被滚轮/内容撑出滚动
const mainEl = view()
    .style({
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        fontFamily: "sans-serif",
        // 默认文本不可选择；需要复制的内容单独写 userSelect: "text"
        userSelect: "none",
    })
    .addInto();

const defaultWallpaperSrc = fs.readFileAsDataURLSync("/assets/wallpaper/1.svg");
const wallpaper = createWallpaperStore({
    defaultSrc: defaultWallpaperSrc,
    getStoredPath: (slot) => setting.get(slot === "desktop" ? "wallpaper.desktop" : "wallpaper.lock") || undefined,
    setStoredPath: (slot, path) => setting.set(slot === "desktop" ? "wallpaper.desktop" : "wallpaper.lock", path),
    readImage: (path) => MSysApi.nativefs.readImage(path),
});
const bg = wallpaper.bind("desktop", image(defaultWallpaperSrc, "wallpaper")).style({
    width: "100%",
    height: "100%",
    objectFit: "cover",
    objectPosition: "center",
});

/** 顶部/底部/左右工具栏占用的空间；只用于“可用区”计算，不限制 windowElWarp 的 DOM 尺寸 */
const wino = { t: 0, l: 0, r: 0, b: 0 };
/** 工具栏容器；界面缩放变化后按视觉尺寸重新计算 wino */
const chromePlants: { el: ElType<HTMLElement>; posi: Plant["posi"] }[] = [];
/** 底部的 dock 栏；设置里可以整条隐藏 */
let dockPlantEl: ElType<HTMLElement> | undefined;
/** 启动台内容的外层；用视觉 px 避让工具栏，内部内容再按 zoom 缩放 */
let launchpadContentEl: ElType<HTMLElement> | undefined;

/**
 * 虚拟桌面包装始终铺满视口；工具栏避让只体现为窗口的可用区内缩（最大化、居中、surfaceBounds）。
 * 这样全屏渲染不需要改外部 DOM 尺寸，窗口/舞台天然是整块输出。
 */
const windowElWarp = view().style({
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    zIndex: "0",
});

const toolsEl = view()
    .data({ "desktop-ui": "tools" })
    .style({
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        zIndex: "10",
        zoom: "var(--desktop-ui-scale, 1)",
    })
    .class(
        addClass(
            { pointerEvents: "none" },
            {
                "&>*": {
                    pointerEvents: "auto",
                },
            },
        ),
    );
tools.setTipEl(toolsEl.el);

/** OSD 层：独立于工具栏，全屏隐藏工具栏时提示仍然显示 */
const toastEl = view()
    .data({ "desktop-ui": "toast" })
    .style({
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        zIndex: "11",
        zoom: "var(--desktop-ui-scale, 1)",
        pointerEvents: "none",
    });
tools.setToastRoot(toastEl.el);

const lockScreen = view()
    .class(
        addClass(
            {
                background: "white",
                width: "100vw",
                height: "100vh",
                position: "fixed",
                top: "0",
                left: "0",
                zIndex: "30",
            },
            {
                "&>*": {
                    position: "absolute",
                    top: 0,
                },
            },
        ),
    )
    .data({ "lock-screen": "1" });

const lockScreenView = view()
    .style({
        width: "100%",
        height: "100%",
        zoom: "var(--desktop-ui-scale, 1)",
    })
    .addInto(lockScreen); // 图片 信息等
const lockScreenPassword = view()
    .style({
        width: "100%",
        height: "100%",
        zoom: "var(--desktop-ui-scale, 1)",
    })
    .addInto(lockScreen);

function xPosition(x: number, y: number) {
    return {
        left: `${x * 100}%`,
        top: `${y * 100}%`,
        transform: `translate(-${x * 100}%, -${y * 100}%)`,
    };
}

const lockScreenAnimate = createAnimationGear({
    viewShow: 0,
    passwordShow: 0,
});

/**
 * 从息屏唤醒时，DPMS ON 返回后面板真正出图还会晚一段时间。
 * 默认 300ms 动画会在面板亮起前结束，看起来像没有动画。
 */
const WAKE_ANIMATION_DURATION = 1600;

lockScreenAnimate.addState(
    "normal(out)",
    {
        viewShow: 0,
        passwordShow: 0,
    },
    [],
);

lockScreenAnimate.addState(
    "lockview",
    {
        viewShow: 1,
        passwordShow: 0,
    },
    [],
);
lockScreenAnimate.addState(
    "password",
    {
        viewShow: 1,
        passwordShow: 1,
    },
    [],
);
lockScreenAnimate.addState(
    "xipin",
    {
        viewShow: 2,
        passwordShow: 0,
    },
    [],
);
lockScreenAnimate.setUpdateCallback((v) => {
    lockScreen.style({ transform: `translateY(${(1 - Math.min(1, v.viewShow)) * -100}%)` });
    lockScreenPassword.style({
        opacity: v.passwordShow,
        pointerEvents: v.passwordShow === 1 ? "auto" : "none",
    });

    if (v.viewShow > 1) {
        lockScreen.style({
            background: "rgb(0,0,0)",
        });
        lockScreenView.style({ opacity: 1 - (v.viewShow - 1) });
    } else {
        lockScreen.style({
            background: "white",
        });
        lockScreenView.style({ opacity: 1 });
    }
});

state.on("normal", () => {
    notifyDesktopViewChanged();
    // 锁屏滑走后指针下的归属要重判（滑出中还盖着指针，落定才算数）
    lockScreenAnimate.moveTo("normal(out)", undefined, () => scheduleCursorSync());
    vkb?.setSuspended(false);
    // 解锁后把键盘焦点还给当前屏；仍在总览/搜索里时不抢
    viewData?.restoreWaylandFocus();
    // 输入法上下文跟键盘焦点走，放在还焦点之后（resume 依赖焦点目标）
    void ime?.resume();
    scheduleCursorSync();
});
state.on("lock", () => {
    notifyDesktopViewChanged();
    stateLock.setState("lock");
    void ime?.blur();
    vkb?.setSuspended(true);
    // 锁屏接管键盘：客户端全部失焦，core 在 leave 前补 release
    viewData?.beginOverlayKeyboard();
    scheduleCursorSync();
});
state.setState("normal");

/** 锁屏密码输入框在下方创建；切换时钟/密码界面时由这里同步焦点和内容 */
let focusLockPassword: (() => void) | undefined;
let clearLockPassword: (() => void) | undefined;
/** 测试读取密码输入；正常桌面不暴露 */
let lockPasswordValue: (() => string) | undefined;

/** 锁屏在 registry 里的命名空间；指纹会话由 request/stop 驱动 */
const LOCK_FINGERPRINT_NAMESPACE = "lock";
/** registry 还没创建时 stateLock 初始化会触发 out，先忽略 */
let fingerprintRegistryReady = false;
function requestLockFingerprint() {
    if (!fingerprintRegistryReady) return;
    void userRegistry
        .get(userRegistry.buildVarId("fingerprint[].verify.request", [localDeviceId]))
        .set?.(LOCK_FINGERPRINT_NAMESPACE);
}
function stopLockFingerprint() {
    if (!fingerprintRegistryReady) return;
    void userRegistry
        .get(userRegistry.buildVarId("fingerprint[].verify.stop", [localDeviceId]))
        .set?.(LOCK_FINGERPRINT_NAMESPACE);
}

/** 桌面其它区域的焦点（搜索框、内部窗口）不能留在锁屏下面 */
function blurDesktopDomFocus() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

stateLock.on("xipin", ({ nextTrigger, leave }) => {
    stopLockFingerprint();
    // 息屏动画结束后再关 DPMS；动画被输入打断时不会执行
    lockScreenAnimate.moveTo("xipin", undefined, () => {
        void setScreenOff(true);
    });
    const onClick = () => nextTrigger("lock");
    lockScreen.el.addEventListener("click", onClick, { once: true });
    leave(() => {
        lockScreen.el.removeEventListener("click", onClick);
    });
});

const lock2xipinTimer = new Timer(30000);
lock2xipinTimer.on(() => {
    if (autoLockEnabled) stateLock.setState("xipin");
});
stateLock.on("lock", ({ nextTrigger, leave }) => {
    requestLockFingerprint();
    const wakingFromXipin = lockScreenAnimate.currentStateName === "xipin";
    // 盖住后补一次光标重判：滑入过程中指针下可能还是客户端窗口
    lockScreenAnimate.moveTo("lockview", wakingFromXipin ? WAKE_ANIMATION_DURATION : undefined, () =>
        scheduleCursorSync(),
    );
    void setScreenOff(false);
    blurDesktopDomFocus();
    clearLockPassword?.();
    lockScreen.on("click", () => nextTrigger("passwd"), { once: true });
    lock2xipinTimer.start();
    leave(() => {
        lock2xipinTimer.reset();
    });
});
const passwd2lock = new Timer(3000);
passwd2lock.on(() => {
    stateLock.setState("lock");
});
stateLock.on("passwd", ({ leave }) => {
    requestLockFingerprint();
    lockScreenAnimate.moveTo("password");
    focusLockPassword?.();
    passwd2lock.start();
    leave(() => {
        passwd2lock.reset();
    });
});
stateLock.on("out", () => {
    stopLockFingerprint();
    blurDesktopDomFocus();
    clearLockPassword?.();
    state.setState("normal");
});

stateLock.setState("out");

/** 合盖：未锁屏先锁屏，锁屏界面已显示时直接息屏（与电源键的两段操作一致） */
function handleLidClosed() {
    if (autoLockEnabled && state.getState() === "normal") state.setState("lock");
    if (stateLock.getState() === "passwd") stateLock.setState("lock");
    if (stateLock.getState() === "lock") stateLock.setState("xipin");
}

/** 开盖：合盖息屏后回到锁屏界面，不直接返回桌面 */
function handleLidOpened() {
    if (stateLock.getState() === "xipin") stateLock.setState("lock");
}

// 关屏：先铺一层黑色并等它真正上屏，再让 wrap 关 DPMS；
// 任意输入到来时先开屏并吞掉这次输入。
const screenOffLayer = view().style({
    position: "fixed",
    top: 0,
    left: 0,
    width: "100vw",
    height: "100vh",
    background: "#000",
    display: "none",
    pointerEvents: "none",
    zIndex: 9999,
});

type ScreenOffState = "on" | "requested" | "off";
let screenOffState: ScreenOffState = "on";
let screenOffSeq = 0;
let screenOffQueue: Promise<void> = Promise.resolve();

function nextPaint(): Promise<void> {
    return new Promise((resolve) => {
        nextFrame(() => nextFrame(() => resolve()));
    });
}

/** 关屏/开屏：请求串行发送，避免同一个 ScreenPower 响应互相覆盖 */
function setScreenOff(off: boolean): Promise<void> {
    if (off) {
        if (screenOffState !== "on") return screenOffQueue;
        if (!MSysApi.display.supports("screen-power")) return screenOffQueue;
        screenOffState = "requested";
    } else {
        if (screenOffState === "on") return screenOffQueue;
        // 立即取消黑层，输入不需要等 socket 往返
        screenOffState = "on";
        screenOffLayer.style({ display: "none" });
        perfLog?.refreshScreen();
    }

    const seq = ++screenOffSeq;
    const apply = async () => {
        if (off) {
            if (seq !== screenOffSeq) return; // 排队期间已被输入唤醒
            screenOffLayer.style({ display: "block" });
            await nextPaint();
            // 给 Chromium 一点时间把黑色提交给 wrap
            await new Promise((resolve) => setTimeout(resolve, 50));
            if (seq !== screenOffSeq) return; // 等待期间已被输入唤醒
            try {
                const result = await MSysApi.display.setScreenPower(false);
                if (seq !== screenOffSeq) return; // 关屏请求在途时被唤醒，后面排队的开屏会处理
                if (result.screens.length === 0) throw new Error("wrap 未接受关屏");
                screenOffState = "off";
                perfLog?.refreshScreen();
            } catch (e) {
                console.warn("[screen] 关屏失败:", e);
                screenOffState = "on";
                screenOffLayer.style({ display: "none" });
                perfLog?.refreshScreen();
            }
        } else {
            try {
                await MSysApi.display.setScreenPower(true);
            } catch (e) {
                console.warn("[screen] 开屏失败:", e);
            }
        }
    };
    screenOffQueue = screenOffQueue.then(apply, apply);
    return screenOffQueue;
}

/** 挂起前先锁屏并熄屏：等黑层上屏、DPMS 关闭后再交给 systemd */
async function suspendDesktop() {
    if (autoLockEnabled && state.getState() === "normal") state.setState("lock");
    if (stateLock.getState() === "passwd") stateLock.setState("lock");
    await setScreenOff(true);
    MSysApi.login("suspend");
}

const cursorEl = view();
// 候选窗覆盖层：在窗口/工具栏之上、锁屏和光标之下
const imeOverlay = view().style({
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    zIndex: "20",
});

/** 桌面内虚拟键盘层：在窗口和工具栏之上、候选窗/锁屏之下 */
const vkbLayer = view().style({
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    pointerEvents: "none",
    zIndex: "15",
});

/** polkit 认证对话框；装好监听后才会通知 session helper 注册 agent */
const polkitDialog = MSysApi.polkit ? createPolkitDialog(MSysApi.polkit) : undefined;

mainEl.add([
    bg,
    windowElWarp,
    toolsEl,
    toastEl,
    vkbLayer,
    imeOverlay,
    ...(polkitDialog ? [polkitDialog.el] : []),
    lockScreen,
    cursorEl,
    screenOffLayer,
]);

const windowEl = view()
    .style({
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        overflow: "hidden",
        // 让窗口层成为独立层叠上下文，聚焦面板的负 z-index 只落到卡片下面
        isolation: "isolate",
    })
    .addInto(windowElWarp);

/** 启动状态机的桌面副作用面：frame 盒、舞台槽、进程、面板、落点缺省 */
function createLaunchHost(): LaunchHost {
    return {
        writeFrameBox: (frame, left, top, width, height, phase) =>
            writeFrameBox(frame, left, top, width, height, phase),
        currentFrameBox,
        animateFrameBox: (frame, target, opts) => {
            const { rebase, ...boxOpts } = opts ?? {};
            // 接管跟屏换了坐标系：丢弃旧动画，从当前 DOM 盒重新起一段（视觉不跳）
            if (rebase) cancelWindowBoxTransition(frame.box);
            return startWindowBoxTransition(frameBoxHost(frame), frame.box, target, boxOpts);
        },
        releaseFrameBox,
        cancelFrameLayoutTransition,
        windowSlot: (el) => ensureWindowSlot(el),
        removeWindowSlot: (el) => removeWindowSlot(el),
        launchLayer: () => ensureLaunchLayer(),
        applySlotTransform: (slot, transform) => applyScreenTransform(slot, transform),
        renderWindowSlots: () => viewData.renderWindowSlots(),
        pinnedWindowRects: () => {
            const rects: Array<{ left: number; right: number; top: number; bottom: number }> = [];
            for (const winid of viewData.pinnedScreen?.winIds ?? []) {
                const rect = windowElement(winid)?.getBoundingClientRect();
                if (rect) rects.push(rect);
            }
            return rects;
        },
        focusWindow: (winid) => viewData.focusWin(winid),
        createLaunchPanel,
        startProcess: async (exec, args, env) => {
            await server.startXwayland();
            return server.runAppArgs(exec, args, { env });
        },
        killProcessTree,
        closeWindow: (winid) => server.server.notify("window.close", winid),
        centeredPosition: (width, height) => windowCenterManager.centeredPosition(width, height),
        screenTransitionMs: SCREEN_TRANSITION.duration,
    };
}

viewData = new ViewData();
screenPort = new ViewDataScreenPort(viewData);
launchCtl = new LaunchController(screenPort, createLaunchHost());
viewData.setLaunchProjection(
    () => launchCtl.slotViews(),
    (winid) => launchCtl.isLayerHeld(winid),
);
initFrame({
    isBackflowBlocked: (handle) => clientBackflowBlocked(handle),
    isResizing: (handle) => resizingWindowId === handle || resizeSettleTimers.has(handle),
    windowRadius: () => windowRadius,
});

/** 切屏用的滚轮信息；统一输入事件（evdev）和带语义的 DOM WheelEvent 都能直接传入 */
type ScreenWheelEvent = WheelEventSemantics & {
    deltaX?: number;
    deltaY?: number;
};
/** 离散步进换算：桌面约定滚轮一格 100px；高精度滚轮的 1/120 刻度在 evdev 层已折算成像素 */
const SCREEN_WHEEL_STEP = WHEEL_STEP;
/** 没有 wheelStart/wheelEnd 的来源（窗口模式），间隔这么久视为新序列 */
const SCREEN_WHEEL_GAP = 200;
let screenWheelAccum = 0;
let screenWheelAxis: "x" | "y" | undefined;
let screenWheelAt = 0;
/** 触摸板滚轮正在连续驱动屏间滑动；序列内移出按钮、松开 Super 也不放手 */
let screenWheelDriving = false;

function resetScreenWheel() {
    screenWheelAccum = 0;
    screenWheelAxis = undefined;
}

function isTouchpadWheel(e: ScreenWheelEvent) {
    return e.wheelDevice === "touchpad" || (e.wheelSource !== undefined && e.wheelSource !== "wheel");
}

/** 连续驱动中的滚屏序列是否归切屏管；命中判定跟着它走，序列中途不放手 */
function screenWheelSequence() {
    return screenWheelDriving;
}

function endScreenWheel() {
    if (!screenWheelDriving) return;
    screenWheelDriving = false;
    viewData.endGesture();
}

/**
 * 滚轮切屏/移动预览焦点，等同 Super+←/→。
 * 触摸板按位移直接驱动屏间滑动（与三指手势同一横轴口径）：滚动多少滑多少，可以停在
 * 两屏之间，抬手才吸附最近屏；鼠标一格切一屏，窗口模式没有设备信息、按 100px 一屏
 * 累计跳屏。
 */
function handleScreenWheel(e: ScreenWheelEvent) {
    if (state.getState() !== "normal") {
        endScreenWheel();
        return false;
    }
    if (e.wheelEnd) {
        endScreenWheel();
        resetScreenWheel();
        return false;
    }
    const touchpad = isTouchpadWheel(e);
    const now = performance.now();
    // 触摸板序列由 wheelStart/wheelEnd 界定：中途停顿只是停在中间值，不能当新序列拆开
    const newSequence =
        e.wheelStart === true || ((!touchpad || !screenWheelDriving) && now - screenWheelAt > SCREEN_WHEEL_GAP);
    if (newSequence) {
        endScreenWheel();
        resetScreenWheel();
    }
    screenWheelAt = now;

    const dx = e.deltaX ?? 0;
    const dy = e.deltaY ?? 0;
    if (dx === 0 && dy === 0) return false;
    screenWheelAxis ??= Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
    const delta = screenWheelAxis === "x" ? dx : dy;
    if (delta === 0) return false;

    if (touchpad) {
        // 连续驱动：位移直接映射成屏间滑动，不再按整屏跳
        if (!screenWheelDriving) {
            if (!viewData.startGesture("wheel")) return false;
            screenWheelDriving = true;
        }
        viewData.moveWheelGesture(delta);
        return true;
    }

    // 离散步进：100px 一屏累计，攒满一格跳一屏；高精度滚轮的小步进自然凑整
    endScreenWheel();
    const amount = delta / SCREEN_WHEEL_STEP;
    if (amount === 0) return false;
    // 反向滚动立即换向，不把上一方向没走完的零头算进来
    if (screenWheelAccum !== 0 && Math.sign(amount) !== Math.sign(screenWheelAccum)) screenWheelAccum = 0;
    screenWheelAccum += amount;
    // 高精度滚轮是 1/120 累加，浮点误差会让刚好一格差一点点
    const steps = Math.trunc(screenWheelAccum + (screenWheelAccum >= 0 ? 1e-6 : -1e-6));
    if (steps === 0) return false;
    screenWheelAccum -= steps;
    if (Math.abs(screenWheelAccum) < 1e-6) screenWheelAccum = 0;
    viewData.moveOverviewFocus(steps);
    return true;
}

// 一屏多窗口时不再自动居中，否则尺寸变化会把它们叠到一起
windowCenterManager.setShouldCenter((id) => {
    // launchApp 指定落点的窗口：落点就是它的位置
    if (launchPlacedWindows.has(id)) return false;
    // 最大化/全屏的位置由布局明确给出，不能按可用区居中（否则退出全屏时旧尺寸会被顶到负坐标）
    const frame = clientWindowFrames.get(id);
    if (frame?.semantic.maximized || frame?.semantic.fullscreen) return false;
    const info = server.server.windows.get(id);
    if (info?.states.maximized || info?.states.fullscreen) return false;
    return (viewData.screenOf(id)?.winIds.length ?? 0) <= 1;
});
const launcher = createLauncher();
viewData.setLauncher(launcher);
launcher.setUiScale(uiScale);
// AI 面板接入点：launcher.setAiHandler(({ text }) => ...)；未注册时 Copilot 显示「AI 未接入」
// 额外搜索处理器：launcher.search.register(provider)
// AI 面板接入点：launcher.setAiHandler(({ text }) => { ... })；
// 处理器也通过 launcher.search.register(provider) 增加，未注册 AI 时 Copilot 只提示“AI 未接入”。
const launchpadScreen = viewData.launchpadScreen;
if (launchpadScreen) {
    launchpadContentEl = createLaunchpadContent();
    launchpadScreen.el.add(launchpadContentEl);
}

// 总览里点到卡片以外的空白处退出预览
windowEl.on("click", (e) => {
    if (viewData.overview && e.target === windowEl.el) viewData.setOverview(false);
});

/** 视口尺寸变化：windowEl 铺满视口，按窗口 resize 重设舞台和窗口可用区 */
function syncViewportSize() {
    const rect = windowEl.el.getBoundingClientRect();
    // stage 始终是整块视口；窗口可用区再按工具栏 inset 内缩
    windowCenterManager.setViewport(
        wino.l,
        wino.t,
        Math.max(1, rect.width - wino.l - wino.r),
        Math.max(1, rect.height - wino.t - wino.b),
    );
    viewData.setStageSize(rect.width, rect.height);
    syncWindowManagerMetrics();
    // 最大化/全屏的窗口跟随新的可用区
    for (const adapter of windowStateAdapters.values()) adapter.relayout?.();
    vkb?.relayout();
}

window.addEventListener("resize", syncViewportSize);

// ── 输入法 ──────────────────────────────────────────────────────────────────────────────────────
// 桌面作为 fcitx5 的输入上下文：按键先经过这里，再决定交给输入法还是转发给聚焦窗口。
// 客户端没有 text-input 时不拦截（按键仍走原路径）。
const imeSetting = MSetting.init({
    version: "0.0.1",
    nameSpace: "ime",
    defaultNsSetting: {
        toggle: DEFAULT_IME_BINDINGS.toggle,
        nextIM: DEFAULT_IME_BINDINGS.nextIM,
        prevIM: DEFAULT_IME_BINDINGS.prevIM,
        panelPreedit: "auto",
    },
});

/** 按键送到目标窗口：Wayland 窗口直接下发，远端镜像窗口走窗口共享 */
function sendKeyToHandle(handle: WinHandle, code: number, type: "pressed" | "released") {
    const remote = remoteImeTargetOf(handle);
    if (remote) {
        windowShare.input(remote.key, { type: "key", code, state: type });
        return;
    }
    server.server.notify("input.key", handle, code, type);
}

/** 输入法上屏/预编辑送到目标窗口；远端窗口由源端接收 input.text */
function sendTextToHandle(handle: WinHandle, text: string, preedit: boolean) {
    const remote = remoteImeTargetOf(handle);
    if (remote) {
        windowShare.input(remote.key, { type: "text", text, preedit });
        return;
    }
    server.server.notify("input.text", handle, text, preedit);
}

function queryTextInputOf(handle: WinHandle): Promise<TextInputState> {
    const remote = remoteImeTargetOf(handle);
    if (remote) return windowShare.textInput(remote.key);
    return server.server.request("textInput.get", handle);
}

ime = new ImeController({
    im: MSysApi.inputMethod,
    overlay: imeOverlay.el,
    isNormal: () => state.getState() === "normal",
    getFocus: () => viewData.getImeFocus(),
    sendKey: (handle, code, type) => sendKeyToHandle(handle, code, type),
    sendText: (handle, text, preedit) => sendTextToHandle(handle, text, preedit),
    queryTextInput: (handle) => queryTextInputOf(handle),
    windowFrame: (handle) => {
        const remote = remoteImeTargetOf(handle);
        if (remote) return remote.frame();
        const info = server.server.windows.get(handle);
        if (!info) return undefined;
        const el = render.getXdgSurfaceEle(info.renderId);
        if (!el) return undefined;
        const rect = el.getBoundingClientRect();
        return {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            scale: info.rect.w > 0 ? rect.width / info.rect.w : 1,
            offsetX: info.rect.x,
            offsetY: info.rect.y,
        };
    },
    getPointer: () => mousePos,
    getPanelPreedit: () => {
        const mode = imeSetting.nget("panelPreedit");
        return mode === "always" || mode === "never" ? mode : "auto";
    },
    getBindings: () => ({
        toggle: imeSetting.nget("toggle"),
        nextIM: imeSetting.nget("nextIM"),
        prevIM: imeSetting.nget("prevIM"),
    }),
});
ime.setUiScale(uiScale);
// 桌面输入框组件（搜索栏、设置、文件选择器）也接同一个 fcitx 上下文；
// 组件自己画光标/选区，按键交给输入法决定合成还是退回编辑
setInputImeBridge({
    focus: (target) => {
        void ime?.focusDom(target);
    },
    blur: (target) => {
        void ime?.blurDom(target);
    },
    keyDown: (e, target) => ime?.handleDomKeyDown(e, target) ?? { handled: false, composing: false },
    keyUp: (e, target) => ime?.handleDomKeyUp(e, target) ?? false,
    pointerDown: (target) => ime?.pointerDownDom(target),
    isComposing: (target) => ime?.isComposingDom(target) ?? false,
});
/** 虚拟键盘输出：DOM 输入框走 inputSim，Wayland 客户端走输入法/文本通道 */
function vkbDomEditable(): HTMLElement | undefined {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return undefined;
    if (active.closest("[data-virtual-keyboard]")) return undefined;
    // 焦点在远端镜像窗口时，文本输入归源客户端，不能写进残留焦点的内部页面输入框
    if (viewData.focusHandle !== undefined && remoteImeTargetOf(viewData.focusHandle)) return undefined;
    const editable =
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.isContentEditable;
    if (!editable) return undefined;
    if (active instanceof HTMLInputElement) {
        const type = active.type;
        if (type === "checkbox" || type === "radio" || type === "button" || type === "submit") return undefined;
        if (type === "range" || type === "color" || type === "file") return undefined;
    }
    // 焦点在 Wayland 窗口时，不要把按键送进残留焦点的内部页面输入框
    if (viewData.getWaylandFocus() !== undefined && !isLauncherInputFocused()) {
        const internal = viewData.focusHandle !== undefined && isInternalWindow(viewData.focusHandle);
        if (!internal) return undefined;
    }
    return active;
}

function vkbInsertDomText(target: HTMLElement, text: string) {
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
        try {
            const start = target.selectionStart ?? target.value.length;
            const end = target.selectionEnd ?? target.value.length;
            target.setRangeText(text, start, end, "end");
            target.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        } catch {
            // 部分 input 类型（number 等）不支持光标操作
        }
        return;
    }
    if (target.isContentEditable) {
        target.focus();
        document.execCommand("insertText", false, text);
    }
}

function vkbSendDomKey(target: HTMLElement, press: VkbKeyPress) {
    const modifiers: [string, string][] = [];
    if (press.ctrl) modifiers.push(["ControlLeft", "Control"]);
    if (press.alt) modifiers.push(["AltLeft", "Alt"]);
    if (press.meta) modifiers.push(["MetaLeft", "Meta"]);
    if (press.shift) modifiers.push(["ShiftLeft", "Shift"]);
    const emit = (type: "down" | "up", code: string, key: string) => {
        inputSim.emit({
            kind: "key",
            type,
            code: MInputMap.mapKeyCode(code),
            webCode: code,
            key,
            source: "evdev",
            target,
        });
    };
    for (const [code, key] of modifiers) emit("down", code, key);
    emit("down", press.code, press.key);
    emit("up", press.code, press.key);
    for (const [code, key] of [...modifiers].reverse()) emit("up", code, key);
    // 单行 input 的 Enter 交给页面自己处理；textarea 需要补换行
    // 桌面输入框组件的 Enter 已经由组件 keydown 处理，不能重复插入
    if (press.code === "Enter" && target instanceof HTMLTextAreaElement && !target.closest("[data-desktop-input]")) {
        vkbInsertDomText(target, "\n");
    }
}

/** 把按键送给聚焦的 Wayland 客户端；输入法可用时先经过输入法 */
function vkbSendImeKey(press: VkbKeyPress) {
    // 虚拟键盘不经过 DOM 派发，锁定键状态要在这里手动更新（客户端是否收到不影响整机锁定）
    inputSim.handleLockKey(press.code);
    const handle = viewData.getImeFocus();
    if (handle === undefined) return;
    const mods = {
        shiftKey: press.shift,
        ctrlKey: press.ctrl,
        altKey: press.alt,
        metaKey: press.meta,
    };
    const send = (type: "down" | "up", code: string, key: string, extra?: KeyboardEventInit) => {
        const event = new KeyboardEvent(type === "down" ? "keydown" : "keyup", {
            code,
            key,
            bubbles: true,
            cancelable: true,
            ...mods,
            ...extra,
        });
        const handled = type === "down" ? ime?.handleKeyDown(event) : ime?.handleKeyUp(event);
        if (!handled) sendKeyToHandle(handle, MInputMap.mapKeyCode(code), type === "down" ? "pressed" : "released");
    };
    const modifiers: [string, string, KeyboardEventInit][] = [];
    if (press.ctrl) modifiers.push(["ControlLeft", "Control", { ctrlKey: true }]);
    if (press.alt) modifiers.push(["AltLeft", "Alt", { altKey: true }]);
    if (press.meta) modifiers.push(["MetaLeft", "Meta", { metaKey: true }]);
    if (press.shift) modifiers.push(["ShiftLeft", "Shift", { shiftKey: true }]);
    for (const [code, key, extra] of modifiers) send("down", code, key, extra);
    send("down", press.code, press.key);
    send("up", press.code, press.key);
    for (const [code, key, extra] of [...modifiers].reverse()) send("up", code, key, extra);
}

/**
 * 直接插入文字（emoji / unicode）。
 * 客户端支持 text-input 时走 `input.text`；否则只有 ASCII 能退回按键。
 */
function vkbInsertText(text: string) {
    const dom = vkbDomEditable();
    if (dom) {
        vkbInsertDomText(dom, text);
        return;
    }
    const handle = viewData.getImeFocus();
    if (handle === undefined) return;
    void (async () => {
        try {
            await ime?.commitComposition();
        } catch {
            // 提交失败不影响后面的插入
        }
        let textInputEnabled = false;
        try {
            const state = await queryTextInputOf(handle);
            textInputEnabled = state.enabled;
        } catch {
            textInputEnabled = false;
        }
        if (viewData.getImeFocus() !== handle) return;
        if (textInputEnabled) {
            sendTextToHandle(handle, text, false);
            return;
        }
        for (const press of asciiPresses(text)) vkbSendImeKey(press);
    })();
}

/** 可打印 ASCII 的按键序列；无法映射的字符跳过 */
function asciiPresses(text: string): VkbKeyPress[] {
    const out: VkbKeyPress[] = [];
    const push = (code: string, key: string, shift: boolean) =>
        out.push({ code, key, shift, ctrl: false, alt: false, meta: false });
    for (const ch of text) {
        if (ch === "\n") {
            push("Enter", "Enter", false);
            continue;
        }
        if (ch === " ") {
            push("Space", " ", false);
            continue;
        }
        if (/^[a-z]$/.test(ch)) {
            push(`Key${ch.toUpperCase()}`, ch, false);
        } else if (/^[A-Z]$/.test(ch)) {
            push(`Key${ch}`, ch, true);
        } else if (/^[0-9]$/.test(ch)) {
            push(`Digit${ch}`, ch, false);
        } else {
            const symbolMap: Record<string, [string, string, boolean]> = {
                ")": ["Digit0", ")", true],
                "!": ["Digit1", "!", true],
                "@": ["Digit2", "@", true],
                "#": ["Digit3", "#", true],
                $: ["Digit4", "$", true],
                "%": ["Digit5", "%", true],
                "^": ["Digit6", "^", true],
                "&": ["Digit7", "&", true],
                "*": ["Digit8", "*", true],
                "(": ["Digit9", "(", true],
                "-": ["Minus", "-", false],
                _: ["Minus", "_", true],
                "=": ["Equal", "=", false],
                "+": ["Equal", "+", true],
                "[": ["BracketLeft", "[", false],
                "{": ["BracketLeft", "{", true],
                "]": ["BracketRight", "]", false],
                "}": ["BracketRight", "}", true],
                "\\": ["Backslash", "\\", false],
                "|": ["Backslash", "|", true],
                ";": ["Semicolon", ";", false],
                ":": ["Semicolon", ":", true],
                "'": ["Quote", "'", false],
                '"': ["Quote", '"', true],
                ",": ["Comma", ",", false],
                "<": ["Comma", "<", true],
                ".": ["Period", ".", false],
                ">": ["Period", ">", true],
                "/": ["Slash", "/", false],
                "?": ["Slash", "?", true],
                "`": ["Backquote", "`", false],
                "~": ["Backquote", "~", true],
            };
            if (symbolMap[ch]) push(...symbolMap[ch]);
        }
    }
    return out;
}

const vkbDispatcher: VkbDispatcher = {
    key: (press) => {
        idleTracker?.activity();
        const dom = vkbDomEditable();
        if (dom) vkbSendDomKey(dom, press);
        else vkbSendImeKey(press);
    },
    text: (text) => {
        idleTracker?.activity();
        vkbInsertText(text);
    },
};

const vkbIme: VkbImeAccess = {
    onStatus(cb) {
        if (!ime) {
            cb({ available: false, label: "—", currentUniqueName: "", entries: [] });
            return () => {};
        }
        return ime.onStatus((status) => {
            const entries = (status.group?.inputMethods ?? [])
                .map((entry) => ({
                    uniqueName: entry.uniqueName,
                    name: entry.name,
                    label: entry.label ?? "",
                    off: entry.uniqueName === "keyboard-us",
                }))
                .sort((a, b) => Number(!!b.off) - Number(!!a.off));
            cb({
                available: status.available,
                label: status.label,
                currentUniqueName: status.current?.uniqueName ?? "",
                entries,
                error: status.error,
            });
        });
    },
    select: (uniqueName) => {
        void ime?.setCurrentIM(uniqueName);
    },
    sync: () => {
        void ime?.sync();
    },
    onCompose: (cb) => ime?.onCompose(cb) ?? (() => {}),
    selectCandidate: (index) => {
        void ime?.selectCandidate(index);
    },
    pageCandidates: (next) => {
        void ime?.pageCandidates(next);
    },
    setCandidatesInKeyboard: (on) => ime?.setCandidatesInKeyboard(on),
};

function createVirtualKeyboard() {
    keyboardTouchpad = new TouchpadMode({
        dispatch: (event) => dispatchInput(event),
        isKeyboardUiAt: (x, y) => vkb?.isKeyboardUiAt(x, y) ?? false,
        getPointer: () => mousePos,
        getScrollConfig: () => ({ naturalScroll, scrollGain: touchpadScrollGain }),
        startDesktopGesture: () => viewData.startGesture(),
        moveDesktopGesture: (dx, dy) => viewData.moveGesture(dx, dy),
        endDesktopGesture: () => viewData.endGesture(),
        gesture: (event, x, y) => sendGestureEvent(event, x, y),
        notifyGesture: (handle, event) => notifyGesture(handle, event),
    });

    vkb = createFullKeyboard({
        layer: vkbLayer.el,
        dispatcher: vkbDispatcher,
        settings: keyboardSettings,
        uiScale,
        ime: vkbIme,
        onOpenChange: (open) => {
            if (!open) keyboardTouchpad?.setActive(false);
            updateVirtualKeyboardTool();
        },
        onTouchpadActiveChange: (active) => keyboardTouchpad?.setActive(active),
        onTouchpadClick: (button) => keyboardTouchpad?.clickButton(button),
        onTouchpadScroll: (deltaY) => keyboardTouchpad?.scrollBy(deltaY),
    });
}

/** 第一次点工具栏按钮时再创建键盘 DOM，避免未使用键盘的桌面承担表情网格等开销 */
function ensureVirtualKeyboard(): FullKeyboardHandle {
    if (!vkb) createVirtualKeyboard();
    // createVirtualKeyboard 会同步赋值 vkb
    return vkb as FullKeyboardHandle;
}

void ime.init();

const initRect = windowEl.el.getBoundingClientRect();
windowCenterManager.setViewport(0, 0, initRect.width, initRect.height);
viewData.setStageSize(initRect.width, initRect.height);

async function confirm(text: string) {
    const p = Promise.withResolvers<boolean>();
    const el = view().style({
        ...gGlassStyle.bg,
        borderRadius: px(gRadius.container),
        padding: px(sSize2.padding + 6),
        position: "absolute",
        left: "50%",
        transform: "translateX(-50%)",
        minWidth: "100px",
    });
    el.add(view().add(text));
    el.add(
        view("x")
            .style({ width: "100%" })
            .add([
                button("是")
                    .style({ textAlign: "center", flex: 1 })
                    .on("click", () => {
                        p.resolve(true);
                        gear.moveTo("hide");
                    }),
                button("否")
                    .style({ textAlign: "center", flex: 1 })
                    .on("click", () => {
                        p.resolve(false);
                        gear.moveTo("hide");
                    }),
            ]),
    );
    const gear = createAnimationGear({ v: 0 }, { transition: { duration: 200, map: timingFunction.easeOut } });
    gear.addState("show", { v: 1 }, ["hide"]);
    gear.addState("hide", { v: 0 }, ["show"]);
    gear.moveTo("hide", 0);
    gear.moveTo("show");

    gear.setUpdateCallback((v) => {
        if (v.v === 0) {
            el.remove();
        } else {
            toolsEl.add(el);
            el.style({ top: "40%", opacity: `${v.v}` });
        }
    });

    return p.promise;
}

// 全局 Registry 实例

const localDeviceId = connect.getId();
const localKey = <K extends keyof RegistrySchema & string>(template: K, ...ids: string[]) =>
    buildLocalKey(localDeviceId, template, ...ids);

// 硬件副作用 IO 观测层
const rawRegistry = new Registry<RegistrySchema>();
// 顶层统一状态视图与动作注册入口（本地 raw 镜像 + 远端副本）
const userRegistry = new Registry<UserRegistrySchema>();

const hub = createHub({
    raw: rawRegistry,
    view: userRegistry,
    actions: userRegistry,
});

const idleListKey = localKey("desktop[].idle");
const idleTriggers = createIdleTriggerStore();
const knownIdlePromptIds = new Set<string>();

function idleItemKey(promptId: string) {
    return localKey("desktop[].idle[]", makeUserId(localDeviceId, promptId));
}

function publishIdleList() {
    const ids = idleTriggers
        .list()
        .map(({ promptId }) => makeUserId(localDeviceId, promptId)) as id<"desktop[].idle[]">[];
    rawRegistry.setData(idleListKey, ids);
}

function setIdleItemTime(promptId: string, time: number) {
    rawRegistry.setData(idleItemKey(promptId), { time, id: promptId });
}

function resetIdleEvents() {
    idleTriggers.reset();
    for (const promptId of knownIdlePromptIds) setIdleItemTime(promptId, 0);
}

function processIdleSeconds(seconds: number) {
    if (seconds <= 0) {
        resetIdleEvents();
        return;
    }
    for (const promptId of idleTriggers.poll(seconds)) {
        setIdleItemTime(promptId, seconds);
    }
}

publishIdleList();

idleTracker = createIdleTracker({
    getTimeoutMs: () => idleLockMs,
    now: clockNow,
    delay,
    onIdleChange: (idle) => {
        if (!idle) resetIdleEvents();
    },
    onIdleSecondsChange: (seconds) => processIdleSeconds(seconds),
    onIdle: () => {
        if (autoLockEnabled && idleAutoLockEnabled && state.getState() === "normal") state.setState("lock");
    },
});

userRegistry.setSetCallback(userRegistry.buildVarId("desktop[].idleTime", [localDeviceId]), (value) => {
    const change = idleTriggers.register(value);
    if (change.type === "cleared") {
        for (const promptId of change.promptIds) {
            rawRegistry.deleteData(idleItemKey(promptId));
            knownIdlePromptIds.delete(promptId);
        }
        publishIdleList();
        return;
    }
    if (change.type === "removed") {
        if (!change.existed) return;
        rawRegistry.deleteData(idleItemKey(change.promptId));
        knownIdlePromptIds.delete(change.promptId);
        publishIdleList();
        return;
    }
    if (change.added) knownIdlePromptIds.add(change.promptId);
    setIdleItemTime(change.promptId, 0);
    if (change.added) publishIdleList();
    const seconds = idleTracker?.idleSeconds ?? 0;
    if (seconds > 0) processIdleSeconds(seconds);
});
// Wayland idle-inhibit 和 xdg portal Inhibit（视频播放等）暂停空闲自动锁屏
let waylandIdleInhibited = false;
let portalIdleInhibited = MSysApi.portal?.isIdleInhibited() ?? false;
const syncIdleInhibited = () => idleTracker?.setInhibited(waylandIdleInhibited || portalIdleInhibited);
server.server.on("idle.inhibit", (inhibited) => {
    waylandIdleInhibited = inhibited;
    syncIdleInhibited();
});
MSysApi.portal?.on("inhibit.changed", (inhibited) => {
    portalIdleInhibited = inhibited;
    syncIdleInhibited();
});
syncIdleInhibited();

const agentHost = myde.MUtils.createAgentHost({ deviceId: localDeviceId });
const agentServer = createAgentServer({
    host: agentHost,
    hub,
    deviceId: localDeviceId,
});
void agentServer.start().catch((error) => console.warn("[agent] 启动失败", error));
launcher.setAiHandler(({ text }) => agentServer.submitUserInput(text, "search"));
/** AI 工具弹窗创建后接管消息提示，让 OSD 绑定到工具栏 AI 按钮 */
let showAgentMessageToast: ((message: AgentMessageNotification) => void) | undefined;
agentServer.onMessage((message) => {
    if (showAgentMessageToast) {
        showAgentMessageToast(message);
        return;
    }
    const detail = message.text.length > 240 ? `${message.text.slice(0, 240)}…` : message.text;
    tools.showToastGlobal(uStatusToast({ icon: "ai", title: "AI", detail }), {
        duration: 8000,
        key: "agent-message",
    });
});
window.addEventListener("beforeunload", () => void agentServer.close(), { once: true });

createLidPowerPolicy(hub, {
    deviceId: localDeviceId,
    onRun: (text, keys) => agentServer.emitAutomation(text, keys),
});
installActionCallbacks();

searchPriorityStore = new SearchPriorityStore({
    localDeviceId,
    raw: rawRegistry,
    user: userRegistry,
    load: () => desktopSetting.nget("searchPriorityRules"),
    save: (rules) => desktopSetting.nset("searchPriorityRules", rules),
});
searchPriorityStore.init();

searchAliasStore = new SearchAliasStore({
    localDeviceId,
    raw: rawRegistry,
    user: userRegistry,
    load: () => desktopSetting.nget("searchAliases"),
    save: (aliases) => desktopSetting.nset("searchAliases", aliases),
});
searchAliasStore.init();

searchProviderManager = new SearchProviderManager({
    localDeviceId,
    raw: rawRegistry,
    user: userRegistry,
    load: () => desktopSetting.nget("searchProviders"),
    save: (definitions) => desktopSetting.nset("searchProviders", definitions),
    toPortableIcon: async (src) => (await transferableImage(src, 48)) ?? undefined,
    prepareRemoteLaunch: ({ deviceId, appId, title }) => {
        createRemoteLaunchPlaceholder(deviceId, appId, title, pendingSearchLaunchSource);
    },
    launchAppOnDevice,
    jumpToRemoteWindow: ({ deviceId, windowId }) => jumpToRemoteWindowResult(deviceId, windowId),
    requestRemoteLaunchPrepare: ({ deviceId, appId, title }) =>
        interconnectBridge.requestRemoteLaunchPrepare(deviceId, appId, title),
    exec: MSysApi.exec,
    scriptRunner: {
        loadScriptModule: MUtils.loadScriptModule,
        callScriptModule: MUtils.callScriptModule,
    },
});
searchProviderManager.registerRuntime("apps", "应用", createAppSearchProvider(), {
    description: "本机安装的应用、快捷动作和设置",
    order: 10,
    limit: 8,
});
searchProviderManager.registerRuntime("windows", "窗口", createWindowSearchProvider(), {
    description: "本机打开的窗口",
    order: 20,
    limit: 6,
});
searchProviderManager.registerRuntime("screens", "虚拟屏", createScreenSearchProvider(), {
    description: "本机空桌面和启动台",
    order: 30,
    limit: 2,
});
searchProviderManager.init();

function recordLocalSearchSelection(input: {
    results: SearchResult[];
    selectedIndex: number;
    query: string;
    resolvedQuery?: string;
    actor: string;
}) {
    const event = buildSearchSelection({
        device: localDeviceId,
        seq: ++searchSelectionSeq,
        at: Date.now(),
        actor: input.actor,
        query: input.query,
        ...(input.resolvedQuery ? { resolvedQuery: input.resolvedQuery } : {}),
        results: input.results,
        selectedIndex: input.selectedIndex,
        providerIdOf: (result) => result.ref?.provider ?? "",
        localDeviceId,
    });
    rawRegistry.setData(localKey("search[].selection"), event);
    interconnectBridge.broadcastSearchSelection(event);
}

function applyRemoteSearchSelection(value: unknown) {
    if (!value || typeof value !== "object") return;
    const event = value as Partial<SearchSelectionEvent>;
    if (typeof event.id !== "string" || typeof event.device !== "string" || event.device === localDeviceId) return;
    if (typeof event.actor !== "string" || typeof event.query !== "string") return;
    if (!event.selected || typeof event.selected !== "object" || !Array.isArray(event.results)) return;
    rawRegistry.setData(localKey("search[].selection"), event as SearchSelectionEvent);
}

function parseSearchApiRequest(value: unknown): { content: string; actor: string } {
    let content = "";
    let actor = "";
    if (typeof value === "string") {
        content = value;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const input = value as SearchApiRequest & Record<string, unknown>;
        if (typeof input.content === "string") content = input.content;
        else if (typeof input.query === "string") content = input.query;
        else if (typeof input.text === "string") content = input.text;
        if (typeof input.actor === "string") actor = input.actor;
    } else {
        throw new Error("搜索内容必须是字符串或 {content, actor?} 对象");
    }
    const trimmed = content.trim();
    if (!trimmed) throw new Error("搜索内容不能为空");
    return { content: trimmed, actor };
}

function getSearchApiEngine(): SearchEngine {
    searchApiEngine ??= createConfiguredSearchEngine();
    return searchApiEngine;
}

userRegistry.setSetCallback(`search.${localDeviceId}.search` as never, async (value: unknown) => {
    const request = parseSearchApiRequest(value);
    const response = await getSearchApiEngine().search(request.content);
    if (!response) throw new Error("搜索已被取消");
    lastSearchApi = {
        query: response.query,
        ...(response.resolvedQuery ? { resolvedQuery: response.resolvedQuery } : {}),
        actor: request.actor,
        results: response.results,
    };
    const summaries = response.results.map((result, index) =>
        summarizeSearchResult(result, index, result.ref?.provider ?? "", localDeviceId),
    );
    rawRegistry.setData(localKey("search[].results"), {
        query: response.query,
        ...(response.resolvedQuery ? { resolvedQuery: response.resolvedQuery } : {}),
        actor: request.actor,
        at: Date.now(),
        results: summaries,
    });
});

function resultMatchesSelectRef(result: SearchResult, ref: NonNullable<SearchSelectRequest["ref"]>): boolean {
    const current = result.ref;
    if (!current) return false;
    return (
        current.provider === ref.provider &&
        current.device === ref.device &&
        current.localId === ref.localId &&
        current.variant === ref.variant
    );
}

userRegistry.setSetCallback(`search.${localDeviceId}.select` as never, async (value: unknown) => {
    if (!lastSearchApi) throw new Error("没有可触发的搜索结果，请先调用 search.<dev>.search");
    let selectedIndex = -1;
    let actor: string | undefined;
    let id: string | undefined;
    let ref: SearchSelectRequest["ref"] | undefined;
    if (typeof value === "number") {
        selectedIndex = value;
    } else if (typeof value === "string") {
        id = value;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
        const request = value as SearchSelectRequest & Record<string, unknown>;
        if (typeof request.index === "number") selectedIndex = request.index;
        if (typeof request.id === "string") id = request.id;
        if (request.ref && typeof request.ref === "object") ref = request.ref;
        if (typeof request.actor === "string") actor = request.actor;
    } else {
        throw new Error("select 参数必须是下标、result id 或 {index?, ref?, id?, actor?} 对象");
    }
    const results = lastSearchApi.results;
    if (Number.isFinite(selectedIndex)) {
        if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= results.length) {
            throw new Error(`搜索结果下标越界: ${selectedIndex}`);
        }
    } else if (id !== undefined) {
        selectedIndex = results.findIndex((result) => result.id === id);
    } else if (ref !== undefined) {
        selectedIndex = results.findIndex((result) => resultMatchesSelectRef(result, ref));
    }
    if (selectedIndex < 0 || selectedIndex >= results.length) throw new Error("未找到要触发的搜索结果");
    const finalActor = actor ?? lastSearchApi.actor;
    recordLocalSearchSelection({
        results,
        selectedIndex,
        query: lastSearchApi.query,
        resolvedQuery: lastSearchApi.resolvedQuery,
        actor: finalActor,
    });
    const selected = results[selectedIndex];
    if (selected) await Promise.resolve().then(() => selected.run());
});

const fingerprintRegistry = installFingerprintRegistry({
    api: MSysApi.fingerprint,
    raw: rawRegistry,
    user: userRegistry,
    deviceId: localDeviceId,
    // 自动化测试注入指纹状态，不能连接宿主 fprintd（会占用真实设备）
    testMode,
});
fingerprintRegistryReady = true;

const systemRegistry = installSystemRegistry({
    api: MSysApi.appControl,
    raw: rawRegistry,
    user: userRegistry,
    deviceId: localDeviceId,
});
window.addEventListener("beforeunload", () => systemRegistry.dispose(), { once: true });

void refreshAppList();
void syncDisplayScreens();
clipboard?.subscribe(publishClipboard);
publishClipboard();

if (perfLogEnabled) {
    perfLog = createPerfLog({
        namespace: MSysApi.nativefs.namespace("official"),
        watchSystem: MSysApi.appControl.watchSystem,
        registry: rawRegistry,
        deviceId: localDeviceId,
        server: server.server,
        getScreen: () => ({ refresh: screenManager.getRefreshRate(), on: screenOffState !== "off" }),
        getForeground: () => {
            const handle = viewData.focusHandle;
            if (!handle) return null;
            const info = server.server.windows.get(handle);
            if (!info) return null;
            return { handle, appid: info.appid, title: info.title };
        },
        isCurrentWindow: (handle) => viewData.isCurrentWin(handle),
    });
    void perfLog.init().catch((error) => console.warn("[perf] 初始化失败", error));
}

function updateConnectRegistry() {
    rawRegistry.setData(localKey("connect[].id"), connect.getId());
    const devices = connect
        .getConnections()
        .sort((a, b) => Number(b.connected) - Number(a.connected) || a.targetId.localeCompare(b.targetId));
    const ids: id<"connect[].devices[]">[] = [];
    for (const device of devices) {
        const key = localKey("connect[].devices[]", device.targetId);
        rawRegistry.setData(key, {
            id: device.targetId,
            name: device.remoteDeviceName === "unknown" ? device.targetId : device.remoteDeviceName,
            connected: device.connected,
            remembered: device.remembered,
        });
        ids.push(device.targetId as id<"connect[].devices[]">);
    }
    rawRegistry.setData(localKey("connect[].devices"), ids);
}

function subscribeConnect(callback: () => void) {
    const unsubs = [
        connect.on("connection-added", callback),
        connect.on("connection-removed", callback),
        connect.on("connection-changed", callback),
        connect.on("connected", callback),
        connect.on("disconnected", callback),
        connect.on("id-changed", callback),
    ];
    return () => {
        for (const unsubscribe of unsubs) unsubscribe();
    };
}

connect.on("connection-added", (connection) => {
    pushConnectLog({
        level: "info",
        targetId: connection.targetId,
        message: `发现连接 ${connectLabel(connection.targetId)}`,
    });
});
connect.on("connection-removed", (targetId) => {
    pushConnectLog({
        level: "info",
        targetId,
        message: `移除连接 ${connectLabel(targetId)}`,
    });
});
connect.on("connected", (targetId) => {
    pushConnectLog({
        level: "info",
        targetId,
        message: `已连接 ${connectLabel(targetId)}`,
    });
});
connect.on("disconnected", (targetId) => {
    pushConnectLog({
        level: "info",
        targetId,
        message: `已断开 ${connectLabel(targetId)}`,
    });
});
connect.on("id-changed", (id) => {
    pushConnectLog({ level: "info", message: `本机 ID 已更新：${id}` });
});
connect.on("error", (error) => {
    pushConnectLog({ level: "error", message: `连接错误：${connectErrorMessage(error)}` });
});

/** myde-dbus 的 PropertiesChanged 值仍是变体内容数组（如 [false]），兼容直接给标量的实现 */
function changedBool(value: unknown) {
    return (Array.isArray(value) ? value[0] : value) === true;
}

/**
 * 跟踪一组带 connected 状态的设备，只为状态翻转发通知。
 * 列表第一次到达时只记录当前状态，避免启动时把已有设备当成新连接。
 */
function watchConnectedItems<K extends string, V extends { connected: boolean }>(op: {
    list: BindingSource<K[]>;
    item: (key: K) => BindingSource<V>;
    label: (value: V) => string;
    /** 列表里出现了一个尚未连接的新设备；Wi-Fi 扫描会不断发现新 AP，不使用 */
    onAdded?: (label: string) => void;
    onConnect: (label: string) => void;
    onDisconnect: (label: string) => void;
}) {
    const states = new Map<string, { label: string; connected: boolean }>();
    const unsubs = new Map<string, () => void>();
    const pendingAdded = new Set<string>();
    const pendingConnect = new Set<string>();
    const pendingDisconnect = new Set<string>();
    let flushTimer: number | undefined;
    let seeded = false;
    /** 设备切换网络时成对出现断开/连接，延后一点合并，最终留下连接提示 */
    const scheduleFlush = () => {
        if (flushTimer !== undefined) return;
        flushTimer = window.setTimeout(() => {
            flushTimer = undefined;
            for (const label of pendingDisconnect) op.onDisconnect(label);
            for (const label of pendingAdded) op.onAdded?.(label);
            for (const label of pendingConnect) op.onConnect(label);
            pendingDisconnect.clear();
            pendingAdded.clear();
            pendingConnect.clear();
        }, 80);
    };
    const addDisconnect = (label: string) => {
        pendingDisconnect.add(label);
        pendingConnect.delete(label);
        pendingAdded.delete(label);
        scheduleFlush();
    };
    const listUnsub = op.list.getAndSubscribe((ids) => {
        const keep = new Set<string>(ids);
        for (const [key, state] of [...states]) {
            if (keep.has(key)) continue;
            unsubs.get(key)?.();
            unsubs.delete(key);
            states.delete(key);
            if (seeded && state.connected) addDisconnect(state.label);
        }
        for (const key of ids) {
            if (unsubs.has(key)) continue;
            const suppressFirst = !seeded;
            let firstValue = true;
            const unsub = op.item(key).getAndSubscribe((value) => {
                const isFirstValue = firstValue;
                firstValue = false;
                const prev = states.get(key);
                const label = op.label(value);
                states.set(key, { label, connected: value.connected });
                if (isFirstValue && suppressFirst) return;
                if (!prev?.connected && value.connected) {
                    pendingConnect.add(label);
                    pendingDisconnect.delete(label);
                    pendingAdded.delete(label);
                    scheduleFlush();
                } else if (prev?.connected && !value.connected) {
                    addDisconnect(label);
                } else if (isFirstValue && !prev) {
                    pendingAdded.add(label);
                    pendingDisconnect.delete(label);
                    scheduleFlush();
                }
            });
            unsubs.set(key, unsub);
        }
        seeded = true;
    });
    return () => {
        if (flushTimer !== undefined) clearTimeout(flushTimer);
        listUnsub();
        for (const unsubscribe of unsubs.values()) unsubscribe();
    };
}

/**
 * 自动连接只由一侧发起：比较两端设备 ID，较小的一侧拨号，另一侧只保持注册等待连入。
 * 两端同时拨号时 PeerJS 适配器同一时刻只保留一条数据连接，会互相把对方的连接关掉。
 */
function autoConnectInitiator(targetId: string): boolean {
    return connect.getId() < targetId;
}

function autoConnectSavedDevices(): void {
    for (const device of connect.getSavedConnections()) {
        const label = connectLabel(device.targetId);
        if (!autoConnectInitiator(device.targetId)) {
            pushConnectLog({ level: "info", targetId: device.targetId, message: `等待 ${label} 连入` });
            continue;
        }
        pushConnectLog({ level: "info", targetId: device.targetId, message: `自动连接 ${label}` });
        try {
            // 自动连接由 Connect 维护：注册/拨号失败或断开后按退避重试，手动断开或关闭互联时停止
            connect.setAutoConnect(device.targetId, true);
        } catch (error) {
            pushConnectLog({
                level: "error",
                targetId: device.targetId,
                message: `自动连接 ${label} 失败：${connectErrorMessage(error)}`,
            });
            console.warn("connect: auto connect failed", device.targetId, error);
        }
    }
}

async function setConnectEnabled(enabled: boolean) {
    connectSetting.nset("enabled", enabled);
    rawRegistry.setData(localKey("connect[].enabled"), enabled);
    await connect.setEnabled(enabled);
    pushConnectLog({ level: "info", message: enabled ? "互联已启用" : "互联已关闭" });
    if (enabled) {
        try {
            await ensureConnectInited();
            autoConnectSavedDevices();
        } catch (error) {
            pushConnectLog({ level: "error", message: `互联初始化失败：${connectErrorMessage(error)}` });
            console.error("connect init error", error);
        }
    }
    updateConnectRegistry();
}

function forgetConnectDevice(targetId: string) {
    pushConnectLog({
        level: "info",
        targetId,
        message: `忘记连接 ${connectLabel(targetId)}`,
    });
    connect.removeConnection(targetId);
    updateConnectRegistry();
}

function listConnectDevices(): ConnectConnection[] {
    return connect.getConnections();
}

function createConnectPairing() {
    return connect.startPairing();
}

/** 上一次写入的时间值；秒级刷新时只在值变化时通知订阅者 */
const lastTimeValues = new Map<string, unknown>();
function setTimeValue<K extends keyof RegistrySchema & string>(template: K, value: RegistrySchema[K]) {
    const key = localKey(template);
    if (lastTimeValues.get(key) === value) return;
    lastTimeValues.set(key, value);
    rawRegistry.setData(key, value);
}

function updateTime(now = new Date()) {
    setTimeValue("time[].second", now.getSeconds());
    setTimeValue("time[].minute", now.getMinutes());
    setTimeValue("time[].hour", now.getHours());
    setTimeValue("time[].day", now.getDate());
    setTimeValue("time[].month", now.getMonth() + 1);
    setTimeValue("time[].weekday", now.getDay());
    setTimeValue("time[].year", now.getFullYear());
}

/** 对齐到整秒刷新：秒数跳变不会因为 setInterval 漂移而偶尔重复或跳过 */
function scheduleTimeUpdate() {
    const now = new Date();
    updateTime(now);
    setTimeout(scheduleTimeUpdate, 1000 - now.getMilliseconds());
}
scheduleTimeUpdate();

// UPower 不可用或尚未列出设备时先按没有电池处理，避免显示一条空的电池行
rawRegistry.setData(localKey("power.battery.present[]"), false);

MSysApi.power
    .init()
    .then(async () => {
        const power = MSysApi.power;
        const registry = rawRegistry;

        const deviceTypes = new Map<string, string>();
        const deviceNames = new Map<string, string>();
        let batteryPath: string | undefined;

        const getDeviceType = async (device: powerDevice) => {
            const cached = deviceTypes.get(device.path);
            if (cached) return cached;
            const type = await device.getType();
            deviceTypes.set(device.path, type);
            return type;
        };

        const updateBattery = async () => {
            let batteryPercentage = 0;
            let batteryCharging = false;
            let selectedPath: string | undefined;
            for (const device of power.getDevices()) {
                const type = await getDeviceType(device).catch(() => "Unknown");
                if (type !== "Battery" && type !== "Ups") continue;
                if (!(await device.getPowerSupply().catch(() => false))) continue;
                selectedPath = device.path;
                batteryPercentage = await device.getPercentage().catch(() => 0);
                batteryCharging = await device.isCharging().catch(() => false);
                break;
            }
            batteryPath = selectedPath;
            registry.setData(localKey("power.battery[]"), batteryPercentage);
            registry.setData(localKey("power.battery.charging[]"), batteryCharging);
            registry.setData(localKey("power.battery.present[]"), batteryPath !== undefined);
            // raw 不再按主电池过滤；只补 primary 标记，UI 决定是否重复显示
            for (const device of power.getDevices()) {
                const id = localKey("power[].devices[]", makeUserId(localDeviceId, device.path));
                const current = registry.peek(id);
                if (!current) continue;
                const primary = device.path === batteryPath;
                const deviceId = connect.getId();
                if (current.primary === primary && current.deviceId === deviceId) continue;
                registry.setData(id, { ...current, primary, deviceId });
            }
        };

        const updateDeviceList = async () => {
            const ids: RegistrySchema["power[].devices"] = [];
            for (const device of power.getDevices()) {
                ids.push(makeUserId(localDeviceId, device.path) as id<"power[].devices[]">);
            }
            // 设备列表变化频繁度低；每次写入由 hub 与 shadow 比较
            registry.setData(localKey("power[].devices"), ids);
        };

        const updateDevice = async (device: powerDevice) => {
            const type = await getDeviceType(device).catch(() => "Unknown");
            const model = await device
                .getModel()
                .catch(() => "")
                .then((value) => value.trim());
            const name = model || (type !== "Unknown" ? type : "未知设备");
            deviceNames.set(device.path, name);
            const percentage = await device.getPercentage().catch(() => 0);
            const status = await device.getState().catch(() => "Unknown" as const);
            const online = type === "Line Power" ? await device.getOnline().catch(() => undefined) : undefined;

            const id = localKey("power[].devices[]", makeUserId(localDeviceId, device.path));
            registry.setData(id, {
                name,
                percentage,
                status,
                type,
                ...(online !== undefined ? { online } : {}),
                path: device.path,
                primary: device.path === batteryPath,
                deviceId: connect.getId(),
            });
        };

        const watchDevice = (device: powerDevice) => {
            device.on("changed", async (changed) => {
                if ("Type" in changed) deviceTypes.delete(device.path);
                if ("Model" in changed) deviceNames.delete(device.path);
                await updateDevice(device);
                await updateBattery();
                await updateDeviceList();
            });
        };

        power.on("device-added", async (device) => {
            watchDevice(device);
            await updateDevice(device);
            await updateBattery();
            await updateDeviceList();
        });
        power.on("device-removed", async (path) => {
            deviceTypes.delete(path);
            deviceNames.delete(path);
            await updateBattery();
            await updateDeviceList();
            registry.deleteData(localKey("power[].devices[]", makeUserId(localDeviceId, path)));
        });

        for (const device of power.getDevices()) {
            watchDevice(device);
            await updateDevice(device);
        }
        await updateBattery();
        await updateDeviceList();
    })
    .catch((e) => console.error("power init error", e));

const powerProfileLabels: Record<string, string> = {
    "power-saver": "静音",
    balanced: "平衡",
    performance: "性能",
};

rawRegistry.setData(localKey("power.profiles[]"), []);
rawRegistry.setData(localKey("power.profile[]"), "");

MSysApi.powerProfiles
    .init()
    .then(async (available) => {
        if (!available) {
            console.warn("power-profiles-daemon 不可用，性能模式未启用");
            return;
        }
        const profiles = MSysApi.powerProfiles;

        const updateProfiles = async () => {
            const list = await profiles.getProfiles();
            for (const profile of list) {
                rawRegistry.setData(localKey("power.profiles[][]", profile.name), {
                    name: profile.name,
                    label: powerProfileLabels[profile.name] ?? profile.name,
                });
            }
            rawRegistry.setData(
                localKey("power.profiles[]"),
                list.map((profile) => profile.name as id<"power.profiles[][]">),
            );
            rawRegistry.setData(localKey("power.profile[]"), await profiles.getActiveProfile());
        };

        profiles.on("changed", (active) => rawRegistry.setData(localKey("power.profile[]"), active));
        userRegistry.setSetCallback(userRegistry.buildVarId("power.profile[]", [localDeviceId]), async (name) => {
            try {
                await profiles.setActiveProfile(name);
            } catch (e) {
                console.warn("设置性能模式失败", e);
            }
        });
        await updateProfiles();
    })
    .catch((e) => console.warn("powerProfiles init error", e));

MSysApi.lid
    .init()
    .then(() => {
        console.log("[lid] ready, closed =", MSysApi.lid.isClosed());
        const updateLid = (closed: boolean) => {
            rawRegistry.setData(localKey("power[].lidClosed"), closed);
            if (closed) handleLidClosed();
            else handleLidOpened();
        };
        updateLid(MSysApi.lid.isClosed());
        MSysApi.lid.on("changed", updateLid);
    })
    .catch((e) => console.warn("[lid] init error", e));

/** 打开 Wi-Fi 弹窗时请求一次扫描；Wi-Fi 关闭或距上次扫描太近时跳过 */
const WIFI_SCAN_MIN_INTERVAL = 5000;
let lastWifiScanAt = 0;
async function requestWifiScan() {
    if (Date.now() - lastWifiScanAt < WIFI_SCAN_MIN_INTERVAL) return;
    if (!(await userRegistry.get(userRegistry.buildVarId("wifi[].enabled", [localDeviceId])).get())) return;
    const device = MSysApi.network.getWifiDevices()[0];
    if (!device) return;
    lastWifiScanAt = Date.now();
    try {
        await device.requestScan();
    } catch (error) {
        console.warn("wifi: request scan failed", error);
    }
}

MSysApi.network
    .init()
    .then(async () => {
        const network = MSysApi.network;
        const registry = rawRegistry;

        /** 已保存的 SSID；读不到时返回 null，列表就不按记忆过滤 */
        let savedSsids: Set<string> | null = null;
        let savedSsidsAt = 0;
        const getSavedSsids = async (wifiDevice: wifiDevice) => {
            if (savedSsids && Date.now() - savedSsidsAt < 5000) return savedSsids;
            try {
                savedSsids = new Set((await wifiDevice.getSavedConnections()).map((conn) => conn.ssid));
                savedSsidsAt = Date.now();
            } catch (error) {
                console.warn("wifi: read saved connections failed", error);
            }
            return savedSsids;
        };

        const updateAccessPoints = async () => {
            const wifiDevice = network.getWifiDevices()[0];
            if (!wifiDevice) {
                registry.setData(localKey("wifi[].accessPoints"), []);
                return;
            }

            const [aps, active, saved] = await Promise.all([
                wifiDevice.getAccessPoints(),
                network.getActiveWifiConnection(),
                getSavedSsids(wifiDevice),
            ]);
            const connectedSsid = active?.id;
            const ids: string[] = [];
            const seen = new Set<string>();

            for (const ap of aps) {
                const ssid = await ap.getSsid();
                if (!ssid || seen.has(ssid)) continue;
                // 只列能直接连上的已保存网络，不做密码输入
                if (saved && !saved.has(ssid)) continue;
                seen.add(ssid);
                ids.push(ssid);
                registry.setData(localKey("wifi[].accessPoints[]", ssid), {
                    ssid,
                    connected: ssid === connectedSsid,
                });
            }

            if (connectedSsid && !seen.has(connectedSsid)) {
                registry.setData(localKey("wifi[].accessPoints[]", connectedSsid), {
                    ssid: connectedSsid,
                    connected: true,
                });
            }

            registry.setData(
                localKey("wifi[].accessPoints"),
                (connectedSsid ? [connectedSsid, ...ids.filter((id) => id !== connectedSsid)] : ids).map(
                    (id) => id as id<"wifi[].accessPoints[]">,
                ),
            );
        };

        const watchDevice = (device: wifiDevice) => {
            device.on("changed", () => {
                void updateAccessPoints();
            });
            device.on("access-point-added", () => {
                void updateAccessPoints();
            });
            device.on("access-point-removed", () => {
                void updateAccessPoints();
            });
        };

        registry.setData(localKey("wifi[].enabled"), await network.isWirelessEnabled());
        userRegistry.setSetCallback(userRegistry.buildVarId("wifi[].enabled", [localDeviceId]), (v) =>
            network.setWirelessEnabled(v),
        );

        network.on("changed", (changed) => {
            if ("WirelessEnabled" in changed) {
                registry.setData(localKey("wifi[].enabled"), changedBool(changed.WirelessEnabled));
            }
            void updateAccessPoints();
        });
        network.on("device-added", (device) => {
            watchDevice(device);
            void updateAccessPoints();
        });
        network.on("device-removed", () => {
            void updateAccessPoints();
        });

        for (const device of network.getWifiDevices()) {
            watchDevice(device);
        }
        await updateAccessPoints();
    })
    .catch((e) => console.error("network init error", e));

rawRegistry.setData(localKey("connect[].enabled"), getConnectEnabled());
userRegistry.setSetCallback(userRegistry.buildVarId("connect[].enabled", [localDeviceId]), async (enabled) => {
    await setConnectEnabled(enabled);
});
updateConnectRegistry();
void subscribeConnect(updateConnectRegistry);
void setConnectEnabled(getConnectEnabled());

/** 打开蓝牙弹窗时按 BlueZ 的设备表重新同步一次，配对、bluetoothd 重启等外部变化也能看到 */
let refreshBlueDevices: (() => Promise<void>) | undefined;

MSysApi.blue
    .init()
    .then(async () => {
        const blue = MSysApi.blue;
        const registry = rawRegistry;

        const updateDevice = async (device: blueDevice) => {
            const address = await device.getAddress();
            registry.setData(localKey("blue[].devices[]", address), {
                address,
                name: await device.getName(),
                connected: await device.isConnected(),
            });
        };

        const updateDevices = async () => {
            const connected: string[] = [];
            const other: string[] = [];
            for (const device of blue.getDevices()) {
                try {
                    await updateDevice(device);
                    // 列表只放已配对（bonded）的设备，和点击时能直接连接的保持一致
                    if (!(await device.isPaired()) && !(await device.isBonded())) continue;
                    const address = await device.getAddress();
                    if (await device.isConnected()) connected.push(address);
                    else other.push(address);
                } catch (error) {
                    // 扫描期间设备随时可能被移除，单个设备读失败不该让整张列表停在旧状态
                    console.warn("blue: read device failed", device.getPath(), error);
                }
            }
            registry.setData(
                localKey("blue[].devices"),
                connected.concat(other).map((i) => i as id<"blue[].devices[]">),
            );
        };

        const refreshDevices = async () => {
            try {
                await blue.refresh();
            } catch (error) {
                console.warn("blue: refresh devices failed", error);
            }
            await updateDevices();
        };
        refreshBlueDevices = refreshDevices;

        const watchDevice = (device: blueDevice) => {
            device.on("changed", () => {
                void updateDevices();
            });
        };

        registry.setData(localKey("blue[].power"), await blue.isPowered());
        userRegistry.setSetCallback(userRegistry.buildVarId("blue[].power", [localDeviceId]), (v) =>
            blue.setPowered(v),
        );

        blue.on("adapter-changed", (changed) => {
            if ("Powered" in changed) {
                registry.setData(localKey("blue[].power"), changedBool(changed.Powered));
            }
        });
        blue.on("device-added", (device) => {
            watchDevice(device);
            void updateDevices();
        });
        blue.on("device-removed", () => {
            void updateDevices();
        });

        for (const device of blue.getDevices()) {
            watchDevice(device);
        }
        await updateDevices();
    })
    .catch((e) => console.error("blue init error", e));

type NotificationEntry = NotificationData & {
    closed: boolean;
    reason: number;
    time: number;
    /** 通知 image hint 转成的 data URL；应用没提供图片时为空 */
    image?: string;
    /** app_icon / desktop-entry hint 解析出的应用图标 data URL */
    resolvedIcon?: string;
};
const notifications = new Map<string, NotificationEntry>();
let deleteNotificationLocal: ((uid: string) => Promise<void>) | undefined;

MSysApi.notification
    .init()
    .then(() => {
        const registry = rawRegistry;
        const notification = MSysApi.notification;

        const setList = () => {
            registry.setData(
                localKey("notification[].set"),
                Array.from(notifications.keys()).map((id) =>
                    makeUserId(localDeviceId, id),
                ) as id<"notification[].set[]">[],
            );
        };

        const setItem = async (entry: NotificationEntry) => {
            // 同一 id 可能被 replaces_id 换成新条目；旧条目的异步结果不再写入
            if (notifications.get(String(entry.id)) !== entry) return;
            const globalId = makeUserId(localDeviceId, String(entry.id));
            registry.setData(localKey("notification[].set[]", globalId), {
                title: entry.summary,
                content: entry.body,
                id: globalId,
                sourceId: entry.id,
                appName: entry.app_name,
                appIcon: entry.resolvedIcon ?? "",
                image: entry.image,
                actions: entry.actions,
                hints: entry.hints,
                expireTimeout: entry.expire_timeout,
                replacesId: entry.replaces_id,
                closed: entry.closed,
                reason: entry.reason,
                time: entry.time,
            });
        };

        setList();

        const notificationSendInput = (value: unknown): NotificationInput | undefined => {
            if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
            const input = value as Record<string, unknown>;
            if (typeof input.title !== "string") return undefined;
            const hints: Record<string, unknown> = {};
            if (typeof input.image === "string" && input.image) hints["image-path"] = input.image;
            const expireTimeout =
                typeof input.expireTimeout === "number" && Number.isFinite(input.expireTimeout)
                    ? input.expireTimeout
                    : -1;
            return {
                app_name: typeof input.appName === "string" && input.appName ? input.appName : "MyDE",
                app_icon: typeof input.appIcon === "string" ? input.appIcon : "",
                summary: input.title,
                body: typeof input.content === "string" ? input.content : "",
                hints,
                expire_timeout: expireTimeout,
            };
        };

        userRegistry.setSetCallback(userRegistry.buildVarId("notification[].send", [localDeviceId]), async (value) => {
            const input = notificationSendInput(value);
            if (!input) return;
            notification.notify(input);
        });

        const removeNotification = (id: string | number) => {
            const key = String(id);
            if (!notifications.delete(key)) return;
            setList();
            registry.deleteData(localKey("notification[].set[]", makeUserId(localDeviceId, key)));
        };

        deleteNotificationLocal = async (key) => {
            const item = notifications.get(key);
            if (!item) return;
            // 活动通知先按“用户关闭”关闭；历史项只从面板移除
            if (!item.closed) {
                await notification.close(item.id, 2).catch(() => undefined);
            }
            removeNotification(key);
        };

        notification.on("new", (n) => {
            const key = String(n.id);
            const hints = normalizeNotificationHints(n.hints);
            const art = takeNotificationArt(hints);
            const entry: NotificationEntry = { ...n, hints, closed: false, reason: 0, time: Date.now() };
            notifications.set(key, entry);
            setList();
            void (async () => {
                const [image, appIcon] = await Promise.all([
                    notificationArtwork(art).catch(() => undefined),
                    notificationAppIcon(entry, hints).catch(() => ""),
                ]);
                // 图片解析期间通知可能已被 replaces_id 换掉
                if (notifications.get(key) !== entry) return;
                entry.image = image;
                entry.resolvedIcon = appIcon;
                await setItem(entry);
            })();
            const userId = makeUserId(localDeviceId, key);
            userRegistry.setSetCallback(
                userRegistry.buildVarId("notification[].set[].delete", [localDeviceId, userId]),
                async () => {
                    await deleteNotificationLocal?.(key);
                },
            );
        });

        notification.on("closed", (id, reason) => {
            const key = String(id);
            const entry = notifications.get(key);
            if (!entry) return;
            entry.closed = true;
            entry.reason = reason;
            void setItem(entry);
        });
    })
    .catch((e) => console.error("notification init error", e));

const mediaControl = new Set<string>();
const mediaTimers = new Map<string, ReturnType<typeof setInterval>>();
/** serverName → 是否正在播放；媒体键优先控制正在播放的播放器 */
const mediaPlaying = new Map<string, boolean>();
MSysApi.media
    .init()
    .then(() => {
        const media = MSysApi.media;
        const registry = rawRegistry;

        const mediaListIds = () =>
            Array.from(mediaControl.keys()).map((name) => makeUserId(localDeviceId, name)) as id<"media[].set[]">[];
        registry.setData(localKey("media[].set"), mediaListIds());

        media.on("new-player", async (p) => {
            const serverName = p.getServerName();
            const oldTimer = mediaTimers.get(serverName);
            if (oldTimer) clearInterval(oldTimer);
            const userId = makeUserId(localDeviceId, serverName);
            const itemKey = localKey("media[].set[]", userId);
            const playKey = localKey("media[].set[].play", userId);
            const currentTimeKey = localKey("media[].set[].currentTime", userId);
            const userPlayKey = userRegistry.buildVarId("media[].set[].play", [localDeviceId, userId]);
            const userCurrentTimeKey = userRegistry.buildVarId("media[].set[].currentTime", [localDeviceId, userId]);

            // 动作回调先注册，UI 拿到 list/item 后能立刻控制
            userRegistry.setSetCallback(userRegistry.buildVarId("media[].set[].next", [localDeviceId, userId]), () => {
                p.next();
                return Promise.resolve();
            });
            userRegistry.setSetCallback(
                userRegistry.buildVarId("media[].set[].previous", [localDeviceId, userId]),
                () => {
                    p.previous();
                    return Promise.resolve();
                },
            );
            userRegistry.setSetCallback(userPlayKey, (v) => {
                if (v) p.play();
                else p.pause();
                return Promise.resolve();
            });
            userRegistry.setSetCallback(userCurrentTimeKey, (v) => {
                p.setCurrentTime(v);
                return Promise.resolve();
            });

            mediaControl.add(serverName);
            registry.setData(localKey("media[].set"), mediaListIds());
            let dataVersion = 0;
            async function setData() {
                const version = ++dataVersion;
                const [artist, cover, duration, title] = await Promise.all([
                    p.artist(),
                    p.artCover(),
                    p.duration(),
                    p.title(),
                ]);
                const portableCover = await transferableCover(cover);
                // 元数据读取较慢时可能已经被更新的曲目覆盖，旧结果直接丢弃
                if (version !== dataVersion || !mediaControl.has(serverName)) return;
                registry.setData(itemKey, {
                    artist,
                    cover: portableCover ?? "",
                    duration,
                    title,
                });
            }
            setData();

            p.onMetaChange(() => {
                setData();
            });

            const paused = await p.paused();
            if (!mediaControl.has(serverName)) return;
            mediaPlaying.set(serverName, !paused);
            registry.setData(playKey, !paused);
            p.onStatusChange(async () => {
                const paused = await p.paused();
                if (!mediaControl.has(serverName)) return;
                mediaPlaying.set(serverName, !paused);
                registry.setData(playKey, !paused);
            });

            const timer = setInterval(() => {
                p.getCurrentTime().then((v) => {
                    if (!mediaControl.has(serverName)) return;
                    registry.setData(currentTimeKey, v);
                });
            }, 100);
            mediaTimers.set(serverName, timer);
        });

        media.on("remove-player", (name) => {
            const timer = mediaTimers.get(name);
            if (timer) clearInterval(timer);
            mediaTimers.delete(name);
            mediaControl.delete(name);
            mediaPlaying.delete(name);
            registry.setData(localKey("media[].set"), mediaListIds());
            const userId = makeUserId(localDeviceId, name);
            registry.deleteData(localKey("media[].set[]", userId));
            registry.deleteData(localKey("media[].set[].play", userId));
            registry.deleteData(localKey("media[].set[].currentTime", userId));
        });
    })
    .catch((e) => console.error("media player init error", e));

/** 托盘菜单图标在写 registry 前解析成可传输图标；`click` 留给本机 UI 直接调用 */
async function trayMenuEntries(menu: MenuItem[], theme: string): Promise<TrayMenuEntry[]> {
    return Promise.all(
        menu.map(async (item) => {
            const entry: TrayMenuEntry = { ...item };
            if (item.iconUrl) {
                const src = await item.iconUrl({ theme }).catch(() => undefined);
                const icon = src ? await transferableImage(src, 16).catch(() => undefined) : undefined;
                if (icon) entry.icon = icon;
            }
            if (item.children?.length) {
                entry.children = await trayMenuEntries(item.children, theme);
            }
            return entry;
        }),
    );
}

/** 本机托盘菜单里按 id 找项并点击，供远端菜单点击回传 */
function trayMenuClick(menu: MenuItem[], id: number): boolean {
    for (const item of menu) {
        if (item.id === id) {
            item.click();
            return true;
        }
        if (item.children?.length && trayMenuClick(item.children, id)) return true;
    }
    return false;
}

/** 把本机图标字符串/名称解析成可逐块读取的文件流来源 */
async function localIconSource(src: string | undefined): Promise<IconSource | undefined> {
    if (!src) return undefined;
    let url = src;
    if (!/^(data:|https?:|blob:)/i.test(url)) {
        const resolved = await MSysApi.getDesktopIcon(src, {
            size: 256,
            theme: setting.get("icon.theme"),
        }).catch(() => undefined);
        if (!resolved) return undefined;
        url = resolved;
    }
    try {
        const res = await fetch(url);
        if (!res.ok) return undefined;
        const blob = await res.blob();
        const mime = blob.type || "application/octet-stream";
        return {
            mime,
            size: blob.size,
            read: async (offset, length) => {
                if (offset >= blob.size) return new Uint8Array(0);
                const end = Math.min(blob.size, offset + Math.max(1, length));
                return new Uint8Array(await blob.slice(offset, end).arrayBuffer());
            },
        };
    } catch {
        return undefined;
    }
}

/** 互联对端按 IconRef id 拉取图标：从本机 raw 对应条目取当前图标流 */
async function resolveLocalIconSource(iconId: string): Promise<IconSource | undefined> {
    const ref = parseIconRefId(iconId);
    if (ref) {
        let value: unknown = (rawRegistry.peek as (id: string) => unknown)(ref.key);
        for (const segment of ref.path) {
            if (value === null || value === undefined) return undefined;
            if (Array.isArray(value)) {
                value = value[Number(segment)];
            } else if (typeof value === "object") {
                value = (value as Record<string, unknown>)[String(segment)];
            } else {
                return undefined;
            }
        }
        return localIconSource(typeof value === "string" ? value : undefined);
    }
    const appIcon = parseAppIconId(iconId);
    if (!appIcon) return undefined;
    // app.set 条目只存图标名，按当前主题解析成图片
    const app = await desktopApp(appIcon.uid).catch(() => undefined);
    if (!app?.icon) return undefined;
    const src = await MSysApi.getDesktopIcon(app.icon, {
        size: appIcon.size,
        theme: setting.get("icon.theme"),
    }).catch(() => undefined);
    return localIconSource(src);
}

MSysApi.tray.init().then(async () => {
    const tray = MSysApi.tray;
    const trayListIds = () =>
        Array.from(tray.tarysService.keys()).map((key) => makeUserId(localDeviceId, key)) as id<"tray[].set[]">[];
    rawRegistry.setData(localKey("tray[].set"), trayListIds());
    for (const k of tray.tarysService.keys()) bindData(k);
    tray.ev.on("new", (k) => {
        rawRegistry.setData(localKey("tray[].set"), trayListIds());
        bindData(k);
    });
    tray.ev.on("remove", (k) => {
        rawRegistry.setData(localKey("tray[].set"), trayListIds());
        const userId = makeUserId(localDeviceId, k);
        rawRegistry.deleteData(localKey("tray[].set[]", userId));
        rawRegistry.deleteData(localKey("tray[].set[].menu", userId));
    });
    async function bindData(k: string) {
        const item = tray.tarysService.get(k);
        if (!item) return;
        let dataVersion = 0;
        const updateData = async () => {
            const version = ++dataVersion;
            const icon = await transferableImage(
                (await item.getIcon({
                    theme: setting.get("icon.theme"),
                })) || "",
                32,
            );
            const title = await item.title();
            const itemIsMenu = await item.itemIsMenu();
            // 图标解析和 DBus 读取较慢时可能已经有更新的状态，旧结果不再写入
            if (version !== dataVersion || tray.tarysService.get(k) !== item) return;
            rawRegistry.setData(localKey("tray[].set[]", makeUserId(localDeviceId, k)), {
                icon: icon ?? "",
                title,
                itemIsMenu,
            });
        };
        await updateData();
        let menuVersion = 0;
        const updateMenu = async () => {
            const version = ++menuVersion;
            const menu = await item.getMenu();
            const entries = await trayMenuEntries(menu, setting.get("icon.theme"));
            // 菜单更新可能并发，旧结果不覆盖新结果
            if (version !== menuVersion || tray.tarysService.get(k) !== item) return;
            rawRegistry.setData(localKey("tray[].set[].menu", makeUserId(localDeviceId, k)), entries);
        };
        void updateMenu().catch((error) => console.warn("tray menu init error", error));
        item.ev.on("menuUpdate", () => {
            void updateMenu().catch((error) => console.warn("tray menu update error", error));
        });
        item.ev.on("changed", () => {
            void updateData();
        });
        const userId = makeUserId(localDeviceId, k);
        userRegistry.setSetCallback(userRegistry.buildVarId("tray[].set[].active", [localDeviceId, userId]), () => {
            item.activate();
            return Promise.resolve();
        });
        userRegistry.setSetCallback(
            userRegistry.buildVarId("tray[].set[].menuClick", [localDeviceId, userId]),
            async (menuId) => {
                const id = Number(menuId);
                if (!Number.isFinite(id)) return;
                trayMenuClick(await item.getMenu(), id);
            },
        );
    }
});

/** 音量动作：状态 key 同时就是动作 key，写的是实际目标值 */
async function applyVolumeAction(key: string, value: unknown) {
    if (key === "volume.output.default.volume") {
        const sink = defaultSink();
        if (!sink || typeof value !== "number" || !Number.isFinite(value)) return;
        const volume = Math.min(1, Math.max(0, value));
        volumeTargets.set(sink.id, volume);
        await MSysApi.volume.setDeviceVolume(sink.id, volume);
        return;
    }
    if (key === "volume.output.default.muted") {
        const sink = defaultSink();
        if (!sink || typeof value !== "boolean") return;
        await MSysApi.volume.setDeviceMute(sink.id, value);
        return;
    }
    if (key === "volume.input.default.volume") {
        const source = MSysApi.volume.getSources().find((device) => device.isDefault);
        if (!source || typeof value !== "number" || !Number.isFinite(value)) return;
        await MSysApi.volume.setDeviceVolume(source.id, Math.min(1, Math.max(0, value)));
        return;
    }
    if (key === "volume.input.default.muted") {
        const source = MSysApi.volume.getSources().find((device) => device.isDefault);
        if (!source || typeof value !== "boolean") return;
        await MSysApi.volume.setDeviceMute(source.id, value);
        return;
    }

    const match = /^volume\.(outputs|inputs|streams)\.([^.]+)\.(volume|muted)$/.exec(key);
    if (!match) return;
    const [, group, rawId, field] = match;
    const id = Number(rawId);
    if (!Number.isInteger(id)) return;

    if (field === "volume") {
        if (typeof value !== "number" || !Number.isFinite(value)) return;
        const volume = Math.min(1, Math.max(0, value));
        if (group === "streams") await MSysApi.volume.setStreamVolume(id, volume);
        else {
            volumeTargets.set(id, volume);
            await MSysApi.volume.setDeviceVolume(id, volume);
        }
        return;
    }

    if (typeof value !== "boolean") return;
    if (group === "streams") await MSysApi.volume.setStreamMute(id, value);
    else await MSysApi.volume.setDeviceMute(id, value);
}

/** 静态 user 动作，沿用原来的 setSetCallback 写法 */
function installActionCallbacks() {
    const deviceKey = (
        template:
            | "volume[].output.default.volume"
            | "volume[].output.default.muted"
            | "volume[].input.default.volume"
            | "volume[].input.default.muted",
    ) => userRegistry.buildVarId(template, [localDeviceId]);
    userRegistry.setSetCallback(deviceKey("volume[].output.default.volume"), (value) =>
        applyVolumeAction("volume.output.default.volume", value),
    );
    userRegistry.setSetCallback(deviceKey("volume[].output.default.muted"), (value) =>
        applyVolumeAction("volume.output.default.muted", value),
    );
    userRegistry.setSetCallback(deviceKey("volume[].input.default.volume"), (value) =>
        applyVolumeAction("volume.input.default.volume", value),
    );
    userRegistry.setSetCallback(deviceKey("volume[].input.default.muted"), (value) =>
        applyVolumeAction("volume.input.default.muted", value),
    );
    userRegistry.setSetCallback(userRegistry.buildVarId("app[].refresh", [localDeviceId]), async (value) => {
        if (value) await refreshAppList();
    });
    userRegistry.setSetCallback(userRegistry.buildVarId("clipboard[].clear", [localDeviceId]), async (value) => {
        if (value === "clipboard" || value === "drag" || value === "all") {
            clipboard?.clear(value === "all" ? undefined : value);
        }
    });
}

/** 音量键的目标值：pactl 写入是异步的，连续按键时按本地目标累加 */
const volumeTargets = new Map<number, number>();

MSysApi.volume
    .init()
    .then(async () => {
        const volume = MSysApi.volume;

        const syncDefault = () => {
            const output = volume.getSinks().find((device) => device.isDefault);
            const input = volume.getSources().find((device) => device.isDefault);
            if (output) {
                rawRegistry.setData(localKey("volume[].output.default.volume"), output.volume ?? 0);
                rawRegistry.setData(localKey("volume[].output.default.muted"), output.isMuted ?? false);
            }
            if (input) {
                rawRegistry.setData(localKey("volume[].input.default.volume"), input.volume ?? 0);
                rawRegistry.setData(localKey("volume[].input.default.muted"), input.isMuted ?? false);
            }
        };

        const syncDevices = () => {
            const outputIds: id<"volume[].outputs[]">[] = [];
            for (const device of volume.getSinks()) {
                const itemId = String(device.id);
                rawRegistry.setData(localKey("volume[].outputs[]", itemId), {
                    id: itemId,
                    name: device.name,
                    description: device.description,
                    isDefault: device.isDefault,
                });
                rawRegistry.setData(localKey("volume[].outputs[].volume", itemId), device.volume ?? 0);
                rawRegistry.setData(localKey("volume[].outputs[].muted", itemId), device.isMuted ?? false);
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].outputs[].volume", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.outputs.${itemId}.volume`, value),
                );
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].outputs[].muted", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.outputs.${itemId}.muted`, value),
                );
                outputIds.push(itemId as id<"volume[].outputs[]">);
            }
            rawRegistry.setData(localKey("volume[].outputs"), outputIds);

            const inputIds: id<"volume[].inputs[]">[] = [];
            for (const device of volume.getSources()) {
                const itemId = String(device.id);
                rawRegistry.setData(localKey("volume[].inputs[]", itemId), {
                    id: itemId,
                    name: device.name,
                    description: device.description,
                    isDefault: device.isDefault,
                });
                rawRegistry.setData(localKey("volume[].inputs[].volume", itemId), device.volume ?? 0);
                rawRegistry.setData(localKey("volume[].inputs[].muted", itemId), device.isMuted ?? false);
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].inputs[].volume", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.inputs.${itemId}.volume`, value),
                );
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].inputs[].muted", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.inputs.${itemId}.muted`, value),
                );
                inputIds.push(itemId as id<"volume[].inputs[]">);
            }
            rawRegistry.setData(localKey("volume[].inputs"), inputIds);

            syncDefault();
        };

        const syncStreams = () => {
            const ids: id<"volume[].streams[]">[] = [];
            for (const stream of volume.getStreams()) {
                const itemId = String(stream.id);
                rawRegistry.setData(localKey("volume[].streams[]", itemId), {
                    id: itemId,
                    name: stream.name,
                    pid: stream.pid,
                    type: stream.type,
                    applicationName: stream.applicationName,
                    mediaClass: stream.mediaClass,
                });
                rawRegistry.setData(localKey("volume[].streams[].volume", itemId), stream.volume ?? 0);
                rawRegistry.setData(localKey("volume[].streams[].muted", itemId), stream.isMuted ?? false);
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].streams[].volume", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.streams.${itemId}.volume`, value),
                );
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("volume[].streams[].muted", [localDeviceId, itemId]),
                    (value) => applyVolumeAction(`volume.streams.${itemId}.muted`, value),
                );
                ids.push(itemId as id<"volume[].streams[]">);
            }
            rawRegistry.setData(localKey("volume[].streams"), ids);
        };

        volume.ev.on("deviceAdd", syncDevices);
        volume.ev.on("deviceRemove", (id) => {
            volumeTargets.delete(id);
            syncDevices();
        });
        volume.ev.on("deviceVolumeChange", (id, value) => {
            volumeTargets.set(id, value);
            syncDevices();
        });
        volume.ev.on("deviceMuteChange", syncDevices);
        // 默认设备可能中途变化（插拔、连接蓝牙、手动切换），同步成新设备的状态
        volume.ev.on("defaultDeviceChange", syncDevices);
        volume.ev.on("streamAdd", syncStreams);
        volume.ev.on("streamRemove", syncStreams);
        volume.ev.on("streamVolumeChange", syncStreams);
        volume.ev.on("streamMuteChange", syncStreams);

        syncDevices();
        syncStreams();
    })
    .catch((error) => console.warn("[volume] 初始化失败", error));

/** 亮度键的目标值：连续按键时 API 内部会合并写入，这里保留最新目标避免读到旧值 */
const brightnessTargets = new Map<string, number>();

MSysApi.brightness
    .init()
    .then(() => {
        const knownDisplayIds = new Set<string>();
        const syncDisplays = () => {
            const ids: id<"brightness[].displays[]">[] = [];
            const alive = new Set<string>();
            for (const display of MSysApi.brightness.getDisplays()) {
                const userId = makeUserId(localDeviceId, display.id);
                const itemId = localKey("brightness[].displays[]", userId);
                const brightnessId = localKey("brightness[].displays[].brightness", userId);
                alive.add(display.id);
                rawRegistry.setData(itemId, {
                    name: display.name,
                    kind: display.kind,
                    writable: display.writable,
                });
                rawRegistry.setData(brightnessId, display.brightness);
                userRegistry.setSetCallback(
                    userRegistry.buildVarId("brightness[].displays[].brightness", [localDeviceId, userId]),
                    async (value) => {
                        await MSysApi.brightness.setBrightness(display.id, value);
                    },
                );
                brightnessTargets.set(display.id, display.brightness);
                ids.push(userId as id<"brightness[].displays[]">);
            }
            rawRegistry.setData(localKey("brightness[].displays"), ids);
            for (const id of knownDisplayIds) {
                if (alive.has(id)) continue;
                const userId = makeUserId(localDeviceId, id);
                rawRegistry.deleteData(localKey("brightness[].displays[]", userId));
                rawRegistry.deleteData(localKey("brightness[].displays[].brightness", userId));
            }
            knownDisplayIds.clear();
            for (const id of alive) knownDisplayIds.add(id);
            console.log("[brightness] ready, displays =", MSysApi.brightness.getDisplays());
        };

        MSysApi.brightness.on("added", syncDisplays);
        MSysApi.brightness.on("removed", (displayId) => {
            brightnessTargets.delete(displayId);
            syncDisplays();
        });
        MSysApi.brightness.on("changed", (id, value) => {
            brightnessTargets.set(id, value);
            rawRegistry.setData(localKey("brightness[].displays[].brightness", makeUserId(localDeviceId, id)), value);
        });
        syncDisplays();
    })
    .catch((e) => console.warn("[brightness] init error", e));

let desktopViewPublisher: DesktopViewPublisher | undefined;

const interconnectBridge = createInterconnectBridge({
    connect,
    hub,
    user: userRegistry,
    actions: {
        clipboardRead(uid, mime) {
            return clipboard?.items.find((item) => item.id === uid)?.bytes.get(mime);
        },
        shareClipboardText(text) {
            return mapOutgoingClipboardText(text, shareClipboardPath).text;
        },
        shareClipboardMime(mime, bytes) {
            return mapOutgoingClipboardMime(mime, bytes, shareClipboardPath);
        },
        async clipboardApply(mimes, bytes, origin, paths) {
            if (!clipboard) return undefined;
            let source = bytes;
            if (paths?.length && getFileShareEnabled() && fileShareEnvironment.available && fileShareMountpoint) {
                source = new Map(bytes);
                for (const mime of mimes) {
                    const data = bytes.get(mime);
                    if (!data) continue;
                    const mapped = mapIncomingClipboardMime(mime, data, paths, fileShareMountpoint, origin);
                    if (mapped) source.set(mime, mapped);
                }
            }
            const item = await clipboard.add(mimes, async (mime) => source.get(mime) ?? null, {
                appid: origin.slice(0, 8),
                kind: "clipboard",
                origin,
            });
            if (!item) return undefined;
            clipboard.copy(item.id);
            return item.id;
        },
        clipboardCopy(uid) {
            clipboard?.copy(uid);
        },
        clipboardRemove(uid) {
            clipboard?.remove(uid);
        },
        async appIcon(uid, size) {
            const app = await desktopApp(uid).catch(() => undefined);
            if (!app?.icon) return undefined;
            const src = await MSysApi.getDesktopIcon(app.icon, { size, theme: setting.get("icon.theme") });
            return src ? await transferableImage(src, size) : undefined;
        },
        remoteLaunchPrepare({ deviceId, appId, title }) {
            createRemoteLaunchPlaceholder(deviceId, appId, title, pendingSearchLaunchSource);
        },
        searchSelection(selection) {
            applyRemoteSearchSelection(selection);
        },
        desktopViewState(deviceId, state) {
            applyRemoteDesktopViewState(deviceId, state);
        },
        desktopViewStateSnapshot() {
            return desktopViewPublisher?.state();
        },
    },
});
interconnectBridge.app.icon.setResolver(resolveLocalIconSource);

function focusDesktopWindowFromRegistry(localWindowId: string, value: unknown): void {
    if (value !== true) throw new Error("聚焦窗口需要传 true");
    viewData.focusWindowFromRegistry(localWindowId);
}

function registerLocalDesktopWindowFocus(globalWindowId: string): void {
    const parsed = parseUserId(globalWindowId);
    if (!parsed || parsed.deviceId !== localDeviceId) return;
    userRegistry.setSetCallback(
        userRegistry.buildVarId("desktop[].windows[].focus", [localDeviceId, globalWindowId]),
        async (value) => {
            focusDesktopWindowFromRegistry(parsed.localId, value);
        },
    );
}

function applyRemoteDesktopViewState(deviceId: string, value: unknown): void {
    const state = parseDesktopState(deviceId, value);
    if (!state) return;
    hub.applyRemote(`desktop.${deviceId}.state`, state);
}

desktopViewPublisher = createDesktopViewPublisher({
    deviceId: localDeviceId,
    raw: rawRegistry,
    capture: () => viewData.desktopViewSnapshot(),
    registerFocusAction: registerLocalDesktopWindowFocus,
    onState: (state) => interconnectBridge.broadcastDesktopViewState(localDeviceId, state),
});
scheduleDesktopViewSync = () => desktopViewPublisher?.schedule();

// ── 窗口共享 ─────────────────────────────────────────────────────────────────────────────────
/** 设备显示名：连接信息里的名字，拿不到时用 id 前缀 */
function deviceNameOf(deviceId: string): string {
    const name = connect.getConnection(deviceId)?.remoteDeviceName;
    return name && name !== "unknown" ? name : deviceId.slice(0, 8);
}

const windowShare = createWindowShareHub({
    app: interconnectBridge.app,
    connect,
    server: server.server,
    deviceName: (deviceId) => deviceNameOf(deviceId),
    setWindowFrameRate: (handle, fps) => viewData.setStreamingFrameRate(handle, fps),
    driveWindow: (handle) => viewData.remoteDriveWin(handle),
    releaseWindow: (handle) => viewData.remoteReleaseWin(handle),
});

const fileShare = new FileShareManager({
    connect,
    app: interconnectBridge.app,
    nativefs: MSysApi.nativefs,
    fuse: MSysApi.fuse,
    mountpoint: fileShareMountpoint,
    isEnabled: getFileShareEnabled,
    getExports: getFileShareExports,
    onError: (message) => {
        console.warn("[file-share]", message);
        if (fileShareEnvironment.available) pushConnectLog({ level: "error", message });
    },
});
if (fileShareMountpoint) {
    void fileShare.start();
} else {
    pushConnectLog({ level: "error", message: "文件共享需要 XDG_RUNTIME_DIR" });
}

function drawRemoteFrame(canvas: HTMLCanvasElement, frame: RemoteWindowFrame): void {
    const width = frame.width;
    const height = frame.height;
    if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (frame.image instanceof ImageData) {
        if (frame.image.width === canvas.width && frame.image.height === canvas.height) {
            ctx.putImageData(frame.image, 0, 0);
        } else {
            // raw 回退帧尺寸和画布不一致时先放进临时画布再缩放；复用画布避免每帧分配
            if (
                !rawFrameCanvas ||
                rawFrameCanvas.width !== frame.image.width ||
                rawFrameCanvas.height !== frame.image.height
            ) {
                rawFrameCanvas = new OffscreenCanvas(frame.image.width, frame.image.height);
            }
            rawFrameCanvas.getContext("2d")?.putImageData(frame.image, 0, 0);
            ctx.drawImage(rawFrameCanvas, 0, 0, canvas.width, canvas.height);
        }
        return;
    }
    // 解码画布直接 drawImage，避免每帧 getImageData/putImageData 全帧回读
    ctx.drawImage(frame.image, 0, 0, canvas.width, canvas.height);
}

/** raw 回退帧尺寸和画布不一致时的中转画布；复用避免每帧分配 */
let rawFrameCanvas: OffscreenCanvas | undefined;

/** 待拉取远端窗口：占一张虚拟屏，尺寸/状态跟随源窗口，位置和本机交互都不由它决定 */
type PendingRemoteMask = {
    key: string;
    id: string;
    handle: InternalWindowHandle;
    remote: RemoteWindow;
    el: ElType<HTMLDivElement>;
    contentEl: ElType<HTMLElement>;
    titlebar: ElType<HTMLElement>;
    /** 桌面标题栏上的标题（含设备名） */
    frameTitleEl: ElType<HTMLElement>;
    /** 信息卡里的源窗口标题 */
    titleEl: ElType<HTMLElement>;
    deviceEl: ElType<HTMLElement>;
    sizeEl: ElType<HTMLElement>;
    /**
     * 远程图标启动的占位卡（合成 key、还没对应真实窗口）：
     * 文案是"正在启动应用…"，不随窗口列表回收，被首窗到达的原地替换接手。
     */
    launch?: boolean;
    /** 普通状态外框；最大化/全屏回来后回到这里 */
    normalBox: WindowBox;
    mode: MirrorMode;
    /** 元数据变化时重算外框、状态和文字 */
    sync(): void;
};

const pendingRemoteMasks = new Map<string, PendingRemoteMask>();
const pendingRemoteMaskByWindowId = new Map<MWinId, PendingRemoteMask>();

function pendingRemoteWindowId(key: string) {
    return `remote-pending:${key}`;
}

function pendingRemoteLayoutSpec(remote: RemoteWindow): WindowLayoutSpec {
    return createWindowLayoutSpec({
        content: {
            width: Math.max(1, remote.window.width),
            height: Math.max(1, remote.window.height),
        },
        scale: uiScale > 0 ? uiScale : 1,
        // 待拉取 mask 是桌面自己的占位窗口，标题栏装饰固定用桌面的，不跟随源窗口
        decorated: true,
        minSize: remote.window.minSize,
        maxSize: remote.window.maxSize,
    });
}

function pendingRemoteMode(remote: RemoteWindow): MirrorMode {
    return remote.window.states.fullscreen ? "fullscreen" : remote.window.states.maximized ? "maximized" : "normal";
}

/** 源窗口尺寸/状态变化后，待拉取 mask 跟着重排；位置只在普通状态保留，不读源窗口位置 */
function syncPendingMaskLayout(mask: PendingRemoteMask, initial?: WindowBox) {
    const spec = pendingRemoteLayoutSpec(mask.remote);
    const content = windowManager.clampContent(spec);
    const normalSpec = { ...spec, content };
    const normalSize = windowManager.outerSize("normal", normalSpec);

    const base = initial ?? mask.normalBox;
    const normalBox = windowManager.clampPosition({
        left: base.left,
        top: base.top,
        width: normalSize.width,
        height: normalSize.height,
    });
    mask.normalBox = normalBox;

    const mode = pendingRemoteMode(mask.remote);
    const target = mode === "normal" ? normalBox : windowManager.box(mode, normalSpec);
    mask.mode = mode;
    const frame = internalWindowFrames.get(mask.id);
    if (frame) {
        writeFrameBox(
            frame,
            Math.round(target.left),
            Math.round(target.top),
            Math.max(1, Math.round(target.width)),
            Math.max(1, Math.round(target.height)),
        );
    } else {
        mask.el.style({
            left: `${Math.round(target.left)}px`,
            top: `${Math.round(target.top)}px`,
            width: `${Math.max(1, Math.round(target.width))}px`,
            height: `${Math.max(1, Math.round(target.height))}px`,
            maxWidth: "none",
            maxHeight: "none",
        });
    }
    const decorated = mode !== "fullscreen";
    mask.el.el.toggleAttribute("data-maximized", mode === "maximized");
    mask.el.el.toggleAttribute("data-fullscreen", mode === "fullscreen");
    mask.contentEl.el.toggleAttribute("data-decorated", decorated);
    mask.contentEl.el.toggleAttribute("data-maximized", mode === "maximized");
    mask.titlebar.style({ display: mode === "fullscreen" ? "none" : "flex" });

    const title = mask.remote.window.title || "未命名窗口";
    const windowTitle = `${mask.remote.deviceName} · ${title}`;
    mask.frameTitleEl.sv(windowTitle);
    mask.titleEl.sv(title);
    overviewWindowBadges.get(mask.id)?.setTitle(windowTitle);
    setInternalWindowTitle(mask.id, windowTitle);
    mask.deviceEl.sv(mask.remote.deviceName);
    mask.sizeEl.sv(
        mask.launch
            ? "正在启动应用…"
            : `${Math.max(1, mask.remote.window.width)} × ${Math.max(1, mask.remote.window.height)} · 待拉取`,
    );
    if (mode !== "normal" || initial) syncFullscreenChrome(false);
}

function createPendingRemoteMask(
    remote: RemoteWindow,
    screen?: ViewScreen,
    initialBox?: WindowBox,
    op?: { launch?: boolean; onCancel?: () => void },
): PendingRemoteMask | undefined {
    const id = pendingRemoteWindowId(remote.key);
    const existing = pendingRemoteMasks.get(remote.key);
    if (existing) {
        existing.remote = remote;
        existing.sync();
        return existing;
    }

    const spec = pendingRemoteLayoutSpec(remote);
    const content = windowManager.clampContent(spec);
    const normalSpec = { ...spec, content };
    const area = windowManager.workArea();
    const normalSize = windowManager.outerSize("normal", normalSpec);
    const normalBox = windowManager.clampPosition({
        left: area.left + Math.max(0, (area.width - normalSize.width) / 2),
        top: area.top + Math.max(0, (area.height - normalSize.height) / 2),
        width: normalSize.width,
        height: normalSize.height,
    });

    const panel = createPendingMaskPanel(
        remote,
        op?.launch ? () => op.onCancel?.() : () => pullRemoteWindow(remote.key),
        op?.launch ? "取消启动" : undefined,
    );

    const icon = view()
        .style({ width: "18px", height: "18px", flexShrink: "0", display: "flex", alignItems: "center" })
        .add(getIconXEl("connect", { size: 18, width: 20, height: 20 }));
    const contentEl = createClientFrameContent({
        title: `${remote.deviceName} · ${remote.window.title}`,
        icon,
        body: panel.body.el,
        layout: "overlay",
        zoomed: true,
        decorated: true,
        controls: false,
        onToggleMaximize: () => {},
        onClose: () => {},
    });

    const launch = op?.launch === true;
    const handle = openInternalWindow({
        id,
        title: `${remote.deviceName} · ${remote.window.title}`,
        icon: getIconXEl("connect", { size: 18, width: 20, height: 20 }),
        width: content.width,
        height: content.height + windowManager.titlebarLogical(spec),
        header: false,
        closeButton: false,
        // 启动占位卡和自动拉取镜像一样占新应用屏（新屏 + 聚焦，出场动画跟着它飞入）；
        // 普通待拉取 mask 占待拉取屏组，不切屏
        pendingRemote: !launch,
        screen,
        content: contentEl,
        center: false,
        overviewBadge: {
            remote: true,
            icon: () => remoteWindowIcon(remote.deviceId, remote.window.appid),
        },
        ...(launch ? {} : { focus: false }),
    });
    if (!handle) return undefined;

    const mask: PendingRemoteMask = {
        key: remote.key,
        id,
        handle,
        remote,
        el: handle.el as ElType<HTMLDivElement>,
        contentEl: contentEl.el,
        titlebar: contentEl.header,
        frameTitleEl: contentEl.title,
        titleEl: panel.title,
        deviceEl: panel.device,
        sizeEl: panel.size,
        ...(op?.launch ? { launch: true } : {}),
        normalBox,
        mode: "normal",
        sync: () => syncPendingMaskLayout(mask),
    };
    pendingRemoteMasks.set(remote.key, mask);
    pendingRemoteMaskByWindowId.set(id, mask);
    syncPendingMaskLayout(mask, initialBox ?? normalBox);
    return mask;
}

function removePendingRemoteMask(key: string): void {
    const mask = pendingRemoteMasks.get(key);
    if (!mask) return;
    pendingRemoteMasks.delete(key);
    pendingRemoteMaskByWindowId.delete(mask.id);
    mask.handle.close();
}

function syncPendingRemoteMasks(): void {
    const remotes = new Map(windowShare.list().map((remote) => [remote.key, remote]));
    // 源窗口关闭或设备断开：待拉取 mask 和镜像一起回收
    for (const [key, remoteMirror] of remoteMirrors) {
        if (remotes.has(key)) continue;
        remoteMirror.handle.close();
    }
    for (const key of [...pendingRemoteMasks.keys()]) {
        // 启动占位卡（合成 key）还没对应真实窗口，不随窗口列表回收；被首窗替换后回到普通规则
        const mask = pendingRemoteMasks.get(key);
        if (mask?.launch && !remotes.has(key)) continue;
        if (!remotes.has(key) || remoteMirrors.has(key)) removePendingRemoteMask(key);
    }
    for (const remote of remotes.values()) {
        if (remoteMirrors.has(remote.key)) continue;
        // 子窗口不建待拉取 mask/不占屏：父镜像存在时开成子镜像，否则等父拉取时整棵带出
        if (remote.window.parent) {
            const parentKey = `${remote.deviceId}/${remote.window.parent}`;
            if (remoteMirrors.has(parentKey)) pullRemoteWindow(remote.key);
            continue;
        }
        const mask = pendingRemoteMasks.get(remote.key);
        if (mask) {
            mask.remote = remote;
            mask.sync();
        } else {
            createPendingRemoteMask(remote);
        }
    }
}

// ── 远程图标启动 ─────────────────────────────────────────────────────────────────────────────
// 启动台/开始菜单/搜索里的远端应用（互联桥同步的 app.set 条目）：点击后打 launch 自动拉取
// 标记、启动占位卡从图标位起飞（和本地图标启动同一套 launch 动画），并通知属主设备启动。
// 首个匹配窗口到达时占位卡原地替换成镜像（走待拉取 mask 的替换路径），后续窗口由 pull
// 标记接力自动拉取。

/** 互联桥同步来的远端应用条目 */
type RemoteAppEntry = {
    /** user registry 里的全网唯一 id（`设备/桌面文件`） */
    id: string;
    deviceId: string;
    /** 属主设备上的 desktopFile */
    uid: string;
    item: UserRegistrySchema["app[].set[]"];
};

/** 远端应用条目：排在本地应用之后、按名称混排（不做设备区分） */
function listRemoteApps(): RemoteAppEntry[] {
    const out: RemoteAppEntry[] = [];
    // 直接扫 item key：列表键由互联桥维护顺序，条目本身才是真相（离线条目也会留下）
    for (const key of userRegistry.keys()) {
        if (!key.startsWith("app.")) continue;
        const marker = ".set.";
        const markerIndex = key.indexOf(marker, "app.".length);
        if (markerIndex === -1) continue;
        const deviceId = key.slice("app.".length, markerIndex);
        const entryId = key.slice(markerIndex + marker.length);
        const parsed = parseUserId(entryId);
        if (!parsed || parsed.deviceId !== deviceId || parsed.deviceId === localDeviceId) continue;
        const item = userRegistry.peek(key as "app[].set[]");
        if (!item) continue;
        out.push({ id: entryId, deviceId: parsed.deviceId, uid: parsed.localId, item });
    }
    out.sort((a, b) => (a.item.nameLocal || a.item.name).localeCompare(b.item.nameLocal || b.item.name));
    return out;
}

/** 远端应用图标：本地主题解析不到时向属主设备要原图（互联桥里缓存） */
async function remoteAppIconSource(entry: RemoteAppEntry, size = 64): Promise<string | undefined> {
    try {
        return await interconnectBridge.fetchAppIcon(entry.deviceId, entry.uid, size);
    } catch {
        return undefined;
    }
}

/**
 * 远端窗口的窗口图标：先按设备 + appid 找同步过来的远端应用条目（和启动台格子同一套解析），
 * 找不到再退回本机安装的同名应用。都拿不到时角标只显示连接图标。
 */
async function remoteWindowIcon(deviceId: string, appid: string): Promise<string | undefined> {
    if (!appid) return undefined;
    const theme = setting.get("icon.theme");
    const entry = listRemoteApps().find(
        (item) => item.deviceId === deviceId && normAppId(item.uid) === normAppId(appid),
    );
    if (entry) {
        const local = await MSysApi.getDesktopIcon(entry.item.icon, { theme }).catch(() => undefined);
        if (local) return local;
        return remoteAppIconSource(entry);
    }
    const app = await desktopApp(appid).catch(() => undefined);
    if (!app?.icon) return undefined;
    return (await MSysApi.getDesktopIcon(app.icon, { theme }).catch(() => undefined)) || undefined;
}

/** 远端条目 → 应用格子数据；desktopFile 用完整 remote id，保证格子标识唯一 */
function remoteAppTileEntry(entry: RemoteAppEntry): AppTileEntry {
    return {
        desktopFile: entry.id,
        name: entry.item.name,
        nameLocal: entry.item.nameLocal || entry.item.name,
        icon: entry.item.icon,
        ...(entry.item.actions?.length ? { actions: entry.item.actions } : {}),
        remote: entry,
    };
}

/** 启动占位卡：等首窗到达后原地替换成镜像；超时（启动失败/太慢）随标记一起回收 */
type LaunchPlaceholder = {
    /** 占位卡在 pendingRemoteMasks 里的合成 key */
    key: string;
    /** 占位卡窗口 id */
    id: string;
    mask: PendingRemoteMask;
    cancelMark: () => void;
    timer: ReturnType<typeof setTimeout>;
};

const LAUNCH_PLACEHOLDER_TIMEOUT = 60_000;
const launchPlaceholders = new Map<string, LaunchPlaceholder>();
let launchPlaceholderSeq = 0;

function launchPlaceholderKey(deviceId: string, appId: string): string {
    return `${deviceId}|${normAppId(appId)}`;
}

function closeLaunchPlaceholder(pkey: string): void {
    const placeholder = launchPlaceholders.get(pkey);
    if (!placeholder) return;
    launchPlaceholders.delete(pkey);
    clearTimeout(placeholder.timer);
    placeholder.cancelMark();
    placeholder.mask.handle.close();
}

/** 首个匹配窗口到达：消费占位（标记、计时一并收掉），交给原地替换 */
function takeLaunchPlaceholder(remote: RemoteWindow): LaunchPlaceholder | undefined {
    const pkey = launchPlaceholderKey(remote.deviceId, remote.window.appid);
    const placeholder = launchPlaceholders.get(pkey);
    if (!placeholder) return undefined;
    launchPlaceholders.delete(pkey);
    clearTimeout(placeholder.timer);
    placeholder.cancelMark();
    return placeholder;
}

/**
 * 占位卡顶替真实窗口的待拉取身份：pullRemoteWindow 的原地替换路径直接接手
 * （保留占位所在屏和视觉中心，只把尺寸换成源窗口尺寸）。
 */
function adoptLaunchPlaceholder(placeholder: LaunchPlaceholder, remote: RemoteWindow): void {
    const mask = placeholder.mask;
    pendingRemoteMasks.delete(mask.key);
    mask.key = remote.key;
    mask.remote = remote;
    mask.launch = undefined;
    pendingRemoteMasks.set(remote.key, mask);
    // 占位被首窗接手时 launch 标记已经取消；先登记 pull 跟踪，首窗在拉取落定前
    // 就被应用换掉（splash → 主窗）时，后续窗口仍能自动拉取
    windowShare.trackPulledWindow(remote.key);
    const center = {
        x: mask.normalBox.left + mask.normalBox.width / 2,
        y: mask.normalBox.top + mask.normalBox.height / 2,
    };
    const spec = pendingRemoteLayoutSpec(remote);
    const content = windowManager.clampContent(spec);
    const normalSize = windowManager.outerSize("normal", { ...spec, content });
    syncPendingMaskLayout(
        mask,
        windowManager.clampPosition({
            left: center.x - normalSize.width / 2,
            top: center.y - normalSize.height / 2,
            width: normalSize.width,
            height: normalSize.height,
        }),
    );
}

/** launch 飞行归启动槽所有，中途换内容会掐断飞行：落定后再收尾 */
function whenLaunchSettled(winid: MWinId, cb: () => void): void {
    const frame = internalWindowFrames.get(winid);
    if (!frame) return;
    if (!frame.launching) {
        cb();
        return;
    }
    const timer = setInterval(() => {
        const current = internalWindowFrames.get(winid);
        // 占位卡被关掉：放弃替换
        if (!current) {
            clearInterval(timer);
            return;
        }
        if (current.launching) return;
        clearInterval(timer);
        cb();
    }, 60);
}

/**
 * 远程图标启动：打 launch 自动拉取标记 → 启动占位卡从图标位起飞 → 通知属主设备启动。
 * 窗口到达后占位卡原地替换成镜像（见 onAutoPull），失败/超时占位卡随标记回收。
 * `actionId` 是 `.desktop` 快捷动作：属主设备执行对应 Exec，占位和自动拉取仍按应用算。
 */
function createRemoteLaunchPlaceholder(
    deviceId: string,
    appId: string,
    name: string,
    source?: { rect?: LaunchRect; iconSrc?: string },
): boolean {
    const pkey = launchPlaceholderKey(deviceId, appId);
    // 重复点击：旧占位换新（第二次点击表达"再启动一次"）
    closeLaunchPlaceholder(pkey);
    const rect = source?.rect;
    const cancelMark = windowShare.markAutoPull({
        deviceId,
        appId,
        source: "launch",
        ...(rect ? { origin: rect } : {}),
    });
    const remote: RemoteWindow = {
        key: `${deviceId}/launch:${++launchPlaceholderSeq}`,
        deviceId,
        deviceName: deviceNameOf(deviceId),
        window: {
            id: `launch:${launchPlaceholderSeq}`,
            clientId: "",
            parent: "",
            modal: false,
            title: name,
            appid: appId,
            decorated: true,
            width: DEFAULT_WINDOW_WIDTH,
            height: DEFAULT_WINDOW_HEIGHT,
            states: { maximized: false, fullscreen: false },
            minSize: { width: 0, height: 0 },
            maxSize: { width: 0, height: 0 },
        },
    };
    const mask = createPendingRemoteMask(remote, undefined, undefined, {
        launch: true,
        onCancel: () => closeLaunchPlaceholder(pkey),
    });
    if (!mask) {
        cancelMark();
        return false;
    }
    // 出场和本地图标启动同一套 launch 动画：从图标位起飞、落点=占位卡的居中盒；
    // 内容（启动卡）一开始就完整，不盖 launch 白 mask
    const frame = internalWindowFrames.get(mask.id);
    const screen = viewData.screenOf(mask.id);
    if (frame && screen) {
        beginTopLevelLaunch(frame, {
            name,
            appid: appId,
            content: { width: mask.normalBox.width, height: mask.normalBox.height },
            screen,
            to: mask.normalBox,
            ...(rect ? { from: rect } : {}),
            bare: true,
        });
    }
    launchPlaceholders.set(pkey, {
        key: remote.key,
        id: mask.id,
        mask,
        cancelMark,
        timer: setTimeout(() => closeLaunchPlaceholder(pkey), LAUNCH_PLACEHOLDER_TIMEOUT),
    });
    return true;
}

/**
 * 远程图标启动：打 launch 自动拉取标记 → 启动占位卡从图标位起飞 → 通知属主设备启动。
 * 窗口到达后占位卡原地替换成镜像（见 onAutoPull），失败/超时占位卡随标记回收。
 * `actionId` 是 `.desktop` 快捷动作：属主设备执行对应 Exec，占位和自动拉取仍按应用算。
 */
function launchRemoteApp(
    entry: RemoteAppEntry,
    source?: { rect?: LaunchRect; iconSrc?: string },
    actionId?: string,
): void {
    const name = entry.item.nameLocal || entry.item.name;
    if (!createRemoteLaunchPlaceholder(entry.deviceId, entry.uid, name, source)) return;
    // 通知属主设备启动该应用（或它的某个快捷动作）；窗口到达后由 launch 标记接走
    void userRegistry.get(userRegistry.buildVarId("app[].set[].launch", ["*", entry.id])).set?.(actionId ?? true);
}

/** 拉取后的远端窗口：本地镜像 + "新显示器"尺寸同步 */
type MirrorMode = WindowState;

type RemoteMirror = {
    key: string;
    handle: InternalWindowHandle;
    el: ElType<HTMLDivElement>;
    header: HTMLElement | null;
    display: RemoteDisplay;
    /** 外框动画状态；模式切换和恢复都走同一条盒动画路径 */
    box: WindowBoxState;
    /** 普通模式下最近一次源窗口提交的内容逻辑尺寸 */
    committed: { width: number; height: number };
    /** restore 盒保存时的 uiScale；界面缩放后按比例换算 */
    layoutScale: number;
    maximized: boolean;
    fullscreen: boolean;
    restore: WindowBox;
    maximize(): void;
    restoreLayout(): void;
    toggleFullscreen(): void;
    syncFullscreen(): void;
    syncMaximized(): void;
    /** 源窗口列表更新：普通模式下把窗口提交的尺寸落成外框 */
    syncWindowInfo(): void;
    /** 界面缩放变化：按逻辑尺寸重算视觉外框 */
    syncScale(): void;
    beginMove(): void;
    applyState(state: { maximized: boolean; fullscreen: boolean }): void;
    /** 镜像内容区在视口里的位置和缩放；输入法候选窗跟着源窗口的光标走 */
    imeFrame(): ImeWindowFrame | undefined;
};

const remoteMirrors = new Map<string, RemoteMirror>();
const remoteMirrorByWindowId = new Map<MWinId, RemoteMirror>();
/** 源窗口最近一次的光标；指针停在镜像内容上时覆盖桌面光标 */
const remoteCursorStates = new Map<string, SharedWindowCursor>();

/** 指针当前是否停在远端镜像内容上，是则用源窗口的光标替换桌面光标 */
function syncRemoteCursor() {
    // 没有共享窗口在跟随就不做命中检测（省掉每次指针移动一次 elementFromPoint）
    if (remoteCursorStates.size === 0) {
        cursor.setRemoteCursor(undefined);
        return;
    }
    // 手势/缩放期间归属口径冻结，镜像光标也不重判
    if (viewData.gestureActive || resizingWindowId !== undefined) return;
    const target = document.elementFromPoint(mousePos.x, mousePos.y);
    const host = target instanceof Element ? target.closest<HTMLElement>("[data-remote-cursor]") : undefined;
    const key = host?.dataset.remoteCursor;
    const state = key === undefined ? undefined : remoteCursorStates.get(key);
    cursor.setRemoteCursor(
        state === undefined
            ? undefined
            : state.kind === "hidden"
              ? { type: "hidden" }
              : { type: "shape", shape: state.shape || "default" },
    );
}

remoteImeTargetOf = (id) => {
    const mirror = remoteMirrorByWindowId.get(id);
    if (!mirror) return undefined;
    return {
        key: mirror.key,
        frame: mirror.imeFrame,
        focus: () => windowShare.input(mirror.key, { type: "focus" }),
        blur: () => windowShare.input(mirror.key, { type: "blur" }),
    };
};

function pullRemoteWindow(key: string, auto = false): void {
    const remote = windowShare.get(key);
    if (!remote) return;
    const id = `remote-window:${key}`;
    if (internalWindows.has(id)) {
        jump2Win(id);
        return;
    }
    const pendingMask = pendingRemoteMasks.get(key);
    const pendingScreen = pendingMask ? viewData.screenOf(pendingMask.id) : undefined;
    // 子窗口（对话框）：不建待拉取 mask/不占屏，挂到父镜像上；父拉取时整棵子树一起开
    const parentMirrorWinId = remote.window.parent
        ? `remote-window:${remote.deviceId}/${remote.window.parent}`
        : undefined;
    const childOf = parentMirrorWinId && internalWindows.has(parentMirrorWinId) ? parentMirrorWinId : undefined;
    // 父镜像还在出场飞行：等落定再挂子镜像（摆位/起飞都按父窗中心算，中途会跟着飞歪）
    if (childOf && internalWindowFrames.get(childOf)?.launching) {
        pullChildAfterParentSettled(key, childOf);
        return;
    }
    // 自动拉取（以及后台屏上的子窗口）不上前台：占后台屏、不切屏、不聚焦、不播出场动画
    const background = childOf === undefined ? auto : viewData.screenOf(childOf)?.background === true;

    // 源窗口按接收方的窗口管理重排：内容尺寸来自源窗口，可用区/最大化/全屏限制由 windowManager 统一给出。
    const layoutSpec = (content: WindowSize, nextScale = uiScale > 0 ? uiScale : 1): WindowLayoutSpec =>
        createWindowLayoutSpec({
            content,
            scale: nextScale,
            decorated: remote.window.decorated,
            minSize: remote.window.minSize,
            maxSize: remote.window.maxSize,
        });
    /** 源窗口的普通内容尺寸；超过接收方限制的部分由窗口管理夹住 */
    const startContent = windowManager.clampContent(
        layoutSpec({ width: Math.max(1, remote.window.width), height: Math.max(1, remote.window.height) }),
    );
    /** 源窗口当前是最大化/全屏时，镜像按同样的状态打开 */
    const initialMode: MirrorMode = remote.window.states.fullscreen
        ? "fullscreen"
        : remote.window.states.maximized
          ? "maximized"
          : "normal";
    const initialContent = windowManager.content(initialMode, layoutSpec(startContent));
    // 原地拉取：保留 mask 所在的屏和位置，只把尺寸换成源窗口当前尺寸
    const initialNormalSize = windowManager.outerSize("normal", layoutSpec(startContent));
    const initialNormalBox = pendingMask
        ? windowManager.clampPosition({
              left: pendingMask.normalBox.left,
              top: pendingMask.normalBox.top,
              width: initialNormalSize.width,
              height: initialNormalSize.height,
          })
        : auto
          ? {
                // 自动拉取没有 mask 给位置：和无来源直建窗口一样落在自动居中
                ...windowCenterManager.centeredPosition(initialNormalSize.width, initialNormalSize.height),
                width: initialNormalSize.width,
                height: initialNormalSize.height,
            }
          : undefined;

    let offFrame = () => {};
    let canvas: HTMLCanvasElement | undefined;
    let imeFrame: () => ImeWindowFrame | undefined = () => undefined;
    let contentEl: ElType<HTMLElement> | undefined;
    let titleEl: ElType<HTMLElement> | undefined;
    /** 远端 deco canvas 的内容体：挂到镜像 frame 的几何轴上跟随内容区 */
    let remoteBodyEl: HTMLElement | undefined;
    let handle: InternalWindowHandle | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let pendingRequest: RemoteDisplay | undefined;
    /** 打开/恢复时桌面先定盒，等源端按请求重排；这段时间忽略在途的旧元数据 */
    let metadataSuppressUntil = 0;
    let mirror: RemoteMirror;
    /**
     * 镜像的几何轴和窗口语义：镜像是预构建内容，外框写入照样走内部窗口 frame 的几何轴
     * 广播给内容层（远端 deco canvas），装饰归属/状态记在 frame 的语义里。
     */
    let mirrorFrame: InternalWindowFrame;
    let mirrorSemantic: WindowSemantic;
    let mirrorBoxSource: FrameBoxSource;
    const display: RemoteDisplay = {
        width: initialContent.width,
        height: initialContent.height,
        scale: layoutSpec(startContent).scale,
        maximized: initialMode === "maximized",
        fullscreen: initialMode === "fullscreen",
    };

    const requestClose = () => {
        windowShare.closeRemote(key);
        handle?.close();
    };

    const currentMode = (): MirrorMode =>
        mirror.fullscreen ? "fullscreen" : mirror.maximized ? "maximized" : "normal";

    /** 当前外框。初始 root 可能是 calc()，读不到内联 px 时退回 offset。 */
    const mirrorBoxNow = (): WindowBox | undefined => {
        if (!mirror) return undefined;
        const el = mirror.el.el;
        const styled = currentWindowBox(el);
        if (styled) return styled;
        return { left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
    };

    const writeMirrorBox = (box: WindowBox, phase: FrameBoxPhase = "settled") => {
        if (!mirror) return;
        const target = {
            left: Math.round(box.left),
            top: Math.round(box.top),
            width: Math.max(1, Math.round(box.width)),
            height: Math.max(1, Math.round(box.height)),
        };
        // 外框走几何轴广播：远端 deco canvas 等内容按内容区跟随；
        // contentOwned 的写入端会放开工具栏占位的尺寸夹取（全屏/最大化盖满输出）
        mirrorBoxSource.write(target, phase);
    };

    const mirrorBoxHost: WindowBoxHost = {
        handle: id,
        current: mirrorBoxNow,
        write: (box) => writeMirrorBox(box, "transition"),
    };

    /** 视觉外框 → 源窗口内容逻辑尺寸（不含标题栏） */
    const logicalContentForBox = (box: WindowBox, mode: MirrorMode) =>
        windowManager.contentFromBox(mode, box, layoutSpec(mirror.committed));

    /** 源窗口内容逻辑尺寸 → 视觉外框尺寸（不含位置） */
    const contentBoxSize = (width: number, height: number, mode: MirrorMode) =>
        windowManager.outerSize(mode, layoutSpec({ width, height }));

    const displayForBox = (box: WindowBox, mode: MirrorMode): RemoteDisplay => {
        const logical = logicalContentForBox(box, mode);
        return {
            width: logical.width,
            height: logical.height,
            scale: uiScale > 0 ? uiScale : 1,
            maximized: mode === "maximized",
            fullscreen: mode === "fullscreen",
        };
    };

    /**
     * 向源端发一次“新显示器”请求。这里只更新请求状态，不写外框：
     * 外框等源窗口自己的 commit（window.list 的 width/height）。
     */
    const requestRemoteDisplay = (next: RemoteDisplay) => {
        if (!mirror) return;
        const normalized: RemoteDisplay = {
            width: Math.max(1, Math.round(next.width)),
            height: Math.max(1, Math.round(next.height)),
            scale: next.scale > 0 ? next.scale : 1,
            maximized: next.maximized === true,
            fullscreen: next.fullscreen === true,
        };
        if (
            normalized.width === mirror.display.width &&
            normalized.height === mirror.display.height &&
            normalized.scale === mirror.display.scale &&
            normalized.maximized === mirror.display.maximized &&
            normalized.fullscreen === mirror.display.fullscreen
        ) {
            return;
        }
        mirror.display = normalized;
        windowShare.move(key, normalized);
    };

    /** 拖拽期间合并请求，避免每个 pointermove 都让源端重排/重编码 */
    const queueDisplayRequest = (next: RemoteDisplay) => {
        pendingRequest = next;
        if (requestTimer !== undefined) return;
        requestTimer = setTimeout(() => {
            requestTimer = undefined;
            const request = pendingRequest;
            pendingRequest = undefined;
            if (request) requestRemoteDisplay(request);
        }, 90);
    };

    const flushDisplayRequest = () => {
        if (requestTimer !== undefined) {
            clearTimeout(requestTimer);
            requestTimer = undefined;
        }
        const request = pendingRequest;
        pendingRequest = undefined;
        if (request) requestRemoteDisplay(request);
    };

    const cancelDisplayRequest = () => {
        if (requestTimer !== undefined) {
            clearTimeout(requestTimer);
            requestTimer = undefined;
        }
        pendingRequest = undefined;
    };

    const targetBoxForMode = (mode: MirrorMode): WindowBox => {
        if (mode === "normal") return { ...mirror.restore };
        return windowManager.box(mode, layoutSpec(mirror.committed));
    };

    const applyMirrorChrome = (mode: MirrorMode) => {
        if (!mirror) return;
        if (mirror.header) mirror.header.style.display = mode === "fullscreen" ? "none" : "flex";
        mirror.el.el.toggleAttribute("data-fullscreen", mode === "fullscreen");
        // 远端窗口的装饰属于 content：最大化/全屏和本地窗口一样收掉圆角/阴影
        contentEl?.el.toggleAttribute("data-decorated", remote.window.decorated && mode !== "fullscreen");
        contentEl?.el.toggleAttribute("data-maximized", mode === "maximized");
        for (const control of mirror.el.el.querySelectorAll<HTMLElement>("[data-desktop-ui='window-control']")) {
            control.style.display = mode === "fullscreen" ? "none" : "flex";
        }
    };

    /**
     * 桌面侧的盒 commit：模式切换/恢复/界面缩放直接写（或动画写）外框。
     * 拖拽不走这里；拖拽只发请求，等源窗口的 commit。
     */
    const applyLayout = (
        mode: MirrorMode,
        options: { animate?: boolean; request?: boolean; suppressMetadata?: boolean } = {},
    ) => {
        if (!mirror) return;
        const target = targetBoxForMode(mode);
        applyMirrorChrome(mode);
        const state = mirror.box;
        if (state.gear) {
            state.target = { ...target };
            state.centered = false;
            retargetWindowBoxTransition(mirrorBoxHost, state);
        } else {
            const from = mirrorBoxNow();
            const changed =
                !from ||
                Math.abs(from.left - target.left) > 0.5 ||
                Math.abs(from.top - target.top) > 0.5 ||
                Math.abs(from.width - target.width) > 0.5 ||
                Math.abs(from.height - target.height) > 0.5;
            if (options.animate === true && changed) {
                startWindowBoxTransition(mirrorBoxHost, state, target, {
                    centered: false,
                    onFinish: () => {
                        if (mode === "normal" && mirror) mirror.restore = { ...target };
                    },
                });
            } else {
                writeMirrorBox(target);
                if (mode === "normal") mirror.restore = { ...target };
            }
        }
        if (options.request !== false) {
            cancelDisplayRequest();
            requestRemoteDisplay(displayForBox(target, mode));
        }
        if (options.suppressMetadata && mode === "normal") {
            metadataSuppressUntil = performance.now() + 600;
        }
    };

    const saveLayout = () => {
        if (!mirror) return;
        const box = mirrorBoxNow();
        if (!box) return;
        mirror.restore = { ...box };
        mirror.layoutScale = uiScale > 0 ? uiScale : 1;
        mirror.committed = logicalContentForBox(box, "normal");
    };

    /**
     * 镜像窗口的唯一模式切换入口。进入最大化/全屏前记下普通尺寸，
     * 从全屏退出到最大化时保留最大化的记忆；盒动画统一走 WindowBoxState。
     */
    const setMode = (next: MirrorMode, options: { animate?: boolean; preserveMaximized?: boolean } = {}) => {
        if (!mirror) return;
        const previous = currentMode();
        if (previous === next) return;
        if (next !== "normal" && previous === "normal") {
            saveLayout();
            windowCenterManager.pauseCentering(id);
        }
        mirror.fullscreen = next === "fullscreen";
        mirror.maximized =
            next === "maximized" || (next === "fullscreen" && options.preserveMaximized === true && mirror.maximized);
        // 状态同步进窗口语义：全屏收掉服务器标题栏，内容区顶边跟着变
        mirrorSemantic.fullscreen = mirror.fullscreen;
        mirrorSemantic.maximized = mirror.maximized;
        handle?.setMaximized?.(mirror.maximized);
        applyLayout(next, {
            animate: options.animate === true,
            request: true,
            suppressMetadata: next === "normal",
        });
        syncFullscreenChrome(options.animate === true);
    };

    const toggleMaximize = () => {
        if (!mirror) return;
        if (mirror.maximized || mirror.fullscreen) mirror.restoreLayout();
        else mirror.maximize();
    };

    const remoteContent: ClientFrameContent = (() => {
        const body = view().style({
            // 远端 deco canvas 的内容区由跟盒行为按内容几何摆放（zoom 子树里用逻辑坐标）
            position: "absolute",
            left: "0",
            top: "0",
        });
        remoteBodyEl = body.el;
        // fit 会把外框动画/源端尺寸延迟暴露成变化的背景，统一拉伸铺满。
        const canvasEl = ele("canvas").style({
            width: "100%",
            height: "100%",
            display: "block",
            objectFit: "fill",
        });
        // 指针在镜像内容上时，用源窗口转发过来的光标
        canvasEl.el.dataset.remoteCursor = key;
        canvasEl.addInto(body);
        canvas = canvasEl.el;
        // 首帧前的拉取等待页：和待拉取 mask 同构的浅色信息卡，首帧到达瞬时替换；
        // 之后 body 不专门画背景，由 canvas 铺满。
        const hint = createPullWaitingPanel(remote).body.addInto(body);

        const remotePoint = (e: PointerEvent) => {
            const c = canvas;
            if (!c) return undefined;
            const rect = c.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return undefined;
            // fill：整个 canvas 盒就是内容区，归一化坐标直接映射回源窗口逻辑尺寸。
            const nx = (e.clientX - rect.left) / rect.width;
            const ny = (e.clientY - rect.top) / rect.height;
            if (nx < 0 || ny < 0 || nx > 1 || ny > 1) return undefined;
            return {
                x: nx * remote.window.width,
                y: ny * remote.window.height,
            };
        };

        let pointerDown = false;
        let lastPoint: { x: number; y: number } | undefined;
        canvasEl.on("pointerdown", (e) => {
            if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
            const point = remotePoint(e);
            if (!point) return;
            pointerDown = true;
            lastPoint = point;
            canvas?.setPointerCapture(e.pointerId);
            viewData.focusWin(id);
            // 点了窗口：源端的文本焦点和光标都可能变了，下一次按键重新查询
            ime?.pointerDown();
            windowShare.invalidateTextInput(key);
            windowShare.input(key, { type: "pointer", phase: "down", ...point, button: e.button });
            e.preventDefault();
        });
        canvasEl.on("pointermove", (e) => {
            const point = remotePoint(e);
            if (!point) return;
            lastPoint = point;
            windowShare.input(key, {
                type: "pointer",
                phase: "move",
                ...point,
                button: pointerDown ? e.button : 0,
            });
        });
        const releasePointer = (e: PointerEvent) => {
            const point = remotePoint(e) ?? lastPoint;
            if (point) windowShare.input(key, { type: "pointer", phase: "up", ...point, button: e.button });
            lastPoint = undefined;
            pointerDown = false;
            if (canvas?.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        };
        canvasEl.on("pointerup", releasePointer);
        canvasEl.on("pointercancel", releasePointer);
        canvasEl.on("wheel", (e) => {
            e.preventDefault();
            const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1;
            windowShare.input(key, {
                type: "scroll",
                deltaX: e.deltaX * unit,
                deltaY: e.deltaY * unit,
                source: "wheel",
            });
        });

        const showFrame = (frame: RemoteWindowFrame) => {
            drawRemoteFrame(canvasEl.el, frame);
            hint.style({ display: "none" });
            // TODO: 盒尺寸已经变化（例如最大化）但源端不再提交匹配尺寸的帧时，
            // 旧帧会一直按 fill 拉伸。现在接受这个行为，不在这里做超时/占位处理。
        };
        const initial = windowShare.getFrame(key);
        if (initial) showFrame(initial);
        offFrame = windowShare.onFrame((frame) => {
            if (frame.key === key) showFrame(frame);
        });

        imeFrame = (): ImeWindowFrame | undefined => {
            const el = canvas;
            if (!el) return undefined;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return undefined;
            // fill：画面区域就是 canvas 盒。稳态下盒和源窗口比例一致；
            // 只有在外框动画/尺寸延迟期间 X/Y 缩放才可能不同，先用宽度缩放定位。
            const logicalW = Math.max(1, remote.window.width);
            return {
                left: rect.left,
                top: rect.top,
                width: rect.width,
                height: rect.height,
                scale: rect.width / logicalW,
                offsetX: 0,
                offsetY: 0,
            };
        };

        // 服务端装饰的镜像由桌面画标题栏：先用连接图标兜底，应用图标解析到后替换
        const icon = view()
            .style({
                width: "18px",
                height: "18px",
                flexShrink: "0",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
            })
            .add(getIconXEl("connect", { size: 18, width: 20, height: 20 }));
        void remoteWindowIcon(remote.deviceId, remote.window.appid)
            .then((src) => {
                if (!src) return;
                icon.clear().add(
                    image(src, remote.window.title).style({
                        width: "100%",
                        height: "100%",
                        objectFit: "contain",
                    }),
                );
            })
            .catch(() => {});
        const content = createClientFrameContent({
            title: remote.window.title,
            icon,
            body: body.el,
            layout: "column",
            decorated: remote.window.decorated,
            onToggleMaximize: toggleMaximize,
            onClose: requestClose,
        });
        contentEl = content.el;
        titleEl = content.title;
        return { ...content, dispose: () => offFrame() };
    })();

    // 自动拉取的顶层窗口先占一张后台屏：不打断当前屏，也不播出场动画
    const backgroundScreen = background && childOf === undefined ? viewData.addBackgroundWindowScreen(id) : undefined;

    handle = openInternalWindow({
        id,
        title: `${remote.deviceName} · ${remote.window.title}`,
        icon: getIconXEl("connect", { size: 18, width: 20, height: 20 }),
        width: startContent.width,
        height: startContent.height + windowManager.titlebarLogical(layoutSpec(startContent)),
        header: false,
        closeButton: false,
        // 远程镜像自带出场（待拉取 mask 原地替换），不走统一 frame 启动
        launch: false,
        clientTitlebar: remote.window.decorated,
        // 子镜像挂父镜像：不占屏、摆位/起飞跟本地对话框同一套
        ...(childOf ? { parent: childOf, modal: remote.window.modal } : {}),
        screen: backgroundScreen ?? pendingScreen,
        ...(background ? { background: true, focus: false } : {}),
        overviewBadge: {
            remote: true,
            icon: () => remoteWindowIcon(remote.deviceId, remote.window.appid),
        },
        onToggleMaximize: toggleMaximize,
        onRequestClose: requestClose,
        onOverviewClose: requestClose,
        content: remoteContent,
        onClose: () => {
            // 父镜像收掉：子镜像跟着收（关闭/退订/被接管同一口径）
            closeChildMirrors(id);
            cancelDisplayRequest();
            windowResizeAdapters.delete(id);
            windowStateAdapters.delete(id);
            if (mirror) cancelWindowBoxTransition(mirror.box);
            offFrame();
            remoteCursorStates.delete(key);
            syncRemoteCursor();
            if (mirror?.fullscreen) {
                mirror.fullscreen = false;
                syncFullscreenChrome(false);
            }
            remoteMirrorByWindowId.delete(id);
            remoteMirrors.delete(key);
            // 取消订阅/被其他设备接管会先显式 release/abandon；
            // 关闭源窗口或源端断开时窗口会从列表消失，这里只做本地回收。
        },
    });

    if (!handle) {
        return;
    }

    const rootEl = handle.el as ElType<HTMLDivElement>;
    // 预构建内容也走内部窗口 frame：几何轴/语义/盒动画都用它的，不再另起一套
    const frame = internalWindowFrames.get(id);
    if (!frame) return;
    mirrorFrame = frame;
    mirrorSemantic = frame.semantic;
    mirrorBoxSource = frame.boxSource;
    mirror = {
        key,
        handle,
        el: rootEl,
        header: rootEl.el.querySelector<HTMLElement>("[data-internal-window-header]"),
        display,
        box: frame.box,
        committed: { width: startContent.width, height: startContent.height },
        layoutScale: layoutSpec(startContent).scale,
        maximized: initialMode === "maximized",
        fullscreen: initialMode === "fullscreen",
        restore: initialNormalBox ?? {
            left: rootEl.el.offsetLeft,
            top: rootEl.el.offsetTop,
            width: rootEl.el.offsetWidth,
            height: rootEl.el.offsetHeight,
        },
        maximize: () => {
            setMode("maximized", { animate: true });
        },
        restoreLayout: () => {
            setMode(mirror.fullscreen && mirror.maximized ? "maximized" : "normal", { animate: true });
        },
        toggleFullscreen: () => {
            const next: MirrorMode = mirror.fullscreen ? (mirror.maximized ? "maximized" : "normal") : "fullscreen";
            setMode(next, { animate: true, preserveMaximized: true });
        },
        syncFullscreen: () => {
            if (!mirror.fullscreen) return;
            applyLayout("fullscreen", { animate: false, request: true });
        },
        syncMaximized: () => {
            if (!mirror.maximized || mirror.fullscreen) return;
            applyLayout("maximized", { animate: false, request: true });
        },
        syncWindowInfo: () => {
            if (!mirror) return;
            // 镜像标题栏用源窗口原始标题；预览角标、搜索等仍带设备名
            const windowTitle = `${remote.deviceName} · ${remote.window.title}`;
            titleEl?.sv(remote.window.title);
            overviewWindowBadges.get(id)?.setTitle(windowTitle);
            setInternalWindowTitle(id, windowTitle);
            if (mirror.maximized || mirror.fullscreen) return;
            if (mirror.box.gear) return;
            if (performance.now() < metadataSuppressUntil) return;
            const natural = {
                width: Math.max(1, Math.round(remote.window.width)),
                height: Math.max(1, Math.round(remote.window.height)),
            };
            const content = windowManager.clampContent(layoutSpec(natural));
            if (content.width === mirror.committed.width && content.height === mirror.committed.height) return;
            const from = mirrorBoxNow();
            if (!from) return;
            const size = contentBoxSize(content.width, content.height, "normal");
            const box = { left: from.left, top: from.top, width: size.width, height: size.height };
            mirror.committed = content;
            mirror.layoutScale = uiScale > 0 ? uiScale : 1;
            mirror.restore = { ...box };
            const nextDisplay: RemoteDisplay = {
                width: content.width,
                height: content.height,
                scale: mirror.layoutScale,
                maximized: false,
                fullscreen: false,
            };
            // 源窗口提交的尺寸超过接收方限制时，窗口管理夹住后请源窗口按夹取后的尺寸重排
            if (content.width !== natural.width || content.height !== natural.height) requestRemoteDisplay(nextDisplay);
            mirror.display = nextDisplay;
            writeMirrorBox(box);
        },
        syncScale: () => {
            if (!mirror) return;
            const nextScale = uiScale > 0 ? uiScale : 1;
            if (!mirror.maximized && !mirror.fullscreen) {
                const size = windowManager.outerSize("normal", layoutSpec(mirror.committed, nextScale));
                mirror.restore = {
                    left: mirror.restore.left,
                    top: mirror.restore.top,
                    width: size.width,
                    height: size.height,
                };
            }
            mirror.layoutScale = nextScale;
            applyLayout(currentMode(), { animate: false, request: true });
        },
        applyState: (state) => {
            const next: MirrorMode = state.fullscreen ? "fullscreen" : state.maximized ? "maximized" : "normal";
            setMode(next, { animate: true });
        },
        imeFrame: () => imeFrame(),
        beginMove: () => {
            // 客户端自绘标题栏的拖动通过 window.startMove 转发过来；本地移动镜像窗口
            if (mirror.maximized || mirror.fullscreen) setMode("normal", { animate: false });
            const el = mirror.el.el;
            windowCenterManager.pauseCentering(id);
            const viewScreenId = screenPort.screenIdOf(id);
            const viewScale = Math.max(
                0.01,
                (viewScreenId ? screenPort.visualTransform(viewScreenId) : undefined)?.scale ?? 1,
            );
            const startX = mousePos.x;
            const startY = mousePos.y;
            const origLeft = el.offsetLeft;
            const origTop = el.offsetTop;
            const onMove = (ev: PointerEvent) => {
                const left = Math.round(origLeft + (ev.clientX - startX) / viewScale);
                const top = Math.round(origTop + (ev.clientY - startY) / viewScale);
                const box = mirrorBoxSource.current;
                if (box) {
                    mirrorBoxSource.write({ left, top, width: box.width, height: box.height });
                } else {
                    el.style.left = `${left}px`;
                    el.style.top = `${top}px`;
                }
            };
            const finish = () => {
                window.removeEventListener("pointermove", onMove, true);
                window.removeEventListener("pointerup", finish, true);
                window.removeEventListener("pointercancel", finish, true);
                saveLayout();
            };
            window.addEventListener("pointermove", onMove, true);
            window.addEventListener("pointerup", finish, true);
            window.addEventListener("pointercancel", finish, true);
        },
    };
    remoteMirrors.set(key, mirror);
    remoteMirrorByWindowId.set(id, mirror);
    // 语义记账装饰归属（canvas 之上的服务器标题栏）和状态；几何轴就是 frame 的那条
    mirrorSemantic.appDecorated = remote.window.decorated;
    mirrorSemantic.maximized = mirror.maximized;
    mirrorSemantic.fullscreen = mirror.fullscreen;
    // 远端 deco canvas 是像素内容：zoom 子树里按逻辑坐标贴内容区（标题栏之下），canvas 靠 fill 铺满
    if (remoteBodyEl) {
        const remoteBody = remoteBodyEl;
        mirrorBoxSource.subscribe((box) => {
            const scale = uiScale > 0 ? uiScale : 1;
            const area = mirrorSemantic.contentAreaLogical(
                { left: 0, top: 0, width: box.width / scale, height: box.height / scale },
                scale,
            );
            pack(remoteBody).style({
                top: `${area.top}px`,
                width: `${area.width}px`,
                height: `${area.height}px`,
            });
        });
    }
    windowStateAdapters.set(id, {
        state: () => currentMode(),
        maximize: () => mirror.maximize(),
        toggleMaximize: () => toggleMaximize(),
        toggleFullscreen: () => mirror.toggleFullscreen(),
        restore: () => mirror.restoreLayout(),
        relayout: () => {
            mirror.syncFullscreen();
            mirror.syncMaximized();
        },
    });
    // 源窗口可能已经是最大化/全屏：按源状态打开，尺寸和位置都走窗口管理，只把结果转发给源端。
    handle.setMaximized?.(mirror.maximized);
    applyLayout(initialMode, {
        animate: false,
        request: false,
        suppressMetadata: initialMode === "normal",
    });
    if (initialMode === "fullscreen") syncFullscreenChrome(false);
    windowResizeAdapters.set(id, {
        canResize: () => !mirror.maximized && !mirror.fullscreen && !mirror.box.gear,
        sizeHints: () => ({
            content: mirror.committed,
            scale: uiScale > 0 ? uiScale : 1,
            decorated: remote.window.decorated,
            minSize: remote.window.minSize,
            maxSize: remote.window.maxSize,
        }),
        requestSize: (target) => {
            // 拖拽只产生请求；宽高等源窗口的 commit（window.list 的 width/height）。
            // 用户已经开始拖：之前打开/恢复时的旧元数据抑制不再适用。
            metadataSuppressUntil = 0;
            const nextScale = uiScale > 0 ? uiScale : 1;
            const spec = layoutSpec(mirror.committed, nextScale);
            const content = windowManager.clampContent({
                ...spec,
                content: windowManager.contentFromBox("normal", target, spec),
            });
            queueDisplayRequest({
                width: content.width,
                height: content.height,
                scale: nextScale,
                maximized: false,
                fullscreen: false,
            });
        },
        flushSize: flushDisplayRequest,
    });
    // 打开镜像时窗口已经拿到焦点，但那时它还没登记成输入法目标；补一次焦点
    if (viewData.focusHandle === id) viewData.focusWin(id);
    if (!windowShare.pull(key, display)) {
        handle.close();
        return;
    }
    // 原地把待拉取 mask 换成镜像：镜像已经在同一张屏上，mask 可以安全回收。
    if (pendingMask && pendingScreen) {
        removePendingRemoteMask(key);
        viewData.promotePendingScreen(pendingScreen);
        if (!viewData.isCurrentWin(id)) jump2Win(id);
    }
    // 等源端按请求重排，期间忽略在途的旧尺寸。
    metadataSuppressUntil = performance.now() + 600;
    // 等居中完成后记住普通尺寸，最大化/全屏恢复时用；按源状态打开的窗口保留打开时的普通尺寸。
    // 自动拉取在出场飞行里不能按半路的盒记账，restore 已经是 mask 的普通盒，不用补记。
    if (!auto) {
        requestAnimationFrame(() => {
            if (!remoteMirrors.has(key)) return;
            if (mirror.maximized || mirror.fullscreen) return;
            saveLayout();
        });
    }

    // 手动拉取是待拉取 mask 原地换内容，不播出场。
    // 自动拉取（后台屏）不播出场：直接出现在最终盒子，不切屏、不飞行。
    if (childOf && !background) {
        const screen = viewData.screenOf(id);
        if (screen) {
            beginChildLaunch(mirrorFrame, childOf, {
                name: `${remote.deviceName} · ${remote.window.title}`,
                appid: undefined,
                // 启动轨道吃视觉尺寸；initialContent 是发给源端的逻辑尺寸，界面缩放后要换算
                content: windowManager.contentVisual(initialMode, layoutSpec(startContent)),
                screen,
                bare: true,
            });
        }
    }

    // 父拉取带出整棵子树：已列出的子窗口开成子镜像（递归带出孙窗口）
    for (const child of windowShare.list()) {
        if (child.deviceId !== remote.deviceId) continue;
        if (child.window.parent !== remote.window.id) continue;
        if (remoteMirrors.has(child.key)) continue;
        pullRemoteWindow(child.key);
    }

    // 取消订阅：源窗口恢复原来的尺寸/状态，本机原地退回待拉取 mask。
    // 全局预览里点击时，按“点击这张虚拟屏”的路径退出预览，动画和选屏一致。
    createOverviewWindowUnsubscribeButton(() => {
        const wasOverview = viewData.overviewActive;
        windowShare.release(key);
        const screen = revertRemoteMirrorToPending(key);
        if (wasOverview && screen) viewData.switchScreen(screen.id);
    }).addInto(handle.el);
}

/** 某个窗口收掉时它的子窗口跟着收：子镜像关闭并退订，源端的对话框保留 */
function closeChildMirrors(parentWinId: MWinId): void {
    for (const [childId, parent] of [...windowParents]) {
        if (parent !== parentWinId) continue;
        const mirror = remoteMirrorByWindowId.get(childId);
        if (mirror) windowShare.release(mirror.key);
        internalWindows.get(childId)?.close();
    }
}

/** 父镜像还在出场飞行：等落定再挂子镜像（摆位/起飞都按父窗中心算），同一子窗口只等一次 */
const deferredChildPulls = new Set<string>();
function pullChildAfterParentSettled(key: string, parentWinId: MWinId): void {
    if (deferredChildPulls.has(key)) return;
    deferredChildPulls.add(key);
    whenLaunchSettled(parentWinId, () => {
        deferredChildPulls.delete(key);
        if (!remoteMirrors.has(key)) pullRemoteWindow(key);
    });
}

/**
 * 镜像退出为待拉取 mask：源端已被别的设备接管（takeback）或本机取消订阅时使用。
 * 不向源端发 leave/close，只换窗口内容，保持同一张虚拟屏。
 */
function revertRemoteMirrorToPending(key: string): ViewScreen | undefined {
    const mirror = remoteMirrors.get(key);
    if (!mirror) return undefined;
    const remote = windowShare.get(key);
    if (!remote) return undefined;
    const mirrorId = `remote-window:${key}`;
    const screen = viewData.screenOf(mirrorId);
    const keepBox = { ...mirror.restore };
    // 先建 mask 再关镜像：镜像不是屏里唯一窗口，回收时不会把屏一起撤掉
    const mask = createPendingRemoteMask(remote, screen, keepBox);
    mirror.handle.close();
    const targetScreen = screen ?? (mask ? viewData.screenOf(mask.id) : undefined);
    if (targetScreen) viewData.demotePendingScreen(targetScreen);
    return targetScreen;
}

/** mask 的普通内容尺寸和装饰信息；模式盒子和限制都交给窗口管理 */
function maskLayoutSpec(entry: SourceMaskEntry): WindowLayoutSpec {
    const scale = uiScale > 0 ? uiScale : 1;
    return createWindowLayoutSpec({
        content: {
            width: Math.max(1, entry.normalSurface.width / scale),
            height: Math.max(1, entry.normalSurface.height / scale),
        },
        scale,
        decorated: entry.decorated,
    });
}

/**
 * 写 mask 外框和内容区；外框含标题栏，surface 是不含标题栏的内容尺寸。
 * 外框走几何轴广播，body 由 mask 的重排适配器按内容尺寸写；
 * 这是 mask 自己的写入（本地驱动），不经过客户端回流守门。
 */
function writeMaskBox(entry: SourceMaskEntry, box: WindowBox, surface: WindowSize): void {
    entry.frame.el.style({ maxWidth: "none", maxHeight: "none" });
    entry.frame.surfaceWidth = Math.round(surface.width);
    entry.frame.surfaceHeight = Math.round(surface.height);
    entry.frame.boxSource.write({
        left: Math.round(box.left),
        top: Math.round(box.top),
        width: Math.round(box.width),
        height: Math.round(box.height),
    });
}

/** mask 手动缩放/拖动只写本地盒子（行为按本地新窗口走）；源客户端不参与，也写不进来（回流守门） */
function applyMaskBox(entry: SourceMaskEntry, box: WindowBox): void {
    writeMaskBox(entry, entry.frame.semantic.toOuterBox(box), box);
}

/** 远端 mask 的模式切换只改本地 frame，不向源客户端发 maximize/setSize。 */
function applyRemoteMaskMode(entry: SourceMaskEntry, next: FrameMode): void {
    const frame = entry.frame;
    frame.semantic.fullscreen = next === "fullscreen";
    frame.semantic.maximized = next === "maximized";
    const spec = maskLayoutSpec(entry);
    if (next === "normal") {
        writeMaskBox(entry, entry.normalBox, entry.normalSurface);
    } else {
        writeMaskBox(entry, windowManager.box(next, spec), windowManager.contentVisual(next, spec));
    }
    syncClientFrameMaximized(frame, frame.semantic.maximized);
    applyClientFrameChrome(frame);
    entry.mode = next;
    syncFullscreenChrome();
    // mask 外框同步写完：指针下可能是别的内容了，按新布局重判光标
    scheduleCursorSync();
}

function toggleMaskMode(windowId: string): void {
    const entry = sourceMasks.get(windowId);
    if (!entry) return;
    entry.setMode(entry.mode === "normal" ? "maximized" : "normal");
}

/** mask 普通状态下拖动后，新的位置就是下次最大化/恢复的落点 */
function updateMaskNormalBox(windowId: string): void {
    const entry = sourceMasks.get(windowId);
    if (entry?.mode !== "normal") return;
    const frame = entry.frame;
    entry.normalBox = frame.boxSource.current ??
        currentFrameBox(frame) ?? {
            left: frame.el.el.offsetLeft,
            top: frame.el.el.offsetTop,
            width: frame.el.el.offsetWidth,
            height: frame.el.el.offsetHeight,
        };
    entry.normalSurface = { width: frame.surfaceWidth, height: frame.surfaceHeight };
}

/** mask 只能占用本机可用区；源窗口被远端放大后留下的外框也要收回来 */
function clampMaskLayout(
    frame: ClientWindowFrame,
    box: { left: number; top: number; width: number; height: number },
    surface: { width: number; height: number },
) {
    const scale = uiScale > 0 ? uiScale : 1;
    const spec = createWindowLayoutSpec({
        content: { width: Math.max(1, surface.width / scale), height: Math.max(1, surface.height / scale) },
        scale,
        decorated: frame.semantic.serverDecorated,
    });
    const outer = windowManager.clampOuterBox(box, spec);
    const content = windowManager.contentFromBox("normal", outer, spec);
    return {
        box: outer,
        surface: windowManager.contentVisual("normal", { ...spec, content }),
    };
}

/**
 * 源窗口被远端显示器占用：把本地 content 换成 mask content，不改被替换的渲染窗口。
 * mask 自带标题栏和卡片，移动/最大化/恢复只作用于本地 frame。
 */
function showSourceMask(state: SourceWindowMask): void {
    const existing = sourceMasks.get(state.windowId);
    if (existing) {
        const title = `${state.deviceName} · ${state.title}`;
        existing.deviceName = state.deviceName;
        existing.title.sv(title);
        existing.detail.sv(title);
        overviewWindowBadges.get(state.windowId)?.setTitle(title);
        existing.video.sv(formatMaskVideo(state.video));
        existing.perf.sv(formatMaskPerf(state.perf));
        return;
    }
    const frame = clientWindowFrames.get(state.windowId);
    if (!frame) return;
    // 窗口被远端占用：本地默认失焦，焦点归远端（本地指针也由遮罩接管）
    if (viewData.focusHandle === state.windowId) viewData.blurAll();
    const localContent = frame.content;
    const rawBox = frame.boxSource.current ??
        currentFrameBox(frame) ?? {
            left: frame.el.el.offsetLeft,
            top: frame.el.el.offsetTop,
            width: frame.el.el.offsetWidth,
            height: frame.el.el.offsetHeight,
        };
    const rawSurface = { width: frame.surfaceWidth, height: frame.surfaceHeight };
    // 全屏是本地主动状态，保留整块输出；最大化/普通窗口都收进可用区
    const initial = frame.semantic.fullscreen
        ? { box: rawBox, surface: rawSurface }
        : clampMaskLayout(frame, rawBox, rawSurface);
    const box = initial.box;
    const surface = initial.surface;
    let normalBox = box;
    let normalSurface = surface;
    if ((frame.semantic.maximized || frame.semantic.fullscreen) && frame.restoreSize) {
        const applied = appliedState.get(state.windowId);
        const contentScale = applied?.scale ?? (uiScale > 0 ? uiScale : 1);
        const width = Math.max(1, frame.restoreSize.width * contentScale);
        const height = Math.max(1, frame.restoreSize.height * contentScale);
        const bar = frame.semantic.restoredBar;
        const position = frame.restorePosition ?? windowCenterManager.centeredPosition(width, height + bar);
        const normal = clampMaskLayout(
            frame,
            { left: position.left, top: position.top, width, height: height + bar },
            { width, height },
        );
        normalBox = normal.box;
        normalSurface = normal.surface;
    }
    const decorated = frame.semantic.appDecorated;
    const maximized = frame.semantic.maximized;
    const fullscreen = frame.semantic.fullscreen;
    const wasPaused = windowCenterManager.isPaused(state.windowId);
    windowCenterManager.pauseCentering(state.windowId);
    const mask = createRemoteMaskContent(frame, state, () => windowShare.takeBackSource(state.windowId), {
        child: windowParents.has(state.windowId),
    });
    const entry: SourceMaskEntry = {
        frame,
        localContent,
        box,
        surface,
        normalBox,
        normalSurface,
        decorated,
        maximized,
        fullscreen,
        wasPaused,
        mode: fullscreen ? "fullscreen" : maximized ? "maximized" : "normal",
        deviceName: state.deviceName,
        title: mask.title,
        detail: mask.detail,
        video: mask.video,
        perf: mask.perf,
        setMode: (next) => applyRemoteMaskMode(entry, next),
    };
    const title = `${state.deviceName} · ${state.title}`;
    entry.title.sv(title);
    entry.detail.sv(title);
    overviewWindowBadges.get(state.windowId)?.setTitle(title);
    sourceMasks.set(state.windowId, entry);
    // mask 也是窗口：最大化/全屏/恢复走通用窗口状态命令，盒子由窗口管理计算
    windowStateAdapters.set(state.windowId, {
        state: () => entry.mode,
        maximize: () => {
            if (entry.mode === "normal") entry.setMode("maximized");
        },
        toggleMaximize: () => entry.setMode(entry.mode === "maximized" ? "normal" : "maximized"),
        toggleFullscreen: () => entry.setMode(entry.mode === "fullscreen" ? "normal" : "fullscreen"),
        restore: () => entry.setMode("normal"),
        relayout: () => {
            if (entry.mode !== "normal") entry.setMode(entry.mode);
        },
    });
    // mask 是本地新窗口：手动缩放走适配器只写本地盒子，最大化/全屏模式下不出缩放光标
    windowResizeAdapters.set(state.windowId, {
        canResize: () => sourceMasks.get(state.windowId)?.mode === "normal",
        requestSize: (target) => {
            const current = sourceMasks.get(state.windowId);
            if (current) applyMaskBox(current, target);
        },
        flushSize: () => updateMaskNormalBox(state.windowId),
    });
    setFrameContent(frame, mask.content, false, "mask");
    entry.setMode(entry.mode);
}

function hideSourceMask(windowId: string): void {
    const entry = sourceMasks.get(windowId);
    if (!entry) return;
    sourceMasks.delete(windowId);
    windowResizeAdapters.delete(windowId);
    windowStateAdapters.delete(windowId);
    const frame = entry.frame;
    if (!clientWindowFrames.has(windowId)) return;
    const moved =
        frame.el.el.offsetLeft !== entry.box.left ||
        frame.el.el.offsetTop !== entry.box.top ||
        frame.el.el.offsetWidth !== entry.box.width ||
        frame.el.el.offsetHeight !== entry.box.height;
    frame.semantic.appDecorated = entry.decorated;
    frame.semantic.maximized = entry.maximized;
    frame.semantic.fullscreen = entry.fullscreen;
    setFrameContent(frame, entry.localContent);
    const info = server.server.windows.get(windowId);
    overviewWindowBadges.get(windowId)?.setTitle(info?.title || info?.appid || "窗口");
    frame.surfaceWidth = entry.surface.width;
    frame.surfaceHeight = entry.surface.height;
    frame.el.style({ maxWidth: "none", maxHeight: "none" });
    pack(frame.body).style({
        left: "0px",
        width: `${entry.surface.width}px`,
        height: `${entry.surface.height}px`,
    });
    // 内容换回本地像素内容后按恢复盒子广播，拉伸适配器重新接管跟盒
    frame.boxTarget = frame.semantic.toOuterSize(entry.surface);
    writeFrameBox(frame, entry.box.left, entry.box.top, entry.box.width, entry.box.height);
    syncClientFrameMaximized(frame, frame.semantic.maximized);
    applyClientFrameChrome(frame);
    if (!entry.wasPaused && !moved) windowCenterManager.resumeCentering(windowId);
    syncFullscreenChrome(false);
    // 取回的窗口回到本地：当作窗口回来，直接聚焦
    viewData.focusWin(windowId);
    // 内容换回来后指针下的归属/缩放光标都要按新布局重判
    scheduleCursorSync();
}

windowShare.onMask((state) => {
    if (state.active) showSourceMask(state);
    else hideSourceMask(state.windowId);
});
windowShare.onTakeback((key) => {
    // 别的设备把窗口抢过去了：本机镜像退出，原位回到待拉取 mask
    windowShare.abandon(key);
    const remote = windowShare.get(key);
    if (remote?.window.parent) {
        // 子窗口没有自己的待拉取屏：只收掉子镜像，源端对话框保留
        remoteMirrors.get(key)?.handle.close();
        return;
    }
    revertRemoteMirrorToPending(key);
});
windowShare.onRemoteMove((key) => {
    remoteMirrors.get(key)?.beginMove();
});
windowShare.onRemoteState((key, state) => {
    remoteMirrors.get(key)?.applyState(state);
});
windowShare.onCursor((key, remoteCursor) => {
    remoteCursorStates.set(key, remoteCursor);
    syncRemoteCursor();
});
// 自动拉取：命中客户端标记的新窗口不建待拉取 mask，镜像直接开在后台屏
// （待在拉取屏之后、常规屏之前，不切屏、不聚焦、不播出场动画）；拉取失败时退回
// 待拉取 mask 兜底。命中远程图标启动的占位卡时例外：占位卡原地替换成镜像，不再播出场。
windowShare.onAutoPull((key) => {
    const remote = windowShare.get(key);
    if (!remote) return;
    // 子窗口跟父镜像走（syncPendingRemoteMasks/子树拉取负责）：不走标记、不消费启动占位
    if (remote.window.parent) return;
    const placeholder = takeLaunchPlaceholder(remote);
    if (placeholder) {
        adoptLaunchPlaceholder(placeholder, remote);
        whenLaunchSettled(placeholder.id, () => pullRemoteWindow(key));
        return;
    }
    pullRemoteWindow(key, true);
    if (!remoteMirrors.has(key)) createPendingRemoteMask(remote);
});

windowShare.onChange(() => {
    syncPendingRemoteMasks();
    // 源窗口列表里的 width/height 是远端镜像的尺寸 commit：普通模式下直接落成外框。
    for (const mirror of remoteMirrors.values()) mirror.syncWindowInfo();
});
syncPendingRemoteMasks();

/** connect 工具注册后填入，用于在没有打开设置窗口时提示临时消息 */
let showConnectMessageToast: ((from: string, text: string) => void) | undefined;
const interconnectMessageCleanup = interconnectBridge.onMessage((message) => {
    showConnectMessageToast?.(message.from, message.text);
});
window.addEventListener(
    "beforeunload",
    () => {
        interconnectMessageCleanup();
        windowShare.dispose();
        interconnectBridge.dispose();
    },
    { once: true },
);

tools.registerTool("blank", () => {
    return view().style({ flexGrow: 1 });
});
tools.registerTool("showAllView", () => {
    const showAllViewBtn = button(getIconXEl("mutiWinView", { size: 20, width: 24, height: 24 }))
        .data({ tool: "overview" })
        .on("click", () => {
            viewData.toggleOverview();
        });
    return showAllViewBtn;
});
tools.registerTool("search", () => {
    const searchBtn = button(getIconXEl("search", { size: 20, width: 24, height: 24 }))
        .data({ tool: "search" })
        .on("click", () => {
            if (launcher.isVisible()) launcher.close();
            else launcher.open();
        });
    return searchBtn;
});
tools.registerTool("launchpad", () => {
    const launchpadBtn = button(getIconXEl("launcher", { size: 20, width: 24, height: 24 }))
        .data({ tool: "launchpad" })
        .on("click", () => {
            const screen = viewData.launchpadScreen;
            if (screen) viewData.switchScreen(screen.id);
        });
    return launchpadBtn;
});

type DesktopApp = Awaited<ReturnType<typeof MSysApi.getDesktopEntries>>[number];

/** 应用名/本地名的拉丁候选，按应用缓存；应用列表本身由 sys_api 缓存 */
const searchAppVariants = new WeakMap<DesktopApp, string[]>();
/** 搜索栏里的内置设置入口，和应用一起参与匹配 */
const searchSettingsVariants = latinVariants("设置", "settings");
/** 设置入口复用启动台同款图标：X 图标转成 img 可用的 data URL */
const searchSettingsIcon = (() => {
    const svg = getIconX("settings");
    return svg ? `data:image/svg+xml,${encodeURIComponent(svg)}` : undefined;
})();
/** 搜索无结果时的「询问 AI」选项 */
const SEARCH_ASK_AI_ID = "ai:ask";
const searchAskAiIcon = (() => {
    const svg = getIconX("ai");
    return svg ? `data:image/svg+xml,${encodeURIComponent(svg)}` : undefined;
})();
function appSearchVariants(app: DesktopApp) {
    let variants = searchAppVariants.get(app);
    if (!variants) {
        variants = latinVariants(app.name, app.nameLocal);
        searchAppVariants.set(app, variants);
    }
    return variants;
}

type DesktopAction = NonNullable<DesktopApp["actions"]>[number];
/** 动作名/本地名的拉丁候选，按动作缓存；动作随应用列表一起换 */
const searchActionVariants = new WeakMap<DesktopAction, string[]>();
function actionSearchVariants(action: DesktopAction) {
    let variants = searchActionVariants.get(action);
    if (!variants) {
        variants = latinVariants(action.name, action.nameLocal);
        searchActionVariants.set(action, variants);
    }
    return variants;
}

function searchIcon(icon: string) {
    return async () => {
        if (!icon) return undefined;
        try {
            return (await MSysApi.getDesktopIcon(icon, { theme: setting.get("icon.theme") })) || undefined;
        } catch {
            return undefined;
        }
    };
}

/** 按 appid 找应用图标；内部窗口没有 appid 时返回首字母 */
function searchIconByAppid(appid: string) {
    return async () => {
        if (!appid || appid === "桌面窗口") return undefined;
        try {
            const app = await desktopApp(appid);
            if (!app?.icon) return undefined;
            return (await MSysApi.getDesktopIcon(app.icon, { theme: setting.get("icon.theme") })) || undefined;
        } catch {
            return undefined;
        }
    };
}

/** 远端应用图标：先找本机同名图标，再用互联同步过来的原始图标 */
function remoteAppSearchIcon(entry: RemoteAppEntry) {
    return async () =>
        (await MSysApi.getDesktopIcon(entry.item.icon, { theme: setting.get("icon.theme") }).catch(() => undefined)) ||
        remoteAppIconSource(entry);
}

/** 窗口结果的图标：远端镜像先取互联同步的应用图标，否则按 appid 查本机应用 */
function searchIconByWindow(win: { handle: string; appid: string; remote: boolean }) {
    if (win.remote) {
        const key = win.handle.replace(/^remote-(?:window|pending):/, "");
        const remote = windowShare.get(key);
        if (remote) return () => remoteWindowIcon(remote.deviceId, remote.window.appid);
    }
    return searchIconByAppid(win.appid);
}

type ScoredSearchResult = { score: number; result: SearchResult };

/** 搜索行执行前先记下图标矩形：closeSearch 会同步清空结果 DOM */
let pendingSearchLaunchSource: { rect?: LaunchRect; iconSrc?: string } | undefined;

function finishSearch(scored: ScoredSearchResult[], limit: number) {
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((item) => item.result);
}

/** 内置处理器：应用（原始 name 和本地化 nameLocal，中文转拼音） */
function createAppSearchProvider(): SearchProvider {
    return {
        id: "apps",
        order: 10,
        limit: 8,
        async search(query, signal) {
            const apps = await desktopApps().catch(() => [] as DesktopApp[]);
            if (signal.aborted) return [];
            const scored: ScoredSearchResult[] = [];
            for (const app of apps) {
                const score = scoreLatin(query, appSearchVariants(app));
                if (score !== -Infinity) {
                    scored.push({
                        score,
                        result: {
                            id: `app:${app.desktopFile}`,
                            score,
                            device: localDeviceId,
                            localId: app.desktopFile,
                            title: app.nameLocal || app.name,
                            subtitle: app.nameLocal && app.nameLocal !== app.name ? app.name : undefined,
                            badge: "应用",
                            icon: searchIcon(app.icon),
                            run: () => {
                                const source = pendingSearchLaunchSource;
                                const command = expandDesktopCommand(app, app);
                                launchApp({
                                    exec: command.exec,
                                    args: command.args,
                                    env: app.env,
                                    name: app.nameLocal || app.name,
                                    appid: app.desktopFile,
                                    icon: searchIcon(app.icon),
                                    sourceRect: source?.rect,
                                    iconSrc: source?.iconSrc,
                                });
                            },
                        },
                    });
                }
                // 快捷动作各自成为搜索项，按动作名匹配；同名应用用副标题区分
                for (const action of app.actions ?? []) {
                    const actionScore = scoreLatin(query, actionSearchVariants(action));
                    if (actionScore === -Infinity) continue;
                    // 动作有自己的图标时，把应用图标缩成右上角角标；没有就沿用应用图标
                    const actionIcon = action.icon ? searchIcon(action.icon) : undefined;
                    scored.push({
                        score: actionScore,
                        result: {
                            id: `action:${app.desktopFile}:${action.id}`,
                            score: actionScore,
                            device: localDeviceId,
                            localId: app.desktopFile,
                            variant: action.id,
                            title: action.nameLocal || action.name || action.id,
                            subtitle: app.nameLocal || app.name,
                            badge: "动作",
                            icon: actionIcon ?? searchIcon(app.icon),
                            iconBadge: actionIcon ? searchIcon(app.icon) : undefined,
                            run: () => {
                                const source = pendingSearchLaunchSource;
                                const command = expandDesktopCommand(app, action);
                                launchApp({
                                    exec: command.exec,
                                    args: command.args,
                                    env: action.env,
                                    name: action.nameLocal || action.name || app.nameLocal || app.name,
                                    appid: app.desktopFile,
                                    icon: searchIcon(action.icon || app.icon),
                                    sourceRect: source?.rect,
                                    iconSrc: source?.iconSrc,
                                });
                            },
                        },
                    });
                }
            }
            const settingsScore = scoreLatin(query, searchSettingsVariants);
            if (settingsScore !== -Infinity) {
                scored.push({
                    score: settingsScore,
                    result: {
                        id: "app:settings",
                        score: settingsScore,
                        device: localDeviceId,
                        localId: "settings",
                        title: "设置",
                        badge: "应用",
                        icon: async () => searchSettingsIcon,
                        run: () => openSettingsWindow(pendingSearchLaunchSource),
                    },
                });
            }
            return finishSearch(scored, 8);
        },
    };
}

/** 内置处理器：跳到窗口（Windows 客户端窗口 + 设置/文件选择器等内部窗口） */
function createWindowSearchProvider(): SearchProvider {
    return {
        id: "windows",
        order: 20,
        limit: 6,
        search(query) {
            const scored: ScoredSearchResult[] = [];
            for (const win of viewData.listWindows()) {
                if (win.remote) continue;
                const score = scoreLatin(query, latinVariants(win.title, win.appid));
                if (score === -Infinity) continue;
                scored.push({
                    score,
                    result: {
                        id: `window:${win.handle}`,
                        score,
                        device: localDeviceId,
                        localId: win.handle,
                        title: win.title,
                        subtitle: win.current ? `${win.appid || "窗口"} · 当前` : win.appid || undefined,
                        badge: "窗口",
                        icon: searchIconByWindow(win),
                        run: () => jump2Win(win.handle),
                    },
                });
            }
            return finishSearch(scored, 6);
        },
    };
}

/** 搜索栏 UI 和 AI 搜索 API 各自使用独立引擎，互不取消/覆盖结果 */
function createConfiguredSearchEngine(): SearchEngine {
    const search = new SearchEngine();
    search.setLocalDeviceIdProvider(() => localDeviceId);
    search.setAliasResolver((query) => searchAliasStore?.resolve(query));
    search.setScoreAdjustment((result, providerId) =>
        searchPriorityStore
            ? searchPriorityStore.boostFor(
                  result.ref ?? {
                      provider: providerId,
                      device: result.device ?? localDeviceId,
                      localId: result.localId ?? result.id,
                      ...(result.variant !== undefined ? { variant: result.variant } : {}),
                  },
              )
            : 0,
    );
    search.setProviderLoader(() => searchProviderManager?.engineProviders() ?? []);
    return search;
}

/** 内置处理器：空桌面和启动台；普通虚拟屏由窗口处理器覆盖，不再单列 */
function createScreenSearchProvider(): SearchProvider {
    return {
        id: "screens",
        order: 30,
        limit: 2,
        search(query) {
            const scored: ScoredSearchResult[] = [];
            for (const screen of viewData.listScreens()) {
                if (screen.current || screen.kind === "window") continue;
                const aliases =
                    screen.kind === "launchpad"
                        ? latinVariants("launchpad", "app launcher")
                        : latinVariants("empty desktop");
                const score = scoreLatin(query, [...latinVariants(screen.title), ...aliases]);
                if (score === -Infinity) continue;
                scored.push({
                    score,
                    result: {
                        id: `screen:${screen.id}`,
                        score,
                        device: localDeviceId,
                        localId: screen.id,
                        title: screen.title,
                        badge: screen.kind === "launchpad" ? "启动台" : "空桌面",
                        icon: searchIconByAppid(screen.appid),
                        run: () => viewData.switchScreen(screen.id),
                    },
                });
            }
            return finishSearch(scored, 2);
        },
    };
}

/** 长按多久算触发快捷动作菜单 */
const APP_MENU_LONG_PRESS_MS = 500;
/** 按下后移动超过这个距离就当成拖拽/滚动，不再算长按 */
const APP_MENU_LONG_PRESS_SLOP = 8;

let appActionMenu: { close: () => void } | undefined;

/** 快捷动作菜单需要的应用信息：应用格子、注入的测试应用都能提供 */
type AppActionTarget = Pick<DesktopApp, "desktopFile" | "name" | "nameLocal" | "icon" | "actions"> & {
    /** 互联同步来的应用：图标和动作都先走远端来源 */
    remote?: RemoteAppEntry;
};

/** 菜单项执行：本地应用默认 launchApp；远端应用换成远程启动对应 Action */
type AppActionRunner = (action: DesktopAction, source: { rect?: LaunchRect }) => void;

function closeAppActionMenu() {
    appActionMenu?.close();
    appActionMenu = undefined;
}

/**
 * 长按打开菜单后，同一手势松开时 inputSim 仍会合成一次 click；
 * 落点可能已经是菜单行，必须吞掉，避免松手就执行第一项。
 */
let suppressAppMenuClick = false;
window.addEventListener(
    "pointerdown",
    () => {
        suppressAppMenuClick = false;
    },
    true,
);
window.addEventListener(
    "click",
    (e) => {
        if (!suppressAppMenuClick) return;
        suppressAppMenuClick = false;
        e.stopImmediatePropagation();
        e.preventDefault();
    },
    true,
);

/** 应用图标的快捷动作菜单；锚在按压点，右键和长按共用 */
function openAppActionMenu(
    app: AppActionTarget,
    x: number,
    y: number,
    op?: { sourceEl?: HTMLElement; onLaunch?: () => void; runAction?: AppActionRunner },
) {
    const actions = app.actions ?? [];
    if (actions.length === 0) return;
    closeAppActionMenu();

    const remote = app.remote !== undefined;
    const appIcon = app.remote ? remoteAppSearchIcon(app.remote) : searchIcon(app.icon);
    /** 动作行图标：动作图标 + 右上角应用角标；动作没有图标时直接显示应用图标 */
    const actionIcon = (action: DesktopAction) => {
        const tile = uIconTile({ size: 24, fallbackIcon: "launcher", remote });
        const icon = action.icon ? async () => (await searchIcon(action.icon)()) || appIcon() : appIcon;
        void icon()
            .then((url) => {
                if (url) tile.setIcon(url);
            })
            .catch(() => {});
        if (action.icon) {
            void appIcon()
                .then((url) => {
                    if (url) tile.setBadge(url);
                })
                .catch(() => {});
        }
        return tile.el;
    };

    const panel = view("y")
        .data({ "desktop-ui": "app-menu" })
        .style({
            position: "fixed",
            left: "0px",
            top: "0px",
            minWidth: px(160),
            maxWidth: px(320),
            maxHeight: px(420),
            overflowY: "auto",
            padding: px(sSize2.padding),
            boxSizing: "border-box",
            gap: px(2),
            ...gGlassStyle.bg,
            borderRadius: px(gRadius.container),
            zIndex: "60",
            pointerEvents: "auto",
        });

    for (const action of actions) {
        const row = uChoiceRow({
            label: action.nameLocal || action.name || action.id,
            icon: actionIcon(action),
            size: 1,
            // 菜单里没有已选项，强调色只留给悬停
            emphasize: false,
            onClick: () => {
                // 关闭前先量起点：开始菜单/搜索栏会同步移除 DOM
                const sourceRect = op?.sourceEl ? elementRect(op.sourceEl) : undefined;
                closeAppActionMenu();
                op?.onLaunch?.();
                if (op?.runAction) {
                    op.runAction(action, { rect: sourceRect });
                    return;
                }
                const command = expandDesktopCommand(app, action);
                launchApp({
                    exec: command.exec,
                    args: command.args,
                    env: action.env,
                    name: action.nameLocal || action.name || app.nameLocal || app.name,
                    appid: app.desktopFile,
                    icon: searchIcon(action.icon || app.icon),
                    sourceEl: op?.sourceEl,
                    sourceRect,
                });
            },
        });
        row.el
            .on("pointerenter", () => row.el.style({ background: "#0000000d" }))
            .on("pointerleave", () => row.el.style({ background: "transparent" }));
        panel.add(row.el);
    }

    panel.addInto(toolsEl);
    // toolsEl 带 zoom，left/top 要用局部坐标
    const scale = uiScale > 0 ? uiScale : 1;
    panel.style({ left: `${x / scale}px`, top: `${y / scale}px` });
    // 先落位再量尺寸，把菜单夹在视口内
    const rect = panel.el.getBoundingClientRect();
    const left = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - rect.width - 8));
    const top = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - rect.height - 8));
    panel.style({ left: `${left / scale}px`, top: `${top / scale}px` });

    const onPointerDown = (e: PointerEvent) => {
        if (e.target instanceof Node && panel.el.contains(e.target)) return;
        close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        close();
    };
    function close() {
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
        panel.remove();
        if (appActionMenu?.close === close) appActionMenu = undefined;
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    appActionMenu = { close };
}

/** 右键或长按应用图标打开快捷动作；没有 Actions 的条目保持普通点击 */
function attachAppActionMenu(
    el: ElType<HTMLElement>,
    app: AppActionTarget,
    op?: { sourceEl?: HTMLElement; onLaunch?: () => void; runAction?: AppActionRunner },
) {
    if (!app.actions?.length) return;
    let timer: number | undefined;
    let start = { x: 0, y: 0 };
    const cancel = () => {
        if (timer === undefined) return;
        clearTimeout(timer);
        timer = undefined;
    };
    el.on("pointerdown", (e) => {
        cancel();
        if (e.button === 2) {
            e.preventDefault();
            openAppActionMenu(app, e.clientX, e.clientY, op);
            return;
        }
        if (e.button !== 0) return;
        start = { x: e.clientX, y: e.clientY };
        timer = window.setTimeout(() => {
            timer = undefined;
            suppressAppMenuClick = true;
            openAppActionMenu(app, start.x, start.y, op);
        }, APP_MENU_LONG_PRESS_MS);
    });
    el.on("pointermove", (e) => {
        if (timer === undefined) return;
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > APP_MENU_LONG_PRESS_SLOP) cancel();
    });
    el.on("pointerup", cancel);
    el.on("pointercancel", cancel);
}

/** 开始菜单和启动台共用：应用格子、设置格子、图标懒加载 */
type AppTileFactoryOptions = {
    iconConfig: DesktopIconConfig;
    /** IntersectionObserver 的 root；null 表示视口，适合离屏的启动台 */
    root: HTMLElement | null;
    tileWidth: number;
    tileHeight: number;
    iconSize: number;
    labelSize: number;
    /** 格子文字额外样式；启动台放在壁纸上时用白色 + 淡阴影 */
    labelStyle?: Parameters<ReturnType<typeof view>["style"]>[0];
    /** 设置格子的白底容器尺寸，图标按容器减内边距 */
    settingsIconBox: number;
    /** 设置入口：带上点击的图标矩形，打开时从它飞入 */
    onSettingsClick: (source?: { rect?: LaunchRect; iconSrc?: string }) => void;
    /** 应用启动后收起所在弹窗（开始菜单） */
    onAppLaunch?: () => void;
};

/** 启动台/开始菜单的应用格子：本地 DesktopApp 或互联同步来的远端条目 */
type AppTileEntry = Pick<DesktopApp, "desktopFile" | "name" | "nameLocal" | "icon"> & {
    exec?: string;
    args?: string[];
    env?: Record<string, string>;
    actions?: DesktopApp["actions"];
    remote?: RemoteAppEntry;
};

function createAppTileFactory(op: AppTileFactoryOptions) {
    // 图标查找是异步文件 IO，限制并发避免一次可见几十个图标时产生 IO 峰值
    const iconQueue: (() => Promise<void>)[] = [];
    let iconRunning = 0;
    function enqueueIcon(task: () => Promise<void>) {
        iconQueue.push(task);
        const next = () => {
            while (iconRunning < 6 && iconQueue.length > 0) {
                const job = iconQueue.shift();
                if (!job) break;
                iconRunning++;
                job()
                    .catch(() => {})
                    .finally(() => {
                        iconRunning--;
                        next();
                    });
            }
        };
        next();
    }

    const iconLoaders = new WeakMap<HTMLElement, () => Promise<void>>();
    let observer: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (!entry.isIntersecting) continue;
                    const target = entry.target as HTMLElement;
                    const load = iconLoaders.get(target);
                    if (!load) continue;
                    iconLoaders.delete(target);
                    observer?.unobserve(target);
                    enqueueIcon(load);
                }
            },
            { root: op.root, rootMargin: "120px 0px" },
        );
    }

    function createAppTile(app: AppTileEntry) {
        const appEl = view("y")
            .data({ "app-tile": app.desktopFile })
            .style({
                width: `${op.tileWidth}px`,
                height: `${op.tileHeight}px`,
                alignItems: "center",
                justifyContent: "flex-start",
                flexShrink: 0,
                // 屏幕外的格子跳过布局和绘制，长列表滚动更轻
                contentVisibility: "auto",
                containIntrinsicSize: `${op.tileWidth}px ${op.tileHeight}px`,
            });
        // 图标链：本地主题解析 → 远端原图（远端独有应用）→ 兜底
        const iconPath = async () => {
            const local = await MSysApi.getDesktopIcon(app.icon, op.iconConfig);
            if (local) return local;
            if (app.remote) {
                const remoteIcon = await remoteAppIconSource(app.remote);
                if (remoteIcon) return remoteIcon;
            }
            return "";
        };
        const iconView = view().addInto(appEl);
        const command =
            app.remote || app.exec === undefined
                ? undefined
                : expandDesktopCommand(app, { exec: app.exec, args: app.args });
        const iconEl = appIconEl(app.remote ? undefined : app.exec, app.env, {
            name: app.nameLocal || app.name,
            appid: app.desktopFile,
            icon: iconPath,
            onLaunch: op.onAppLaunch,
            args: command?.args,
        }).style({
            width: `${op.iconSize}px`,
            height: `${op.iconSize}px`,
        });
        iconView.add(iconEl);
        const remoteEntry = app.remote;
        if (remoteEntry) {
            // 远端条目没有本地 exec：点击走远程图标启动
            iconEl.on("click", () => {
                op.onAppLaunch?.();
                launchRemoteApp(remoteEntry, { rect: elementRect(iconEl.el) });
            });
            // 右下角远程徽标：不做设备区分，统一"连接"图标
            const badgeSize = Math.max(16, Math.round(op.iconSize * 0.3));
            const glyphSize = Math.round(badgeSize * 0.62);
            iconView.style({ position: "relative" });
            iconView.add(
                view()
                    .style({
                        position: "absolute",
                        bottom: "-3px",
                        right: "-3px",
                        width: `${badgeSize}px`,
                        height: `${badgeSize}px`,
                        borderRadius: "50%",
                        background: "#fff",
                        boxShadow: "0 1px 3px rgba(0, 0, 0, 0.3)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                    })
                    .add(getIconXEl("connect", { size: glyphSize, width: glyphSize, height: glyphSize })),
            );
        }
        appEl.add(
            txt(app.nameLocal).style({
                fontSize: `${op.labelSize}px`,
                maxWidth: "92%",
                overflow: "hidden",
                textAlign: "center",
                ...op.labelStyle,
            }),
        );
        attachAppActionMenu(appEl, app, {
            sourceEl: iconEl.el,
            onLaunch: op.onAppLaunch,
            // 远端应用的快捷动作：还是走远程图标启动，只把动作 id 带到属主设备
            ...(remoteEntry
                ? {
                      runAction: (action: DesktopAction, source: { rect?: LaunchRect }) =>
                          launchRemoteApp(remoteEntry, { rect: source.rect }, action.id),
                  }
                : {}),
        });

        const load = () =>
            loadAppIcon(iconEl, iconPath, app.name, { rasterSize: op.iconSize }).then(() => {
                // 远端应用本地和对端都解析不到图标：连接图标兜底，不留空白格子
                if (app.remote && !iconEl.el.querySelector("img")) {
                    const fallbackSize = Math.max(16, Math.round(op.iconSize * 0.5));
                    iconEl.add(
                        getIconXEl("connect", { size: fallbackSize, width: fallbackSize, height: fallbackSize }),
                    );
                }
            });
        if (observer) {
            iconLoaders.set(appEl.el, load);
            observer.observe(appEl.el);
        } else {
            enqueueIcon(load);
        }
        return appEl;
    }

    function createSettingsTile() {
        const appEl = view("y").style({
            width: `${op.tileWidth}px`,
            height: `${op.tileHeight}px`,
            alignItems: "center",
            justifyContent: "flex-start",
            flexShrink: 0,
        });
        const iconView = view().addInto(appEl);
        const iconEl = appIconEl().style({
            width: `${op.settingsIconBox}px`,
            height: `${op.settingsIconBox}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
        });
        const settingsIconSize = Math.max(1, op.settingsIconBox - 12);
        iconEl.add(
            getIconXEl("settings", {
                size: settingsIconSize,
                width: settingsIconSize,
                height: settingsIconSize,
            }),
        );
        iconView.add(iconEl);
        appEl.add(
            txt("设置").style({
                fontSize: `${op.labelSize}px`,
                maxWidth: "92%",
                overflow: "hidden",
                textAlign: "center",
                ...op.labelStyle,
            }),
        );
        appEl.on("click", () => op.onSettingsClick({ rect: elementRect(iconEl.el), iconSrc: searchSettingsIcon }));
        return appEl;
    }

    return { createAppTile, createSettingsTile };
}

/** 远端应用格子的增删刷新（启动台/开始菜单各挂一份），registry 变化合并成一次刷新 */
const remoteAppTileRefreshers = new Set<() => void>();
let remoteAppTileRefreshTimer: ReturnType<typeof setTimeout> | undefined;

userRegistry.onAny((key) => {
    if (!key.startsWith("app.") || !key.includes(".set")) return;
    if (remoteAppTileRefreshTimer) return;
    remoteAppTileRefreshTimer = setTimeout(() => {
        remoteAppTileRefreshTimer = undefined;
        for (const refresh of [...remoteAppTileRefreshers]) refresh();
    }, 100);
});

/** 远端应用格子：跟在本地应用之后，互联条目变化时增删 */
function mountRemoteAppTiles(grid: ElType<HTMLElement>, factory: ReturnType<typeof createAppTileFactory>): void {
    const tiles = new Map<string, ElType<HTMLElement>>();
    const refresh = () => {
        // 容器已销毁（测试换应用列表重建启动台）：自清理
        if (!grid.el.isConnected) {
            remoteAppTileRefreshers.delete(refresh);
            return;
        }
        const entries = listRemoteApps();
        const alive = new Set(entries.map((entry) => entry.id));
        for (const [id, tile] of [...tiles]) {
            if (alive.has(id)) continue;
            tile.remove();
            tiles.delete(id);
        }
        for (const entry of entries) {
            if (tiles.has(entry.id)) continue;
            const tile = factory.createAppTile(remoteAppTileEntry(entry));
            tiles.set(entry.id, tile);
            grid.add(tile);
        }
    };
    remoteAppTileRefreshers.add(refresh);
    refresh();
}

/** 顶部搜索栏：默认藏在工作区上方，可跟手下拉/上推；结果由 SearchEngine 异步汇总 */
function createLauncher(): LauncherController {
    let stageHeight = Math.max(1, windowEl.el.getBoundingClientRect().height || window.innerHeight);
    /** 桌面 UI 缩放；stageHeight/topInset 是视觉 px，位置计算改用局部 px */
    let scale = uiScale;
    /** 舞台铺满视口，顶部工具栏仍覆盖在上面 */
    let topInset = 0;
    const localStageHeight = () => stageHeight / scale;
    const localTopInset = () => topInset / scale;
    const hiddenTop = -LAUNCHER_SHELL_HEIGHT - 12;
    const normalTop = () => localStageHeight() / 3 - LAUNCHER_SHELL_HEIGHT / 2;
    const topTop = () => OVERVIEW_LAUNCHER_TOP + localTopInset();
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

    const search = createConfiguredSearchEngine();

    const layer = view()
        .style({
            position: "absolute",
            inset: "0",
            overflow: "hidden",
            pointerEvents: "none",
            // 搜索栏在卡片和聚焦面板之上
            zIndex: "4",
            zoom: "var(--desktop-ui-scale, 1)",
        })
        .addInto(windowElWarp);
    const bar = uSearchBar({
        placeholder: "搜索应用或窗口",
        onInput: (value) => requestSearch(value),
        onActivate: (item, iconEl) => activateResult(item, iconEl),
        onEscape: () => closeSearch(),
    });
    const shell = bar.el.addInto(layer);
    shell.style({ top: `${hiddenTop}px` });

    /** 由 ViewData 的纵轴驱动；这里只负责把 (level, route) 映射成搜索栏位置 */
    let level = 0;
    let route: LauncherRoute = "line";
    let currentOpacity = 0;
    let wasFullyVisible = false;
    const blurInput = () => bar.blur();
    const apply = () => {
        const top =
            route === "line"
                ? level <= 0
                    ? lerp(hiddenTop, normalTop(), -level)
                    : lerp(hiddenTop, topTop(), level)
                : lerp(normalTop(), topTop(), clampNumber(level, 0, 1));
        const opacity = route === "line" ? Math.abs(level) : 1;
        currentOpacity = opacity;
        // 隐藏态保持透明 + 模糊：位置轴直接驱动，和淡入淡出同步变清晰
        const blur = (1 - clampNumber(opacity, 0, 1)) * 10;
        shell.style({
            top: `${top}px`,
            opacity: `${opacity}`,
            filter: blur > 0.01 ? `blur(${blur}px)` : "none",
            visibility: opacity > 0 ? "visible" : "hidden",
            pointerEvents: opacity > 0.5 ? "auto" : "none",
        });
        // 只在“刚变成完全可见”时抢焦点；布局每帧都会调 setLevel，不能反复把焦点夺回来
        const fullyVisible = opacity >= 1;
        if (fullyVisible && !wasFullyVisible) {
            // 先失焦客户端再聚焦搜索框：beginOverlayKeyboard 会触发 ime.blur()，
            // 顺序反过来会把搜索框刚登记的输入法焦点立刻清掉（有 fcitx 时按键全被吞）。
            const wasFocused = bar.isFocused();
            viewData.beginOverlayKeyboard();
            if (wasFocused) bar.refreshImeFocus();
            else bar.focus();
        } else if (opacity <= 0.001) {
            blurInput();
            // 回到常规：补回客户端焦点，防止搜索栏/总览收起后没人有焦点
            viewData.restoreWaylandFocus();
        }
        wasFullyVisible = fullyVisible;
    };

    const setLevel = (value: number, nextRoute: LauncherRoute) => {
        route = nextRoute;
        level = nextRoute === "line" ? clampNumber(value, -1, 1) : clampNumber(value, 0, 1);
        apply();
    };

    // ── 搜索结果 ──────────────────────────────────────────────────────────────────────────────
    let querySeq = 0;
    let aiSeq = 0;
    let queryTimer: number | undefined;
    let currentResults: SearchResult[] = [];
    let currentQuery = "";
    let currentResolvedQuery: string | undefined;

    function toSearchBarItem(result: SearchResult): SearchBarItem {
        return {
            key: `${result.badge ?? ""}:${result.id}`,
            id: result.id,
            title: result.title,
            subtitle: result.subtitle,
            badge: result.badge,
            icon: result.icon,
            iconBadge: result.iconBadge,
            remote: result.remote,
            data: result,
        };
    }

    function requestSearch(value: string, delay = 80) {
        const seq = ++querySeq;
        aiSeq++;
        if (queryTimer !== undefined) {
            clearTimeout(queryTimer);
            queryTimer = undefined;
        }
        if (!value.trim()) {
            search.cancel();
            currentResults = [];
            currentQuery = "";
            currentResolvedQuery = undefined;
            bar.hideResults();
            return;
        }
        queryTimer = window.setTimeout(async () => {
            queryTimer = undefined;
            const response = await search.search(value);
            // 输入已经变了，或者这次搜索被中断；异步结果直接丢弃
            if (!response || seq !== querySeq) return;
            currentResults = response.results;
            currentQuery = response.query;
            currentResolvedQuery = response.resolvedQuery;
            if (response.results.length === 0) {
                bar.setItems([
                    {
                        key: SEARCH_ASK_AI_ID,
                        id: SEARCH_ASK_AI_ID,
                        title: "询问 AI",
                        subtitle: `未找到匹配项，把“${response.query}”交给 AI`,
                        badge: "AI",
                        icon: async () => searchAskAiIcon,
                    },
                ]);
            } else {
                bar.setItems(response.results.map(toSearchBarItem));
            }
            bar.setSelected(0);
        }, delay);
    }

    function activateResult(item: SearchBarItem, iconEl?: HTMLElement) {
        if (item.id === SEARCH_ASK_AI_ID) {
            // 和 Copilot 键一致：有输入交给 AI，无输入收起
            copilot();
            return;
        }
        const result = item.data as SearchResult | undefined;
        if (!result) return;
        const foundIndex = currentResults.indexOf(result);
        const selectedIndex = foundIndex >= 0 ? foundIndex : 0;
        const selectionResults = foundIndex >= 0 ? currentResults : [result];
        const selectionQuery = currentQuery || bar.text().trim();
        recordLocalSearchSelection({
            results: selectionResults,
            selectedIndex,
            query: selectionQuery,
            resolvedQuery: currentResolvedQuery,
            actor: "user",
        });
        // 先量图标，closeSearch 会同步清空结果 DOM；启动动画从这一格开始
        const rect = iconEl ? elementRect(iconEl) : undefined;
        pendingSearchLaunchSource = rect ? { rect, iconSrc: sourceIconSrc(iconEl) } : undefined;
        // 确认结果后先收起搜索栏；全局预览里由退出预览的流程恢复停靠位置
        closeSearch();
        void Promise.resolve()
            .then(() => result.run())
            .catch((error) => console.warn(`[search] 执行 ${result.id} 失败:`, error))
            .finally(() => {
                pendingSearchLaunchSource = undefined;
            });
    }

    function clearSearch() {
        querySeq++;
        aiSeq++;
        if (queryTimer !== undefined) {
            clearTimeout(queryTimer);
            queryTimer = undefined;
        }
        search.cancel();
        currentResults = [];
        currentQuery = "";
        currentResolvedQuery = undefined;
        bar.setText("");
        bar.hideResults();
    }

    function closeSearch() {
        clearSearch();
        if (viewData.overview || (route === "line" && level >= 0.9999)) {
            // 全局预览里搜索栏固定显示，不能收进工作区外
            blurInput();
            return;
        }
        viewData.requestLauncherLevel(0);
    }

    function openSearch() {
        if (viewData.overview || currentOpacity >= 0.999) {
            bar.focus();
            return;
        }
        viewData.requestLauncherLevel(-1);
    }

    /** 把按键文字接进搜索框：全局预览里搜索框没聚焦时，其它按键也交给搜索 */
    function insertText(text: string) {
        openSearch();
        bar.focus();
        bar.insertText(text);
    }

    async function handToAi(text: string) {
        const seq = ++aiSeq;
        const handled = await search.askAi(text);
        // AI 返回前搜索栏已关闭、重新输入或又发起一次 AI 请求：不要覆盖当前状态
        if (seq !== aiSeq) return;
        if (!handled) {
            bar.showNotice("AI 未接入");
            return;
        }
        bar.setText("");
        bar.hideResults();
    }

    function copilot() {
        if (currentOpacity < 0.5) {
            openSearch();
            return;
        }
        const text = bar.text();
        if (text) void handToAi(text);
        else closeSearch();
    }

    return {
        setLevel,
        isVisible: () => currentOpacity >= 0.5,
        blur: blurInput,
        open: openSearch,
        close: closeSearch,
        hasText: () => bar.hasText(),
        insertText,
        copilot,
        setAiHandler: (handler) => search.setAiHandler(handler),
        search,
        setStageSize: (height) => {
            if (height <= 0) return;
            stageHeight = height;
            apply();
        },
        setTopInset: (px) => {
            topInset = Math.max(0, px);
            apply();
        },
        setUiScale: (value) => {
            if (value <= 0 || value === scale) return;
            scale = value;
            apply();
        },
    };
}

/** 启动台：放在空桌面右边，显示应用图标，和空桌面一样是特殊虚拟屏 */
function createLaunchpadContent() {
    // 外层用未缩放的视觉 px 避让工具栏；内部 grid 再按界面缩放
    const root = view().data({ "desktop-ui": "launchpad" }).style({
        position: "absolute",
        top: "0px",
        left: "0px",
        right: "0px",
        bottom: "0px",
        boxSizing: "border-box",
        overflow: "hidden",
    });
    const grid = view("x", "wrap").style({
        width: "100%",
        height: "100%",
        padding: "48px",
        boxSizing: "border-box",
        alignContent: "flex-start",
        justifyContent: "flex-start",
        gap: "18px",
        overflowY: "auto",
        zoom: "var(--desktop-ui-scale, 1)",
    });
    root.add(grid);
    // 启动台直接铺在壁纸上，文字统一白色 + 淡阴影
    const labelStyle = {
        color: gTextStyle.color.inverse,
        textShadow: "0 1px 2px rgba(0, 0, 0, 0.45), 0 0 8px rgba(0, 0, 0, 0.3)",
    };
    const loadingEl = txt("正在加载应用…")
        .style({ padding: "8px", opacity: "0.6", ...labelStyle })
        .addInto(grid);
    const tileFactory = createAppTileFactory({
        iconConfig: { theme: setting.get("icon.theme") },
        root: null,
        tileWidth: 96,
        tileHeight: 104,
        iconSize: 64,
        labelSize: 13,
        labelStyle,
        settingsIconBox: 64,
        onSettingsClick: (source) => openSettingsWindow(source),
    });

    void desktopApps()
        .catch(() => [] as DesktopApp[])
        .then(async (apps) => {
            loadingEl.remove();
            grid.add(tileFactory.createSettingsTile());
            if (apps.length === 0 && listRemoteApps().length === 0) {
                txt("未找到应用")
                    .style({ padding: "8px", opacity: "0.6", ...labelStyle })
                    .addInto(grid);
                return;
            }
            const batchSize = 40;
            for (let i = 0; i < apps.length; i += batchSize) {
                grid.add(apps.slice(i, i + batchSize).map((app) => tileFactory.createAppTile(app)));
                if (i + batchSize < apps.length) await scheduler.yield();
            }
            // 远端应用跟在本地之后，互联条目变化实时增删
            mountRemoteAppTiles(grid, tileFactory);
        });
    return root;
}

/** 开始菜单：按需构建应用格子，图标只在实际可见时加载 */
function createStartMenu(
    tipEl: HTMLElement,
    showTip: (op?: { state?: "show" | "hide" | "toggle"; anchorEl?: HTMLElement }) => void,
) {
    const iconConfig: DesktopIconConfig = {
        theme: setting.get("icon.theme"),
    };
    const menu = view("x", "wrap")
        .style({
            width: "calc(80vw / var(--desktop-ui-scale, 1))",
            height: "calc(80vh / var(--desktop-ui-scale, 1))",
            padding: "20px",
            borderRadius: `${gRadius.container}px`,
            // 内容滚动交给菜单自身，避免整个桌面参与滚动和重排
            overflowY: "auto",
            alignContent: "flex-start",
            background: "rgba(245, 245, 245, 0.96)",
            backdropFilter: "blur(12px)",
            boxShadow: gShadowStyle.panel,
            contain: "layout paint style",
        })
        .addInto(tipEl);
    const loadingEl = txt("正在加载应用…").style({ padding: "8px", opacity: "0.6" }).addInto(menu);

    const tileFactory = createAppTileFactory({
        iconConfig,
        root: menu.el,
        tileWidth: 80,
        tileHeight: 80,
        iconSize: 40,
        labelSize: 12,
        settingsIconBox: 48,
        onSettingsClick: (source) => {
            showTip({ state: "hide" });
            openSettingsWindow(source);
        },
        onAppLaunch: () => showTip({ state: "hide" }),
    });

    // 元数据在空闲时预取；展开时如果注入了测试应用列表，按注入的列表读取
    const prefetchedApps = desktopApps().catch(() => [] as DesktopApp[]);
    let buildPromise: Promise<void> | null = null;
    function build() {
        if (buildPromise) return buildPromise;
        buildPromise = (async () => {
            const apps = testApps ? await desktopApps().catch(() => [] as DesktopApp[]) : await prefetchedApps;
            loadingEl.remove();
            menu.add(tileFactory.createSettingsTile());
            if (apps.length === 0 && listRemoteApps().length === 0) {
                txt("未找到应用").style({ padding: "8px", opacity: "0.6" }).addInto(menu);
                return;
            }
            // 分批插入：先让首屏尽快出现，其余在空闲帧继续，避免一次长任务卡住点击
            const batchSize = 40;
            for (let i = 0; i < apps.length; i += batchSize) {
                const batch = apps.slice(i, i + batchSize).map((app) => tileFactory.createAppTile(app));
                menu.add(batch);
                if (i + batchSize < apps.length) await scheduler.yield();
            }
            // 远端应用跟在本地之后，互联条目变化实时增删
            mountRemoteAppTiles(menu, tileFactory);
        })();
        return buildPromise;
    }

    const startMenuBtn = view()
        .style({
            width: "48px",
            height: "48px",
            borderRadius: "12px",
            background: "#00aaff",
        })
        .on("click", () => {
            build();
            showTip({ state: "toggle" });
        });
    return startMenuBtn;
}

tools.registerTool("startMenuFullScreen", ({ tipEl, showTip }) => createStartMenu(tipEl, showTip), {
    selfBackground: true,
});

tools.registerTool(
    "clock",
    ({ tipEl, showTip }) => {
        const clockEl = view("x")
            .style({ alignItems: "center", padding: `0 ${px(sSize2.paddingx)}`, cursor: "pointer" })
            .data({ tool: "clock" });
        const hh = view();
        const mm = view();
        clockEl.add([hh, nNumber(":"), mm]);
        userRegistry.get(userRegistry.buildVarId("time[].hour", [localDeviceId])).getAndSubscribe((v) => {
            hh.clear().add(nNumber(v.toString().padStart(2, "0")));
        });
        userRegistry.get(userRegistry.buildVarId("time[].minute", [localDeviceId])).getAndSubscribe((v) => {
            mm.clear().add(nNumber(v.toString().padStart(2, "0")));
        });

        const panel = createClockPanel(userRegistry, localDeviceId);
        panel.el.addInto(tipEl);
        clockEl.on("click", () => {
            showTip({ state: "show", anchorEl: clockEl.el });
        });
        return clockEl;
    },
    { selfBackground: true },
);

tools.registerTool("apps", ({ tipEl, showA, showTip, onTipVisibleChange }) => {
    const appsEl = view().style({
        display: "flex",
        flexDirection: "inherit",
        maxWidth: "800px",
        overflowX: "auto",
    });
    const a = showA;

    const iconConfig: DesktopIconConfig = {
        theme: setting.get("icon.theme"),
    };

    desktopApps().then(async (apps) => {
        console.log(apps);

        const browserApp =
            apps.find((app) => app.name === "Google Chrome") ||
            apps.find((app) => app.name === "Firefox") ||
            apps.find((app) => app.name === "Microsoft Edge");
        const fileManagerApp =
            apps.find((app) => app.name === "org.gnome.Nautilus") || apps.find((app) => app.name === "Dolphin");
        const terminalApp =
            apps.find((app) => app.name === "org.gnome.Terminal") || apps.find((app) => app.name === "Konsole");

        if (browserApp) {
            appLauncher(
                async () =>
                    (await MSysApi.getDesktopIcon(browserApp.icon, iconConfig)) ||
                    fs.readFileAsDataURLSync("/assets/icons/browser.png"),
                browserApp.name,
                browserApp.exec,
                browserApp.env,
                browserApp.desktopFile,
                () => showTip({ state: "hide" }),
                expandDesktopCommand(browserApp, browserApp).args,
            ).addInto(appsEl);
        }
        if (fileManagerApp) {
            appLauncher(
                async () =>
                    (await MSysApi.getDesktopIcon(fileManagerApp.icon, iconConfig)) ||
                    fs.readFileAsDataURLSync("/assets/icons/file-manager.png"),
                fileManagerApp.name,
                fileManagerApp.exec,
                fileManagerApp.env,
                fileManagerApp.desktopFile,
                () => showTip({ state: "hide" }),
                expandDesktopCommand(fileManagerApp, fileManagerApp).args,
            ).addInto(appsEl);
        }
        if (terminalApp) {
            appLauncher(
                async () =>
                    (await MSysApi.getDesktopIcon(terminalApp.icon, iconConfig)) ||
                    fs.readFileAsDataURLSync("/assets/icons/terminal.png"),
                terminalApp.name,
                terminalApp.exec,
                terminalApp.env,
                terminalApp.desktopFile,
                () => showTip({ state: "hide" }),
                expandDesktopCommand(terminalApp, terminalApp).args,
            ).addInto(appsEl);
        }
    });
    /** appid → 图标；「某应用有哪些窗口」直接从 server 的窗口表算 */
    const nowApps = new Map<string, ElType<HTMLElement>>();
    const pendingApps = new Set<string>();
    /** handle → appid：`window.closed` 时窗口已从表里移除，靠它定位是哪个应用没了窗口 */
    const handleAppid = new Map<WinHandle, string>();
    const autoHide = createAnimationGear({ v: 0 }, { transition: { duration: 400 } });
    autoHide.setUpdateCallback((v) => {
        if (v.v === 1) {
            showTip({ state: "hide" });
        }
    });
    autoHide.addState("reset", { v: 0 }, ["hide"]);
    autoHide.addState("hide", { v: 1 }, ["reset"]);

    // ── 悬浮预览 ──────────────────────────────────────────────────────────────
    // 卡片统一尺寸：窗口缩略图按比例放进固定区域，不同窗口不会再把弹窗撑成不同大小
    const PREVIEW_CARD_WIDTH = 200;
    const PREVIEW_CARD_HEIGHT = 150;
    const PREVIEW_HEADER_HEIGHT = 24;
    const PREVIEW_GAP = 6;
    const PREVIEW_CARD_GAP = 8;
    const PREVIEW_THUMB_HEIGHT = PREVIEW_CARD_HEIGHT - PREVIEW_HEADER_HEIGHT - PREVIEW_GAP;
    const previewColumn = a === "left" || a === "right";

    type PreviewLayer = { el: ElType<HTMLElement>; width: number; height: number };
    type PreviewAnim = {
        from?: PreviewLayer;
        to?: PreviewLayer;
        fromW: number;
        fromH: number;
        toW: number;
        toH: number;
    };

    const preview = view()
        .style({ position: "relative", display: "block", flexShrink: "0", overflow: "hidden" })
        .on("pointerenter", () => {
            autoHide.moveTo("reset");
        })
        .on("pointerleave", () => {
            autoHide.moveTo("hide");
        })
        .addInto(tipEl);

    let currentPreviewAppid: string | undefined;
    let currentPreviewLayer: PreviewLayer | undefined;
    let previewAnim: PreviewAnim | undefined;
    let previewVisible = false;
    onTipVisibleChange((visible) => {
        previewVisible = visible;
    });

    /** 卡片数量决定弹窗内容尺寸；一排窗口越宽，弹窗跟着变宽 */
    function previewSize(count: number) {
        const n = Math.max(1, count);
        return previewColumn
            ? { width: PREVIEW_CARD_WIDTH, height: n * PREVIEW_CARD_HEIGHT + (n - 1) * PREVIEW_CARD_GAP }
            : { width: n * PREVIEW_CARD_WIDTH + (n - 1) * PREVIEW_CARD_GAP, height: PREVIEW_CARD_HEIGHT };
    }

    /** 切换 icon 时旧层淡出、新层淡入，同时插值容器尺寸，避免弹窗瞬移和跳变 */
    const previewGear = createAnimationGear({ p: 1 }, { transition: { duration: 180, map: timingFunction.easeOut } });
    previewGear.setUpdateCallback(({ p }) => {
        const anim = previewAnim;
        if (!anim) return;
        preview.style({
            width: `${anim.fromW + (anim.toW - anim.fromW) * p}px`,
            height: `${anim.fromH + (anim.toH - anim.fromH) * p}px`,
        });
        anim.from?.el.style({ opacity: `${1 - p}` });
        anim.to?.el.style({ opacity: `${p}`, scale: `${0.98 + 0.02 * p}` });
    });
    function finishPreviewAnim() {
        const anim = previewAnim;
        if (!anim) return;
        previewAnim = undefined;
        anim.from?.el.remove();
        anim.to?.el.style({ opacity: "1", scale: "1" });
        preview.style({ width: `${anim.toW}px`, height: `${anim.toH}px` });
        if (anim.to) currentPreviewLayer = anim.to;
    }
    function runPreviewAnim(anim: PreviewAnim) {
        // 打断上一段时先落到它的目标，再从当前画面继续，避免两个旧层叠在一起
        finishPreviewAnim();
        previewAnim = anim;
        previewGear.moveTo({ p: 0 }, 0);
        previewGear.moveTo({ p: 1 }, { duration: 180, map: timingFunction.easeOut }, finishPreviewAnim);
    }
    function setPreviewLayer(layer: PreviewLayer, animate: boolean) {
        finishPreviewAnim();
        const from = currentPreviewLayer;
        if (!animate || !from || !previewVisible) {
            from?.el.remove();
            layer.el.style({ opacity: "1", scale: "1" });
            preview.style({ width: `${layer.width}px`, height: `${layer.height}px` });
            currentPreviewLayer = layer;
            return;
        }
        runPreviewAnim({
            from,
            to: layer,
            fromW: from.width,
            fromH: from.height,
            toW: layer.width,
            toH: layer.height,
        });
    }
    function animatePreviewSize(width: number, height: number) {
        finishPreviewAnim();
        const layer = currentPreviewLayer;
        if (!layer) {
            preview.style({ width: `${width}px`, height: `${height}px` });
            return;
        }
        const fromW = layer.width;
        const fromH = layer.height;
        layer.width = width;
        layer.height = height;
        runPreviewAnim({ fromW, fromH, toW: width, toH: height });
    }

    function createPreviewCard(info: WindowInfo, layerEl: ElType<HTMLElement>) {
        const card = view("y").style({
            width: `${PREVIEW_CARD_WIDTH}px`,
            height: `${PREVIEW_CARD_HEIGHT}px`,
            flexShrink: "0",
            borderRadius: `${gRadius.item}px`,
            overflow: "hidden",
            background: "#ffffff",
            cursor: "pointer",
            position: "relative",
            boxSizing: "border-box",
        });
        const header = view("x").style({
            width: "100%",
            height: `${PREVIEW_HEADER_HEIGHT}px`,
            flexShrink: "0",
            alignItems: "center",
            gap: "4px",
            padding: "0 4px 0 8px",
            boxSizing: "border-box",
        });
        header.add(
            aLineText()
                .sv(info.title || "未命名窗口")
                .style({
                    ...gTextStyle.captionStrong,
                    color: gTextStyle.color.primary,
                    flex: "1",
                    minWidth: "0",
                    width: "auto",
                }),
        );
        header.add(
            createWindowCloseButton({
                size: 20,
                onClick: () => {
                    server.server.notify("window.close", info.handle);
                    // 立刻从预览里拿掉，不用等 window.closed 回来
                    card.remove();
                    finishPreviewAnim();
                    const count = layerEl.el.children.length;
                    if (count === 0) {
                        if (currentPreviewAppid === info.appid) {
                            currentPreviewAppid = undefined;
                            finishPreviewAnim();
                            currentPreviewLayer?.el.remove();
                            currentPreviewLayer = undefined;
                        }
                        showTip({ state: "hide" });
                        return;
                    }
                    if (currentPreviewLayer?.el === layerEl) {
                        const size = previewSize(count);
                        animatePreviewSize(size.width, size.height);
                    }
                },
            }).style({ flexShrink: "0" }),
        );
        const thumb = view().style({
            width: "100%",
            height: `${PREVIEW_THUMB_HEIGHT}px`,
            marginTop: `${PREVIEW_GAP}px`,
            flexShrink: "0",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            background: "#f0f0f2",
        });
        const rawCanvas = server.server.windows.preview(info.handle);
        if (rawCanvas && rawCanvas.width > 1 && rawCanvas.height > 1) {
            const fit = fitSize(rawCanvas.width, rawCanvas.height, PREVIEW_CARD_WIDTH, PREVIEW_THUMB_HEIGHT, true);
            const canvas = ele("canvas")
                .style({ width: `${fit.width}px`, height: `${fit.height}px`, display: "block" })
                .attr({ width: fit.width, height: fit.height });
            const ctx = canvas.el.getContext("2d");
            if (ctx) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = "high";
                ctx.drawImage(rawCanvas, 0, 0, rawCanvas.width, rawCanvas.height, 0, 0, fit.width, fit.height);
            }
            thumb.add(canvas);
        } else {
            thumb.add(
                txt("暂无预览").style({
                    ...gTextStyle.caption,
                    color: gTextStyle.color.muted,
                }),
            );
        }
        card.add([header, thumb]);
        card.on("click", () => {
            jump2Win(info.handle);
        });
        return card;
    }

    function buildPreviewLayer(appid: string): PreviewLayer {
        const allWin = server.server.windows.list().filter((w) => w.appid === appid);
        const size = previewSize(allWin.length);
        const el = view().style({
            position: "absolute",
            left: "0",
            top: "0",
            width: `${size.width}px`,
            height: `${size.height}px`,
            display: "flex",
            gap: `${PREVIEW_CARD_GAP}px`,
            flexDirection: previewColumn ? "column" : "row",
            transformOrigin: "center",
            opacity: "1",
            scale: "1",
        });
        for (const info of allWin) el.add(createPreviewCard(info, el));
        preview.add(el);
        return { el, width: size.width, height: size.height };
    }

    async function addAppIcon(appid: string) {
        if (!appid) return;
        // window.changed 会连发多次，await 期间不能放第二个进来（否则图标重复）
        if (nowApps.has(appid) || pendingApps.has(appid)) return;
        pendingApps.add(appid);
        try {
            const desk = await desktopApp(appid);
            const iconPath = async () => (await MSysApi.getDesktopIcon(desk?.icon || "", iconConfig)) || "";
            const appEl = appIconEl();
            loadAppIcon(appEl, iconPath, desk?.name || appid);
            appsEl.add(appEl);
            nowApps.set(appid, appEl);
            appEl.on("click", () => {
                const allWin = server.server.windows.list().filter((w) => w.appid === appid);
                if (allWin.length === 0) return;
                const focusedWinIndex = allWin.findIndex((w) => w.states.activated);
                if (focusedWinIndex === -1) {
                    jump2Win(allWin[0].handle);
                } else {
                    const nextIndex = (focusedWinIndex + 1) % allWin.length;
                    jump2Win(allWin[nextIndex].handle);
                }
            });
            appEl
                .on("pointerenter", () => {
                    if (!nowApps.has(appid)) return;
                    autoHide.moveTo("reset");
                    const switching = previewVisible && currentPreviewAppid !== appid;
                    if (!previewVisible || currentPreviewAppid !== appid) {
                        const layer = buildPreviewLayer(appid);
                        currentPreviewAppid = appid;
                        setPreviewLayer(layer, previewVisible);
                    }
                    showTip({ state: "show", anchorEl: appEl.el, animate: switching });
                })
                .on("pointerleave", () => {
                    autoHide.moveTo("hide");
                });
        } finally {
            pendingApps.delete(appid);
        }
    }
    for (const info of server.server.windows.list()) {
        if (info.appid) {
            handleAppid.set(info.handle, info.appid);
            addAppIcon(info.appid);
        }
    }
    function checkAndTryRm(appid: string) {
        const iconEl = nowApps.get(appid);
        if (!iconEl) return;
        if (server.server.windows.list().some((w) => w.appid === appid)) return;
        iconEl.remove();
        nowApps.delete(appid);
    }
    // 一次订阅覆盖全部客户端：appid 落到窗口上就补图标
    server.server.on("window.changed", (info) => {
        if (!info.appid) return;
        handleAppid.set(info.handle, info.appid);
        addAppIcon(info.appid);
    });
    server.server.on("window.closed", (handle) => {
        const appid = handleAppid.get(handle);
        handleAppid.delete(handle);
        if (appid) checkAndTryRm(appid);
    });
    return appsEl;
});

tools.registerTool(
    "login",
    ({ tipEl, showTip }) => {
        const el = view("x")
            .style({ alignItems: "center" })
            .add(getIconXEl("shutdown", { size: 20, width: 24, height: 24 }));

        const menu = uSystemMenu({
            onLock: () => state.setState("lock"),
            onLogout: async () => {
                const t = await confirm("确认 注销？");
                if (t) exitDesktop(true);
            },
            onShutdown: async () => {
                const t = await confirm("确认 关机？");
                if (t) MSysApi.login("shutdown");
            },
            onReboot: async () => {
                const t = await confirm("确认 重启？");
                if (t) MSysApi.login("restart");
            },
            onSuspend: async () => {
                const t = await confirm("确认 挂起？");
                if (t) await suspendDesktop();
            },
        });
        menu.el.addInto(tipEl);

        el.on("click", () => {
            showTip({ state: "toggle" });
        });
        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "mediaControl",
    ({ tipEl, showTip }) => {
        const btn = button(getIconXEl("music", { size: 20, width: 24, height: 24 })).on("click", () => {
            showTip();
        });

        const media = mMedia({
            map: async (k) => {
                return {
                    data: userRegistry.get(userRegistry.buildVarId("media[].set[]", ["*", k])),
                    play: userRegistry.get(userRegistry.buildVarId("media[].set[].play", ["*", k])),
                    currentTime: userRegistry.get(userRegistry.buildVarId("media[].set[].currentTime", ["*", k])),
                    next: () => userRegistry.get(userRegistry.buildVarId("media[].set[].next", ["*", k])).set?.(true),
                    previous: () =>
                        userRegistry.get(userRegistry.buildVarId("media[].set[].previous", ["*", k])).set?.(true),
                };
            },
        });

        media.el.addInto(tipEl);

        userRegistry.get(userRegistry.buildVarId("media[].set", ["*"])).getAndSubscribe((ids) => media.setList(ids));

        return btn;
    },
    { selfBackground: true },
);

tools.registerTool(
    "tray",
    ({ tipEl, showTip }) => {
        const el = view("x").style({ alignItems: "center" });
        userRegistry.get(userRegistry.buildVarId("tray[].set", ["*"])).getAndSubscribe(async (ids) => {
            el.clear();
            for (const id of ids) {
                // 托盘图标多为透明符号图标，不加白底槽位；远端条目在右下角显示连接角标
                const icon = uIconTile({
                    size: 24,
                    plain: true,
                    remote: userIdOwner(id) !== localDeviceId,
                    fallbackIcon: "launcher",
                });
                icon.el.data({ "tray-item": id });
                icon.el.addInto(el);
                const menuEl = tTrayMenu({
                    click: () => {
                        userRegistry.get(userRegistry.buildVarId("tray[].set[].active", ["*", id])).set?.(true);
                    },
                    clickItem: () => {
                        showTip({ state: "hide", anchorEl: icon.el.el });
                    },
                    onItemClick: (menuId) => {
                        userRegistry.get(userRegistry.buildVarId("tray[].set[].menuClick", ["*", id])).set?.(menuId);
                    },
                });

                icon.el.on("click", async () => {
                    const menu = await userRegistry.get(userRegistry.buildVarId("tray[].set[].menu", ["*", id])).get();
                    if (!menu) return;
                    menuEl.setTree(menu);
                    pack(tipEl).clear();
                    menuEl.el.addInto(tipEl);
                    showTip({ state: "show", anchorEl: icon.el.el });
                });
                // 订阅而不是只取一次：应用后续换图标 / 改标题时远程和本地都能跟着更新
                userRegistry.get(userRegistry.buildVarId("tray[].set[]", ["*", id])).getAndSubscribe((data) => {
                    if (!data) return;
                    icon.setIcon(data.icon || undefined);
                    menuEl.setTitle(data.title);
                });
            }
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "power",
    ({ tipEl, showTip, showToast, onTipVisibleChange }) => {
        const el = view("x").style({ alignItems: "center" });

        // 顶部显示电池状态
        const batteryIndicator = getIconXEl("battery", { size: 20, width: 24, height: 24 });
        el.add(batteryIndicator.el);

        let batteryPercentage = 0;
        userRegistry.get(userRegistry.buildVarId("power.battery[]", [localDeviceId])).getAndSubscribe((v) => {
            batteryPercentage = v;
            batteryIndicator.sv("value", v / 100);
        });

        // 弹出框显示详情
        const panel = createPowerPanel(userRegistry, {
            localDeviceId: connect.getId(),
        });
        panel.el.addInto(tipEl);
        onTipVisibleChange(panel.setVisible);

        const notify = (title: string, detail: string) => {
            showToast(uStatusToast({ icon: "battery", title, detail }), { duration: 3000, key: "power" });
        };

        // UPower 新增电池设备（耳机、鼠标、键盘等）或电源设备时提示电量
        const knownPowerPaths = new Set(MSysApi.power.getDevices().map((device) => device.path));
        const powerTypeLabels: Record<string, string> = {
            "Line Power": "交流电源",
            Battery: "电池",
            Ups: "UPS",
            Monitor: "显示器",
            Mouse: "鼠标",
            Keyboard: "键盘",
            Pda: "掌上设备",
            Phone: "手机",
            "Media Player": "播放器",
            Tablet: "平板",
            Computer: "电脑",
            "Gaming Input": "游戏手柄",
            Pen: "触控笔",
            Touchpad: "触摸板",
            Modem: "调制解调器",
            Network: "网络设备",
            Headset: "耳机",
            Speakers: "音箱",
            Headphones: "耳机",
            Video: "视频设备",
            "Other Audio": "音频设备",
            "Remote Control": "遥控器",
            Printer: "打印机",
            Scanner: "扫描仪",
            Camera: "相机",
            Wearable: "穿戴设备",
            Toy: "玩具",
            "Bluetooth Generic": "蓝牙设备",
        };
        MSysApi.power.on("device-added", async (device) => {
            if (knownPowerPaths.has(device.path)) return;
            knownPowerPaths.add(device.path);
            try {
                const type = await device.getType();
                const label = powerTypeLabels[type] ?? "设备";
                if (type === "Line Power") {
                    notify("电源已接入", label);
                    return;
                }
                const percentage = Math.round(await device.getPercentage());
                const model = (await device.getModel()).trim();
                const name = model && model !== "Unknown" ? model : "";
                const title = type === "Battery" || type === "Ups" ? `发现${label}` : `${label}已连接`;
                notify(title, name ? `${name} · ${percentage}%` : `${percentage}%`);
            } catch {
                // 设备在读取过程中移除时忽略
            }
        });
        MSysApi.power.on("device-removed", (path) => {
            knownPowerPaths.delete(path);
        });

        // 插拔电源：监听本机 Line Power 设备的 online，而不是电池是否正在充电
        let lastLinePowerOnline: boolean | undefined;
        let linePowerIds: string[] = [];
        const linePowerOnline = new Map<string, boolean>();
        const linePowerUnsubs = new Map<string, () => void>();
        const updateLinePowerOnline = () => {
            const values = linePowerIds
                .map((id) => linePowerOnline.get(id))
                .filter((value): value is boolean => typeof value === "boolean");
            if (values.length === 0) {
                lastLinePowerOnline = undefined;
                return;
            }
            const online = values.some(Boolean);
            if (lastLinePowerOnline !== undefined && lastLinePowerOnline !== online) {
                notify(online ? "电源已接入" : "电源已断开", `${Math.round(batteryPercentage)}%`);
            }
            lastLinePowerOnline = online;
        };
        userRegistry.get(userRegistry.buildVarId("power[].devices", [localDeviceId])).getAndSubscribe((ids) => {
            linePowerIds = ids ?? [];
            const next = new Set(linePowerIds);
            for (const [id, unsubscribe] of linePowerUnsubs) {
                if (next.has(id)) continue;
                unsubscribe();
                linePowerUnsubs.delete(id);
                linePowerOnline.delete(id);
            }
            for (const id of linePowerIds) {
                if (linePowerUnsubs.has(id)) continue;
                const key = userRegistry.buildVarId("power[].devices[]", [localDeviceId, id]);
                const unsubscribe = userRegistry.get(key).getAndSubscribe((value) => {
                    if (!value) return;
                    if (value.type !== "Line Power" || typeof value.online !== "boolean") return;
                    linePowerOnline.set(id, value.online);
                    updateLinePowerOnline();
                });
                linePowerUnsubs.set(id, unsubscribe);
            }
            updateLinePowerOnline();
        });

        el.on("click", () => {
            showTip({ state: "show", anchorEl: el.el });
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "ai",
    ({ tipEl, showTip, showToast, onTipVisibleChange }) => {
        const el = button(getIconXEl("ai", { size: 20, width: 24, height: 24 })).on("click", () => {
            showTip();
        });
        el.data({ "ai-tool": "1" });

        const statusMeta: Record<AgentStatusState | "offline", { label: string; color: string; desc: string }> = {
            offline: { label: "未连接", color: "#8e8e93", desc: "没有 agent adapter 连接桌面" },
            idle: { label: "空闲", color: "#34c759", desc: "已连接桌面，等待输入或事件" },
            busy: { label: "忙碌", color: "#ff9f0a", desc: "正在处理请求或事件" },
        };
        const dot = view().style({
            width: "8px",
            height: "8px",
            borderRadius: "50%",
            flexShrink: "0",
        });
        const statusLabel = txt("").style({ ...gTextStyle.strong, color: gTextStyle.color.primary });
        const statusDesc = txt("").style({ ...gTextStyle.caption, color: gTextStyle.color.secondary });
        const statusRow = ui
            .barItem()
            .style({
                height: px(sSize(1.5)),
                display: "flex",
                alignItems: "center",
                gap: px(sSize2.paddingx),
                padding: `0 ${px(sSize2.paddingx)}`,
                boxSizing: "border-box",
            })
            .add([dot, view("y").style({ gap: "1px", minWidth: "0", flexGrow: "1" }).add([statusLabel, statusDesc])]);

        const history = view("y").style({
            width: "100%",
            height: px(sSize(6)),
            boxSizing: "border-box",
            padding: px(sSize2.paddingx),
            gap: px(sSize2.paddingx),
            borderRadius: px(gRadius.item),
            background: gGlassStyle.itemInBg.backgroundColor,
            overflowY: "auto",
            overflowX: "hidden",
        });

        const renderStatus = () => {
            const status = agentServer.status();
            const meta = statusMeta[status] ?? statusMeta.offline;
            dot.style({ background: meta.color });
            statusLabel.sv(meta.label);
            statusDesc.sv(meta.desc);
            el.el.dataset.aiStatus = status;
        };

        const renderHistory = () => {
            const entries = [
                ...agentServer.inputs().map((input) => ({ role: "user" as const, text: input.text, at: input.at })),
                ...agentServer.messages().map((message) => ({
                    role: "assistant" as const,
                    text: message.text,
                    at: message.at,
                })),
            ].sort((a, b) => a.at - b.at);
            history.clear();
            if (entries.length === 0) {
                history.add(
                    view("x")
                        .style({ flexGrow: "1", alignItems: "center", justifyContent: "center" })
                        .add(txt("暂无对话").style({ ...gTextStyle.body, color: gTextStyle.color.secondary })),
                );
                return;
            }
            for (const entry of entries) {
                const bubble = view("y").style({
                    maxWidth: "85%",
                    width: "fit-content",
                    alignSelf: entry.role === "user" ? "flex-end" : "flex-start",
                    padding: `${px(6)} ${px(10)}`,
                    borderRadius: px(12),
                    boxSizing: "border-box",
                    background: entry.role === "user" ? "#007aff" : "#ffffffcc",
                    color: entry.role === "user" ? "#ffffff" : gTextStyle.color.primary,
                    ...gTextStyle.body,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    userSelect: "text",
                });
                bubble.el.dataset.aiRole = entry.role;
                bubble.add(txt(entry.text));
                history.add(bubble);
            }
            requestAnimationFrame(() => {
                history.el.scrollTop = history.el.scrollHeight;
            });
        };

        renderStatus();
        renderHistory();
        agentServer.onStatus(renderStatus);
        agentServer.onMessage(renderHistory);
        agentServer.onInput(renderHistory);
        onTipVisibleChange((visible) => {
            if (visible) renderHistory();
        });

        showAgentMessageToast = (message) => {
            const detail = message.text.length > 240 ? `${message.text.slice(0, 240)}…` : message.text;
            showToast(uStatusToast({ icon: "ai", title: "AI", detail }), {
                duration: 8000,
                key: "agent-message",
            });
        };

        const panel = ui.bar([statusRow, history]);
        panel.el.style({ width: px(sSize(8)) });
        panel.el.addInto(tipEl);
        panel.el.data({ "ai-panel": "1" });
        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "clipboard",
    ({ tipEl, showTip, showToast }) => {
        if (!clipboard) return view().add(txt("剪贴板未就绪"));
        const station = clipboard;
        clipboardStationTool = createClipboardStationTool({
            station,
            tipEl,
            onCopy: () => showTip({ state: "hide" }),
            onDragItem: handleStationDrag,
        });
        showClipboardTip = showTip;
        const el = clipboardStationTool.el;
        clipboardToolEl = el.el;
        if (activeDrag) clipboardStationTool.setDragActive(true);
        el.on("click", () => {
            showTip({ state: "show", anchorEl: el.el });
        });

        // 只对新复制进来的条目提示；删除、清空、把历史条目放回剪贴板都不弹
        let known = new Set(station.items.map((item) => item.id));
        station.subscribe(() => {
            const added = station.items.filter((item) => !known.has(item.id));
            known = new Set(station.items.map((item) => item.id));
            const latest = added.find((item) => item.kind === "clipboard");
            if (!latest) return;
            showToast(
                uStatusToast({
                    icon: "clipboard",
                    title: clipboardPreview(latest),
                    detail: `${latest.appid || "未知应用"} · ${clipboardTime(latest.time)}`,
                }),
                { duration: 2200, key: "clipboard" },
            );
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "network",
    ({ tipEl, showTip, showToast, onTipVisibleChange }) => {
        const el = view("x")
            .style({ alignItems: "center" })
            .add(getIconXEl("wifi", { size: 20, width: 24, height: 24 }));
        const notify = (title: string, detail: string) => {
            showToast(uStatusToast({ icon: "wifi", title, detail }), { duration: 3200, key: "network" });
        };
        const panel = createWifiPanel(userRegistry, {
            localDeviceId,
            toggleWifiAccessPoint: async (ap) => {
                const device = MSysApi.network.getWifiDevices()[0];
                if (!device) return;
                if (ap.connected) await device.disconnect();
                else await device.connect(ap.ssid);
            },
        });
        panel.el.addInto(tipEl);
        onTipVisibleChange((visible) => {
            panel.setVisible(visible);
            if (visible) void requestWifiScan();
        });

        watchConnectedItems({
            list: userRegistry.get(userRegistry.buildVarId("wifi[].accessPoints", [localDeviceId])),
            item: (key) => userRegistry.get(userRegistry.buildVarId("wifi[].accessPoints[]", [localDeviceId, key])),
            label: (value) => value.ssid,
            onConnect: (ssid) => notify("Wi-Fi 已连接", ssid),
            onDisconnect: (ssid) => notify("Wi-Fi 已断开", ssid),
        });

        el.on("click", () => {
            showTip({ state: "show", anchorEl: el.el });
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "connect",
    ({ tipEl, showTip, showToast, onTipVisibleChange }) => {
        const el = view("x")
            .style({ alignItems: "center" })
            .add(getIconXEl("connect", { size: 20, width: 24, height: 24 }).el);
        const panel = createConnectPanel(userRegistry, {
            localDeviceId,
            toggleConnectDevice: async (device) => {
                if (device.connected) {
                    await disconnectDevice(device.id);
                } else {
                    await connectDevice(device.id);
                }
            },
        });
        panel.el.addInto(tipEl);
        onTipVisibleChange(panel.setVisible);

        const notify = (title: string, detail: string) => {
            showToast(uStatusToast({ icon: "connect", title, detail }), { duration: 3200, key: "connect" });
        };
        showConnectMessageToast = (from, text) => {
            const connection = connect.getConnection(from);
            const name = connection && connection.remoteDeviceName !== "unknown" ? connection.remoteDeviceName : from;
            showToast(uStatusToast({ icon: "connect", title: `来自 ${name} 的消息`, detail: text }), {
                duration: 6000,
                key: "connect-message",
            });
        };
        watchConnectedItems({
            list: userRegistry.get(userRegistry.buildVarId("connect[].devices", [localDeviceId])),
            item: (key) => userRegistry.get(userRegistry.buildVarId("connect[].devices[]", [localDeviceId, key])),
            label: (value) => value.name,
            onAdded: (name) => notify("新互联设备", name),
            onConnect: (name) => notify("互联已连接", name),
            onDisconnect: (name) => notify("互联已断开", name),
        });

        el.on("click", () => {
            showTip({ state: "show", anchorEl: el.el });
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "blue",
    ({ tipEl, showTip, showToast, onTipVisibleChange }) => {
        const el = view("x")
            .add(getIconXEl("blue", { size: 20, width: 24, height: 24 }).el)
            .style({ alignItems: "center" });
        const notify = (title: string, detail: string) => {
            showToast(uStatusToast({ icon: "blue", title, detail }), { duration: 3200, key: "blue" });
        };
        const panel = createBluePanel(userRegistry, {
            localDeviceId,
            toggleBlueDevice: async (device) => {
                let target: blueDevice | undefined;
                for (const candidate of MSysApi.blue.getDevices()) {
                    if ((await candidate.getAddress()) === device.address) {
                        target = candidate;
                        break;
                    }
                }
                if (!target) return;
                if (device.connected) {
                    await target.disconnect();
                    return;
                }
                // 未配对的设备直接 Connect 会以 D-Bus 错误失败，这里只连已配对（bonded）的设备
                if (!(await target.isPaired()) && !(await target.isBonded())) return;
                await target.connect();
            },
        });
        panel.el.addInto(tipEl);
        onTipVisibleChange((visible) => {
            panel.setVisible(visible);
            if (visible) void refreshBlueDevices?.();
        });

        watchConnectedItems({
            list: userRegistry.get(userRegistry.buildVarId("blue[].devices", [localDeviceId])),
            item: (key) => userRegistry.get(userRegistry.buildVarId("blue[].devices[]", [localDeviceId, key])),
            label: (value) => value.name,
            onAdded: (name) => notify("发现蓝牙设备", name),
            onConnect: (name) => notify("蓝牙已连接", name),
            onDisconnect: (name) => notify("蓝牙已断开", name),
        });

        el.on("click", () => {
            showTip({ state: "show", anchorEl: el.el });
        });

        return el;
    },
    { selfBackground: true },
);

tools.registerTool(
    "notifications",
    ({ tipEl, showTip, showToast, hideToast }) => {
        const btn = button(getIconXEl("notification", { size: 20, width: 24, height: 24 })).on("click", () => {
            showTip();
        });

        const notificationView = (id: string, x: UserRegistrySchema["notification[].set[]"]) => ({
            ...x,
            remote: userIdOwner(id) !== localDeviceId,
            delete: () => {
                userRegistry.get(userRegistry.buildVarId("notification[].set[].delete", ["*", id]))?.set?.(true);
            },
        });
        const nl = nNotiList({
            map: async (id) => {
                const x = await userRegistry.get(userRegistry.buildVarId("notification[].set[]", ["*", id])).get();
                return notificationView(id, x);
            },
        });

        userRegistry.get(userRegistry.buildVarId("notification[].set", ["*"])).getAndSubscribe((ids) => {
            nl.setList(ids);
        });

        // 每条通知是 OSD 列表里独立的一项；同一条通知更新时替换对应项
        const toastKey = (key: string) => `notification:${key}`;
        const removeToastNote = (key: string) => {
            hideToast(toastKey(key));
        };
        const showToastNote = (
            key: string,
            note: { title: string; content: string; appIcon?: string; image?: string },
        ) => {
            showToast(
                nNotiToast({
                    title: note.title,
                    content: note.content,
                    icon: note.appIcon,
                    image: note.image,
                    remote: userIdOwner(key) !== localDeviceId,
                }),
                {
                    duration: 4500,
                    key: toastKey(key),
                },
            );
        };

        // 每条通知单独订阅，replaces_id 复用同一个 id 时也能再次提示
        const itemUnsubs = new Map<string, () => void>();
        let seeded = false;
        userRegistry.get(userRegistry.buildVarId("notification[].set", ["*"])).getAndSubscribe((ids) => {
            const keep = new Set(ids.map((id) => String(id)));
            for (const [key, unsubscribe] of [...itemUnsubs]) {
                if (keep.has(key)) continue;
                unsubscribe();
                itemUnsubs.delete(key);
                removeToastNote(key);
            }
            for (const id of ids) {
                const key = String(id);
                if (itemUnsubs.has(key)) continue;
                const suppressFirst = !seeded;
                let firstValue = true;
                const unsubscribe = userRegistry
                    .get(userRegistry.buildVarId("notification[].set[]", ["*", key]))
                    .getAndSubscribe((value) => {
                        const isFirstValue = firstValue;
                        firstValue = false;
                        if (!value) {
                            removeToastNote(key);
                            return;
                        }
                        nl.update(key, notificationView(key, value));
                        if (value.closed) {
                            removeToastNote(key);
                            return;
                        }
                        if (isFirstValue && suppressFirst) return;
                        showToastNote(key, value);
                    });
                itemUnsubs.set(key, unsubscribe);
            }
            seeded = true;
        });

        nl.el.addInto(tipEl);

        return btn;
    },
    { selfBackground: true },
);

tools.registerTool(
    "ime",
    ({ tipEl, showTip }) => {
        return createImeTool({ ime: () => ime, tipEl, showTip });
    },
    { selfBackground: true },
);

tools.registerTool("virtualKeyboard", () => {
    const el = view("x")
        .style({
            width: px(24),
            height: px(28),
            alignItems: "center",
            justifyContent: "center",
            borderRadius: px(gRadius.item),
            cursor: "pointer",
            flexShrink: "0",
        })
        .add(getIconXEl("keyboard", { size: 20, width: 22, height: 22 }));
    el.data({ "virtual-keyboard-tool": "1" });
    el.on("click", () => ensureVirtualKeyboard().toggle());
    vkbToolEl = el;
    updateVirtualKeyboardTool();
    return el;
});

tools.registerTool(
    "volume",
    ({ tipEl, showTip, showToast }) => {
        const btn = button(getIconXEl("speaker", { size: 20, width: 24, height: 24 })).on("click", () => {
            showTip();
        });

        // raw 只读观测；用户操作走 user 的 setSetCallback，落到 pactl
        const volumeKey = <K extends keyof UserRegistrySchema & string>(template: K) =>
            userRegistry.buildVarId(template, [localDeviceId]);
        const outputVolume = userRegistry.get(volumeKey("volume[].output.default.volume"));
        const inputVolume = userRegistry.get(volumeKey("volume[].input.default.volume"));
        const outputMuted = userRegistry.get(volumeKey("volume[].output.default.muted"));
        const inputMuted = userRegistry.get(volumeKey("volume[].input.default.muted"));
        const m = vVolume({
            outputM: {
                get: () => outputMuted.get(),
                subscribe: (cb) => outputMuted.subscribe(cb),
                getAndSubscribe: (cb) => outputMuted.getAndSubscribe(cb),
                set: (value) => outputMuted.set?.(value) ?? Promise.resolve(),
            },
            inputM: {
                get: () => inputMuted.get(),
                subscribe: (cb) => inputMuted.subscribe(cb),
                getAndSubscribe: (cb) => inputMuted.getAndSubscribe(cb),
                set: (value) => inputMuted.set?.(value) ?? Promise.resolve(),
            },
            outputV: {
                get: () => outputVolume.get(),
                subscribe: (cb) => outputVolume.subscribe(cb),
                getAndSubscribe: (cb) => outputVolume.getAndSubscribe(cb),
                set: (value) => outputVolume.set?.(value) ?? Promise.resolve(),
            },
            inputV: {
                get: () => inputVolume.get(),
                subscribe: (cb) => inputVolume.subscribe(cb),
                getAndSubscribe: (cb) => inputVolume.getAndSubscribe(cb),
                set: (value) => inputVolume.set?.(value) ?? Promise.resolve(),
            },
        });

        m.el.addInto(tipEl);

        const state = { outputV: 0, outputM: false, inputV: 0, inputM: false };
        // 一次只显示发生变化的那一路：输出或输入，不并排显示两个进度条
        const notify = (kind: "output" | "input") => {
            const row = uLevelRow({ icon: kind === "output" ? "speaker" : "mic" });
            row.sv(kind === "output" ? state.outputV : state.inputV, kind === "output" ? state.outputM : state.inputM);
            showToast(row.el, { duration: 1800, key: "volume" });
        };
        let lastOutputV: number | undefined;
        let lastOutputM: boolean | undefined;
        let lastInputV: number | undefined;
        let lastInputM: boolean | undefined;
        userRegistry.get(volumeKey("volume[].output.default.volume")).getAndSubscribe((value) => {
            const changed = lastOutputV !== undefined && lastOutputV !== value;
            lastOutputV = value;
            state.outputV = value;
            if (changed) notify("output");
        });
        userRegistry.get(volumeKey("volume[].output.default.muted")).getAndSubscribe((value) => {
            const changed = lastOutputM !== undefined && lastOutputM !== value;
            lastOutputM = value;
            state.outputM = value;
            if (changed) notify("output");
        });
        userRegistry.get(volumeKey("volume[].input.default.volume")).getAndSubscribe((value) => {
            const changed = lastInputV !== undefined && lastInputV !== value;
            lastInputV = value;
            state.inputV = value;
            if (changed) notify("input");
        });
        userRegistry.get(volumeKey("volume[].input.default.muted")).getAndSubscribe((value) => {
            const changed = lastInputM !== undefined && lastInputM !== value;
            lastInputM = value;
            state.inputM = value;
            if (changed) notify("input");
        });

        return btn;
    },
    { selfBackground: true },
);

function createBrightnessDisplays() {
    const source = userRegistry.get(userRegistry.buildVarId("brightness[].displays", ["*"]));
    const grid = uBrightnessList();
    const sliders = new Map<string, { el: ElType<HTMLElement>; unsubscribe: () => void }>();

    const unsub = source.getAndSubscribe((ids) => {
        const keep = new Set(ids.map((key) => key as string));
        for (const [key, slider] of [...sliders]) {
            if (keep.has(key)) continue;
            slider.unsubscribe();
            sliders.delete(key);
        }

        for (const key of ids) {
            const mapKey = key as string;
            if (sliders.has(mapKey)) continue;

            const brightnessKey = userRegistry.buildVarId("brightness[].displays[].brightness", ["*", key]);
            const brightnessSource = userRegistry.get(brightnessKey);
            const setBrightness = MUtils.throttle((v: number) => {
                brightnessSource.set?.(v * 100)?.catch((error) => {
                    console.warn("[brightness] 设置亮度失败", key, error);
                });
            }, 50);
            const slider = uBrightnessSlider({
                onChange: setBrightness,
                onEnd: () => setBrightness.flush(),
            });

            const itemKey = userRegistry.buildVarId("brightness[].displays[]", ["*", key]);
            const unsubItem = userRegistry.get(itemKey).getAndSubscribe((v) => {
                // 列表先移除、item 后删除等顺序下会收到 undefined
                if (!v) return;
                slider.el.style({
                    opacity: v.writable ? "1" : "0.5",
                    pointerEvents: v.writable ? "auto" : "none",
                });
            });
            const unsubBrightness = brightnessSource.getAndSubscribe((v) => {
                if (typeof v !== "number") return;
                slider.sv(v / 100);
            });
            sliders.set(mapKey, {
                el: slider.el,
                unsubscribe: () => {
                    unsubItem();
                    unsubBrightness();
                },
            });
        }

        grid.setSliders(ids.map((key) => ({ key: key as string, el: sliders.get(key as string)?.el ?? view() })));
    });
    return {
        id: "brightness.displays",
        type: "dynamic-list",
        el: grid.el,
        unmount: () => {
            unsub();
            for (const slider of sliders.values()) slider.unsubscribe();
            sliders.clear();
        },
    };
}

tools.registerTool(
    "brightness",
    ({ tipEl, showTip, showToast }) => {
        const btn = button(getIconXEl("sun", { size: 20, width: 24, height: 24 })).on("click", () => {
            showTip();
        });

        const displays = createBrightnessDisplays();
        displays.el.addInto(tipEl);

        const toastUnsubs = new Map<string, () => void>();
        userRegistry.get(userRegistry.buildVarId("brightness[].displays", ["*"])).getAndSubscribe((ids) => {
            const keep = new Set(ids.map((id) => String(id)));
            for (const [key, unsub] of [...toastUnsubs]) {
                if (keep.has(key)) continue;
                unsub();
                toastUnsubs.delete(key);
            }
            for (const id of ids) {
                const key = String(id);
                if (toastUnsubs.has(key)) continue;
                let lastValue: number | undefined;
                const brightness = userRegistry.get(
                    userRegistry.buildVarId("brightness[].displays[].brightness", ["*", key]),
                );
                const unsub = brightness.getAndSubscribe((value) => {
                    if (typeof value !== "number") return;
                    const changed = lastValue !== undefined && lastValue !== value;
                    lastValue = value;
                    if (!changed) return;
                    // 只显示最后变化的那块屏幕，一次一个进度条
                    const row = uLevelRow({ icon: "sun" });
                    row.sv(value / 100);
                    showToast(row.el, { duration: 1800, key: "brightness" });
                });
                toastUnsubs.set(key, unsub);
            }
        });

        return btn;
    },
    { selfBackground: true },
);

(() => {
    const day = view("x");
    const clockEl = view("x");
    const y = view();
    const m = view();
    const d = view();
    const w = view();
    day.add([y, nNumber("/"), m, nNumber("/"), d, nNumber(" "), w]);
    const hh = view();
    const mm = view();
    clockEl.add([hh, nNumber(":", { fontSize: 120 }), mm]);
    userRegistry.get(userRegistry.buildVarId("time[].year", [localDeviceId])).getAndSubscribe((v) => {
        y.clear().add(nNumber(v.toString()));
    });
    userRegistry.get(userRegistry.buildVarId("time[].month", [localDeviceId])).getAndSubscribe((v) => {
        m.clear().add(nNumber(v.toString()));
    });
    userRegistry.get(userRegistry.buildVarId("time[].day", [localDeviceId])).getAndSubscribe((v) => {
        d.clear().add(nNumber(v.toString()));
    });
    userRegistry.get(userRegistry.buildVarId("time[].weekday", [localDeviceId])).getAndSubscribe((v) => {
        w.clear().add(nNumber(v.toString()));
    });
    userRegistry.get(userRegistry.buildVarId("time[].hour", [localDeviceId])).getAndSubscribe((v) => {
        hh.clear().add(nNumber(v.toString().padStart(2, "0"), { fontSize: 120 }));
    });
    userRegistry.get(userRegistry.buildVarId("time[].minute", [localDeviceId])).getAndSubscribe((v) => {
        mm.clear().add(nNumber(v.toString().padStart(2, "0"), { fontSize: 120 }));
    });
    const lockWallpaper = wallpaper.bind("lock", image(defaultWallpaperSrc, "wallpaper")).style({
        width: "100%",
        height: "100%",
        objectFit: "cover",
        objectPosition: "center",
    });
    lockScreenView.style({ width: "100%", height: "100%" }).add([
        lockWallpaper,
        view("y")
            .style({ position: "absolute", ...xPosition(0.5, 0.4), alignItems: "center", gap: px(40) })
            .add([day, clockEl]),
    ]);

    lockScreenPassword.style({ width: "100%", height: "100%", backdropFilter: "blur(40px)" });

    const inputEl = ui.passwd();
    inputEl.placeholder("请输入密码");
    inputEl.el.style({ width: px(sSize(5)), height: px(sSize(1)) });
    focusLockPassword = () => inputEl.focus();
    clearLockPassword = () => inputEl.clear();
    lockPasswordValue = () => inputEl.el.gv;
    let cheking = false;
    async function check() {
        if (cheking) return;
        cheking = true;
        inputEl.disable(true);
        const r = await myde.MSysApi.verifyUserPassword(inputEl.el.gv);
        if (r) {
            inputEl.clear();
            inputEl.disable(false);
            cheking = false;

            stateLock.setState("out");
        } else {
            inputEl.clear();
            inputEl.disable(false);
            inputEl.placeholder("密码错误，请重试"); // todo pam code
            cheking = false;
        }
    }

    let lockKeyboardOpen = true;
    const keyboardBtn = view()
        .add(getIconXEl("keyboard", { size: 16, width: sSize(1), height: sSize(1) }))
        .style({
            ...gGlassStyle.justItem,
            width: px(sSize(1)),
            height: px(sSize(1)),
            borderRadius: px(sSize2.radius1),
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
        })
        .data({ "lock-keyboard-toggle": "1" })
        .on("click", () => setLockKeyboardOpen(!lockKeyboardOpen));

    lockScreenPassword.add(
        view("x")
            .add([
                keyboardBtn,
                inputEl.el,
                view()
                    .add(getIconXEl("chevron.right", { size: 16, width: sSize(1), height: sSize(1) }))
                    .style({
                        ...gGlassStyle.justItem,
                        width: px(sSize(1)),
                        height: px(sSize(1)),
                        borderRadius: px(sSize2.radius1),
                    })
                    .on("click", check),
            ])
            .style({ gap: px(8), position: "absolute", ...xPosition(0.5, 0.6) }),
    );

    inputEl.el.on("change", () => {
        check();
    });
    inputEl.el.on("input", () => {
        stateLock.setState("passwd");
    });

    // 锁屏键盘：时钟界面 Enter 进密码界面，其它字符直接进密码界面并输入；密码界面 Esc 回时钟；
    // 时钟界面 Esc 熄屏，息屏时任意键先唤回时钟（没有 DPMS 的窗口模式/测试也靠这里兜底）
    window.addEventListener("keydown", (e) => {
        if (state.getState() !== "lock") return;
        const lockState = stateLock.getState();
        if (lockState === "xipin") {
            e.preventDefault();
            e.stopPropagation();
            stateLock.setState("lock");
            return;
        }
        if (lockState === "passwd") {
            if (e.key === "Escape") {
                // 校验进行中不打断，避免结果回来时已经不在密码界面
                if (cheking) return;
                e.preventDefault();
                e.stopPropagation();
                stateLock.setState("lock");
            }
            return;
        }
        if (lockState !== "lock") return;
        if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            stateLock.setState("passwd");
            return;
        }
        if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            stateLock.setState("xipin");
            return;
        }
        if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
            e.preventDefault();
            e.stopPropagation();
            stateLock.setState("passwd");
            inputEl.inputKey(e.key);
        }
    });

    // 锁屏使用独立 ASCII 键盘：直接写进密码框，不经过输入法
    const asciiKeyboard = createAsciiKeyboard({
        dispatcher: {
            key: (press) => {
                if (press.code === "Backspace" || press.code === "Enter") {
                    inputEl.inputKey(press.code);
                    stateLock.setState("passwd");
                    return;
                }
                if ([...press.key].length === 1) {
                    inputEl.inputKey(press.key);
                    stateLock.setState("passwd");
                }
            },
            text: (text) => {
                for (const ch of text) inputEl.inputKey(ch);
                stateLock.setState("passwd");
            },
        },
    });
    const lockKeyboardWrap = view()
        .style({
            position: "absolute",
            bottom: px(28),
            left: "50%",
            transform: "translateX(-50%)",
            width: "calc(92vw / var(--desktop-ui-scale, 1))",
            maxWidth: px(920),
            height: px(270),
            display: "block",
        })
        .add(asciiKeyboard.el);
    lockScreenPassword.add(lockKeyboardWrap);

    function setLockKeyboardOpen(open: boolean) {
        lockKeyboardOpen = open;
        lockKeyboardWrap.style({ display: open ? "block" : "none" });
        keyboardBtn.style({
            background: open ? "#ffffff" : gGlassStyle.itemInBg.backgroundColor,
        });
    }
    setLockKeyboardOpen(true);

    // ── 指纹解锁 ────────────────────────────────────────────────────────────────────────────────
    // 指纹识别走 fprintd；设备同一时间只能被一个客户端 claim，只在锁屏界面显示时占用。
    function createFingerprintHint(style: Record<string, string>) {
        const label = txt("");
        const el = view("x")
            .add([getIconXEl("fingerprint", { size: 22, width: 22, height: 22, color: "#ffffff" }), label])
            .style({
                ...style,
                position: "absolute",
                display: "none",
                alignItems: "center",
                gap: px(8),
                color: "#ffffff",
                fontSize: px(15),
                whiteSpace: "nowrap",
                textShadow: "0 1px 4px rgba(0, 0, 0, 0.45)",
                pointerEvents: "none",
            });
        return {
            el,
            set(text: string, visible: boolean) {
                label.el.textContent = text;
                el.style({ display: visible ? "flex" : "none" });
            },
        };
    }

    const clockFingerprintHint = createFingerprintHint({
        left: "50%",
        bottom: px(52),
        transform: "translateX(-50%)",
    });
    const passwordFingerprintHint = createFingerprintHint({
        ...xPosition(0.5, 0.52),
        transform: "translate(-50%, -52%)",
    });
    lockScreenView.add(clockFingerprintHint.el);
    lockScreenPassword.add(passwordFingerprintHint.el);

    // 指纹只通过 registry 使用：request/stop 由锁屏状态驱动，提示和解锁订阅发布状态。
    const fingerprintLockVisible = () =>
        state.getState() === "lock" && (stateLock.getState() === "lock" || stateLock.getState() === "passwd");

    rawRegistry.get(localKey("fingerprint[].verify")).getAndSubscribe((verify, isFirst) => {
        const visible = verify.hint !== "" && fingerprintLockVisible();
        clockFingerprintHint.set(verify.hint, visible);
        passwordFingerprintHint.set(verify.hint, visible);

        if (isFirst) return;
        if (verify.state === "matched" && verify.match && fingerprintLockVisible()) {
            clearLockPassword?.();
            stateLock.setState("out");
            return;
        }
        // 会话已结束（含自己的命名空间租约超时）：锁屏还显示就重新申请。
        // 已有活跃租约时不能再申请，否则续租触发的状态广播会再次申请形成忙循环。
        if (fingerprintLockVisible() && !verify.active) requestLockFingerprint();
    });
})();

// ── 输入聚合层 ────────────────────────────────────────────────────────────────────────────────────
// DOM 原生事件与 input api（evdev）聚合为统一输入事件流，传入 MSysApi.inputSim 模拟 DOM 事件，
// UI 组件与 wayland 窗口转发照旧消费模拟出的 DOM 事件
// 聚合：window capture 捕获真实 DOM 事件 + input api 设备事件，都归一化为 UniInputEvent
// 来源只以 source 标记保留类型数据（现实难以同源双触发，不做去重）；合成事件（!isTrusted）不回流防环
// 分发：统一 dispatchInput() → inputSim.emit()，evdev 判定/换算工具见 input_evdev.ts
// 注册必须早于所有 UI 监听（紧接着的 plant 循环就会注册 Tools 的 window capture click）：被吞掉的原生事件
// 只对注册在它之后的监听不可见；排在它之前的监听仍会先收到原生事件，而原生 click 不受 preventDefault 影响
// （它不是兼容鼠标事件）且派发在合成 click 之后，于是同一次物理点击会被处理两遍
const inputSim = MSysApi.inputSim;
const inputApi = MSysApi.input;
// 设置窗口列出设备，热插拔时刷新
inputApi?.on("deviceAdded", notifyInputDevices);
inputApi?.on("deviceRemoved", notifyInputDevices);
// CapsLock/NumLock 是整机锁定状态：桌面输入层是唯一状态源，变化时同步给 Wayland 客户端，
// 并点亮物理键盘的指示灯（只作用于正在读取的设备，window 模式下没有读取设备）
inputSim.onLockChange((locks) => {
    server.server.setKeyboardLocks(locks);
    inputApi?.setLeds(locks);
});

const exitModifiers = { meta: false, shift: false, ctrl: false, alt: false };

// ── window 模式：宿主把触摸板 pinch 合成成 Ctrl+wheel，桌面再转发给 Wayland 客户端 ──
// desktop 模式由 evdev 的 TouchpadInput 直接产生 pinch；window 模式拿不到 evdev，
// 只能从 Chromium 的 Ctrl+wheel 里还原 scale。物理 Ctrl+滚轮不在这里处理。
type PointerInput = Extract<UniInputEvent, { kind: "pointer" }>;
const hostGestureMode = MSysApi.display.getType() !== "desktop";
let hostPinch: { target: WinHandle; scale: number; timer?: ReturnType<typeof setTimeout> } | undefined;

function isHostPinch(e: PointerInput): boolean {
    return hostGestureMode && e.ctrlKey === true && !exitModifiers.ctrl;
}

function endHostPinch(): void {
    if (!hostPinch) return;
    if (hostPinch.timer !== undefined) clearTimeout(hostPinch.timer);
    notifyGesture(hostPinch.target, { type: "pinch", phase: "end", cancelled: false });
    hostPinch = undefined;
}

function handleHostPinch(e: PointerInput): void {
    // Chromium 把 Wayland pinch 的 scale 增量合成为 Ctrl+wheel：deltaY 约等于 -scale增量×100
    const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? window.innerHeight : 1;
    const step = Math.exp((-(e.deltaY ?? 0) * unit) / 100);
    if (!hostPinch) {
        const target = sendGestureEvent({ type: "pinch", phase: "begin", fingers: 2 }, e.x, e.y);
        if (target === undefined) return;
        hostPinch = { target, scale: 1 };
    }
    hostPinch.scale = Math.min(10, Math.max(0.1, hostPinch.scale * step));
    notifyGesture(hostPinch.target, {
        type: "pinch",
        phase: "update",
        deltaX: 0,
        deltaY: 0,
        scale: hostPinch.scale,
        rotation: 0,
    });
    if (hostPinch.timer !== undefined) clearTimeout(hostPinch.timer);
    const timer = setTimeout(endHostPinch, 120);
    (timer as { unref?: () => void }).unref?.();
    hostPinch.timer = timer;
}

/** 退出桌面进程；logout 为 true 时同时注销登录会话，回到登录界面 */
function exitDesktop(logout: boolean) {
    if (logout) MSysApi.login("logout");
    window.close();
}

/** 在进入 inputSim 和桌面 UI 之前处理退出键；返回 true 表示已触发退出 */
function checkExitKey(e: UniInputEvent): boolean {
    if (e.kind !== "key") return false;
    const down = e.type === "down";
    if (EXIT_KEY.meta.includes(e.code)) exitModifiers.meta = down;
    else if (EXIT_KEY.shift.includes(e.code)) exitModifiers.shift = down;
    else if (EXIT_KEY.ctrl.includes(e.code)) exitModifiers.ctrl = down;
    else if (EXIT_KEY.alt.includes(e.code)) exitModifiers.alt = down;

    if (!down || e.repeat) return false;
    if (e.code === EXIT_KEY.e && exitModifiers.meta && exitModifiers.shift) return true;
    if (e.code === EXIT_KEY.delete && exitModifiers.ctrl && exitModifiers.alt) return true;
    return false;
}

/** 键盘亮度键：优先调内置屏，没有内置屏时调所有可写外接屏（每次 5%） */
function adjustBrightness(delta: number) {
    const writable = MSysApi.brightness.getDisplays().filter((display) => display.writable);
    const backlights = writable.filter((display) => display.kind === "backlight");
    const targets = backlights.length > 0 ? backlights : writable;
    for (const display of targets) {
        const base = brightnessTargets.get(display.id) ?? display.brightness;
        const value = Math.min(100, Math.max(0, Math.round(base + delta)));
        brightnessTargets.set(display.id, value);
        void MSysApi.brightness.setBrightness(display.id, value).catch((error) => {
            console.warn("[brightness] 调整亮度失败", display.id, error);
        });
    }
}

/** 亮度键在输入聚合层处理，锁屏时也可用；不再转发给客户端 */
function checkBrightnessKey(e: UniInputEvent): boolean {
    if (e.kind !== "key") return false;
    const up = e.code === InputEventCodes.KEY_BRIGHTNESSUP || e.webCode === "BrightnessUp";
    const down = e.code === InputEventCodes.KEY_BRIGHTNESSDOWN || e.webCode === "BrightnessDown";
    if (!up && !down) return false;
    if (e.type === "down" && !e.repeat) adjustBrightness(up ? 5 : -5);
    return true;
}

/** 默认输出设备；音量键只调它 */
function defaultSink() {
    return MSysApi.volume.getSinks().find((device) => device.isDefault);
}

/** 键盘音量键：默认输出每次 5% */
function adjustVolume(delta: number) {
    const sink = defaultSink();
    if (!sink) return;
    const base = volumeTargets.get(sink.id) ?? sink.volume ?? 0;
    const value = Math.round(Math.min(1, Math.max(0, base + delta)) * 100) / 100;
    volumeTargets.set(sink.id, value);
    void MSysApi.volume.setDeviceVolume(sink.id, value);
}

/** 键盘静音键：切换默认输出的静音状态 */
function toggleVolumeMute() {
    const sink = defaultSink();
    if (!sink) return;
    void MSysApi.volume.setDeviceMute(sink.id, "toggle");
}

/** 音量/静音键在输入聚合层处理，锁屏时也可用；不再转发给客户端 */
function checkVolumeKey(e: UniInputEvent): boolean {
    if (e.kind !== "key") return false;
    const up = e.code === InputEventCodes.KEY_VOLUMEUP || e.webCode === "AudioVolumeUp";
    const down = e.code === InputEventCodes.KEY_VOLUMEDOWN || e.webCode === "AudioVolumeDown";
    const mute = e.code === InputEventCodes.KEY_MUTE || e.webCode === "AudioVolumeMute";
    if (!up && !down && !mute) return false;
    if (e.type === "down" && !e.repeat) {
        if (mute) toggleVolumeMute();
        else adjustVolume(up ? 0.05 : -0.05);
    }
    return true;
}

/** 菜单键：在指针位置合成一次右键按下/抬起，客户端和桌面 UI 都按右键处理；不再转发给客户端 */
function checkContextMenuKey(e: UniInputEvent): boolean {
    if (e.kind !== "key") return false;
    const menu =
        e.code === InputEventCodes.KEY_COMPOSE ||
        e.code === InputEventCodes.KEY_MENU ||
        e.code === InputEventCodes.KEY_CONTEXT_MENU ||
        e.webCode === "ContextMenu";
    if (!menu) return false;
    if (e.type !== "down" || e.repeat) return true;
    const pointer: PointerInput = {
        kind: "pointer",
        type: "down",
        x: mousePos.x,
        y: mousePos.y,
        button: 2,
        pointerType: "mouse",
        pointerId: 1,
        isPrimary: true,
        source: e.source,
    };
    dispatchInput(pointer);
    dispatchInput({ ...pointer, type: "up" });
    return true;
}

/** 媒体键目标：优先正在播放的播放器，没有时用最近加入的 */
function currentMediaPlayer() {
    const players = MSysApi.media.getPlayers();
    return players.find((player) => mediaPlaying.get(player.getServerName())) ?? players.at(-1);
}

/** 媒体键在输入聚合层处理，锁屏时也可用；不再转发给客户端 */
function checkMediaKey(e: UniInputEvent): boolean {
    if (e.kind !== "key") return false;
    const playPause = e.code === InputEventCodes.KEY_PLAYPAUSE || e.webCode === "MediaPlayPause";
    const play =
        e.code === InputEventCodes.KEY_PLAY || e.code === InputEventCodes.KEY_PLAYCD || e.webCode === "MediaPlay";
    const pause = e.code === InputEventCodes.KEY_PAUSECD || e.webCode === "MediaPause";
    const next = e.code === InputEventCodes.KEY_NEXTSONG || e.webCode === "MediaTrackNext";
    const previous = e.code === InputEventCodes.KEY_PREVIOUSSONG || e.webCode === "MediaTrackPrevious";
    const stop = e.code === InputEventCodes.KEY_STOPCD || e.webCode === "MediaStop";
    if (!playPause && !play && !pause && !next && !previous && !stop) return false;
    if (e.type === "down" && !e.repeat) {
        const player = currentMediaPlayer();
        if (player) {
            if (playPause) player.playPause();
            else if (play) player.play();
            else if (pause) player.pause();
            else if (next) player.next();
            else if (previous) player.previous();
            else player.stop();
        }
    }
    return true;
}

/** 分发：统一传入新 api（当前行为为模拟 DOM 事件） */
function dispatchInput(e: UniInputEvent) {
    idleTracker?.activity();
    if (checkExitKey(e)) {
        // 锁屏界面退出时连登录会话一起注销，避免留下无人看的会话
        exitDesktop(state.getState() === "lock");
        return;
    }
    if (screenOffState !== "on") {
        // 用任意输入唤醒，唤醒这一下不交给应用；锁屏息屏时回到锁屏界面
        // 被吞掉的按下/抬起不会成对到达，清掉指针归属避免一直停在某个客户端上
        pointerRoutes.clear();
        for (const id of [...touchRoutes.keys()]) cancelTouchRoute(id);
        pointerTarget = undefined;
        void setScreenOff(false);
        if (stateLock.getState() === "xipin") stateLock.setState("lock");
        return;
    }
    if (checkBrightnessKey(e)) return;
    if (checkVolumeKey(e)) return;
    if (checkMediaKey(e)) return;
    if (checkContextMenuKey(e)) return;
    // 触控板页激活时，触屏接触点先尝试交给触摸板变换器；落在键盘 UI 上的仍走普通触摸
    if (keyboardTouchpad?.handle(e)) return;
    // 滚轮/触摸板：先按窗口几何命中转发给 Wayland 客户端，再模拟 DOM 事件给桌面 UI。
    // 源信息（触摸板连续滚动、高精度刻度）随统一事件带下来，不能等模拟成 DOM WheelEvent 再取。
    if (e.kind === "pointer" && e.type === "wheel") {
        if (isHostPinch(e)) {
            handleHostPinch(e);
            return;
        }
        // 工具栏全局预览按钮上滚轮，或 Super+滚轮，都等同 Super+←/→。
        // 这类滚轮不转发给客户端，但仍模拟成 DOM wheel，让桌面 UI 统一按 DOM 事件处理。
        const target = e.target instanceof Element ? e.target : document.elementFromPoint(e.x, e.y);
        const overOverview = target instanceof Element && target.closest('[data-tool="overview"]') !== null;
        const screenWheel =
            overOverview ||
            ((screenWheelSequence() || e.metaKey === true || exitModifiers.meta) && !polkitDialog?.isOpen());
        if (!screenWheel) sendScrollEvent(e);
        inputSim.emit({ ...e, metaKey: e.metaKey === true || exitModifiers.meta });
        return;
    }
    inputSim.emit(e);
}

// 聚合层指针位置（视口坐标）：DOM 事件直接取坐标，evdev 相对设备做位移积分
const inputPointerPos = { x: Math.floor(window.innerWidth / 2), y: Math.floor(window.innerHeight / 2) };

// 统一重新模拟的真实事件（click/auxclick/contextmenu 等由 inputSim 从 down/up 合成，原生的直接吞掉；
// hover 类（pointerover/out/enter/leave）不在其中，DOM 来源放行原生事件，evdev 来源由 inputSim 按目标变化补齐；
// keydown 原生默认行为也被屏蔽，文本输入由 inputSim 在未被 preventDefault 时补齐）
const SWALLOWED_EVENTS = [
    "pointerdown",
    "pointerup",
    "pointermove",
    "mousedown",
    "mouseup",
    "mousemove",
    "wheel",
    "click",
    "auxclick",
    "dblclick",
    "contextmenu",
    "keydown",
    "keyup",
];

function domInputEvent(e: Event) {
    if (!e.isTrusted) return; // 合成事件不回流
    e.stopImmediatePropagation();
    e.preventDefault();
    if (e instanceof KeyboardEvent) {
        dispatchInput({
            kind: "key",
            type: e.type === "keydown" ? "down" : "up",
            code: MInputMap.mapKeyCode(e.code),
            webCode: e.code,
            key: e.key,
            repeat: e.repeat,
            source: "dom",
            target: e.target,
        });
        return;
    }
    if (e instanceof WheelEvent) {
        dispatchInput({
            kind: "pointer",
            type: "wheel",
            x: e.clientX,
            y: e.clientY,
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            deltaMode: e.deltaMode,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            source: "dom",
            target: e.target,
        });
        return;
    }
    if (e instanceof PointerEvent && (e.type === "pointerdown" || e.type === "pointerup" || e.type === "pointermove")) {
        inputPointerPos.x = e.clientX;
        inputPointerPos.y = e.clientY;
        dispatchInput({
            kind: "pointer",
            type: e.type === "pointerdown" ? "down" : e.type === "pointerup" ? "up" : "move",
            x: e.clientX,
            y: e.clientY,
            button: e.button,
            pointerType: e.pointerType === "touch" || e.pointerType === "pen" ? e.pointerType : "mouse",
            pointerId: e.pointerId,
            isPrimary: e.isPrimary,
            source: "dom",
            target: e.target,
        });
    }
}

for (const type of SWALLOWED_EVENTS) {
    window.addEventListener(type, domInputEvent, true);
}

/**
 * inputSim 把所有滚轮统一模拟成 DOM wheel，原生序列语义也挂在事件上。
 * 这里处理全局预览按钮和 Super+滚轮；其它 UI 可以只监听 wheel 读同样的属性。
 * 连续驱动中的滚屏序列全程归切屏管，序列中途移出按钮、松开 Super 也不放手。
 */
function onDesktopWheel(e: WheelEvent) {
    if (e.isTrusted) return;
    const target = e.target instanceof Element ? e.target : undefined;
    const overOverview = target !== undefined && target.closest('[data-tool="overview"]') !== null;
    const superWheel = (e.metaKey || screenWheelSequence()) && !polkitDialog?.isOpen();
    if (!overOverview && !superWheel) return;
    e.preventDefault();
    e.stopPropagation();
    handleScreenWheel(e as SemanticWheelEvent);
}
window.addEventListener("wheel", onDesktopWheel, { capture: true, passive: false });

for (const p of planteData) {
    const plantEl = view().style({ position: "absolute" }).addInto(toolsEl);
    switch (p.posi) {
        case "left":
            plantEl.style({ left: "0px", flexDirection: "column" });
            break;
        case "right":
            plantEl.style({ right: "0px", flexDirection: "column" });
            break;
        case "top":
            plantEl.style({ top: "0px" });
            break;
        case "bottom":
            plantEl.style({ bottom: "0px" });
            break;
    }
    const d = p.posi === "left" || p.posi === "right" ? "y" : "x";
    plantEl.style({
        display: "flex",
        background: "rgba(255, 255, 255, 0.6)",
        borderRadius: "22px",
        backdropFilter: "blur(10px)",
    });
    if (p.glow) {
        plantEl.style(d === "x" ? { width: "100%", borderRadius: 0 } : { height: "100%", borderRadius: 0 });
    } else {
        plantEl.style(
            d === "x" ? { left: "50%", transform: "translateX(-50%)" } : { top: "50%", transform: "translateY(-50%)" },
        );
    }
    for (const t of p.items) {
        const tt = tools.getTool(t.id);
        if (!tt) {
            console.warn(`Tool ${t.id} not found`);
            continue;
        }
        plantEl.add(tt.getEl(({ top: "bottom", bottom: "top", left: "right", right: "left" } as const)[p.posi]));
    }
    if (p.posi === "bottom") {
        dockPlantEl = plantEl;
        if (!(desktopSetting.nget("dock") ?? true)) plantEl.style({ display: "none" });
    }
    chromePlants.push({ el: plantEl, posi: p.posi });
}

/** 显示/隐藏底部 dock 栏，并让窗口可用区跟着重新计算 */
function setDockVisible(visible: boolean) {
    desktopSetting.nset("dock", visible);
    dockPlantEl?.style({ display: visible ? "flex" : "none" });
    measureChromeInsets();
}

/** 工具栏在 toolsEl 里跟着界面缩放；窗口可用区要用缩放后的视觉尺寸 */
function measureChromeInsets() {
    wino.t = 0;
    wino.b = 0;
    wino.l = 0;
    wino.r = 0;
    for (const plant of chromePlants) {
        const rect = plant.el.el.getBoundingClientRect();
        if (plant.posi === "top") wino.t = Math.max(wino.t, rect.height);
        else if (plant.posi === "bottom") wino.b = Math.max(wino.b, rect.height);
        else if (plant.posi === "left") wino.l = Math.max(wino.l, rect.width);
        else wino.r = Math.max(wino.r, rect.width);
    }
    // wino 不限制舞台尺寸，只用于窗口可用区：居中使用区、最大化尺寸、surfaceBounds 与总览布局
    windowCenterManager.setViewport(
        wino.l,
        wino.t,
        Math.max(1, windowEl.el.offsetWidth - wino.l - wino.r),
        Math.max(1, windowEl.el.offsetHeight - wino.t - wino.b),
        false,
    );
    syncWindowManagerMetrics();
    viewData.setChromeInsets({ top: wino.t, bottom: wino.b, left: wino.l, right: wino.r });
    // 启动台内容避让工具栏；外层是未缩放的视觉 px，内部 grid 自己处理 zoom
    launchpadContentEl?.style({
        top: `${wino.t}px`,
        left: `${wino.l}px`,
        right: `${wino.r}px`,
        bottom: `${wino.b}px`,
    });
    reconfigureMaximizedWindows();
}

measureChromeInsets();

// ── 全屏渲染：工具栏不改变层级，而是模糊淡出；窗口本来就在整块舞台上，不需要改外部 DOM ──
// 用户进入全局预览，或切到没有全屏窗口的虚拟屏时，工具栏原样恢复。

/** 工具栏当前是否处于隐藏状态 */
let fullscreenChromeHidden = false;
/** 正在进入全屏：屏幕轴还在把窗口送到全屏屏上，也要立刻隐藏工具栏 */
let fullscreenChromeEntering = false;
/** 进入全屏后的第一次偏移（换屏动画）已经出现，等它停稳再结束“进入中” */
let fullscreenChromeSawOffset = false;
/** 全屏屏还在移动时的逐帧复核 */
let fullscreenChromeRecheck: number | undefined;
/** 全屏窗口最近一次下发的尺寸，避免重复 configure */
const lastFullscreenBox = new Map<WinHandle, string>();

/** 当前虚拟屏的窗口是否全屏；拉取的远端窗口也支持全屏 */
function currentScreenFullscreen() {
    const winid = viewData.currentWinId();
    if (winid !== undefined && windowStateAdapters.get(winid)?.state() === "fullscreen") return true;
    if (winid !== undefined && pendingRemoteMaskByWindowId.get(winid)?.mode === "fullscreen") return true;
    return winid !== undefined && server.server.windows.get(winid)?.states.fullscreen === true;
}

/** 把全屏窗口的 DOM 与客户端逻辑尺寸铺满整块输出 */
function syncFullscreenWindowBoxes() {
    for (const info of server.server.windows.list()) {
        if (!info.states.fullscreen) continue;
        // mask 替换的窗口不跟源窗口的全屏状态重排
        if (clientBackflowBlocked(info.handle)) continue;
        const frame = clientWindowFrames.get(info.handle);
        if (!frame) continue;
        const size = applyFullscreenFrame(frame, info);
        const key = `${size.width}x${size.height}@${info.scale}`;
        if (lastFullscreenBox.get(info.handle) === key) continue;
        lastFullscreenBox.set(info.handle, key);
        // 用 setSize 只改盒子并 configure：全屏 state 已在记录里，
        // 这样给后台虚拟屏的全屏窗口重新下发尺寸时不会顺带改变焦点状态
        server.server.notify("window.setSize", info.handle, size);
    }
}

const fullscreenChromeGear = createAnimationGear(
    { mix: 0 },
    { transition: { duration: 260, map: timingFunction.easeOut } },
);
fullscreenChromeGear.setUpdateCallback(({ mix }) => {
    // 先加模糊，后半程再透明：动画结束时工具栏完全让位
    const fade = Math.max(0, (mix - 0.35) / 0.65);
    toolsEl.style({
        opacity: `${1 - fade}`,
        filter: mix > 0.001 ? `blur(${mix * 10}px)` : "none",
    });
    const hidden = mix >= 0.999;
    toolsEl.style({ visibility: hidden ? "hidden" : "visible" });
    toolsEl.el.toggleAttribute("data-fullscreen-toolbars", hidden);
});
fullscreenChromeGear.moveTo({ mix: 0 }, 0);

/**
 * 视图（当前屏 / 全局预览 / 手势）或窗口状态变化后，重新计算全屏模式。
 * 进入全屏时不等窗口重排，先启动隐藏动画；全屏一旦被总览/手势/切屏带偏，
 * 立即显示工具栏，等停稳回到全屏屏后再隐藏。
 */
function syncFullscreenChrome(animate = true, reflow = true) {
    const currentFullscreen = currentScreenFullscreen();
    const winid = viewData.currentWinId();
    const screen = winid === undefined ? undefined : viewData.screenOf(winid);
    const overviewing = viewData.overview || viewData.overviewProgress > 0.001;
    const gesturing = viewData.gestureActive;
    // 只看这块屏的视觉位置：结构变化引起的 focus 齿轮不算“被带偏”
    const atNormalView =
        !!screen &&
        Math.abs(screen.visual.x) < 0.5 &&
        Math.abs(screen.visual.y) < 0.5 &&
        Math.abs(screen.visual.scale - 1) < 0.001;

    if (!currentFullscreen || overviewing || gesturing) {
        fullscreenChromeEntering = false;
        fullscreenChromeSawOffset = false;
    } else if (fullscreenChromeEntering) {
        // 进入全屏的换屏动画可能晚一帧才开始：先记住“已经偏移”，
        // 等它真正停稳再结束，期间始终保持隐藏
        if (!atNormalView) fullscreenChromeSawOffset = true;
        if (atNormalView && fullscreenChromeSawOffset) {
            fullscreenChromeEntering = false;
            fullscreenChromeSawOffset = false;
        }
    }
    const hide = currentFullscreen && !overviewing && !gesturing && (fullscreenChromeEntering || atNormalView);
    if (currentFullscreen)
        console.log(
            "FS",
            JSON.stringify({
                atNormalView,
                entering: fullscreenChromeEntering,
                saw: fullscreenChromeSawOffset,
                hide,
                hidden: fullscreenChromeHidden,
                overviewing,
                gesturing,
                vis: screen?.visual,
            }),
        );

    if (fullscreenChromeHidden !== hide) {
        fullscreenChromeHidden = hide;
        // 动画一开始就不再让工具栏接收输入；恢复时立即重新可用
        toolsEl.el.inert = hide;
        fullscreenChromeGear.moveTo({ mix: hide ? 1 : 0 }, animate ? undefined : 0);
    }
    // 工具栏先动，窗口重排放在后面：隐藏动画不再等布局
    if (currentFullscreen && reflow) {
        // 客户端后续的 set_window_geometry 可能把元素尺寸写回旧值，进入/停留全屏时都重新铺满
        syncFullscreenWindowBoxes();
        for (const adapter of windowStateAdapters.values()) adapter.relayout?.();
    }
    // 全屏屏还在移动/手势中：逐帧复核，停稳后该隐藏的再隐藏（复核不重复重排窗口）
    if (currentFullscreen && !overviewing && (!atNormalView || gesturing)) scheduleFullscreenChromeRecheck();
}

/** 全屏屏移动期间的轻量复核：只重算工具栏状态，不重复铺窗口 */
function scheduleFullscreenChromeRecheck() {
    if (fullscreenChromeRecheck !== undefined) return;
    fullscreenChromeRecheck = requestAnimationFrame(() => {
        fullscreenChromeRecheck = undefined;
        syncFullscreenChrome(true, false);
    });
}

/** 标题栏最大化/恢复按钮：桌面主动下发，窗口命令不会回 window.changed */
function toggleMaximizeWindow(winid = viewData.focusHandle) {
    if (winid === undefined) return;
    const adapter = windowStateAdapters.get(winid);
    if (adapter) {
        adapter.toggleMaximize();
        return;
    }
    if (isInternalWindow(winid)) return;
    const info = server.server.windows.get(winid);
    const frame = clientWindowFrames.get(winid);
    if (!info || !frame || info.states.fullscreen) return;
    const applied = appliedState.get(winid);
    const maximized = !info.states.maximized;

    syncClientFrameMaximized(frame, maximized);
    if (maximized) {
        rememberFrameRestoreState(frame, info);
        // 桌面命令不会回 window.changed；最大化按最底层算，被上层盖住才换屏
        viewData.sendWinToBottom(winid);
        if (maximizeCoveredByOthers(winid)) viewData.moveWindowToNewScreen(winid);
        const content = applyMaximizedFrame(frame, info);
        if (applied) {
            applied.maximized = true;
            applied.w = content.width;
            applied.h = content.height;
            applied.scale = info.scale;
        }
        server.server.notify("window.maximize", winid, content);
    } else {
        const size = restoreClientFrame(frame, info);
        if (applied) {
            applied.maximized = false;
            applied.w = size.width;
            applied.h = size.height;
            applied.scale = info.scale;
        }
        server.server.notify("window.unmaximize", winid, size);
    }
}

/** 桌面主动切换当前聚焦窗口的全屏（Super+F） */
function toggleFullscreen(winid = viewData.focusHandle) {
    if (winid === undefined) return;
    const adapter = windowStateAdapters.get(winid);
    if (adapter) {
        adapter.toggleFullscreen();
        return;
    }
    if (isInternalWindow(winid)) return;
    const info = server.server.windows.get(winid);
    if (!info) return;
    const next = !info.states.fullscreen;
    const applied = appliedState.get(winid);
    const frame = clientWindowFrames.get(winid);

    if (next) {
        // 从普通窗口进全屏才记尺寸和位置；从最大化进全屏时沿用最大化前记下的值
        if (frame && !info.states.maximized) rememberFrameRestoreState(frame, info);
        // 先把全屏状态发给 server，再换屏：换屏里的 render 会按全屏状态直接开始隐藏工具栏
        const natural = frame
            ? currentFrameLogicalSize(frame, info)
            : { width: Math.max(1, info.rect.w), height: Math.max(1, info.rect.h) };
        fullscreenChromeEntering = true;
        fullscreenChromeSawOffset = false;
        server.server.notify(
            "window.fullscreen",
            winid,
            windowManager.content("fullscreen", windowLayoutSpec(info, natural, frame)),
        );
        // 先暂停居中，再换屏：换屏里的 render 会立刻开始全屏过渡
        pauseCenteringForFullscreen(winid);
        // 全屏总是换到新虚拟屏
        viewData.moveWindowToNewScreen(winid, true);
        // 桌面命令不发 window.changed，这里自己更新本地快照
        if (applied) {
            applied.fullscreen = true;
            applied.maximized = false;
        }
        syncFullscreenChrome();
        return;
    }

    // 恢复后的尺寸：没有记忆时用默认窗口尺寸
    const restoreSize = frame?.restoreSize ?? { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT };
    server.server.notify("window.unfullscreen", winid, restoreSize);
    lastFullscreenBox.delete(winid);
    resumeCenteringForFullscreen(winid);
    // 先恢复工具栏和 stage 尺寸，再按恢复后的可用区铺窗口（最大化要看 inset 后的尺寸）
    syncFullscreenChrome();
    // 进入全屏前是最大化的话，协议层会把最大化恢复回来；这里按恢复后的状态铺窗口
    const restoredMaximized = server.server.windows.get(winid)?.states.maximized === true;
    if (applied) {
        applied.fullscreen = false;
        applied.maximized = restoredMaximized;
    }
    if (frame) {
        // 先更新最大化状态：下面的整框动画据此判断不要按可用区居中
        syncClientFrameMaximized(frame, restoredMaximized);
        if (restoredMaximized) {
            server.server.notify("window.maximize", winid, applyMaximizedFrame(frame, info));
        } else {
            restoreClientFrame(frame, info);
        }
    }
}

/** 桌面主动下发的命令不会立刻回写 server 状态，优先看本地 frame */
function focusedWindowState(winid: MWinId) {
    const adapter = windowStateAdapters.get(winid);
    if (adapter) {
        const state = adapter.state();
        return { maximized: state === "maximized", fullscreen: state === "fullscreen" };
    }
    const info = server.server.windows.get(winid);
    if (!info) return undefined;
    const frame = clientWindowFrames.get(winid);
    return {
        // 最大化以本地 frame 为准：桌面下发的命令要等 server 回写，连续按键时状态还是旧的
        maximized: frame ? frame.semantic.maximized : info.states.maximized,
        fullscreen: info.states.fullscreen || frame?.semantic.fullscreen === true,
    };
}

/** 最大化当前聚焦窗口（Super+↑）；全屏窗口不处理 */
function maximizeFocusWindow(winid = viewData.focusHandle) {
    if (winid === undefined) return;
    const adapter = windowStateAdapters.get(winid);
    if (adapter) {
        adapter.maximize();
        return;
    }
    if (isInternalWindow(winid)) return;
    const state = focusedWindowState(winid);
    if (!state || state.maximized || state.fullscreen) return;
    toggleMaximizeWindow(winid);
}

/** 恢复当前聚焦窗口到最大化/全屏前（Super+↓）；普通窗口不处理 */
function restoreFocusWindow(winid = viewData.focusHandle) {
    if (winid === undefined) return;
    const adapter = windowStateAdapters.get(winid);
    if (adapter) {
        adapter.restore();
        return;
    }
    if (isInternalWindow(winid)) return;
    const state = focusedWindowState(winid);
    if (!state) return;
    if (state.fullscreen) {
        toggleFullscreen(winid);
        return;
    }
    if (state.maximized) toggleMaximizeWindow(winid);
}

/** 关闭当前聚焦窗口（Alt+F4）；桌面内部窗口走各自的 close */
function closeFocusWindow(winid = viewData.focusHandle) {
    if (winid === undefined) return;
    if (isInternalWindow(winid)) {
        internalWindows.get(winid)?.close();
        return;
    }
    if (!server.server.windows.get(winid)) return;
    server.server.notify("window.close", winid);
}

viewData.setChromeCallback(() => syncFullscreenChrome());
viewData.setChromeProgressCallback(() => syncFullscreenChrome(true, false));
syncFullscreenChrome(false);

const body = pack(document.body);

addStyle({
    // 触屏的浏览器手势（平移/缩放/双击放大）全部关掉：触摸统一走 pointer 事件由桌面自己处理
    html: {
        touchAction: "none",
    },
    body: {
        userSelect: "none",
        touchAction: "none",
    },
});

/** 触屏多指同时上报时，桌面光标与窗口转发只跟随主指针，其余指针交给 UI 交互层 */
function isSecondaryTouch(e: PointerEvent) {
    return e.pointerType === "touch" && !e.isPrimary;
}

body.on("pointermove", (e) => {
    if (isSecondaryTouch(e)) {
        // 副手指也要进入 Wayland：它可能是双指缩放/平移的另一半
        if (!e.isTrusted) sendPointerEvent("move", e);
        return;
    }
    mouseMove(e.x, e.y, e);
});
// 指针按下/抬起在 window capture 统一处理：路由层不再局限于窗口元素，
// 这样才能记录「按下在桌面 UI 上」的指针序列，避免抬起时漏给下面的客户端。
window.addEventListener(
    "pointerdown",
    (e) => {
        if (e.isTrusted) return;
        sendPointerEvent("down", e);
        // 按下建立 grab 归属，光标立刻跟上，不等下一次移动
        refreshPointerCursor();
    },
    true,
);
window.addEventListener(
    "pointerup",
    (e) => {
        if (e.isTrusted) return;
        sendPointerEvent("up", e);
        // 抬起结束 grab：指针可能已经停在别处，按坐标重判
        refreshPointerCursor();
    },
    true,
);

// 点击桌面或其他窗口时让内部窗口失焦。只处理 inputSim 合成的 pointerdown：
// 原生事件在输入聚合层已经被 stopImmediatePropagation 拦截，不会再走到这里。
window.addEventListener(
    "pointerdown",
    (e) => {
        if (e.isTrusted) return;
        const target = e.target as HTMLElement | null;
        // 搜索按钮自己负责开关搜索栏，不能被“点击外部隐藏”先关掉再重新打开
        const isSearchToggle = !!target?.closest('[data-tool="search"]');
        if (!isSearchToggle && !target?.closest("[data-launcher-input]")) {
            if (launcher.isVisible()) launcher.close();
            else launcher.blur();
        }
        // mask 是本地新窗口：点它激活（键盘焦点不给源客户端，见 focusWin 的 mask 分支）
        const maskHost = target?.closest<HTMLElement>("[data-client-window]")?.dataset.clientWindow;
        if (maskHost !== undefined && sourceMasks.has(maskHost)) {
            viewData.focusWin(maskHost);
            return;
        }
        if (!isInternalWindow(viewData.focusHandle)) return;
        if (!target?.closest("[data-internal-window]")) viewData.blurAll();
    },
    true,
);

function isLauncherInputFocused() {
    const active = document.activeElement;
    return active instanceof HTMLElement && active.closest("[data-launcher-input]") !== null;
}

body.on("keydown", (e) => {
    // 认证对话框是模态的：字符由输入框自己处理，其余按键不再触发桌面快捷键或转给客户端
    if (polkitDialog?.isOpen()) {
        e.preventDefault();
        return;
    }
    if (state.getState() !== "normal") return;
    if (!e.repeat && matchBindings(e, LOCK_BINDINGS)) {
        e.preventDefault();
        state.setState("lock");
        return;
    }
    if (!e.repeat && matchBindings(e, LAUNCHER_BINDINGS)) {
        e.preventDefault();
        viewData.toggleLauncher();
        return;
    }
    if (!e.repeat && isCopilotKey(e)) {
        e.preventDefault();
        launcher.copilot();
        return;
    }
    if (viewData.overviewActive) {
        // Super+Tab 是预览开关：搜索框拿到焦点后也要能直接退出，不能留给输入框忽略
        if (!e.repeat && e.code === "Tab" && matchBindings(e, DESKTOP_BINDINGS)) {
            e.preventDefault();
            viewData.toggleOverview();
            return;
        }
        if (!e.repeat && e.code === "Escape") {
            e.preventDefault();
            viewData.setOverview(false);
            return;
        }
        // Super+←/→ 沿虚拟屏移动聚焦面板；搜索框有内容时普通 ←/→ 留给输入框移动光标
        const arrow = e.code === "ArrowLeft" ? 1 : e.code === "ArrowRight" ? -1 : 0;
        if (!e.repeat && arrow !== 0) {
            const superArrow = matchBindings(e, DESKTOP_BINDINGS);
            const plainArrow = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && !launcher.hasText();
            if (superArrow || plainArrow) {
                e.preventDefault();
                viewData.moveOverviewFocus(arrow);
                return;
            }
        }
        // 回车确认聚焦的屏；搜索框有内容时回车交给搜索结果
        if (!e.repeat && (e.code === "Enter" || e.code === "NumpadEnter") && !launcher.hasText()) {
            e.preventDefault();
            viewData.selectCurrentFromOverview();
            return;
        }
        if (isLauncherInputFocused() || isInternalWindow(viewData.focusHandle)) return;
        // 其它可打印键交给搜索框：先聚焦并插入，之后继续输入由输入框自己接收
        if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key.length === 1) {
            e.preventDefault();
            launcher.insertText(e.key);
            return;
        }
        e.preventDefault();
        return;
    }
    if (!e.repeat && matchBindings(e, DESKTOP_BINDINGS)) {
        e.preventDefault();
        if (e.code === "ArrowLeft") viewData.moveCurrent(1);
        else if (e.code === "ArrowRight") viewData.moveCurrent(-1);
        else if (e.code === "KeyD") viewData.toggleEmptyScreen();
        else viewData.toggleOverview();
        return;
    }
    if (!e.repeat && matchBindings(e, FULLSCREEN_BINDINGS)) {
        e.preventDefault();
        toggleFullscreen();
        return;
    }
    if (!e.repeat && matchBindings(e, MAXIMIZE_BINDINGS)) {
        e.preventDefault();
        maximizeFocusWindow();
        return;
    }
    if (!e.repeat && matchBindings(e, RESTORE_BINDINGS)) {
        e.preventDefault();
        restoreFocusWindow();
        return;
    }
    if (!e.repeat && matchBindings(e, CLOSE_BINDINGS)) {
        e.preventDefault();
        closeFocusWindow();
        return;
    }
    // 启动器和内部窗口自己处理 DOM 键盘事件，不转发给 Wayland 客户端
    if (isLauncherInputFocused()) return;
    const remoteKey =
        viewData.focusHandle === undefined ? undefined : remoteMirrorByWindowId.get(viewData.focusHandle)?.key;
    if (remoteKey) {
        e.preventDefault();
        // 远端镜像窗口也走输入法：源客户端支持 text-input 时按键先交给 fcitx5
        if (!ime?.handleKeyDown(e)) {
            windowShare.input(remoteKey, {
                type: "key",
                code: MInputMap.mapKeyCode(e.code),
                state: "pressed",
            });
        }
        return;
    }
    if (isInternalWindow(viewData.focusHandle)) return;
    const handle = viewData.focusHandle;
    if (handle === undefined || sourceMasks.has(handle)) return;
    if (ime?.handleKeyDown(e)) {
        e.preventDefault();
        return;
    }
    e.preventDefault();
    if (e.repeat) return;
    server.server.notify("input.key", handle, MInputMap.mapKeyCode(e.code), "pressed");
});
body.on("keyup", (e) => {
    if (polkitDialog?.isOpen()) {
        e.preventDefault();
        return;
    }
    if (state.getState() !== "normal") return;
    if (
        matchBindings(e, DESKTOP_BINDINGS) ||
        matchBindings(e, LAUNCHER_BINDINGS) ||
        isCopilotKey(e) ||
        matchBindings(e, FULLSCREEN_BINDINGS) ||
        matchBindings(e, MAXIMIZE_BINDINGS) ||
        matchBindings(e, RESTORE_BINDINGS) ||
        matchBindings(e, CLOSE_BINDINGS)
    ) {
        e.preventDefault();
        return;
    }
    if (isLauncherInputFocused()) return;
    if (viewData.overviewActive) {
        e.preventDefault();
        return;
    }
    const remoteKey =
        viewData.focusHandle === undefined ? undefined : remoteMirrorByWindowId.get(viewData.focusHandle)?.key;
    if (remoteKey) {
        e.preventDefault();
        if (!ime?.handleKeyUp(e)) {
            windowShare.input(remoteKey, {
                type: "key",
                code: MInputMap.mapKeyCode(e.code),
                state: "released",
            });
        }
        return;
    }
    if (isInternalWindow(viewData.focusHandle)) return;
    const handle = viewData.focusHandle;
    if (handle === undefined || sourceMasks.has(handle)) return;
    if (ime?.handleKeyUp(e)) {
        e.preventDefault();
        return;
    }
    e.preventDefault();
    if (e.repeat) return;
    server.server.notify("input.key", handle, MInputMap.mapKeyCode(e.code), "released");
});

const cursor = new Cursor(cursorEl);
const dragIcon = new DragIcon(mainEl);
cursor.setScale(uiScale);
dragIcon.setScale(uiScale);
cursorReady = true;

/** 桌面 UI 跟随屏幕缩放；窗口模式/winit 下 screenManager 固定 1x，宿主 DPR 负责缩放 */
function applyUiScale(scale: number) {
    const value = Number.isFinite(scale) && scale > 0 ? scale : 1;
    uiScale = value;
    document.documentElement.style.setProperty("--desktop-ui-scale", String(value));
    if (!uiScaleReady) return;
    // 先更新带 zoom 的子树，再按视觉尺寸重新测量工具栏占位
    launcher.setUiScale(value);
    cursor.setScale(value);
    dragIcon.setScale(value);
    ime?.setUiScale(value);
    vkb?.setUiScale(value);
    measureChromeInsets();
    // 标题栏高度跟着界面缩放走；内容尺寸由渲染层按新 scale 更新，frame 再从内容盒子同步
    for (const [handle, frame] of clientWindowFrames) {
        const info = server.server.windows.get(handle);
        if (!info || info.states.maximized || info.states.fullscreen) continue;
        // mask 替换的窗口由 mask 自己排，源窗口的缩放变化不带动它
        if (clientBackflowBlocked(handle)) continue;
        applyClientFrameChrome(frame);
        // 还没有客户端几何（首帧之前是 0×0）时保持当前外框，不能按 0 摆成 1×1
        if (frame.semantic.serverDecorated || info.rect.w <= 0 || info.rect.h <= 0) applyFrameSurfaceSize(frame);
        else setClientFrameLayout(frame, info.rect.w * info.scale, info.rect.h * info.scale);
    }
    // 远端镜像按源窗口的逻辑尺寸重算视觉外框，并同步新的显示缩放
    for (const mirror of remoteMirrorByWindowId.values()) mirror.syncScale();
    // 待拉取 mask 同样按逻辑尺寸重算，且不进入下面的内部窗口自动居中
    for (const mask of pendingRemoteMasks.values()) mask.sync();
    // 界面缩放会改变内部窗口的外框尺寸；未手动 resize 的窗口按逻辑尺寸重写，最大化窗口铺满可用区。
    // 内容自排盒的窗口（远端镜像/待拉取 mask）由各自的 sync/scale 钩子重排，这里不碰
    const area = windowManager.workArea();
    for (const [id, frame] of internalWindowFrames) {
        if (frame.launching || frame.contentOwned) continue;
        if (frame.semantic.maximized) {
            writeFrameBox(frame, area.left, area.top, area.width, area.height);
            continue;
        }
        const size = frame.userSized ? undefined : internalWindowNormalSize(frame);
        if (size) {
            frame.surfaceWidth = size.width;
            frame.surfaceHeight = size.height;
            writeFrameBoxSize(frame, size.width, size.height);
        }
        if (!windowCenterManager.isPaused(id)) windowCenterManager.centerWindow(id);
    }
}

/** 窗口圆角设置：CSS 变量负责视觉，按钮内缩量需要按新半径重算 */
function setWindowRadius(value: number) {
    const next = normalizeWindowRadius(value);
    if (next === windowRadius) return;
    windowRadius = next;
    desktopSetting.nset("windowRadius", next);
    document.documentElement.style.setProperty("--window-radius", `${next}px`);
    for (const frame of clientWindowFrames.values()) updateClientFrameControls(frame);
}

uiScaleReady = true;
applyUiScale(screenManager.getScale());

/**
 * 客户端光标变化：按窗口记忆（含 hidden，视频播放等主动隐藏跨归属变化保持），指针归属在该窗口上时才显示。
 * `window` 是 server 按变化时的 pointer focus 归到的窗口；同一个客户端有两个窗口
 * （例如一个在本地、一个被远端驱动）时，光标不会从其中一个串到另一个。
 * 没有窗口线索（pointer focus 为空）的状态不进入记忆：下一次进入窗口时客户端会重新设置。
 */
function applyClientCursorChanged(clientId: string, state: CursorState, window?: WinHandle) {
    // 客户端断开后 close 流程还会补发一次 hidden，忽略已经不在册的客户端
    if (!server.server.clients.get(clientId)) return;
    // 窗口已关后退出/销毁流程还会补发光标状态（多为 hidden）：forgetWindow 刚清过记忆，
    // 迟到的补发不能再写回去，否则留下一条看不见的光标
    if (window !== undefined && !server.server.windows.get(window)) return;
    if (window === undefined) return;
    // 窗口被远端占用（mask）期间内容已经在别的设备上，那里的光标变化只出现在远端
    // （窗口共享照常转发给接收方）；本地不再响应这个窗口的光标事件
    if (clientBackflowBlocked(window)) return;
    if (state.kind === "hidden") cursor.hide(window);
    else if (state.kind === "shape") cursor.setShape(window, state.shape);
    else if (state.canvas) {
        // 光标 surface 的尺寸/热点是逻辑坐标；显示时乘输出缩放
        const scale = screenManager.getScale();
        cursor.setImage(window, state.canvas, state.hotspot.x * scale, state.hotspot.y * scale, {
            width: state.size.width * scale,
            height: state.size.height * scale,
        });
    }
}

// 光标形态改由 server 事件下发（renderToolsOn.onCursorUpdata 保留给渲染侧，语义相同）
server.server.on("cursor.changed", applyClientCursorChanged);

// ── 输入聚合层：evdev（input api）设备接入 ────────────────────────────────────────────────────────
// 触摸 pointerId 全局递增，多个触屏同时接入也不会撞号；鼠标缺省 pointerId 是 1，触摸从 2 开始避让
let nextTouchPointerId = 2;

/** 单个 input api（evdev）设备 → 统一输入事件（帧合并后 emit） */
function useEvdevDevice(
    input: InputManager,
    emit: (e: UniInputEvent) => void,
    pointerPos: InputPointerPos,
    path: string,
    /** phys → 最近一次相对位移时间，用来识别触摸板的伴随鼠标节点 */
    relativeActivity: Map<string, number>,
    /** 触摸板设备的 phys 集合：伴随鼠标节点的滚轮是触摸板手势的重复上报 */
    touchpadPhys: Set<string>,
    /** phys → 最近一次触摸板 ABS 滚动时间 */
    lastTouchpadScroll: Map<string, number>,
    /** 正在滚动的触摸板 phys */
    touchpadScrolling: Set<string>,
    /** 这台设备当前生效的速度/加速度等设置；设置窗口修改后立即反映 */
    getConfig: () => InputDeviceConfig,
) {
    const dev = input.getDevice(path);
    if (!dev) return () => {};
    const info = dev.info;
    const kind = pointerKindOf(info);
    const deviceKind = inputDeviceKind(info);
    const touchpad = isTouchpad(info);
    const touchscreen = isTouchscreen(info);
    const rel = hasRelativeXY(info);
    const abs = MInputMap.absPosMapping(info);
    const keyboard = canKey(info);
    // 相对指针（普通鼠标）自己按设置缩放位移；绝对设备位置由坐标直接给出，不缩放
    const pointerAccelerator = deviceKind === "mouse" && rel ? new MouseAccelerator() : undefined;
    pointerAccelerator?.reset(performance.now());
    if (debugGesture && touchpad) {
        console.log("[touchpad] device", {
            name: info.name,
            type: info.type,
            phys: info.phys,
            capabilities: info.capabilities,
            absInfo: info.absInfo,
            touchInfo: info.touchInfo,
        });
    }
    if (!rel && !abs && !keyboard) return () => {};
    // 高精度滚轮与普通滚轮会同时上报，优先高精度避免重复滚动
    const hiResWheel = info.capabilities.relAxes.includes(InputEventCodes.REL_WHEEL_HI_RES);
    // MT-B 设备多指会交替上报各 slot 坐标
    let slot = 0;
    let sawSlot = false;

    // 帧缓冲：一帧（EV_SYN 前）内的位移/滚轮/按键合并，保持事件顺序
    let dx = 0;
    let dy = 0;
    let moved = false;
    let wheelX = 0;
    let wheelY = 0;
    // 高精度滚轮刻度（1/120 格），与像素 delta 分开累积；不随窗口缩放
    let wheelValueX = 0;
    let wheelValueY = 0;
    const frameKeys: { code: number; value: number }[] = [];
    // 本设备按下、还没抬起的键：设备移除时补成 up，避免模拟层和客户端一直保持按下
    const pressedKeys = new Set<number>();
    const pressedButtons = new Set<number>();

    // ── 滚轮序列：原生 evdev 能给出开始/结束，桌面据此区分鼠标格数与触摸板距离 ──
    let wheelActive = false;
    let wheelEndTimer: ReturnType<typeof setTimeout> | undefined;
    const clearWheelEnd = () => {
        if (wheelEndTimer === undefined) return;
        clearTimeout(wheelEndTimer);
        wheelEndTimer = undefined;
    };
    const beginWheel = () => {
        const start = !wheelActive;
        wheelActive = true;
        clearWheelEnd();
        return start;
    };
    const endWheel = (device: "mouse" | "touchpad") => {
        clearWheelEnd();
        if (!wheelActive) return;
        wheelActive = false;
        emit({
            kind: "pointer",
            type: "wheel",
            x: pointerPos.x,
            y: pointerPos.y,
            deltaX: 0,
            deltaY: 0,
            wheelSource: device === "touchpad" ? "finger" : "wheel",
            wheelDevice: device,
            wheelEnd: true,
            source: "evdev",
        });
    };
    /** 鼠标滚轮没有显式抬手，连续滚动停顿后补一个 end；触摸板由 scrollEnd 立即结束 */
    const endWheelLater = (device: "mouse" | "touchpad") => {
        clearWheelEnd();
        const timer = setTimeout(() => {
            wheelEndTimer = undefined;
            endWheel(device);
        }, WHEEL_SEQUENCE_DELAY);
        (timer as { unref?: () => void }).unref?.();
        wheelEndTimer = timer;
    };

    // ── 触摸板：设备事件交给 utils/touchpad 封装，绝对坐标只用于算位移和手指数 ──
    const hasTrackingId = info.capabilities.absAxes.includes(InputEventCodes.ABS_MT_TRACKING_ID);
    // ── 触屏：每个接触点映射成一个独立 pointer，pointerId 区分手指 ──
    // MT-B 用 slot + tracking id 跟踪每根手指，第一根按下的手指是主指针（isPrimary）；
    // 没有 tracking id 的旧设备退回单指 BTN_TOUCH 路径。
    const touchByContacts = touchscreen && hasTrackingId;
    type TouchContact = {
        pointerId: number;
        primary: boolean;
        x: number;
        y: number;
        /** 本帧新按下，还没有发过 down */
        starting: boolean;
        /** 坐标在本帧变化过 */
        moved: boolean;
        /** 已抬起，本帧发完 up 后删除 */
        released: boolean;
    };
    const touchContacts = new Map<number, TouchContact>(); // MT slot → 接触点
    let primaryTouchId: number | undefined;
    const primaryContact = () => {
        for (const c of touchContacts.values()) if (c.pointerId === primaryTouchId) return c;
        return undefined;
    };
    const followContact = () => {
        const p = primaryContact();
        if (p) return p;
        for (const c of touchContacts.values()) if (!c.released) return c;
        return undefined;
    };
    // 同一 phys 的伴随鼠标节点在出事件时，说明内核走的是相对鼠标通道，
    // 触摸板绝对值就不要再用，避免双倍位移
    const companionActive = () => {
        if (!info.phys) return false;
        const t = relativeActivity.get(info.phys);
        return t !== undefined && performance.now() - t < 500;
    };
    // 触摸板事件工具：自己订阅设备事件，桌面只接收 move/scroll/button 语义事件
    const touchpadInput =
        touchpad && abs
            ? new TouchpadInput(dev, info, {
                  mapX: (code, value) => {
                      const ratio = MInputMap.absRatio(info, code, value);
                      return ratio === undefined ? undefined : ratioToView(ratio, window.innerWidth);
                  },
                  mapY: (code, value) => {
                      const ratio = MInputMap.absRatio(info, code, value);
                      return ratio === undefined ? undefined : ratioToView(ratio, window.innerHeight);
                  },
                  ignoreAbs: companionActive,
                  acceleration: {
                      enabled: () => getConfig().acceleration,
                      speed: () => getConfig().speed,
                  },
                  debugGesture: debugGesture ? (g) => console.log("[touchpad] two-finger", g) : undefined,
              })
            : undefined;
    touchpadInput?.on("move", (moveX, moveY) => {
        pointerPos.x = Math.min(Math.max(pointerPos.x + moveX, 0), window.innerWidth - 1);
        pointerPos.y = Math.min(Math.max(pointerPos.y + moveY, 0), window.innerHeight - 1);
        emit({
            kind: "pointer",
            type: "move",
            x: pointerPos.x,
            y: pointerPos.y,
            pointerType: kind,
            source: "evdev",
        });
    });
    touchpadInput?.on("scroll", (deltaX, deltaY) => {
        if (info.phys) {
            lastTouchpadScroll.set(info.phys, performance.now());
            touchpadScrolling.add(info.phys);
        }
        const config = getConfig();
        const sign = config.naturalScroll ? 1 : -1;
        const start = beginWheel();
        emit({
            kind: "pointer",
            type: "wheel",
            x: pointerPos.x,
            y: pointerPos.y,
            deltaX: deltaX * sign * config.scrollGain,
            deltaY: deltaY * sign * config.scrollGain,
            wheelSource: "finger",
            wheelDevice: "touchpad",
            naturalScroll: config.naturalScroll,
            wheelStart: start || undefined,
            source: "evdev",
        });
    });
    touchpadInput?.on("scrollEnd", () => {
        if (info.phys) touchpadScrolling.delete(info.phys);
        endWheel("touchpad");
    });
    touchpadInput?.on("button", (action, button) => {
        emit({
            kind: "pointer",
            type: action,
            x: pointerPos.x,
            y: pointerPos.y,
            button,
            pointerType: kind,
            source: "evdev",
        });
    });
    // 手势目标在 begin 时锁定：update/end 必须发给同一个窗口，不能中途改到别的客户端
    let gestureTarget: WinHandle | undefined;
    const forwardGesture = (ev: GestureCommand) => {
        if (debugGesture) console.log("[gesture] forward", ev);
        if (ev.phase === "begin") {
            gestureTarget = sendGestureEvent(ev, pointerPos.x, pointerPos.y);
            return;
        }
        if (gestureTarget === undefined) return;
        notifyGesture(gestureTarget, ev);
        if (ev.phase === "end") gestureTarget = undefined;
    };
    touchpadInput?.on("pinchStart", (fingers) => {
        forwardGesture({ type: "pinch", phase: "begin", fingers });
    });
    touchpadInput?.on("pinchUpdate", (deltaX, deltaY, scale, rotation) => {
        forwardGesture({ type: "pinch", phase: "update", deltaX, deltaY, scale, rotation });
    });
    touchpadInput?.on("pinchEnd", (cancelled) => {
        forwardGesture({ type: "pinch", phase: "end", cancelled });
    });
    // 三指横滑切换虚拟屏、上下滑总览/启动器：桌面捕获，不发给应用。
    // 四指及以上没有系统手势，第一次移动时作为 swipe 发给应用。
    let appSwipe = false;
    let appSwipeStarted = false;
    let appSwipeFingers = 0;
    let appHold = false;
    touchpadInput?.on("holdStart", (fingers) => {
        // 三指及以上是桌面手势，像全局快捷键一样消费掉，不发给应用
        if (fingers >= 3 || appSwipe) return;
        appHold = true;
        forwardGesture({ type: "hold", phase: "begin", fingers });
    });
    touchpadInput?.on("holdEnd", (cancelled) => {
        if (!appHold) return;
        appHold = false;
        forwardGesture({ type: "hold", phase: "end", cancelled });
    });
    touchpadInput?.on("multiStart", (fingers) => {
        if (fingers === 3) {
            viewData.startGesture();
            return;
        }
        if (fingers > 3) {
            appSwipe = true;
            appSwipeStarted = false;
            appSwipeFingers = fingers;
        }
    });
    touchpadInput?.on("multiMove", (fingers, moveX, moveY) => {
        if (appSwipe) {
            if (!appSwipeStarted) {
                appSwipeStarted = true;
                forwardGesture({ type: "swipe", phase: "begin", fingers: appSwipeFingers });
            }
            forwardGesture({ type: "swipe", phase: "update", deltaX: moveX, deltaY: moveY });
        } else if (fingers >= 3) {
            viewData.moveGesture(moveX, moveY);
        }
    });
    touchpadInput?.on("multiEnd", () => {
        if (appSwipe) {
            if (appSwipeStarted) forwardGesture({ type: "swipe", phase: "end" });
            appSwipe = false;
            appSwipeStarted = false;
            appSwipeFingers = 0;
        } else {
            viewData.endGesture();
        }
    });

    function flushFrame() {
        if (pointerAccelerator && (dx || dy)) {
            const config = getConfig();
            const factor = pointerAccelerator.factor(dx, dy, performance.now(), config.acceleration, config.speed);
            dx *= factor;
            dy *= factor;
        }
        if ((dx || dy) && touchpad && companionActive()) {
            dx = 0;
            dy = 0;
        }
        if (dx || dy) {
            pointerPos.x = Math.min(Math.max(pointerPos.x + dx, 0), window.innerWidth - 1);
            pointerPos.y = Math.min(Math.max(pointerPos.y + dy, 0), window.innerHeight - 1);
            dx = 0;
            dy = 0;
            moved = true;
        }
        if (moved) {
            moved = false;
            emit({
                kind: "pointer",
                type: "move",
                x: pointerPos.x,
                y: pointerPos.y,
                pointerType: kind,
                source: "evdev",
            });
        }
        // 触屏各接触点：先按下、再移动、最后抬起，顺序与 DOM pointer 事件一致
        for (const [slot, c] of touchContacts) {
            if (c.starting) {
                c.starting = false;
                emit({
                    kind: "pointer",
                    type: "down",
                    x: c.x,
                    y: c.y,
                    button: 0,
                    pointerType: kind,
                    pointerId: c.pointerId,
                    isPrimary: c.primary,
                    source: "evdev",
                });
            } else if (c.moved) {
                c.moved = false;
                emit({
                    kind: "pointer",
                    type: "move",
                    x: c.x,
                    y: c.y,
                    pointerType: kind,
                    pointerId: c.pointerId,
                    isPrimary: c.primary,
                    source: "evdev",
                });
            }
            if (c.released) {
                emit({
                    kind: "pointer",
                    type: "up",
                    x: c.x,
                    y: c.y,
                    button: 0,
                    pointerType: kind,
                    pointerId: c.pointerId,
                    isPrimary: c.primary,
                    source: "evdev",
                });
                touchContacts.delete(slot);
            }
        }
        if (wheelX || wheelY || wheelValueX || wheelValueY) {
            const deltaX = wheelX;
            const deltaY = wheelY;
            const value120X = wheelValueX;
            const value120Y = wheelValueY;
            wheelX = 0;
            wheelY = 0;
            wheelValueX = 0;
            wheelValueY = 0;
            // 触摸板即使通过相对滚轮通道上报，也是连续滚动，不能发离散步进
            const device = touchpad ? "touchpad" : "mouse";
            const wheelSource = device === "touchpad" ? "finger" : "wheel";
            const start = beginWheel();
            emit({
                kind: "pointer",
                type: "wheel",
                x: pointerPos.x,
                y: pointerPos.y,
                deltaX,
                deltaY,
                wheelSource,
                wheelDevice: device,
                // 鼠标按格数切屏，触摸板按 delta 距离切屏
                wheelStepsX: device === "mouse" ? value120X / 120 : undefined,
                wheelStepsY: device === "mouse" ? value120Y / 120 : undefined,
                value120X: wheelSource === "wheel" ? value120X : undefined,
                value120Y: wheelSource === "wheel" ? value120Y : undefined,
                wheelStart: start || undefined,
                source: "evdev",
            });
            endWheelLater(device);
        }
        const frame = frameKeys.splice(0);
        for (const { code, value } of frame) {
            const button = BTN_TO_BUTTON[code];
            if (button !== undefined) {
                if (value === 0) pressedButtons.delete(code);
                else pressedButtons.add(code);
                emit({
                    kind: "pointer",
                    type: value === 1 ? "down" : "up",
                    x: pointerPos.x,
                    y: pointerPos.y,
                    button,
                    pointerType: kind,
                    source: "evdev",
                });
            } else {
                if (value === 0) pressedKeys.delete(code);
                else if (value === 1) pressedKeys.add(code);
                // 键盘按键（BTN_*（>=BTN_0）是鼠标/触屏按钮，走上面的分支）
                emit({
                    kind: "key",
                    type: value === 0 ? "up" : "down",
                    code,
                    repeat: value === 2,
                    source: "evdev",
                });
            }
        }
    }

    if (!dev.startReading().ok) return () => {};

    dev.on("relative", (code, value) => {
        // 相对设备出过事件：同 phys 的触摸板绝对坐标视为伴随鼠标通道的重复上报
        if (!touchpad && info.phys) relativeActivity.set(info.phys, performance.now());
        // 触摸板的伴随鼠标节点也会报滚轮；ABS 路径正在滚动时它是重复上报，
        // 丢掉它，让触摸板统一走 finger/axis（和 KDE/libinput 的行为一致）
        const wheelCode =
            code === InputEventCodes.REL_WHEEL_HI_RES ||
            code === InputEventCodes.REL_HWHEEL_HI_RES ||
            code === InputEventCodes.REL_WHEEL ||
            code === InputEventCodes.REL_HWHEEL;
        if (
            wheelCode &&
            !touchpad &&
            info.phys !== undefined &&
            touchpadPhys.has(info.phys) &&
            (touchpadScrolling.has(info.phys) ||
                performance.now() - (lastTouchpadScroll.get(info.phys) ?? -Infinity) < 200)
        ) {
            return;
        }
        if (code === InputEventCodes.REL_X) dx += value;
        else if (code === InputEventCodes.REL_Y) dy += value;
        else if (code === InputEventCodes.REL_WHEEL_HI_RES) {
            wheelY += -value * HI_RES_SCALE;
            wheelValueY += -value;
        } else if (code === InputEventCodes.REL_HWHEEL_HI_RES) {
            wheelX += value * HI_RES_SCALE;
            wheelValueX += value;
        } else if (code === InputEventCodes.REL_WHEEL && !hiResWheel) {
            wheelY += -value * WHEEL_STEP;
            wheelValueY += -value * 120;
        } else if (code === InputEventCodes.REL_HWHEEL && !hiResWheel) {
            wheelX += value * WHEEL_STEP;
            wheelValueX += value * 120;
        }
    });
    dev.on("absolute", (code, value) => {
        if (!abs) return;
        // 触摸板的绝对坐标由事件工具订阅并转换
        if (touchpad) return;
        if (code === InputEventCodes.ABS_MT_SLOT) {
            sawSlot = true;
            slot = value;
            return;
        }
        if (touchscreen) {
            // 旧设备没有 MT tracking id：只支持单指，按下/抬起走 BTN_TOUCH
            if (!touchByContacts) {
                if (sawSlot && slot !== 0) return;
                if (code === abs.xCode) {
                    pointerPos.x = ratioToView(abs.ratioX(value), window.innerWidth);
                    moved = true;
                } else if (code === abs.yCode) {
                    pointerPos.y = ratioToView(abs.ratioY(value), window.innerHeight);
                    moved = true;
                }
                return;
            }
            if (code === InputEventCodes.ABS_MT_TRACKING_ID) {
                if (value === -1) {
                    const c = touchContacts.get(slot);
                    if (c) {
                        c.released = true;
                        if (primaryTouchId === c.pointerId) primaryTouchId = undefined;
                    }
                } else if (!touchContacts.has(slot)) {
                    // 第一根手指是主指针；之后的手指各自有独立的 pointerId
                    const c: TouchContact = {
                        pointerId: nextTouchPointerId++,
                        primary: touchContacts.size === 0,
                        x: pointerPos.x,
                        y: pointerPos.y,
                        starting: true,
                        moved: false,
                        released: false,
                    };
                    touchContacts.set(slot, c);
                    if (c.primary) primaryTouchId = c.pointerId;
                }
                return;
            }
            // 同时接受 ABS_X/ABS_Y（内核合成的单指坐标）和 ABS_MT_POSITION_*（每根手指自己的坐标）
            const isX = code === InputEventCodes.ABS_X || code === InputEventCodes.ABS_MT_POSITION_X;
            const isY = code === InputEventCodes.ABS_Y || code === InputEventCodes.ABS_MT_POSITION_Y;
            if (!isX && !isY) return;
            const ratio = MInputMap.absRatio(info, code, value);
            if (ratio === undefined) return;
            // MT 定位轴按 slot 找手指；ABS_X/ABS_Y 是单指坐标，跟随主手指
            const mtPosition = isX
                ? code === InputEventCodes.ABS_MT_POSITION_X
                : code === InputEventCodes.ABS_MT_POSITION_Y;
            const c = mtPosition ? touchContacts.get(slot) : followContact();
            if (!c) return;
            const pos = ratioToView(ratio, isX ? window.innerWidth : window.innerHeight);
            if (isX) {
                if (pos !== c.x) {
                    c.x = pos;
                    c.moved = true;
                }
            } else if (pos !== c.y) {
                c.y = pos;
                c.moved = true;
            }
            if (c.primary) {
                pointerPos.x = c.x;
                pointerPos.y = c.y;
            }
            return;
        }
        // 数位板等其它绝对设备：悬停也跟踪
        if (code === abs.xCode) {
            pointerPos.x = ratioToView(abs.ratioX(value), window.innerWidth);
            moved = true;
        } else if (code === abs.yCode) {
            pointerPos.y = ratioToView(abs.ratioY(value), window.innerHeight);
            moved = true;
        }
    });
    dev.on("key", (code, value) => {
        if (touchpad) {
            // 触摸板的 BTN_TOUCH/BTN_TOOL_*/物理按键由事件工具订阅，
            // BTN_TOUCH 只是“手指接触”不能当左键
            if (touchpadInput) return;
            if (code === InputEventCodes.BTN_TOUCH) return;
        }
        if (touchscreen && code === InputEventCodes.BTN_TOUCH) {
            // 多接触设备每根手指的按下/抬起由 tracking id 产生，BTN_TOUCH 只表示“还有手指”
            if (touchByContacts) return;
            // 单指旧设备仍走下面的 BTN_TO_BUTTON 分支
        }
        if (BTN_TO_BUTTON[code] !== undefined) {
            if (value === 0 || value === 1) frameKeys.push({ code, value });
        } else if (code < InputEventCodes.BTN_0 || code === InputEventCodes.KEY_CONTEXT_MENU) {
            // 键盘按键（KEY_CONTEXT_MENU 数值落在 BTN_* 区间，但它是键盘键）
            frameKeys.push({ code, value });
        }
    });
    dev.on("sync", flushFrame);

    return function dispose() {
        // 设备移除：触摸板的轻触定时器/进行中的滚动/物理键由它自己收尾
        clearWheelEnd();
        endWheel(touchpad ? "touchpad" : "mouse");
        touchpadInput?.dispose();
        // 触屏还按着的接触点补 up，否则 pointer 会一直停在按下状态
        for (const c of touchContacts.values()) {
            if (c.starting) continue;
            emit({
                kind: "pointer",
                type: "up",
                x: c.x,
                y: c.y,
                button: 0,
                pointerType: kind,
                pointerId: c.pointerId,
                isPrimary: c.primary,
                source: "evdev",
            });
        }
        touchContacts.clear();
        for (const code of pressedButtons) {
            const button = BTN_TO_BUTTON[code];
            if (button === undefined) continue;
            emit({
                kind: "pointer",
                type: "up",
                x: pointerPos.x,
                y: pointerPos.y,
                button,
                pointerType: kind,
                source: "evdev",
            });
        }
        pressedButtons.clear();
        for (const code of pressedKeys) {
            emit({ kind: "key", type: "up", code, source: "evdev" });
        }
        pressedKeys.clear();
        if (dev.isReading()) dev.stopReading();
        dev.removeAllListeners();
    };
}

/** 接入 input api：逐设备解码 evdev 事件流（含热插拔），产出统一输入事件 */
function useEvdevInput(input: InputManager, emit: (e: UniInputEvent) => void, pointerPos: InputPointerPos) {
    // phys → 最近一次相对位移时间：触摸板与它的伴随鼠标节点共用
    const relativeActivity = new Map<string, number>();
    // 触摸板 phys：伴随鼠标节点的滚轮是同一手势的重复上报
    const touchpadPhys = new Set<string>();
    // phys → 最近一次触摸板 ABS 滚动时间
    const lastTouchpadScroll = new Map<string, number>();
    // 正在滚动的触摸板 phys：伴随鼠标节点的滚轮此时是重复上报
    const touchpadScrolling = new Set<string>();
    // 设备 path → 注销函数
    const attached = new Map<string, () => void>();

    /** 设备走了以后按 phys 清掉共享状态；同 phys 的伴随节点/另一台设备还在就保留 */
    const prunePhysState = () => {
        const live = new Set<string>();
        for (const info of input.getDevices()) {
            if (info.phys) live.add(info.phys);
        }
        for (const phys of relativeActivity.keys()) if (!live.has(phys)) relativeActivity.delete(phys);
        for (const phys of lastTouchpadScroll.keys()) if (!live.has(phys)) lastTouchpadScroll.delete(phys);
        for (const phys of touchpadScrolling) if (!live.has(phys)) touchpadScrolling.delete(phys);
        for (const phys of touchpadPhys) if (!live.has(phys)) touchpadPhys.delete(phys);
    };

    const detach = (path: string) => {
        const dispose = attached.get(path);
        if (!dispose) return;
        attached.delete(path);
        dispose();
        prunePhysState();
    };

    const attach = (info: DeviceInfo) => {
        // 同一 path 重新出现时先收尾旧设备，避免重复订阅和残留按键
        detach(info.path);
        if (info.phys && isTouchpad(info)) touchpadPhys.add(info.phys);
        const key = inputDeviceKey(info);
        const kind = inputDeviceKind(info);
        // 触摸板的伴随鼠标节点与触摸板共用 phys：继续用触摸板的设置，
        // 指针位移实际由这个相对节点给出（见 companionActive）
        const configKind = (): InputDeviceKind => (info.phys && touchpadPhys.has(info.phys) ? "touchpad" : kind);
        attached.set(
            info.path,
            useEvdevDevice(
                input,
                emit,
                pointerPos,
                info.path,
                relativeActivity,
                touchpadPhys,
                lastTouchpadScroll,
                touchpadScrolling,
                () => inputDeviceConfig(key, configKind()),
            ),
        );
    };

    for (const info of input.getDevices()) {
        attach(info);
    }
    input.on("deviceAdded", attach);
    input.on("deviceRemoved", detach);
    input.on("error", (error) => {
        console.warn("[input] 设备错误:", error.message);
    });
}

// evdev 原生输入：判定/换算工具见 input_evdev.ts
// 只在 desktop（DRM/myde-wrap）模式用：此时没有宿主桌面转发指针/键盘事件，
// 桌面自己读设备。window 模式下 Chromium 已经从宿主合成器拿到 DOM 输入，
// 再用 evdev 会两路叠加（鼠标位移/按键各走一遍）。
if (MSysApi.display.getType() === "desktop" && inputApi?.isInitialized()) {
    useEvdevInput(inputApi, dispatchInput, inputPointerPos);
    console.log(`[input] use evdev native input (${inputApi.getAccessMode?.() ?? "unknown"})`);
} else {
    console.log("[input] use dom input");
}

desktopApps().then((e) => {
    for (const x of e) {
        MSysApi.getDesktopIcon(x.icon, {
            theme: setting.get("icon.theme"),
        });
    }
}); // 预加载

// 同步初始化到这里结束：快捷键、输入聚合层和工具栏都已就绪。
// 自动化测试等这个标记再发输入，避免首帧输入落在初始化完成之前被丢掉。
document.documentElement.dataset.desktopReady = "1";

// 测试入口：启动动画测试直接调用 launchApp，避免依赖启动器搜索和临时 .desktop。
// touchpadFeed 把假触摸板的 evdev 原始事件接进真实的 evdev → TouchpadInput → ViewData 链路，
// state 返回只读快照；只在 testMode 下挂到 globalThis，正常桌面不存在这个入口。
if (testMode) {
    type TestTouchpadEvent = { type: "abs" | "rel" | "key"; code: number; value: number } | { type: "sync" };

    /** 假触摸板：实现 useEvdevDevice/TouchpadInput 用到的设备接口，事件由测试逐帧喂入 */
    const createTestTouchpad = () => {
        const info: DeviceInfo = {
            path: "test:touchpad",
            name: "myde test touchpad",
            type: "touchpad",
            vendor: 0,
            product: 0,
            version: 0,
            capabilities: {
                eventTypes: [],
                keyCodes: [
                    InputEventCodes.BTN_TOUCH,
                    InputEventCodes.BTN_TOOL_FINGER,
                    InputEventCodes.BTN_TOOL_DOUBLETAP,
                    InputEventCodes.BTN_TOOL_TRIPLETAP,
                    InputEventCodes.BTN_TOOL_QUADTAP,
                ],
                relAxes: [],
                absAxes: [
                    InputEventCodes.ABS_MT_SLOT,
                    InputEventCodes.ABS_MT_TRACKING_ID,
                    InputEventCodes.ABS_MT_POSITION_X,
                    InputEventCodes.ABS_MT_POSITION_Y,
                ],
                hasKeyboard: false,
                hasMouse: false,
                hasTouchpad: true,
                hasTouchscreen: false,
            },
            absInfo: {
                [InputEventCodes.ABS_MT_POSITION_X]: { min: 0, max: 4000, fuzz: 0, flat: 0, resolution: 100 },
                [InputEventCodes.ABS_MT_POSITION_Y]: { min: 0, max: 4000, fuzz: 0, flat: 0, resolution: 100 },
            },
            errors: [],
        };
        const handlers = new Map<string, Set<(...args: unknown[]) => void>>();
        const dev = {
            info,
            reading: false,
            on(name: string, callback: (...args: unknown[]) => void): void {
                const set = handlers.get(name) ?? new Set<(...args: unknown[]) => void>();
                handlers.set(name, set);
                set.add(callback);
            },
            removeAllListeners(): void {
                handlers.clear();
            },
            startReading() {
                dev.reading = true;
                return { ok: true, value: undefined };
            },
            stopReading() {
                dev.reading = false;
                return { ok: true, value: undefined };
            },
            isReading(): boolean {
                return dev.reading;
            },
            emit(name: string, ...args: unknown[]): void {
                for (const callback of [...(handlers.get(name) ?? [])]) callback(...args);
            },
        };
        const manager = { getDevice: (path: string) => (path === info.path ? dev : undefined) };
        const dispose = useEvdevDevice(
            manager as unknown as InputManager,
            dispatchInput,
            inputPointerPos,
            info.path,
            new Map<string, number>(),
            new Set<string>(),
            new Map<string, number>(),
            new Set<string>(),
            () => defaultInputDeviceConfig("touchpad"),
        );
        return { dev, dispose };
    };

    let testTouchpad: ReturnType<typeof createTestTouchpad> | undefined;

    /** 测试里点关闭按钮时先记录关窗请求，不依赖客户端进程的 peer end 时序 */
    const closeRequests: WinHandle[] = [];
    /** 测试读取输入落点用；只记输入和关窗，避免正常窗口操作把数组撑大 */
    const notifyCalls: { key: string; args: unknown[] }[] = [];
    /** 测试读取尺寸命令落点用（mask 手动缩放断言源客户端不收 setSize） */
    const setSizeCalls: WinHandle[] = [];
    const rawNotify = server.server.notify.bind(server.server) as (key: string, ...args: unknown[]) => void;
    server.server.notify = ((key: string, ...args: unknown[]) => {
        if (key === "window.close") closeRequests.push(args[0] as WinHandle);
        if (key === "window.setSize") setSizeCalls.push(args[0] as WinHandle);
        if (key.startsWith("input.") || key === "window.close") notifyCalls.push({ key, args });
        rawNotify(key, ...args);
    }) as unknown as typeof server.server.notify;

    const touchpadFeed = (events: TestTouchpadEvent[]) => {
        testTouchpad ??= createTestTouchpad();
        const { dev } = testTouchpad;
        for (const event of events) {
            if (event.type === "sync") dev.emit("sync");
            else if (event.type === "abs") dev.emit("absolute", event.code, event.value);
            else if (event.type === "rel") dev.emit("relative", event.code, event.value);
            else dev.emit("key", event.code, event.value);
        }
        return events.length;
    };

    /** 替换桌面看到的应用列表；启动台立即重建，开始菜单在首次展开时读取 */
    const setApps = (apps: DesktopApp[] | undefined) => {
        testApps = apps;
        closeAppActionMenu();
        void refreshAppList();
        const launchpad = viewData.launchpadScreen;
        if (launchpad && launchpadContentEl) {
            launchpadContentEl.remove();
            launchpadContentEl = createLaunchpadContent();
            launchpad.el.add(launchpadContentEl);
            launchpadContentEl.style({
                top: `${wino.t}px`,
                left: `${wino.l}px`,
                right: `${wino.r}px`,
                bottom: `${wino.b}px`,
            });
        }
    };

    (globalThis as Record<string, unknown>).__mydeTest = {
        rawRegistry,
        userRegistry,
        deviceId: localDeviceId,
        agent: {
            endpoint: () => agentServer.endpoint(),
            status: () => agentServer.status(),
            isConnected: () => agentServer.isConnected(),
            messages: () => agentServer.messages(),
            inputs: () => agentServer.inputs(),
            submitInput: (text: string, surface?: string) => agentServer.submitUserInput(text, surface),
            emitAutomation: (text: string, keys: string[] = []) => agentServer.emitAutomation(text, keys),
        },
        launchApp: (req: AppLaunchRequest) => launchApp(req),
        launchRemoteApp: (id: string, source?: { rect?: LaunchRect; iconSrc?: string }) => {
            const entry = listRemoteApps().find((item) => item.id === id);
            if (entry) launchRemoteApp(entry, source);
        },
        openSettings: (source?: { rect?: LaunchRect; iconSrc?: string }) => openSettingsWindow(source),
        closeWindows: () => {
            for (const frame of [...clientWindowFrames.values()]) {
                server.server.notify("window.close", frame.handle);
            }
        },
        closeWindow: (handle: WinHandle) => server.server.notify("window.close", handle),
        forceCloseWindows: () => {
            for (const frame of [...clientWindowFrames.values()]) closeClientFrameWithFade(frame.handle, frame);
        },
        closeLaunchPanels: () => {
            launchCtl.forceQuitAll();
        },
        applyUiScale: (scale: number) => applyUiScale(scale),
        state: () => viewData.snapshot(),
        lock: () => ({
            state: state.getState(),
            sub: stateLock.getState(),
            password: lockPasswordValue?.() ?? "",
        }),
        fingerprintMatch: () => fingerprintRegistry.match(),
        fingerprintStatus: (result: string, done: boolean) => fingerprintRegistry.status(result, done),
        fingerprintInfo: () => fingerprintRegistry.info(),
        fingerprintLease: (timeoutMs: number) => fingerprintRegistry.lease(timeoutMs),
        setApps: (apps?: DesktopApp[]) => setApps(apps),
        setReorderDelay: (ms: number) => {
            reorderDelay = normalizeReorderDelay(ms);
        },
        setAnimationSpeed: (value: number) => setAnimationSpeed(value),
        /** 开关自动锁屏（空闲/合盖/挂起/锁屏后自动息屏）；手动 Super+L 不受影响 */
        setAutoLock: (enabled: boolean) => {
            autoLockEnabled = enabled;
            idleAutoLockEnabled = enabled;
        },
        /** 测试用：修改空闲自动锁屏时间（毫秒，0 关闭） */
        setIdleLockMs: (ms: number) => setIdleLockMs(ms),
        closeRequests: () => [...closeRequests],
        clearCloseRequests: () => {
            closeRequests.length = 0;
        },
        notifyCalls: () => notifyCalls.map((call) => ({ key: call.key, args: call.args })),
        clearNotifyCalls: () => {
            notifyCalls.length = 0;
        },
        windowSetSizeCalls: () => [...setSizeCalls],
        clearWindowSetSizeCalls: () => {
            setSizeCalls.length = 0;
        },
        resetView: () => {
            for (const frame of [...clientWindowFrames.values()]) server.server.notify("window.close", frame.handle);
            for (const frame of [...clientWindowFrames.values()]) closeClientFrameWithFade(frame.handle, frame);
            launchCtl.forceQuitAll();
            // 测试注入的远端窗口不会自己关闭，复位时一起清掉
            windowShare.clearTestRemotes("test-device");
            viewData.resetView();
            closeRequests.length = 0;
        },
        forceCloseWindow: (handle: WinHandle) => {
            const frame = clientWindowFrames.get(handle);
            if (frame) closeClientFrameWithFade(handle, frame);
        },
        placeWindow: (handle: WinHandle, screenId: string, x: number, y: number) =>
            viewData.placeWindow(handle, screenId, x, y),
        toggleMaximize: (handle: WinHandle) => toggleMaximizeWindow(handle),
        toggleFullscreen: (handle: WinHandle) => toggleFullscreen(handle),
        // 模拟远端显示器驱动源客户端改尺寸/状态，验证本地 mask 不被带动
        setSourceWindowSize: (handle: WinHandle, width: number, height: number) =>
            server.server.notify("window.setSize", handle, { width, height }),
        maximizeSourceWindow: (handle: WinHandle, width: number, height: number) =>
            server.server.notify("window.maximize", handle, { width, height }),
        showRemoteMask: (handle: WinHandle, deviceName = "设备 A", title = "远端窗口") =>
            showSourceMask({ windowId: handle, deviceName, title, active: true }),
        hideRemoteMask: (handle: WinHandle) => hideSourceMask(handle),
        /** 光标归属/内容快照：断言 hover 归属、窗口光标记忆和覆盖层 */
        cursorState: () => cursor.snapshot(),
        /** 模拟窗口所属客户端设置光标（set_cursor / wp_cursor_shape）；不传按 hidden */
        setWindowCursor: (handle: WinHandle, next?: CursorState) => {
            const clientId = server.server.windows.get(handle)?.clientId;
            if (!clientId) return;
            applyClientCursorChanged(clientId, next ?? { kind: "hidden" }, handle);
        },
        /** 指定坐标上的一次滚轮：断言滚动转发（mask 期间应被丢弃） */
        testScroll: (x: number, y: number, deltaY = -120) => sendScrollEvent({ x, y, deltaX: 0, deltaY }),
        addRemoteTestWindow: (
            window: {
                id: string;
                title: string;
                appid: string;
                decorated: boolean;
                width: number;
                height: number;
                states?: { maximized?: boolean; fullscreen?: boolean };
                minSize?: { width: number; height: number };
                maxSize?: { width: number; height: number };
            },
            pull = true,
        ) => {
            windowShare.addTestRemoteWindow("test-device", window);
            if (pull) pullRemoteWindow(`test-device/${window.id}`);
        },
        setRemoteTestWindowSize: (
            key: string,
            width: number,
            height: number,
            states?: { maximized?: boolean; fullscreen?: boolean },
        ) => {
            const [deviceId, windowId] = key.split("/");
            if (!deviceId || !windowId) return;
            windowShare.updateTestRemoteWindow(deviceId, {
                id: windowId,
                width,
                height,
                ...(states
                    ? {
                          states: {
                              maximized: states.maximized === true,
                              fullscreen: states.fullscreen === true,
                          },
                      }
                    : {}),
            });
        },
        closeInternalWindow: (id: string) => internalWindows.get(id)?.close(),
        touchpadFeed,
        touchpadDetach: () => {
            testTouchpad?.dispose();
            testTouchpad = undefined;
        },
    };
}
