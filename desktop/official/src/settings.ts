import { button, type ElType, image, input, spacer, txt, view } from "dkh-ui";
import type {
    ColorDisplay,
    ConnectConnection,
    ConnectDetails,
    ConnectEnvironment,
    ConnectLatencyResult,
    ConnectSpeedResult,
    ConnectTransportStats,
    PairingSession,
} from "../../../src/desktop-api";
import type { InputDeviceKind } from "../../../src/input_map/device";
import type { AgentStatusState } from "./agent_protocol";
import { createBatteryChart } from "./battery_chart";
import { createDropdown } from "./dropdown";
import { createFrameChart } from "./frame_chart";
import { uInput } from "./input";
import type { BatteryReport } from "./perf_log";
import type { ShareExport } from "./share_fs";
import { aLineText, gGlassStyle, gRadius, gTextStyle, px, rRange, sSize, sSize2 } from "./ui";
import type { WallpaperSlot } from "./wallpaper";

export type ImePanelPreeditMode = "auto" | "always" | "never";

/** 设置里列出的一个指针设备 */
export type InputDeviceSettingsInfo = {
    /** 保存设置用的设备身份 */
    id: string;
    name: string;
    kind: InputDeviceKind;
    /** 物理位置和 USB id，用于区分同型号设备 */
    detail: string;
};

/** 单个设备的指针设置；绝对定位设备没有速度/加速度的语义 */
export type InputDeviceConfig = {
    /** libinput 速度设置，-1 ~ 1，0 为标准 */
    speed: number;
    /** 自适应加速度 */
    acceleration: boolean;
    /** 触摸板双指滚动倍率（1 = 1:1 跟随手指） */
    scrollGain: number;
    /** 触摸板自然滚动（内容跟随手指） */
    naturalScroll: boolean;
};

/** 设置里展示的连接日志；时间、级别和可能的设备。 */
export type ConnectLogEntry = {
    time: number;
    level: "info" | "error";
    targetId?: string;
    message: string;
};

/** 设置窗口的内容只通过这组读写函数接触设置，窗口外壳由桌面负责 */
export type SettingsContentOptions = {
    getIconTheme(): string;
    setIconTheme(theme: string): void;
    /** 当前壁纸 data URL（没有自定义或读取失败时是桌面自带壁纸） */
    getWallpaper(slot: WallpaperSlot): string;
    isDefaultWallpaper(slot: WallpaperSlot): boolean;
    /** 读取自定义壁纸失败的原因；设置里保留路径，方便文件恢复后再次加载 */
    getWallpaperError(slot: WallpaperSlot): string | undefined;
    /** 打开桌面自己的文件选择器选择图片 */
    chooseWallpaper(slot: WallpaperSlot): void;
    /** 恢复桌面自带壁纸 */
    resetWallpaper(slot: WallpaperSlot): void;
    subscribeWallpaper(callback: () => void): () => void;
    /** 桌面绘制的窗口圆角（视觉 px） */
    getWindowRadius(): number;
    setWindowRadius(radius: number): void;
    getImePanelPreedit(): ImePanelPreeditMode;
    setImePanelPreedit(mode: ImePanelPreeditMode): void;
    getCenterWindows(): boolean;
    setCenterWindows(enabled: boolean): void;
    /** 录屏时是否弹出源选择器；关闭时直接整屏 */
    getScreencastPicker(): boolean;
    setScreencastPicker(enabled: boolean): void;
    /** 是否显示屏幕底部的 dock 栏（开始菜单与运行应用） */
    getDockVisible(): boolean;
    setDockVisible(visible: boolean): void;
    /** Wayland 客户端/窗口缩放（1 = 100%） */
    getScale(): number;
    setScale(scale: number): void;
    /** winit / 普通窗口模式跟随宿主缩放，不提供额外缩放 */
    scaleFollowsHost(): boolean;
    /** 当前分辨率 */
    getResolution(): { width: number; height: number };
    /** 可切换的分辨率 */
    getResolutions(): { width: number; height: number }[];
    /** 切换分辨率；返回是否成功 */
    setResolution(width: number, height: number): Promise<boolean>;
    /** 当前输出刷新率（Hz） */
    getRefreshRate(): number;
    /** 当前分辨率下可切换的刷新率（Hz） */
    getRefreshRates(): number[];
    /** 切换刷新率；返回是否成功 */
    setRefreshRate(refreshRate: number): Promise<boolean>;
    /** wrap 是否支持切换屏幕模式（DRM） */
    screenModeAvailable(): boolean;
    /** 统一颜色设备列表（DDC 与 wrap 已按物理屏合并） */
    getColorDisplays(): ColorDisplay[];
    /** 首次颜色扫描是否已经结束 */
    getColorDisplaysReady(): boolean;
    /** 开始扫描（幂等，可能耗时几秒） */
    initColorDisplays(): void;
    /** 设备增删或当前值变化 */
    subscribeColorDisplays(callback: () => void): () => void;
    setColorTemperature(id: string, value: number): void;
    setRgbGain(id: string, gain: { red: number; green: number; blue: number }): void;
    /** 已加载的 3D LUT 路径；未启用时为 undefined */
    getColorLutPath(id: string): string | undefined;
    /** 读取/解析 3D LUT 失败的原因 */
    getColorLutError(id: string): string | undefined;
    /** 打开文件选择器选择该显示器的 .cube */
    chooseColorLut(id: string): void;
    clearColorLut(id: string): void;
    /** 最近 72h 的电池记录；日志还没准备好时返回 null */
    getBatteryReport(): BatteryReport | null;
    /** 电池日志变化；返回取消订阅 */
    subscribeBatteryLog(callback: () => void): () => void;
    /** 窗口模式由宿主处理指针，没有可设置的 evdev 设备 */
    inputDevicesAvailable: boolean;
    /** 当前接入的指针设备；绝对定位设备也在列表里，只是没有速度设置 */
    listInputDevices(): InputDeviceSettingsInfo[];
    /** 设备增删时通知 */
    subscribeInputDevices(callback: () => void): () => void;
    getInputDeviceConfig(id: string, kind: InputDeviceKind): InputDeviceConfig;
    setInputDeviceConfig(id: string, kind: InputDeviceKind, patch: Partial<InputDeviceConfig>): void;
    /** 三指横滑切屏倍率 */
    getSwitchGestureGain(): number;
    setSwitchGestureGain(gain: number): void;
    /** 切屏后重排新旧顺序的延迟（毫秒） */
    getReorderDelay(): number;
    setReorderDelay(delay: number): void;
    /** 无输入后自动锁屏的时长（毫秒）；0 关闭 */
    getIdleLockMs(): number;
    setIdleLockMs(ms: number): void;
    inputMethodAvailable: boolean;
    connectAvailable: boolean;
    getConnectEnabled(): boolean;
    setConnectEnabled(enabled: boolean): void;
    getConnectId(): string;
    /** 重设本机互联 ID；会重新加载桌面，已配对设备需要重新配对 */
    resetConnectId(): Promise<void>;
    listConnectDevices(): ConnectConnection[];
    forgetConnectDevice(targetId: string): void;
    setConnectRemember(targetId: string, remember: boolean): void;
    connectDevice(targetId: string): Promise<void>;
    disconnectDevice(targetId: string): Promise<void>;
    /** 连续 ping 已连接设备，返回应用层往返延迟 */
    testConnectLatency(targetId: string): Promise<ConnectLatencyResult>;
    /** 通过加密连接实际收发字节，测量上行和下行带宽 */
    testConnectSpeed(targetId: string): Promise<ConnectSpeedResult>;
    /** 读取两端环境和 P2P/TURN/候选对等详细连接信息 */
    getConnectDetails(targetId: string): Promise<ConnectDetails>;
    getConnectLog(): ConnectLogEntry[];
    subscribeConnectLog(callback: () => void): () => void;
    clearConnectLog(): void;
    fileShareAvailable: boolean;
    getFileShareEnabled(): boolean;
    setFileShareEnabled(enabled: boolean): void;
    getFileShareMountpoint(): string;
    getFileShareExports(): ShareExport[];
    setFileShareExports(exports: ShareExport[]): void;
    chooseDirectory(): Promise<string | null>;
    createConnectPairing(): Promise<PairingSession>;
    subscribeConnect(callback: () => void): () => void;
    /** 重新载入桌面界面；不会重启 myde 进程，也不影响 myde-wrap */
    restartDesktop(): void;
    /** 桌面 AI adapter 连接状态：offline 表示没有 adapter 连接 */
    getAgentStatus(): AgentStatusState | "offline";
    subscribeAgentStatus(callback: () => void): () => void;
    /** 设置窗口根元素，弹窗挂在这里，避免覆盖整个桌面和光标 */
    modalHost: HTMLElement;
};

type Section = {
    id: string;
    name: string;
    build: () => ElType<HTMLElement>;
};

function sectionTitle(title: string, desc?: string) {
    return view("y")
        .style({ gap: "4px" })
        .add([
            txt(title).style({ ...gTextStyle.display, color: gTextStyle.color.primary }),
            ...(desc ? [txt(desc).style({ fontSize: "12px", opacity: "0.6", lineHeight: "1.5" })] : []),
        ]);
}

function formatDuration(ms: number | null): string {
    if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
    const minutes = Math.round(ms / 60_000);
    if (minutes < 1) return "不到 1 分钟";
    if (minutes < 60) return `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours < 24) return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`;
    const days = Math.floor(hours / 24);
    const dayHours = hours % 24;
    return dayHours > 0 ? `${days} 天 ${dayHours} 小时` : `${days} 天`;
}

function formatDateTime(t: number): string {
    const date = new Date(t);
    const pad = (value: number) => String(value).padStart(2, "0");
    const year = date.getFullYear() === new Date().getFullYear() ? "" : `${date.getFullYear()}-`;
    return `${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function batteryStateText(report: BatteryReport): string {
    const current = report.current;
    if (!current) return "未检测到电池";
    if (current.percent >= 99.5 && !current.charging) return "已充满";
    if (current.charging) return "充电中";
    return "放电中";
}

function batteryPredictionText(report: BatteryReport): string {
    const prediction = report.prediction;
    if (!prediction) return "历史数据不足";
    if (prediction.kind === "full") return "已充满";
    if (prediction.kind === "charging") return `约 ${formatDuration(prediction.remainingMs)} 后充满`;
    return `约 ${formatDuration(prediction.remainingMs)} 后耗尽`;
}

function settingRow(label: string, desc: string | undefined, control: ElType<HTMLElement>) {
    const info = view("y")
        .style({ gap: "3px", minWidth: "0", flexGrow: "1" })
        .add([
            aLineText().sv(label),
            ...(desc ? [txt(desc).style({ fontSize: "12px", opacity: "0.6", lineHeight: "1.45" })] : []),
        ]);
    return view("x")
        .style({
            alignItems: "center",
            gap: px(sSize2.padding),
            padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
            borderRadius: px(sSize2.radius1),
            ...gGlassStyle.itemInBg,
        })
        .add([info, spacer(), control]);
}

function fieldStyle(el: ElType<HTMLElement>) {
    return el.style({
        width: "190px",
        height: "32px",
        padding: "0 10px",
        borderRadius: "8px",
        border: "1px solid #00000024",
        background: "#fff",
        boxSizing: "border-box",
        flexShrink: "0",
    });
}

function createToggle(get: () => boolean, set: (value: boolean) => void) {
    let value = get();
    const knob = view().style({
        width: "20px",
        height: "20px",
        borderRadius: "50%",
        background: "#fff",
        boxShadow: "0 1px 3px #00000044",
        transition: "all 0.15s ease",
    });
    const track = view("x")
        .style({
            width: "44px",
            height: "24px",
            padding: "2px",
            boxSizing: "border-box",
            borderRadius: "12px",
            cursor: "pointer",
            flexShrink: "0",
            transition: "background 0.15s ease",
        })
        .add(knob);

    function render() {
        track.style({
            background: value ? "#00aaff" : "#00000026",
            justifyContent: value ? "flex-end" : "flex-start",
        });
    }
    render();

    track.on("click", () => {
        value = !value;
        render();
        set(value);
    });
    return track;
}

function createSegmented<T extends string | number>(
    options: { name: string; value: T }[],
    get: () => T,
    set: (value: T) => void,
) {
    let value = get();
    const group = view("x").style({
        gap: "2px",
        padding: "2px",
        borderRadius: "9px",
        background: "#0000000d",
        flexShrink: "0",
    });
    const buttons = new Map<T, ElType<HTMLDivElement>>();

    function render() {
        for (const [optionValue, el] of buttons) {
            el.style({
                background: optionValue === value ? "#fff" : "transparent",
                boxShadow: optionValue === value ? "0 1px 3px #00000022" : "none",
            });
        }
    }

    for (const option of options) {
        const el = view("x")
            .style({
                padding: "5px 10px",
                borderRadius: "7px",
                cursor: "pointer",
                alignItems: "center",
                transition: "background 0.15s ease",
            })
            .add(txt(option.name))
            .on("click", () => {
                value = option.value;
                render();
                set(value);
            });
        buttons.set(option.value, el);
        group.add(el);
    }
    render();
    return group;
}

/**
 * 拖动条 + 数值标签。用桌面自己的 rRange（trackPoint），
 * 原生 input[type=range] 依赖 mouse 事件，在 Wayland 输入管线下拖不动。
 * 拖动中只更新标签，松手才提交（DDC 写入较慢）。
 */
function createSlider(op: {
    min: number;
    max: number;
    step: number;
    value: number;
    format(value: number): string;
    onChange(value: number): void;
}) {
    const span = Math.max(op.step, op.max - op.min);
    const quantize = (normalized: number) => {
        const raw = op.min + Math.min(1, Math.max(0, normalized)) * (op.max - op.min);
        const stepped = Math.round((raw - op.min) / op.step) * op.step + op.min;
        return Math.min(op.max, Math.max(op.min, stepped));
    };
    let value = Math.min(op.max, Math.max(op.min, op.value));
    const label = txt(op.format(value)).style({
        minWidth: "64px",
        textAlign: "right",
        fontSize: "12px",
        opacity: "0.75",
        flexShrink: "0",
    });
    let dirty = false;
    const fill = view().style({ background: "#111", borderRadius: px(gRadius.item) }).el;
    const range = rRange({
        mel: fill,
        onEnd: () => {
            if (!dirty) return;
            dirty = false;
            op.onChange(value);
        },
    });
    range.el.style({
        width: "190px",
        height: px(sSize(1)),
        borderRadius: px(gRadius.item),
        overflow: "hidden",
        ...gGlassStyle.itemInBg,
        flexShrink: "0",
    });
    range.onChange((normalized) => {
        value = quantize(normalized);
        dirty = true;
        label.sv(op.format(value));
    });
    range.sv((value - op.min) / span);
    const el = view("x").style({ alignItems: "center", gap: "8px", flexShrink: "0" }).add([range.el, label]);
    return { el };
}

function describeColorDisplay(display: ColorDisplay): string | undefined {
    const parts: string[] = [];
    if (display.capabilities.colorTemperature) parts.push("色温");
    if (display.capabilities.rgbGain) parts.push("RGB 增益");
    if (display.capabilities.lut3d) parts.push("3D LUT");
    return parts.length > 0 ? `支持：${parts.join(" / ")}` : undefined;
}

function dialogField(control: ElType<HTMLElement>) {
    return control.style({
        width: "100%",
        height: "30px",
        padding: "0 8px",
        borderRadius: "7px",
        border: "1px solid #00000024",
        background: "#fff",
        boxSizing: "border-box",
    });
}

function dialogButton(label: string, primary = false) {
    return button(txt(label)).style({
        padding: "6px 14px",
        borderRadius: "7px",
        border: primary ? "1px solid #0088dd" : "1px solid #00000020",
        background: primary ? "#00aaff" : "#fff",
        color: primary ? "#fff" : "#111",
        cursor: "pointer",
        fontSize: "12px",
    });
}

function createWallpaperControl(op: SettingsContentOptions, slot: WallpaperSlot) {
    const status = txt("").style({
        fontSize: "11px",
        lineHeight: "14px",
        minHeight: "14px",
        color: "#c33",
    });
    const preview = image(op.getWallpaper(slot), "wallpaper").style({
        width: "104px",
        height: "59px",
        objectFit: "cover",
        objectPosition: "center",
        borderRadius: "8px",
        border: "1px solid #0000001f",
        background: "#00000010",
        flexShrink: "0",
    });
    const chooseBtn = dialogButton("选择图片").on("click", () => {
        try {
            op.chooseWallpaper(slot);
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        }
    });
    const resetBtn = dialogButton("恢复默认").on("click", () => {
        try {
            op.resetWallpaper(slot);
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        }
    });

    function render() {
        preview.attr({ src: op.getWallpaper(slot) });
        resetBtn.style({ display: op.isDefaultWallpaper(slot) ? "none" : "" });
        status.sv(op.getWallpaperError(slot) ?? "");
    }

    const unsubscribe = op.subscribeWallpaper(render);
    render();

    const el = view("y")
        .style({ gap: "4px", flexShrink: "0" })
        .add([
            view("x")
                .style({ alignItems: "center", gap: "8px" })
                .add([preview, view("y").style({ gap: "6px" }).add([chooseBtn, resetBtn])]),
            status,
        ]);

    return { el, dispose: unsubscribe };
}

function openConnectDialog(op: SettingsContentOptions, onDone: () => void) {
    const overlay = view().style({
        position: "absolute",
        inset: "0",
        zIndex: "30",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        // 只让卡片接收鼠标，避免整层遮罩挡住桌面的指针层级。
        pointerEvents: "none",
    });
    const card = view("y").style({
        width: "380px",
        maxWidth: "calc(100% - 24px)",
        maxHeight: "calc(100% - 24px)",
        overflowY: "auto",
        boxSizing: "border-box",
        padding: "16px",
        gap: "8px",
        borderRadius: "14px",
        background: "#fafafa",
        boxShadow: "0 18px 60px #00000044",
        color: "#111",
        fontFamily: "sans-serif",
        pointerEvents: "auto",
    });
    const fieldRow = (label: string, control: ElType<HTMLElement>) =>
        view("y")
            .style({ gap: "2px" })
            .add([txt(label).style({ fontSize: "11px", opacity: "0.65" }), control]);

    const pointText = txt("准备中…").style({
        fontFamily: "monospace",
        fontSize: "11px",
        userSelect: "text",
        overflowWrap: "anywhere",
    });
    const pinText = txt("准备中…").style({
        fontFamily: "monospace",
        fontSize: "22px",
        letterSpacing: "4px",
        userSelect: "text",
    });
    const remoteIdInput = dialogField(uInput({ placeholder: "对方设备 ID" }));
    const remotePinInput = dialogField(uInput({ placeholder: "对方 PIN", maxLength: 6 }));
    const remember = input("checkbox").attr({ checked: true });
    const status = txt("").style({ fontSize: "11px", color: "#c33", minHeight: "14px" });

    let session: PairingSession | undefined;
    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        session?.cancel();
        unwatchOutside();
        overlay.remove();
    }
    const unwatchOutside = watchDialogOutside(op, card, close);

    const connectButton = dialogButton("连接", true).on("click", async () => {
        if (!session) {
            status.sv("配对尚未准备好");
            return;
        }
        const remoteId = remoteIdInput.gv.trim();
        const remotePin = remotePinInput.gv.trim();
        if (!remoteId) {
            status.sv("请输入对方设备 ID");
            return;
        }
        if (!/^\d{6}$/.test(remotePin)) {
            status.sv("对方 PIN 应为 6 位数字");
            return;
        }

        connectButton.attr({ disabled: true });
        status.sv("连接中…");
        status.style({ color: "#555" });
        try {
            const result = await session.connect(remoteId, { remember: remember.el.checked });
            result.inputOtherPin(remotePin);
            await result.waitForPair();
            close();
            onDone();
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
            status.style({ color: "#c33" });
            connectButton.attr({ disabled: false });
        }
    });
    const cancelButton = dialogButton("取消").on("click", close);

    card.add([
        txt("添加互联设备").style({ ...gTextStyle.title, fontSize: "17px", color: gTextStyle.color.primary }),
        txt("把本机配对 ID 和 PIN 告诉对方，再输入对方的配对 ID 和 PIN。").style({
            fontSize: "11px",
            opacity: "0.6",
        }),
        fieldRow("本机配对 ID", pointText),
        fieldRow("本机 PIN", pinText),
        fieldRow("对方配对 ID", remoteIdInput),
        fieldRow("对方 PIN", remotePinInput),
        view("x")
            .style({ alignItems: "center", gap: "6px" })
            .add([remember, txt("记住此设备")]),
        status,
        view("x").style({ justifyContent: "flex-end", gap: "8px" }).add([cancelButton, connectButton]),
    ]);
    overlay.add(card).addInto(op.modalHost);

    op.createConnectPairing()
        .then((pairing) => {
            if (closed) {
                pairing.cancel();
                return;
            }
            session = pairing;
            pointText.sv(pairing.pointId);
            pinText.sv(pairing.pin);
            pairing.onPair((request) => {
                if (closed) return;
                status.style({ color: "#555" });
                status.sv(`收到 ${request.remoteDeviceId.slice(0, 8)} 的配对请求，等待对方输入 PIN…`);
                request
                    .waitForPair()
                    .then((result) => {
                        op.setConnectRemember(result.targetId, remember.el.checked);
                        close();
                        onDone();
                    })
                    .catch((error) => {
                        if (closed) return;
                        status.sv(error instanceof Error ? error.message : String(error));
                        status.style({ color: "#c33" });
                    });
            });
        })
        .catch((error) => {
            if (closed) return;
            status.sv(error instanceof Error ? error.message : String(error));
            status.style({ color: "#c33" });
        });
}

export type SettingsContent = {
    el: ElType<HTMLElement>;
    dispose: () => void;
};

function connectDeviceName(device: ConnectConnection) {
    return device.remoteDeviceName === "unknown" ? "未命名设备" : device.remoteDeviceName;
}

function formatConnectBytes(value?: number): string {
    if (value === undefined || !Number.isFinite(value)) return "—";
    if (value < 1024) return `${Math.round(value)} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MiB`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GiB`;
}

function formatConnectMs(value?: number): string {
    return value === undefined || !Number.isFinite(value) ? "—" : `${value.toFixed(1)} ms`;
}

function formatConnectSpeed(value?: number): string {
    if (value === undefined || !Number.isFinite(value)) return "—";
    if (value >= 100) return `${value.toFixed(0)} Mbps`;
    return `${value.toFixed(1)} Mbps`;
}

function formatConnectCandidate(candidate: ConnectTransportStats["localCandidate"]): string {
    if (!candidate) return "—";
    const parts = [candidate.candidateType ?? "unknown", candidate.protocol ?? "?"];
    if (candidate.address) parts.push(`${candidate.address}:${candidate.port ?? "?"}`);
    if (candidate.networkType) parts.push(`网络 ${candidate.networkType}`);
    return parts.join(" · ");
}

function formatConnectMode(mode?: ConnectTransportStats["mode"]): string {
    if (mode === "p2p") return "P2P（直连）";
    if (mode === "relay") return "TURN 中继";
    return "未知";
}

function electronVersion(ua: string): string {
    const version = /Electron\/([\d.]+)/.exec(ua)?.[1];
    return version ? `Electron ${version}` : "—";
}

function diagnosticRow(label: string, value: string) {
    return view("x")
        .style({ gap: "8px", alignItems: "baseline" })
        .add([
            txt(label).style({ fontSize: "11px", opacity: "0.55", width: "76px", flexShrink: "0" }),
            txt(value).style({
                fontSize: "12px",
                fontFamily: "monospace",
                userSelect: "text",
                overflowWrap: "anywhere",
                flexGrow: "1",
            }),
        ]);
}

function diagnosticEnvironmentRows(env?: ConnectEnvironment) {
    if (!env) return [diagnosticRow("环境", "未获取到")];
    const network = [env.effectiveType, env.connectionType].filter(Boolean).join(" / ") || "未知";
    return [
        diagnosticRow("设备", env.deviceName || "—"),
        diagnosticRow("平台", "myde"),
        diagnosticRow("Electron", electronVersion(env.userAgent)),
        diagnosticRow("语言", env.language || "—"),
        diagnosticRow("网络", `${network}${env.online ? " · 在线" : " · 离线"}`),
        diagnosticRow(
            "链路",
            [
                env.downlink !== undefined ? `${env.downlink.toFixed(1)} Mbps` : undefined,
                env.rtt !== undefined ? `浏览器 RTT ${env.rtt} ms` : undefined,
                env.hardwareConcurrency !== undefined ? `${env.hardwareConcurrency} 线程` : undefined,
            ]
                .filter(Boolean)
                .join(" · ") || "—",
        ),
    ];
}

function diagnosticTransportRows(stats?: ConnectTransportStats, error?: string) {
    if (error) return [diagnosticRow("错误", error)];
    if (!stats) return [diagnosticRow("统计", "暂不可用")];
    const rows = [
        diagnosticRow("方式", formatConnectMode(stats.mode)),
        diagnosticRow("RTT", formatConnectMs(stats.rtt)),
        diagnosticRow(
            "带宽",
            stats.availableOutgoingBitrate ? `${Math.round(stats.availableOutgoingBitrate / 1000)} kbps` : "—",
        ),
        diagnosticRow("本地候选", formatConnectCandidate(stats.localCandidate)),
        diagnosticRow("远端候选", formatConnectCandidate(stats.remoteCandidate)),
        diagnosticRow(
            "传输",
            [
                stats.transport?.bytesSent !== undefined
                    ? `发送 ${formatConnectBytes(stats.transport.bytesSent)}`
                    : undefined,
                stats.transport?.bytesReceived !== undefined
                    ? `接收 ${formatConnectBytes(stats.transport.bytesReceived)}`
                    : undefined,
                stats.transport?.dtlsState ? `DTLS ${stats.transport.dtlsState}` : undefined,
            ]
                .filter(Boolean)
                .join(" · ") || "—",
        ),
        diagnosticRow(
            "数据通道",
            stats.dataChannel
                ? [
                      stats.dataChannel.state || "unknown",
                      stats.dataChannel.messagesSent !== undefined
                          ? `发 ${stats.dataChannel.messagesSent} 条`
                          : undefined,
                      stats.dataChannel.messagesReceived !== undefined
                          ? `收 ${stats.dataChannel.messagesReceived} 条`
                          : undefined,
                  ]
                      .filter(Boolean)
                      .join(" · ")
                : "—",
        ),
    ];
    return rows;
}

function createDiagnosticOverlay(width: number) {
    const overlay = view().style({
        position: "absolute",
        inset: "0",
        zIndex: "30",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        pointerEvents: "none",
    });
    const card = view("y").style({
        width: `${width}px`,
        maxWidth: "calc(100% - 24px)",
        maxHeight: "calc(100% - 24px)",
        overflowY: "auto",
        boxSizing: "border-box",
        padding: "16px",
        gap: "8px",
        borderRadius: "14px",
        background: "#fafafa",
        boxShadow: "0 18px 60px #00000044",
        color: "#111",
        fontFamily: "sans-serif",
        pointerEvents: "auto",
    });
    return { overlay, card };
}

/**
 * 点到弹窗卡片以外的位置时关闭。
 *
 * 弹窗挂在设置窗口里，而文件选择器是同一页里的另一个内部窗口：
 * 在别的内部窗口里的点击不算“点到外面”，否则选完目录弹窗会被一起关掉。
 */
function watchDialogOutside(op: SettingsContentOptions, card: ElType<HTMLElement>, close: () => void): () => void {
    const owner = op.modalHost.closest("[data-internal-window]");
    const onPointerDown = (e: PointerEvent) => {
        const target = e.target as Element | null;
        if (!(target instanceof Element)) return;
        const otherWindow = target.closest("[data-internal-window]");
        if (otherWindow && otherWindow !== owner) return;
        if (!card.el.contains(target)) close();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
}

function openConnectDetailsDialog(op: SettingsContentOptions, device: ConnectConnection) {
    const { overlay, card } = createDiagnosticOverlay(560);
    const body = view("y").style({ gap: "10px" });
    const status = txt("正在读取连接信息…").style({ fontSize: "11px", opacity: "0.6" });
    const refreshButton = dialogButton("刷新", true);
    const latencyButton = dialogButton("测延迟");
    const speedButton = dialogButton("测速");
    const closeButton = dialogButton("关闭");
    let details: ConnectDetails | undefined;
    let speed: ConnectSpeedResult | undefined;
    let running = false;
    /** 用户展开过的分组；刷新详情后保持展开状态 */
    const expandedSections = new Set<string>();

    function foldSection(label: string, rows: ElType<HTMLElement>[]) {
        const content = view("y").style({ gap: "6px", padding: "4px 0 2px 16px" });
        content.add(rows);
        const arrow = txt("▸").style({
            width: "12px",
            flexShrink: "0",
            fontSize: "11px",
            opacity: "0.6",
        });
        const header = view("x")
            .style({
                alignItems: "center",
                gap: "4px",
                cursor: "pointer",
                userSelect: "none",
                padding: "2px 0",
            })
            .add([arrow, txt(label).style({ ...gTextStyle.strong, color: gTextStyle.color.primary })]);
        let open = expandedSections.has(label);
        const apply = () => {
            arrow.sv(open ? "▾" : "▸");
            content.style({ display: open ? "flex" : "none" });
        };
        header.on("click", () => {
            open = !open;
            if (open) expandedSections.add(label);
            else expandedSections.delete(label);
            apply();
        });
        apply();
        return view("y").style({ gap: "2px" }).add([header, content]);
    }

    function renderDetails() {
        body.clear();
        if (!details) return;
        const localTransport = details.local.transport;
        const remoteTransport = details.remote?.transport;
        body.add([
            txt("连接").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }),
            diagnosticRow("方式", formatConnectMode(localTransport?.mode ?? remoteTransport?.mode)),
            diagnosticRow("RTT", formatConnectMs(details.latency?.avg ?? localTransport?.rtt ?? remoteTransport?.rtt)),
            diagnosticRow(
                "延迟",
                details.latency
                    ? `平均 ${details.latency.avg.toFixed(1)} ms · 抖动 ${details.latency.jitter.toFixed(1)} ms · ${details.latency.samples.length} 次`
                    : "未测试",
            ),
            diagnosticRow(
                "网速",
                speed
                    ? `下载 ${formatConnectSpeed(speed.download)} · 上传 ${formatConnectSpeed(speed.upload)}`
                    : "未测试",
            ),
            foldSection("本地环境", diagnosticEnvironmentRows(details.local.environment)),
            foldSection("本地连接", diagnosticTransportRows(localTransport)),
            foldSection("远端环境", diagnosticEnvironmentRows(details.remote?.environment)),
            foldSection("远端连接", diagnosticTransportRows(remoteTransport, details.remote?.error)),
        ]);
    }

    function setRunning(next: boolean) {
        running = next;
        refreshButton.attr({ disabled: next });
        latencyButton.attr({ disabled: next });
        speedButton.attr({ disabled: next });
    }

    async function load() {
        if (running) return;
        setRunning(true);
        status.sv("正在读取连接信息并测试延迟…");
        try {
            details = await op.getConnectDetails(device.targetId);
            status.sv(`更新于 ${new Date(details.checkedAt).toLocaleTimeString()}`);
            renderDetails();
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            setRunning(false);
        }
    }

    async function testLatency() {
        if (running) return;
        setRunning(true);
        status.sv("正在测试延迟…");
        try {
            const result = await op.testConnectLatency(device.targetId);
            if (details) {
                details = { ...details, latency: result, checkedAt: Date.now() };
                renderDetails();
            }
            status.sv(`延迟：平均 ${result.avg.toFixed(1)} ms，抖动 ${result.jitter.toFixed(1)} ms`);
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            setRunning(false);
        }
    }

    async function testSpeed() {
        if (running) return;
        setRunning(true);
        status.sv("正在测速：先上传再下载，各 2 MiB…");
        try {
            const result = await op.testConnectSpeed(device.targetId);
            speed = result;
            renderDetails();
            status.sv(`网速：下载 ${formatConnectSpeed(result.download)}，上传 ${formatConnectSpeed(result.upload)}`);
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            setRunning(false);
        }
    }

    overlay.add(card).addInto(op.modalHost);
    card.add([
        txt(`连接详情 · ${connectDeviceName(device)}`).style({
            ...gTextStyle.title,
            fontSize: "17px",
            color: gTextStyle.color.primary,
        }),
        txt("展示两端运行环境、候选对和 WebRTC 传输统计；TURN 中继会显示为 relay。").style({
            fontSize: "11px",
            opacity: "0.6",
        }),
        body,
        status,
        view("x")
            .style({ justifyContent: "flex-end", gap: "6px" })
            .add([speedButton, latencyButton, refreshButton, closeButton]),
    ]);
    refreshButton.on("click", () => void load());
    latencyButton.on("click", () => void testLatency());
    speedButton.on("click", () => void testSpeed());

    function close() {
        unwatchOutside();
        overlay.remove();
    }
    const unwatchOutside = watchDialogOutside(op, card, close);
    closeButton.on("click", close);
    void load();
}

function openFileShareDialog(op: SettingsContentOptions) {
    const { overlay, card } = createDiagnosticOverlay(640);
    const exports: ShareExport[] = op.getFileShareExports().map((item) => ({ ...item }));
    const list = view("y").style({ gap: "8px" });
    const status = txt("").style({ fontSize: "11px", color: "#c33", minHeight: "14px", lineHeight: "1.5" });
    const addButton = dialogButton("添加目录", true);
    const closeButton = dialogButton("关闭");

    const save = () => op.setFileShareExports(exports.map((item) => ({ ...item })));

    const remotePathError = (value: string): string | undefined => {
        if (!value.startsWith("/")) return "远端路径要以 / 开头";
        if (value.split("/").some((part) => part === "..")) return "远端路径不能包含 ..";
        if (value !== "/" && value.endsWith("/")) return "远端路径不要以 / 结尾";
        return undefined;
    };

    function render() {
        list.clear();
        if (exports.length === 0) {
            list.add(
                txt("还没有共享目录。添加后它会出现在每台互联设备的设备目录下。").style({
                    fontSize: "12px",
                    opacity: "0.6",
                    lineHeight: "1.5",
                }),
            );
            return;
        }
        exports.forEach((item, index) => {
            const local = txt(item.localPath || "未选择目录").style({
                fontFamily: "monospace",
                fontSize: "11px",
                color: item.localPath ? gTextStyle.color.primary : "#c33",
                overflowWrap: "anywhere",
                cursor: "pointer",
                userSelect: "text",
                flexGrow: "1",
                minWidth: "0",
            });
            local.on("click", async () => {
                const chosen = await op.chooseDirectory();
                if (!chosen) return;
                exports[index] = { ...exports[index], localPath: chosen };
                save();
                render();
            });

            const remote = fieldStyle(uInput({ value: item.remotePath }));
            remote.style({ width: "150px" });
            remote.on("input", () => {
                const value = remote.gv;
                const error =
                    remotePathError(value) ??
                    (exports.some((other, otherIndex) => otherIndex !== index && other.remotePath === value)
                        ? "这个路径已经被另一条共享使用"
                        : undefined);
                remote.style({ borderColor: error ? "#c33" : "#00000024" });
                if (error) {
                    status.sv(error);
                    return;
                }
                status.sv("");
                exports[index] = { ...exports[index], remotePath: value };
                save();
            });

            const writable = createToggle(
                () => item.writable,
                (value) => {
                    exports[index] = { ...exports[index], writable: value };
                    save();
                },
            );

            const remove = dialogButton("移除").on("click", () => {
                exports.splice(index, 1);
                save();
                render();
            });

            list.add(
                view("y")
                    .style({
                        gap: "6px",
                        padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                        borderRadius: px(sSize2.radius1),
                        ...gGlassStyle.itemInBg,
                    })
                    .add([
                        view("x")
                            .style({ alignItems: "center", gap: "8px" })
                            .add([
                                txt("本机").style({ fontSize: "11px", opacity: "0.55", flexShrink: "0" }),
                                local,
                                remove,
                            ]),
                        view("x")
                            .style({ alignItems: "center", gap: "8px" })
                            .add([
                                txt("虚拟路径").style({ fontSize: "11px", opacity: "0.55", flexShrink: "0" }),
                                remote,
                                txt("可写").style({ fontSize: "11px", opacity: "0.6", flexShrink: "0" }),
                                writable,
                            ]),
                    ]),
            );
        });
    }

    addButton.on("click", async () => {
        const chosen = await op.chooseDirectory();
        if (!chosen) return;
        const base = chosen.split("/").filter(Boolean).pop() ?? "share";
        const used = new Set(exports.map((item) => item.remotePath));
        let remote = `/${base}`;
        let index = 1;
        while (used.has(remote)) remote = `/${base}-${index++}`;
        exports.push({ localPath: chosen, remotePath: remote, writable: false });
        save();
        render();
    });

    function close() {
        unwatchOutside();
        overlay.remove();
    }
    const unwatchOutside = watchDialogOutside(op, card, close);
    closeButton.on("click", close);

    render();
    overlay.add(card).addInto(op.modalHost);
    card.add([
        txt("共享目录").style({
            ...gTextStyle.title,
            fontSize: "17px",
            color: gTextStyle.color.primary,
        }),
        txt("这里设置的是本机目录在所有互联设备上的虚拟位置；对方看到的是虚拟路径，不是本机真实路径。").style({
            fontSize: "11px",
            opacity: "0.6",
            lineHeight: "1.5",
        }),
        list,
        status,
        view("x")
            .style({ justifyContent: "flex-end", gap: "6px", alignItems: "center" })
            .add([addButton, spacer(), closeButton]),
    ]);
}

const INPUT_DEVICE_KIND_LABEL: Record<InputDeviceKind, string> = {
    mouse: "相对指针",
    touchpad: "触摸板",
    absolute: "绝对定位",
    touchscreen: "触屏",
};

const POINTER_SPEED_OPTIONS = [
    { name: "很慢", value: -0.5 },
    { name: "慢", value: -0.25 },
    { name: "标准", value: 0 },
    { name: "快", value: 0.25 },
    { name: "很快", value: 0.5 },
];

const SCROLL_GAIN_OPTIONS = [
    { name: "0.5×", value: 0.5 },
    { name: "0.75×", value: 0.75 },
    { name: "1×", value: 1 },
    { name: "1.5×", value: 1.5 },
    { name: "2×", value: 2 },
    { name: "3×", value: 3 },
];

/** 设备卡片内的一行：左说明、右控件，不再套一层背景 */
function inputDeviceRow(label: string, desc: string, control: ElType<HTMLElement>) {
    return view("x")
        .style({ alignItems: "center", gap: px(sSize2.padding) })
        .add([
            view("y")
                .style({ gap: "2px", minWidth: "0", flexGrow: "1" })
                .add([
                    aLineText().sv(label),
                    txt(desc).style({ fontSize: "11.5px", opacity: "0.55", lineHeight: "1.4" }),
                ]),
            control,
        ]);
}

function createInputDeviceCard(op: SettingsContentOptions, device: InputDeviceSettingsInfo) {
    const config = op.getInputDeviceConfig(device.id, device.kind);
    const update = (patch: Partial<InputDeviceConfig>) => op.setInputDeviceConfig(device.id, device.kind, patch);

    const card = view("y")
        .style({
            gap: "10px",
            padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
            borderRadius: px(sSize2.radius1),
            ...gGlassStyle.itemInBg,
        })
        .add([
            view("x")
                .style({ alignItems: "center", gap: "8px" })
                .add([
                    view("y")
                        .style({ gap: "2px", minWidth: "0", flexGrow: "1" })
                        .add([
                            aLineText().sv(device.name),
                            txt(device.detail).style({
                                fontSize: "11px",
                                opacity: "0.5",
                                fontFamily: "monospace",
                                overflowWrap: "anywhere",
                                userSelect: "text",
                            }),
                        ]),
                    txt(INPUT_DEVICE_KIND_LABEL[device.kind]).style({
                        fontSize: "11px",
                        padding: "2px 7px",
                        borderRadius: "999px",
                        background: "#0000000d",
                        opacity: "0.7",
                        flexShrink: "0",
                    }),
                ]),
        ]);

    if (device.kind === "mouse") {
        card.add([
            inputDeviceRow(
                "指针速度",
                "相对位移的速度倍率；0 为标准，数值越大同样移动距离光标走得越远。",
                createSegmented(
                    POINTER_SPEED_OPTIONS,
                    () => config.speed,
                    (speed) => update({ speed }),
                ),
            ),
            inputDeviceRow(
                "指针加速度",
                "开启后慢速移动更精细、快速移动更快（libinput 鼠标曲线）；关闭时只按上面的速度倍率缩放。",
                createToggle(
                    () => config.acceleration,
                    (acceleration) => update({ acceleration }),
                ),
            ),
        ]);
    } else if (device.kind === "touchpad") {
        card.add([
            inputDeviceRow(
                "指针速度",
                "单指移动按 libinput 触摸板曲线缩放；标准速度保持 1:1，数值越大同样手势移动越快。",
                createSegmented(
                    POINTER_SPEED_OPTIONS,
                    () => config.speed,
                    (speed) => update({ speed }),
                ),
            ),
            inputDeviceRow(
                "指针加速度",
                "开启后使用 libinput 的自适应曲线：慢速移动更精细，快速移动加速；关闭后按固定倍率移动。",
                createToggle(
                    () => config.acceleration,
                    (acceleration) => update({ acceleration }),
                ),
            ),
            inputDeviceRow(
                "滚动速度",
                "双指滚动默认按手指位移 1:1 滚动；应用窗口和桌面界面共用同一倍率。",
                createSegmented(
                    SCROLL_GAIN_OPTIONS,
                    () => config.scrollGain,
                    (scrollGain) => update({ scrollGain }),
                ),
            ),
            inputDeviceRow(
                "自然滚动",
                "开启时内容跟随手指移动；关闭后方向相反，接近传统滚轮。",
                createToggle(
                    () => config.naturalScroll,
                    (naturalScroll) => update({ naturalScroll }),
                ),
            ),
        ]);
    } else {
        card.add(
            txt(
                device.kind === "absolute"
                    ? "绝对定位设备：指针位置直接由设备坐标映射（虚拟机平板、数位板等），没有相对位移，速度/加速度不适用。"
                    : "触屏：接触点就是指针位置，速度和加速度不适用。",
            ).style({ fontSize: "11.5px", opacity: "0.55", lineHeight: "1.45" }),
        );
    }

    return card;
}

export function createSettingsContent(op: SettingsContentOptions): SettingsContent {
    let sectionCleanup: (() => void) | undefined;
    const sections: Section[] = [
        {
            id: "appearance",
            name: "外观",
            build: () => {
                const themeInput = fieldStyle(uInput({ value: op.getIconTheme() }));
                let saveTimer: number | undefined;
                const saveTheme = () => {
                    const theme = themeInput.gv.trim();
                    if (!theme) {
                        themeInput.sv(op.getIconTheme());
                        return;
                    }
                    op.setIconTheme(theme);
                };
                themeInput.on("change", saveTheme);
                themeInput.on("input", () => {
                    clearTimeout(saveTimer);
                    saveTimer = window.setTimeout(saveTheme, 400);
                });
                const desktopWallpaper = createWallpaperControl(op, "desktop");
                const lockWallpaper = createWallpaperControl(op, "lock");
                sectionCleanup = () => {
                    desktopWallpaper.dispose();
                    lockWallpaper.dispose();
                };
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("外观", "调整桌面的显示方式。"),
                        settingRow("图标主题", "应用图标的主题名称，修改后重新打开应用列表或桌面后生效。", themeInput),
                        settingRow(
                            "窗口圆角",
                            "桌面绘制的窗口标题栏和内容四角半径；0 为直角。",
                            createSegmented(
                                [0, 6, 12, 18, 24].map((value) => ({ name: `${value}`, value })),
                                op.getWindowRadius,
                                op.setWindowRadius,
                            ),
                        ),
                        settingRow(
                            "底部 dock",
                            "显示屏幕底部的开始菜单和运行应用；关闭后窗口可用区延伸到屏幕底部。",
                            createToggle(op.getDockVisible, op.setDockVisible),
                        ),
                        settingRow(
                            "桌面壁纸",
                            "图片居中填充整个屏幕；没有选择时使用桌面自带壁纸。",
                            desktopWallpaper.el,
                        ),
                        settingRow(
                            "锁屏壁纸",
                            "锁屏界面单独使用，图片居中填充整个屏幕；没有选择时使用桌面自带壁纸。",
                            lockWallpaper.el,
                        ),
                    ]);
            },
        },
        {
            id: "display",
            name: "显示",
            build: () => {
                const control = op.scaleFollowsHost()
                    ? txt("跟随宿主桌面").style({ opacity: "0.7" })
                    : createSegmented(
                          [
                              { name: "100%", value: 1 },
                              { name: "125%", value: 1.25 },
                              { name: "150%", value: 1.5 },
                              { name: "175%", value: 1.75 },
                              { name: "200%", value: 2 },
                          ],
                          op.getScale,
                          op.setScale,
                      );
                const modeAvailable = op.screenModeAvailable();
                const resolution = op.getResolution();
                const resolutions = op.getResolutions();
                let fillRefresh = () => {};
                const dropdowns: ReturnType<typeof createDropdown>[] = [];

                let resolutionControl: ElType<HTMLElement>;
                if (!modeAvailable) {
                    resolutionControl = txt(
                        op.scaleFollowsHost()
                            ? `${resolution.width} × ${resolution.height}`
                            : `${resolution.width} × ${resolution.height}（当前 wrap 不支持切换）`,
                    ).style({ opacity: "0.7" });
                } else {
                    const resolutionSelect = createDropdown(
                        resolutions.map((item) => ({
                            name: `${item.width} × ${item.height}`,
                            value: `${item.width}x${item.height}`,
                        })),
                        () => {
                            const current = op.getResolution();
                            return `${current.width}x${current.height}`;
                        },
                        (value) => {
                            const [width, height] = value.split("x").map(Number);
                            void op.setResolution(width, height).then((ok) => {
                                if (!ok) {
                                    const current = op.getResolution();
                                    resolutionSelect.setValue(`${current.width}x${current.height}`);
                                }
                                fillRefresh();
                            });
                        },
                    );
                    resolutionSelect.setValue(`${resolution.width}x${resolution.height}`);
                    dropdowns.push(resolutionSelect);
                    resolutionControl = resolutionSelect.el;
                }

                let refreshControl: ElType<HTMLElement>;
                if (!modeAvailable) {
                    refreshControl = txt(
                        op.scaleFollowsHost()
                            ? `${op.getRefreshRate()} Hz，跟随宿主桌面`
                            : `${op.getRefreshRate()} Hz（当前 wrap 不支持切换）`,
                    ).style({ opacity: "0.7" });
                } else {
                    const refreshSelect = createDropdown(
                        [],
                        () => String(op.getRefreshRate()),
                        (value) => {
                            void op.setRefreshRate(Number(value));
                        },
                    );
                    fillRefresh = () => {
                        const rates = op.getRefreshRates();
                        refreshSelect.setOptions(
                            rates.map((rate) => ({
                                name: `${rate} Hz`,
                                value: String(rate),
                            })),
                        );
                        refreshSelect.setValue(String(op.getRefreshRate()));
                    };
                    fillRefresh();
                    dropdowns.push(refreshSelect);
                    refreshControl = refreshSelect.el;
                }

                // 预算线跟随当前输出刷新率；没有测量需求时不跑 rAF，点图表里的开始再采样
                const frameChart = createFrameChart({
                    windowMs: 4000,
                    height: 132,
                    refreshRate: () => op.getRefreshRate(),
                    autoStart: false,
                });
                sectionCleanup = () => {
                    for (const dropdown of dropdowns) dropdown.dispose();
                    frameChart.destroy();
                };

                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("显示", "Wayland 客户端缩放、输出分辨率与刷新率。"),
                        settingRow(
                            "客户端缩放",
                            op.scaleFollowsHost()
                                ? "winit / 窗口模式由宿主桌面负责缩放，myde 内部固定 1x。"
                                : "按比例渲染 Wayland 应用窗口，桌面自绘 UI 也跟随该缩放；不改变 surface 逻辑坐标。",
                            control,
                        ),
                        settingRow(
                            "分辨率",
                            op.scaleFollowsHost()
                                ? "winit / 窗口模式由宿主桌面决定分辨率。"
                                : "切换 DRM 输出分辨率；窗口和 Wayland 客户端会按新尺寸重新布局。",
                            resolutionControl,
                        ),
                        settingRow(
                            "刷新率",
                            op.scaleFollowsHost()
                                ? "winit / 窗口模式由宿主桌面决定刷新率。"
                                : "切换当前分辨率下的刷新率；Wayland 客户端和 wp_presentation 会使用新值。",
                            refreshControl,
                        ),
                        view("y")
                            .style({
                                padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                                borderRadius: px(sSize2.radius1),
                                ...gGlassStyle.itemInBg,
                            })
                            .add(frameChart.el),
                    ]);
            },
        },
        {
            id: "color",
            name: "色彩",
            build: () => {
                const list = view("y").style({ gap: px(sSize2.padding + 8) });
                let unsubscribe = () => {};

                const render = () => {
                    list.clear();
                    const displays = op.getColorDisplays();
                    if (displays.length === 0) {
                        list.add([
                            sectionTitle("色彩", "色温、RGB 增益和 3D LUT。"),
                            txt(op.getColorDisplaysReady() ? "没有找到可调颜色的显示器。" : "正在读取显示器…").style({
                                fontSize: "12px",
                                opacity: "0.6",
                                lineHeight: "1.5",
                            }),
                        ]);
                        return;
                    }

                    list.add(
                        sectionTitle("色彩", "色温和 RGB 增益优先写显示器 DDC；gamma、CTM、3D LUT 由 wrap 处理。"),
                    );

                    for (const display of displays) {
                        list.add(sectionTitle(display.name, describeColorDisplay(display)));

                        const temperature = display.capabilities.colorTemperature;
                        if (temperature) {
                            const unit = temperature.max > 2000 ? " K" : "";
                            list.add(
                                settingRow(
                                    "色温",
                                    `范围 ${temperature.min}-${temperature.max}${unit}。`,
                                    createSlider({
                                        min: temperature.min,
                                        max: temperature.max,
                                        step: temperature.max > 2000 ? 100 : 1,
                                        value:
                                            display.colorTemperature ??
                                            Math.round((temperature.min + temperature.max) / 2),
                                        format: (value) => `${Math.round(value)}${unit}`,
                                        onChange: (value) => op.setColorTemperature(display.id, value),
                                    }).el,
                                ),
                            );
                        }

                        if (display.capabilities.rgbGain) {
                            const current = { ...(display.rgbGain ?? { red: 100, green: 100, blue: 100 }) };
                            for (const [key, label] of [
                                ["red", "红"],
                                ["green", "绿"],
                                ["blue", "蓝"],
                            ] as const) {
                                list.add(
                                    settingRow(
                                        `${label}增益`,
                                        key === "red" ? "0-100%。" : undefined,
                                        createSlider({
                                            min: 0,
                                            max: 100,
                                            step: 1,
                                            value: current[key],
                                            format: (value) => `${Math.round(value)}%`,
                                            onChange: (value) => {
                                                current[key] = value;
                                                op.setRgbGain(display.id, { ...current });
                                            },
                                        }).el,
                                    ),
                                );
                            }
                        }

                        if (display.capabilities.lut3d) {
                            const path = op.getColorLutPath(display.id);
                            const error = op.getColorLutError(display.id);
                            const status = txt(error ? `读取失败：${error}` : (path ?? "未启用")).style({
                                maxWidth: "240px",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                                fontSize: "12px",
                                opacity: "0.75",
                            });
                            const choose = button("选择 .cube…").on("click", () => op.chooseColorLut(display.id));
                            const clear = button("清除")
                                .on("click", () => op.clearColorLut(display.id))
                                .style({ display: path ? "" : "none" });
                            list.add(
                                settingRow(
                                    "3D LUT",
                                    "加载 Adobe .cube（3D，尺寸 2..48）。启用后 wrap 强制离屏合成，只作用于应用画面。",
                                    view("x").style({ gap: "6px", alignItems: "center" }).add([status, choose, clear]),
                                ),
                            );
                        }
                    }
                };

                op.initColorDisplays();
                unsubscribe = op.subscribeColorDisplays(render);
                render();
                sectionCleanup = () => unsubscribe();

                return list;
            },
        },
        {
            id: "battery",
            name: "电池",
            build: () => {
                const summary = view("y").style({ gap: px(sSize2.padding + 8) });
                const chart = createBatteryChart();
                let disposed = false;
                let timer: number | undefined;

                const render = () => {
                    if (disposed) return;
                    const report = op.getBatteryReport();
                    summary.clear();
                    if (!report) {
                        summary.add(
                            settingRow(
                                "电池记录",
                                "没有可用的电池日志；测试模式不记录。",
                                txt("—").style({ opacity: "0.6" }),
                            ),
                        );
                        chart.setData([], Date.now());
                        return;
                    }
                    const current = report.current;
                    summary.add([
                        settingRow(
                            "当前",
                            "主电池的剩余电量和充放电状态。",
                            txt(
                                current
                                    ? `${Math.round(current.percent)}% · ${batteryStateText(report)}`
                                    : batteryStateText(report),
                            ),
                        ),
                        settingRow(
                            current?.charging ? "预计充满" : "预计剩余",
                            "按最近 12 小时的电池变化估算；数据不足时不显示。",
                            txt(batteryPredictionText(report)),
                        ),
                        settingRow(
                            "上次充满",
                            "最近 72 小时记录中的最后一次充满时间。",
                            txt(report.lastFullAt ? formatDateTime(report.lastFullAt) : "72 小时内未记录"),
                        ),
                        settingRow(
                            "充满后使用",
                            "上次充满后累计处于放电状态的时间；充电和关机/休眠的空档不计入。",
                            txt(formatDuration(report.usedSinceFullMs)),
                        ),
                        settingRow(
                            "记录",
                            "官方桌面每 5 分钟记录一次，保存在本地，只保留最近 72 小时。",
                            txt(`${report.points.length} 个数据点`).style({ opacity: "0.7" }),
                        ),
                    ]);
                    chart.setData(report.points, report.now);
                };

                const unsubscribe = op.subscribeBatteryLog(() => {
                    if (disposed || timer) return;
                    timer = window.setTimeout(() => {
                        timer = undefined;
                        render();
                    }, 300);
                });
                sectionCleanup = () => {
                    disposed = true;
                    if (timer) clearTimeout(timer);
                    timer = undefined;
                    unsubscribe();
                    chart.destroy();
                };
                render();

                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("电池", "最近 72 小时的电量记录、使用时长和剩余时间预测。"),
                        summary,
                        view("y")
                            .style({
                                padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                                borderRadius: px(sSize2.radius1),
                                ...gGlassStyle.itemInBg,
                            })
                            .add(chart.el),
                    ]);
            },
        },
        {
            id: "devices",
            name: "输入设备",
            build: () => {
                const list = view("y").style({ gap: px(sSize2.padding) });
                const render = () => {
                    list.clear();
                    if (!op.inputDevicesAvailable) {
                        list.add(
                            txt("当前为窗口模式，指针和滚轮由宿主桌面处理，没有可单独设置的 evdev 设备。").style({
                                fontSize: "12px",
                                opacity: "0.55",
                                lineHeight: "1.5",
                            }),
                        );
                        return;
                    }
                    const devices = op.listInputDevices();
                    if (devices.length === 0) {
                        list.add(
                            txt(
                                "没有读到指针设备。原生模式需要 logind 或 input 组权限（可用 script/input_access.sh）。",
                            ).style({ fontSize: "12px", opacity: "0.55", lineHeight: "1.5" }),
                        );
                        return;
                    }
                    for (const device of devices) list.add(createInputDeviceCard(op, device));
                };
                sectionCleanup = op.subscribeInputDevices(render);
                render();
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle(
                            "输入设备",
                            "分别调整每个指针设备的速度和加速度。绝对定位设备（虚拟机平板、数位板）和触屏的位置由设备直接给出，只显示设备信息。",
                        ),
                        list,
                    ]);
            },
        },
        {
            id: "gesture",
            name: "手势",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("手势", "触摸板三指手势与虚拟桌面切换。"),
                        settingRow(
                            "切屏倍率",
                            "三指横滑的位移倍率；数值越大，换一个虚拟屏需要的滑动距离越短。",
                            createSegmented(
                                [
                                    { name: "1×", value: 1 },
                                    { name: "2×", value: 2 },
                                    { name: "3×", value: 3 },
                                    { name: "4×", value: 4 },
                                    { name: "5×", value: 5 },
                                    { name: "6×", value: 6 },
                                    { name: "8×", value: 8 },
                                    { name: "10×", value: 10 },
                                ],
                                op.getSwitchGestureGain,
                                op.setSwitchGestureGain,
                            ),
                        ),
                        settingRow(
                            "重排延迟",
                            "切屏后保持旧空间顺序的时间；到点后按最近使用顺序在内部重排。",
                            createSegmented(
                                [
                                    { name: "1 秒", value: 1000 },
                                    { name: "2 秒", value: 2000 },
                                    { name: "3 秒", value: 3000 },
                                    { name: "4 秒", value: 4000 },
                                    { name: "5 秒", value: 5000 },
                                ],
                                op.getReorderDelay,
                                op.setReorderDelay,
                            ),
                        ),
                    ]);
            },
        },
        {
            id: "input",
            name: "输入法",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("输入法", "候选窗和输入上下文的行为。"),
                        settingRow(
                            "候选窗预编辑",
                            op.inputMethodAvailable
                                ? "客户端不显示内联预编辑时，自动模式会把预编辑放进候选窗。"
                                : "当前没有连接到输入法服务（fcitx5），设置会在输入法可用后生效。",
                            createSegmented(
                                [
                                    { name: "自动", value: "auto" as const },
                                    { name: "总是显示", value: "always" as const },
                                    { name: "从不显示", value: "never" as const },
                                ],
                                op.getImePanelPreedit,
                                op.setImePanelPreedit,
                            ),
                        ),
                    ]);
            },
        },
        {
            id: "connect",
            name: "互联",
            build: () => {
                const list = view("y").style({ gap: "6px" });
                const pending = new Map<string, "connect" | "disconnect">();
                const logList = view("y").style({
                    gap: "3px",
                    maxHeight: "150px",
                    overflowY: "auto",
                    padding: "6px 8px",
                    borderRadius: px(sSize2.radius1),
                    background: "#00000008",
                    fontFamily: "monospace",
                    fontSize: "11px",
                    lineHeight: "1.45",
                });
                const renderLog = () => {
                    logList.clear();
                    const entries = op.getConnectLog();
                    if (entries.length === 0) {
                        logList.add(txt("暂无连接日志。").style({ opacity: "0.5" }));
                        return;
                    }
                    for (const entry of [...entries].reverse()) {
                        const date = new Date(entry.time);
                        const pad = (value: number) => String(value).padStart(2, "0");
                        logList.add(
                            view("x")
                                .style({ gap: "6px", alignItems: "flex-start" })
                                .add([
                                    txt(
                                        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
                                    ).style({ opacity: "0.55", flexShrink: "0" }),
                                    txt(entry.message).style({
                                        overflowWrap: "anywhere",
                                        userSelect: "text",
                                        ...(entry.level === "error" ? { color: "#c33" } : {}),
                                    }),
                                ]),
                        );
                    }
                };
                const clearLogButton = dialogButton("清空").style({
                    padding: "4px 9px",
                    fontSize: "11px",
                    flexShrink: "0",
                });
                clearLogButton.on("click", () => op.clearConnectLog());
                renderLog();

                const renderList = () => {
                    list.clear();
                    if (!op.connectAvailable) {
                        list.add(txt("当前环境没有可用的互联接口。").style({ opacity: "0.6" }));
                        return;
                    }
                    const devices = op.listConnectDevices();
                    if (devices.length === 0) {
                        list.add(txt("还没有设备。").style({ opacity: "0.6" }));
                        return;
                    }
                    const actionButton = (label: string) =>
                        button(txt(label)).style({
                            padding: "4px 9px",
                            borderRadius: "7px",
                            border: "1px solid #00000020",
                            background: "#fff",
                            cursor: "pointer",
                            fontSize: "11px",
                            flexShrink: "0",
                        });
                    const logs = op.getConnectLog();
                    for (const device of devices) {
                        const name = connectDeviceName(device);
                        const pendingAction = pending.get(device.targetId);
                        const statusText = pendingAction
                            ? pendingAction === "connect"
                                ? "连接中…"
                                : "断开中…"
                            : device.connected
                              ? "已连接"
                              : device.remembered
                                ? "已记忆"
                                : "临时";
                        const statusDot = view().style({
                            width: "7px",
                            height: "7px",
                            borderRadius: "50%",
                            flexShrink: "0",
                            background: pendingAction ? "#f59e0b" : device.connected ? "#22c55e" : "#9ca3af",
                        });
                        const lastLog = [...logs].reverse().find((entry) => entry.targetId === device.targetId);
                        const lastError =
                            !device.connected && !pendingAction && lastLog?.level === "error" ? lastLog : undefined;
                        const actions = view("x").style({ gap: "6px", flexShrink: "0", alignItems: "center" });

                        if (device.connected) {
                            actions.add(actionButton("详情").on("click", () => openConnectDetailsDialog(op, device)));
                        }

                        const toggleButton = actionButton(device.connected ? "断开" : "连接");
                        if (!device.connected && !op.getConnectEnabled()) toggleButton.attr({ disabled: true });
                        toggleButton.on("click", async () => {
                            toggleButton.attr({ disabled: true });
                            pending.set(device.targetId, device.connected ? "disconnect" : "connect");
                            renderList();
                            try {
                                if (device.connected) await op.disconnectDevice(device.targetId);
                                else await op.connectDevice(device.targetId);
                            } catch (error) {
                                console.warn("connect: toggle device failed", device.targetId, error);
                            } finally {
                                pending.delete(device.targetId);
                                renderList();
                            }
                        });
                        actions.add(toggleButton);

                        actions.add(
                            actionButton(device.remembered ? "忘记" : "移除").on("click", () => {
                                op.forgetConnectDevice(device.targetId);
                                renderList();
                            }),
                        );

                        const row = view("x")
                            .style({
                                alignItems: "center",
                                gap: px(sSize2.padding),
                                padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                                borderRadius: px(sSize2.radius1),
                                ...gGlassStyle.itemInBg,
                            })
                            .add([
                                view("y")
                                    .style({ gap: "2px", minWidth: "0", flexGrow: "1" })
                                    .add([
                                        aLineText().sv(name),
                                        txt(device.targetId).style({
                                            fontSize: "11px",
                                            opacity: "0.55",
                                            fontFamily: "monospace",
                                            userSelect: "text",
                                            overflowWrap: "anywhere",
                                        }),
                                        ...(lastError
                                            ? [
                                                  txt(lastError.message).style({
                                                      fontSize: "11px",
                                                      color: "#c33",
                                                      lineHeight: "1.4",
                                                      overflowWrap: "anywhere",
                                                  }),
                                              ]
                                            : []),
                                    ]),
                                view("x")
                                    .style({ alignItems: "center", gap: "5px", flexShrink: "0" })
                                    .add([statusDot, txt(statusText).style({ fontSize: "12px", opacity: "0.7" })]),
                                actions,
                            ]);
                        list.add(row);
                    }
                };

                const addButton = dialogButton("添加设备", true).on("click", () => {
                    if (!op.getConnectEnabled()) return;
                    openConnectDialog(op, renderList);
                });
                if (!op.connectAvailable) addButton.attr({ disabled: true });

                let resettingId = false;
                const resetIdButton = dialogButton("重设");
                const syncResetIdButton = () => {
                    const connected = op.listConnectDevices().some((device) => device.connected);
                    resetIdButton.attr({ disabled: resettingId || !op.connectAvailable || connected });
                };
                resetIdButton.on("click", async () => {
                    if (!op.connectAvailable || resettingId) return;
                    resettingId = true;
                    syncResetIdButton();
                    try {
                        await op.resetConnectId();
                    } catch (error) {
                        console.warn("connect: reset id failed", error);
                    } finally {
                        resettingId = false;
                        syncResetIdButton();
                    }
                });

                const refreshConnect = () => {
                    renderList();
                    syncResetIdButton();
                };
                refreshConnect();
                const offConnect = op.subscribeConnect(refreshConnect);
                const offLog = op.subscribeConnectLog(() => {
                    renderLog();
                    refreshConnect();
                });
                sectionCleanup = () => {
                    offConnect();
                    offLog();
                };

                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("互联", "与其他设备建立远程连接。"),
                        settingRow(
                            "启用互联",
                            "关闭后断开当前互联，并停止自动连接记忆设备。",
                            createToggle(op.getConnectEnabled, op.setConnectEnabled),
                        ),
                        settingRow(
                            "本机 ID",
                            "设备长期身份。配对时请使用添加设备弹窗里显示的本机配对 ID。",
                            txt(op.connectAvailable ? op.getConnectId() : "-").style({
                                fontFamily: "monospace",
                                fontSize: "12px",
                                userSelect: "text",
                                overflowWrap: "anywhere",
                                maxWidth: "260px",
                                textAlign: "right",
                            }),
                        ),
                        settingRow(
                            "重设本机 ID",
                            "重新生成 8 位本机 ID 并重新加载桌面；已配对设备需要重新配对。连接中时不可重设。",
                            resetIdButton,
                        ),
                        settingRow(
                            "添加设备",
                            "输入对方配对 ID 和 PIN；把本机配对 ID/PIN 告诉对方完成配对。",
                            addButton,
                        ),
                        settingRow(
                            "文件共享",
                            op.fileShareAvailable
                                ? "把本机目录共享给已连接的设备；所有设备使用同一份目录映射。"
                                : "当前环境没有可用的 FUSE，文件共享暂不可用。",
                            createToggle(op.getFileShareEnabled, op.setFileShareEnabled),
                        ),
                        settingRow(
                            "共享目录",
                            "本机目录 → 所有互联设备看到的虚拟路径；可添加多条，每条单独设置只读或可写。",
                            dialogButton("配置…").on("click", () => openFileShareDialog(op)),
                        ),
                        settingRow(
                            "共享挂载点",
                            "其他设备出现在这个目录下，按设备 ID 分目录；离线设备访问时返回错误。",
                            txt(op.getFileShareMountpoint() || "-").style({
                                fontFamily: "monospace",
                                fontSize: "11px",
                                userSelect: "text",
                                overflowWrap: "anywhere",
                                maxWidth: "260px",
                                textAlign: "right",
                            }),
                        ),
                        view("y")
                            .style({ gap: "6px" })
                            .add([txt("设备").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }), list]),
                        view("y")
                            .style({ gap: "6px" })
                            .add([
                                view("x")
                                    .style({ alignItems: "center", gap: px(sSize2.padding) })
                                    .add([
                                        txt("连接日志").style({
                                            ...gTextStyle.strong,
                                            color: gTextStyle.color.primary,
                                        }),
                                        txt("最近 200 条连接状态和错误。").style({
                                            fontSize: "11px",
                                            opacity: "0.5",
                                            flexGrow: "1",
                                        }),
                                        clearLogButton,
                                    ]),
                                logList,
                            ]),
                    ]);
            },
        },
        {
            id: "windows",
            name: "窗口",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("窗口", "窗口布局与摆放。"),
                        settingRow(
                            "新窗口居中",
                            "新开的窗口和尺寸变化后的窗口自动放到当前桌面区域中央。",
                            createToggle(op.getCenterWindows, op.setCenterWindows),
                        ),
                    ]);
            },
        },
        {
            id: "lock",
            name: "锁屏",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("锁屏", "空闲自动锁屏与息屏。"),
                        settingRow(
                            "空闲自动锁屏",
                            "桌面无键盘、鼠标或触摸输入达到该时长后自动锁屏；锁屏界面 30 秒无操作会自动息屏。",
                            createSegmented(
                                [
                                    { name: "关闭", value: 0 },
                                    { name: "1 分钟", value: 60_000 },
                                    { name: "3 分钟", value: 3 * 60_000 },
                                    { name: "5 分钟", value: 5 * 60_000 },
                                    { name: "10 分钟", value: 10 * 60_000 },
                                    { name: "30 分钟", value: 30 * 60_000 },
                                ],
                                op.getIdleLockMs,
                                op.setIdleLockMs,
                            ),
                        ),
                    ]);
            },
        },
        {
            id: "screencast",
            name: "录屏",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("录屏", "应用通过 xdg ScreenCast portal 录制屏幕时的行为。"),
                        settingRow(
                            "选择录制源",
                            "关闭时不做限制：单源请求直接整屏，多源请求给整屏 + 所有窗口；开启后每次录屏都让你选择屏幕或窗口。",
                            createToggle(op.getScreencastPicker, op.setScreencastPicker),
                        ),
                    ]);
            },
        },
        {
            id: "ai",
            name: "AI",
            build: () => {
                const statusMeta: Record<AgentStatusState | "offline", { label: string; color: string; desc: string }> =
                    {
                        offline: {
                            label: "未连接",
                            color: "#8e8e93",
                            desc: "没有 agent adapter 连接桌面。启动 pi 等 adapter 后会自动连接。",
                        },
                        idle: {
                            label: "空闲",
                            color: "#34c759",
                            desc: "adapter 已连接，等待用户输入或桌面事件。",
                        },
                        busy: {
                            label: "忙碌",
                            color: "#ff9f0a",
                            desc: "adapter 已连接，正在处理请求或事件。",
                        },
                    };
                const dot = view().style({
                    width: "8px",
                    height: "8px",
                    borderRadius: "50%",
                    flexShrink: "0",
                });
                const label = txt("").style({ fontSize: "12px", fontWeight: "600" });
                const desc = txt("").style({ fontSize: "12px", opacity: "0.6", lineHeight: "1.45" });
                const badge = view("x")
                    .style({
                        alignItems: "center",
                        gap: "7px",
                        padding: "5px 10px",
                        borderRadius: "999px",
                        background: "#0000000d",
                        flexShrink: "0",
                    })
                    .add([dot, label]);
                const render = () => {
                    const meta = statusMeta[op.getAgentStatus()] ?? statusMeta.offline;
                    dot.style({ background: meta.color });
                    label.sv(meta.label);
                    desc.sv(meta.desc);
                };
                render();
                const unsubscribe = op.subscribeAgentStatus(render);
                sectionCleanup = () => unsubscribe();
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("AI", "桌面 AI adapter 的连接状态；模型、密钥和会话由你的 agent 管理。"),
                        view("x")
                            .style({
                                alignItems: "center",
                                gap: px(sSize2.padding),
                                padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                                borderRadius: px(sSize2.radius1),
                                ...gGlassStyle.itemInBg,
                            })
                            .add([
                                view("y")
                                    .style({ gap: "3px", minWidth: "0", flexGrow: "1" })
                                    .add([aLineText().sv("连接状态"), desc]),
                                badge,
                            ]),
                        view("y")
                            .style({
                                padding: `${px(sSize2.padding)} ${px(sSize2.padding + 4)}`,
                                borderRadius: px(sSize2.radius1),
                                ...gGlassStyle.itemInBg,
                            })
                            .add([
                                txt(
                                    "桌面通过 Unix socket 向本地 agent 提供统一状态和动作，不保存模型配置或密钥。",
                                ).style({
                                    fontSize: "12px",
                                    opacity: "0.6",
                                    lineHeight: "1.45",
                                }),
                            ]),
                    ]);
            },
        },
        {
            id: "about",
            name: "关于",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("关于", "MyDE 默认桌面"),
                        settingRow(
                            "设置文件",
                            "设置由启动器统一保存，更换桌面实现后仍会保留。",
                            txt("共享").style({ opacity: "0.6" }),
                        ),
                        settingRow(
                            "窗口逻辑",
                            "设置窗口和 Wayland 客户端窗口使用同一套虚拟桌面、聚焦和关闭逻辑。",
                            txt("一致").style({ opacity: "0.6" }),
                        ),
                        settingRow(
                            "重启桌面",
                            "重新载入桌面界面，正在运行的窗口会被关闭。重新编译桌面实现后使用；不会重启 myde 进程。",
                            dialogButton("重启桌面", true).on("click", () => op.restartDesktop()),
                        ),
                    ]);
            },
        },
    ];

    const nav = view("y").style({
        width: "152px",
        padding: px(sSize2.padding),
        gap: "4px",
        borderRight: "1px solid #00000014",
        flexShrink: "0",
        boxSizing: "border-box",
    });
    const content = view("y")
        .style({
            flexGrow: "1",
            minWidth: "0",
            padding: px(sSize2.padding + 12),
            overflowY: "auto",
            boxSizing: "border-box",
        })
        .data({ "dropdown-boundary": "1" });
    const navItems = new Map<string, ElType<HTMLDivElement>>();

    function show(id: string) {
        for (const [sid, el] of navItems) {
            el.style({
                background: sid === id ? "#ffffff" : "transparent",
                fontWeight: sid === id ? gTextStyle.weight.strong : gTextStyle.weight.regular,
            });
        }
        const section = sections.find((s) => s.id === id);
        if (!section) return;
        sectionCleanup?.();
        sectionCleanup = undefined;
        content.clear().add(section.build());
    }

    for (const section of sections) {
        const item = view("x")
            .style({
                padding: `9px ${px(sSize2.padding)}`,
                borderRadius: px(sSize2.radius1),
                cursor: "pointer",
                alignItems: "center",
                flexShrink: "0",
                transition: "background 0.15s ease",
            })
            .add(aLineText().sv(section.name))
            .on("click", () => show(section.id));
        navItems.set(section.id, item);
        nav.add(item);
    }

    show("appearance");

    const el = view("x")
        .style({
            flexGrow: "1",
            minHeight: "0",
            minWidth: "0",
        })
        .add([nav, content]);

    return {
        el,
        dispose: () => {
            sectionCleanup?.();
            sectionCleanup = undefined;
        },
    };
}
