import type { InputManager } from "myde-input";
import type { Connect } from "./connect/connect";
import { absPosMapping, absRange, absRatio } from "./input_map/abs";
import { mapKeyCode } from "./input_map/web2x";
import type { nowConfig } from "./setting/config";
import type { setting } from "./setting/setting";
import { createAgentHost } from "./sys_api/agent_host";
import {
    getAffinity,
    getCpuTopology,
    getPid,
    getPidTree,
    getProcessDetail,
    getSystemSnapshot,
    setAffinity,
    watchSystem,
} from "./sys_api/app_control";
import type { tray } from "./sys_api/appIndicator";
import { getDesktopEntries, getDesktopEntry, getDesktopIcon, refreshDesktopEntries } from "./sys_api/application";
import type { blue } from "./sys_api/blue";
import type { brightness } from "./sys_api/brightness";
import type { compute as computeService } from "./sys_api/compute/compute";
import type { display } from "./sys_api/display";
import { getEnv } from "./sys_api/env";
import { exec } from "./sys_api/exec";
import type { fingerprint } from "./sys_api/fingerprint";
import { vfs } from "./sys_api/fs";
import type { fuse } from "./sys_api/fuse";
import type { inputMethod } from "./sys_api/input_method";
import type { inputSim } from "./sys_api/input_sim";
import type { lid } from "./sys_api/lid";
import { setPowerState } from "./sys_api/login";
import type { mpris } from "./sys_api/mpris";
import type { nativefs } from "./sys_api/nativefs";
import type { network } from "./sys_api/network";
import type { networkSecretAgent } from "./sys_api/network_secret_agent";
import type { notification } from "./sys_api/notification";
import type { PolkitApi } from "./sys_api/polkit";
import type { power, powerProfiles } from "./sys_api/power";
import { server } from "./sys_api/run";
import type { screencast } from "./sys_api/screencast";
import type { screenshot } from "./sys_api/screenshot";
import { callScriptModule, loadScriptModule } from "./sys_api/script_runner";
import type { secretStorage } from "./sys_api/secret_storage";
import type { SessionApi } from "./sys_api/session_remote";
import type { temperature } from "./sys_api/temperature";
import type { volumeControl } from "./sys_api/volume";
import type { xdgDesktopPortal } from "./sys_api/xdg_desktop_portal/xdg_desktop_portal";
import { throttle } from "./utils/throttle";
import { renderToolsHtmlEl } from "./wayland/render_tools_el";

export const _myde = {
    MSysApi: {
        getDesktopEntry,
        getDesktopEntries,
        getDesktopIcon,
        refreshDesktopEntries,
        getEnv,
        exec,
        server,
        fs: new vfs("/"),
        login: setPowerState,
        lid: undefined as unknown as lid,
        fingerprint: undefined as unknown as fingerprint,
        media: undefined as unknown as mpris,
        notification: undefined as unknown as notification,
        verifyUserPassword: async (_password: string) => {
            return false;
        },
        tray: undefined as unknown as tray,
        power: undefined as unknown as power,
        powerProfiles: undefined as unknown as powerProfiles,
        blue: undefined as unknown as blue,
        brightness: undefined as unknown as brightness,
        network: undefined as unknown as network,
        networkSecretAgent: undefined as unknown as networkSecretAgent,
        secretStorage: undefined as unknown as secretStorage,
        polkit: undefined as unknown as PolkitApi,
        session: undefined as unknown as SessionApi,
        display: undefined as unknown as display,
        input: undefined as unknown as InputManager,
        inputSim: undefined as unknown as inputSim,
        inputMethod: undefined as unknown as inputMethod,
        volume: undefined as unknown as volumeControl,
        portal: undefined as unknown as xdgDesktopPortal,
        nativefs: undefined as unknown as nativefs,
        fuse: undefined as unknown as fuse,
        screenshot: undefined as unknown as screenshot,
        screencast: undefined as unknown as screencast,
        temperature: undefined as unknown as temperature,
        appControl: {
            getPidTree,
            getPid,
            getSystemSnapshot,
            watchSystem,
            getProcessDetail,
            getAffinity,
            setAffinity,
            getCpuTopology,
        },
        compute: undefined as unknown as computeService,
    },
    MInputMap: {
        mapKeyCode,
        absRange,
        absRatio,
        absPosMapping,
    },
    MUtils: {
        renderToolsHtmlEl,
        throttle,
        createAgentHost,
        loadScriptModule,
        callScriptModule,
    },
    MSetting: undefined as unknown as setting<nowConfig>,
    MConnect: undefined as unknown as () => Connect,
};
export type DesktopApi = typeof _myde;
export type {
    ConnectConnection,
    ConnectDetails,
    ConnectEnvironment,
    ConnectEvents,
    ConnectLatencyResult,
    ConnectSpeedResult,
    ConnectTransportStats,
    PairingSession,
} from "./connect/connect";
export type { AgentHost, AgentHostEndpoint, AgentHostOptions } from "./sys_api/agent_host";
export type {
    CpuBreakdown,
    CpuCoreInfo,
    CpuCoreType,
    CpuInfo,
    CpuTopology,
    MemoryInfo,
    ProcessDetail,
    ProcessInfo,
    ProcessIo,
    ProcessState,
    SystemSnapshot,
    WatchSystemOptions,
} from "./sys_api/app_control";
export type { DesktopAction, DesktopEntry, DesktopIconConfig } from "./sys_api/application";
export type { BrightnessDisplay, BrightnessEvents, BrightnessKind } from "./sys_api/brightness";
export type {
    ComputeBackend,
    ComputeDevice,
    ComputeInfo,
    ComputeLimits,
    ComputePermission,
    JobInfo,
    JobOptions,
    JobState,
    PermissionRecord,
    ResourceInfo,
    ResourceKind,
    ResourceState,
    TransferInfo,
} from "./sys_api/compute/types";
export type {
    ColorDisplay,
    ColorDisplayCapabilities,
    ColorDisplayEvents,
    ColorPipeline,
    DdcFeatureValue,
    GammaLut,
    Lut3d,
    RgbGain,
    ScreenColor,
    ScreenColorCapabilities,
} from "./sys_api/display";
export type { ExecOptions, ExecResult } from "./sys_api/exec";
export type {
    FingerprintDeviceEvents,
    FingerprintEnrollStatus,
    FingerprintEvents,
    FingerprintFingerName,
    FingerprintVerifyLease,
    FingerprintVerifyResult,
    FingerprintVerifySessionEvents,
    FingerprintVerifySessionOptions,
    FingerprintVerifyState,
    FingerprintVerifyStatus,
    fingerprintVerifySession,
} from "./sys_api/fingerprint";
export type { PowerDeviceEvents, PowerEvents, PowerProfile, PowerProfilesEvents } from "./sys_api/power";
export type { CallScriptOptions, LoadScriptOptions, ScriptModule } from "./sys_api/script_runner";
export type { SessionApi } from "./sys_api/session_remote";
export type {
    TemperatureEvents,
    TemperatureKind,
    TemperatureSensor,
    TemperatureSource,
} from "./sys_api/temperature";

declare global {
    var myde: DesktopApi;
}

export type {
    FuseContext,
    FuseCreateResult,
    FuseDirEntry,
    FuseFileSystem,
    FuseFileType,
    FuseMountOptions,
    FuseOpenResult,
    FuseSetAttr,
    FuseStat,
    FuseStatfs,
    FuseTime,
    FuseVolume,
} from "myde-fuse";
export type {
    AppError,
    AxisInfo,
    DeviceCapabilities,
    DeviceError,
    DeviceInfo,
    DeviceType,
    InputDevice,
    InputDeviceEvents,
    InputEvent,
    InputManager,
    InputManagerEvents,
    KeyboardLeds,
    Result,
    TouchInfo,
} from "myde-input";
export type { AbsRatioMapping } from "./input_map/abs";
export type { FuseEnvironment, FuseMountInfo, FuseMountRequest } from "./sys_api/fuse";
export type {
    InputSimHost,
    InputSource,
    SemanticWheelEvent,
    SimEventInit,
    UniInputEvent,
    UniKeyEvent,
    UniPointerEvent,
    WheelEventSemantics,
} from "./sys_api/input_sim";
export type {
    NativeFsEntry,
    NativeFsFileKind,
    NativeFsListOptions,
    NativeFsListResult,
    NativeFsNamespace,
    NativeFsReadImageOptions,
} from "./sys_api/nativefs";
export type {
    PolkitApi,
    PolkitAuthRequest,
    PolkitAuthResult,
    PolkitEvents,
    PolkitIdentity,
} from "./sys_api/polkit";
export type {
    RemoteDevice,
    RemoteInputEvent,
    RemoteInputRouter,
    RemoteInputRouterOptions,
    RemoteInputScreenTarget,
    RemoteInputTarget,
} from "./sys_api/remote";
export type {
    ScreenCastRect,
    ScreenCastSession,
    ScreenCastSize,
    ScreenCastSource,
    ScreenCastStartOptions,
    ScreenCastStreamInfo,
} from "./sys_api/screencast";
export type {
    SavedScreenshot,
    ScreenshotCaptureOptions,
    ScreenshotImage,
    ScreenshotRect,
    ScreenshotSaveOptions,
} from "./sys_api/screenshot";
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
    ScreenCastCursorMode,
    ScreenCastRequest,
    ScreenCastRestoreData,
    ScreenCastSource as PortalScreenCastSource,
    ScreenCastSourceType,
    ScreenCastStreamInfo as PortalScreenCastStreamInfo,
    ScreenshotAcceptOptions,
    ScreenshotAcceptResult,
    ScreenshotRequest,
    ScreenshotTarget,
} from "./sys_api/xdg_desktop_portal/xdg_desktop_portal";
export type {
    Client,
    CursorState,
    OutputInfo,
    PointerCommand,
    Rect,
    renderTools,
    ScrollCommand,
    ServerEvents,
    ServerNotifyMap,
    ServerRequests,
    Size,
    TextInputState,
    TouchCommand,
    WaylandWinId,
    WindowInfo,
    WindowStates,
    WinHandle,
} from "./wayland";
