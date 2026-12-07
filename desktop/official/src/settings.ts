import { button, dynamicSelect, type ElType, image, input, select, spacer, txt, view } from "dkh-ui";
import type {
    ConnectConnection,
    ConnectDetails,
    ConnectEnvironment,
    ConnectLatencyResult,
    ConnectTransportStats,
    PairingSession,
} from "../../../src/desktop-api";
import { createBatteryChart } from "./battery_chart";
import { createFrameChart } from "./frame_chart";
import type { BatteryReport } from "./perf_log";
import { aLineText, gGlassStyle, gTextStyle, px, sSize2 } from "./ui";
import type { WallpaperSlot } from "./wallpaper";

export type ImePanelPreeditMode = "auto" | "always" | "never";

/** 互联设备发来的临时文本消息；只在内存里保留。 */
export type ConnectMessage = {
    from: string;
    text: string;
    time: number;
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
    /** 最近 72h 的电池记录；日志还没准备好时返回 null */
    getBatteryReport(): BatteryReport | null;
    /** 电池日志变化；返回取消订阅 */
    subscribeBatteryLog(callback: () => void): () => void;
    /** 触摸板单指移动的指针速度（libinput 速度设置，-1 ~ 1） */
    getTouchpadSpeed(): number;
    setTouchpadSpeed(speed: number): void;
    /** 触摸板单指移动的自适应加速（libinput 曲线） */
    getTouchpadAcceleration(): boolean;
    setTouchpadAcceleration(enabled: boolean): void;
    /** 触摸板双指滚动速度倍率（1 = 1:1 跟随手指） */
    getTouchpadScrollGain(): number;
    setTouchpadScrollGain(gain: number): void;
    /** 触摸板自然滚动（内容跟随手指） */
    getNaturalScroll(): boolean;
    setNaturalScroll(enabled: boolean): void;
    /** 三指横滑切屏倍率 */
    getSwitchGestureGain(): number;
    setSwitchGestureGain(gain: number): void;
    /** 切屏后重排新旧顺序的延迟（毫秒） */
    getReorderDelay(): number;
    setReorderDelay(delay: number): void;
    inputMethodAvailable: boolean;
    connectAvailable: boolean;
    getConnectEnabled(): boolean;
    setConnectEnabled(enabled: boolean): void;
    getConnectId(): string;
    listConnectDevices(): ConnectConnection[];
    forgetConnectDevice(targetId: string): void;
    setConnectRemember(targetId: string, remember: boolean): void;
    connectDevice(targetId: string): Promise<void>;
    disconnectDevice(targetId: string): Promise<void>;
    /** 连续 ping 已连接设备，返回应用层往返延迟 */
    testConnectLatency(targetId: string): Promise<ConnectLatencyResult>;
    /** 读取两端环境和 P2P/TURN/候选对等详细连接信息 */
    getConnectDetails(targetId: string): Promise<ConnectDetails>;
    sendConnectMessage(targetId: string, text: string): Promise<void>;
    subscribeConnectMessages(callback: (message: ConnectMessage) => void): () => void;
    getConnectLog(): ConnectLogEntry[];
    subscribeConnectLog(callback: () => void): () => void;
    clearConnectLog(): void;
    createConnectPairing(): Promise<PairingSession>;
    subscribeConnect(callback: () => void): () => void;
    /** 重新载入桌面界面；不会重启 myde 进程，也不影响 myde-wrap */
    restartDesktop(): void;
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

function dialogField(control: ElType<HTMLInputElement>) {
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
    const remoteIdInput = dialogField(input("text").attr({ placeholder: "对方设备 ID" }));
    const remotePinInput = dialogField(input("text").attr({ placeholder: "对方 PIN", maxLength: 6 }));
    const remember = input("checkbox").attr({ checked: true });
    const status = txt("").style({ fontSize: "11px", color: "#c33", minHeight: "14px" });

    let session: PairingSession | undefined;
    let closed = false;
    function close() {
        if (closed) return;
        closed = true;
        session?.cancel();
        window.removeEventListener("pointerdown", onOutside, true);
        overlay.remove();
    }
    function onOutside(e: PointerEvent) {
        if (!card.el.contains(e.target as Node)) close();
    }
    window.addEventListener("pointerdown", onOutside, true);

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

type ConnectChatEntry = {
    mine: boolean;
    text: string;
    time: number;
};

/** 临时消息只在本机内存里保留，页面卸载后消失。 */
const connectChats = new Map<string, ConnectChatEntry[]>();
const connectChatListeners = new Map<string, Set<() => void>>();

function connectDeviceName(device: ConnectConnection) {
    return device.remoteDeviceName === "unknown" ? "未命名设备" : device.remoteDeviceName;
}

function appendConnectChat(targetId: string, entry: ConnectChatEntry) {
    const list = connectChats.get(targetId) ?? [];
    list.push(entry);
    if (list.length > 200) list.splice(0, list.length - 200);
    connectChats.set(targetId, list);
    for (const listener of connectChatListeners.get(targetId) ?? []) listener();
}

function formatConnectChatTime(time: number) {
    const date = new Date(time);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function openConnectMessageDialog(op: SettingsContentOptions, device: ConnectConnection) {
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
        width: "380px",
        maxWidth: "calc(100% - 24px)",
        maxHeight: "calc(100% - 24px)",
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

    const messageList = view("y").style({
        gap: "6px",
        maxHeight: "320px",
        minHeight: "120px",
        overflowY: "auto",
        boxSizing: "border-box",
    });
    const status = txt("").style({ fontSize: "11px", minHeight: "14px", color: "#c33" });
    const messageInput = dialogField(input("text").attr({ placeholder: "输入临时消息" }));
    const sendButton = dialogButton("发送", true);
    const closeButton = dialogButton("关闭");

    let closed = false;
    const render = () => {
        messageList.clear();
        const messages = connectChats.get(device.targetId) ?? [];
        if (messages.length === 0) {
            messageList.add(
                txt("还没有消息。临时消息不会被保存，断开连接后丢失。").style({
                    fontSize: "12px",
                    opacity: "0.5",
                    lineHeight: "1.5",
                }),
            );
        }
        for (const message of messages) {
            const row = view("x").style({
                justifyContent: message.mine ? "flex-end" : "flex-start",
            });
            row.add(
                view("y")
                    .style({
                        maxWidth: "78%",
                        padding: "6px 9px",
                        gap: "2px",
                        borderRadius: "10px",
                        background: message.mine ? "#00aaff" : "#ffffff",
                        color: message.mine ? "#fff" : "#111",
                        fontSize: "13px",
                        lineHeight: "1.4",
                        overflowWrap: "anywhere",
                        boxShadow: message.mine ? "none" : "0 1px 2px #00000014",
                    })
                    .add([
                        txt(message.text),
                        txt(formatConnectChatTime(message.time)).style({
                            fontSize: "10px",
                            opacity: "0.6",
                            alignSelf: "flex-end",
                        }),
                    ]),
            );
            messageList.add(row);
        }
        messageList.el.scrollTop = messageList.el.scrollHeight;
    };

    const listener = () => render();
    const listeners = connectChatListeners.get(device.targetId) ?? new Set<() => void>();
    listeners.add(listener);
    connectChatListeners.set(device.targetId, listeners);

    function close() {
        if (closed) return;
        closed = true;
        listeners.delete(listener);
        if (listeners.size === 0) connectChatListeners.delete(device.targetId);
        window.removeEventListener("pointerdown", onOutside, true);
        overlay.remove();
    }
    function onOutside(e: PointerEvent) {
        if (!card.el.contains(e.target as Node)) close();
    }
    window.addEventListener("pointerdown", onOutside, true);

    const send = async () => {
        const text = messageInput.gv.trim();
        if (!text) return;
        sendButton.attr({ disabled: true });
        status.sv("");
        try {
            await op.sendConnectMessage(device.targetId, text);
            messageInput.sv("");
            appendConnectChat(device.targetId, { mine: true, text, time: Date.now() });
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            sendButton.attr({ disabled: false });
        }
    };
    sendButton.on("click", () => void send());
    messageInput.on("keydown", (event) => {
        if (event.isComposing || event.key !== "Enter") return;
        event.preventDefault();
        void send();
    });
    closeButton.on("click", close);

    render();
    card.add([
        txt(`与 ${connectDeviceName(device)} 对话`).style({
            ...gTextStyle.title,
            fontSize: "17px",
            color: gTextStyle.color.primary,
        }),
        txt("临时消息只在本机内存里保留，不会写入聊天记录。").style({
            fontSize: "11px",
            opacity: "0.6",
        }),
        messageList,
        view("x").style({ gap: "6px", alignItems: "center" }).add([messageInput, sendButton]),
        status,
        view("x").style({ justifyContent: "flex-end" }).add(closeButton),
    ]);
    overlay.add(card).addInto(op.modalHost);
    messageInput.el.focus();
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

function openConnectLatencyDialog(op: SettingsContentOptions, device: ConnectConnection) {
    const { overlay, card } = createDiagnosticOverlay(380);
    const resultText = txt("").style({
        fontSize: "12px",
        lineHeight: "18px",
        fontFamily: "monospace",
        whiteSpace: "pre-wrap",
        userSelect: "text",
        minHeight: "54px",
    });
    const status = txt("").style({ fontSize: "11px", color: "#c33", minHeight: "14px" });
    const runButton = dialogButton("重新测试", true);
    const closeButton = dialogButton("关闭");
    let running = false;

    async function run() {
        if (running) return;
        running = true;
        runButton.attr({ disabled: true });
        status.style({ color: "#555" });
        status.sv("正在测试…");
        try {
            const result = await op.testConnectLatency(device.targetId);
            status.sv("");
            resultText.sv(
                [
                    `设备  ${connectDeviceName(device)}`,
                    `平均  ${result.avg.toFixed(1)} ms`,
                    `最小  ${result.min.toFixed(1)} ms / 最大 ${result.max.toFixed(1)} ms`,
                    `抖动  ${result.jitter.toFixed(1)} ms`,
                    `采样  ${result.samples.map((value) => value.toFixed(1)).join(" / ")} ms`,
                ].join("\n"),
            );
        } catch (error) {
            status.style({ color: "#c33" });
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            running = false;
            runButton.attr({ disabled: false });
        }
    }

    overlay.add(card).addInto(op.modalHost);
    card.add([
        txt(`连接延迟 · ${connectDeviceName(device)}`).style({
            ...gTextStyle.title,
            fontSize: "17px",
            color: gTextStyle.color.primary,
        }),
        txt("通过已建立的加密连接连续发送 ping，测量应用层往返延迟。").style({
            fontSize: "11px",
            opacity: "0.6",
        }),
        resultText,
        status,
        view("x").style({ justifyContent: "flex-end", gap: "6px" }).add([runButton, closeButton]),
    ]);
    runButton.on("click", () => void run());

    function close() {
        window.removeEventListener("pointerdown", onOutside, true);
        overlay.remove();
    }
    function onOutside(e: PointerEvent) {
        if (!card.el.contains(e.target as Node)) close();
    }
    closeButton.on("click", close);
    window.addEventListener("pointerdown", onOutside, true);
    void run();
}

function openConnectDetailsDialog(op: SettingsContentOptions, device: ConnectConnection) {
    const { overlay, card } = createDiagnosticOverlay(560);
    const body = view("y").style({ gap: "10px" });
    const status = txt("正在读取连接信息…").style({ fontSize: "11px", opacity: "0.6" });
    const refreshButton = dialogButton("刷新", true);
    const latencyButton = dialogButton("测延迟");
    const closeButton = dialogButton("关闭");
    let details: ConnectDetails | undefined;
    let running = false;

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
            txt("本地环境").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }),
            ...diagnosticEnvironmentRows(details.local.environment),
            txt("本地连接").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }),
            ...diagnosticTransportRows(localTransport),
            txt("远端环境").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }),
            ...diagnosticEnvironmentRows(details.remote?.environment),
            txt("远端连接").style({ ...gTextStyle.strong, color: gTextStyle.color.primary }),
            ...diagnosticTransportRows(remoteTransport, details.remote?.error),
        ]);
    }

    async function load() {
        if (running) return;
        running = true;
        refreshButton.attr({ disabled: true });
        latencyButton.attr({ disabled: true });
        status.sv("正在读取连接信息并测试延迟…");
        try {
            details = await op.getConnectDetails(device.targetId);
            status.sv(`更新于 ${new Date(details.checkedAt).toLocaleTimeString()}`);
            renderDetails();
        } catch (error) {
            status.sv(error instanceof Error ? error.message : String(error));
        } finally {
            running = false;
            refreshButton.attr({ disabled: false });
            latencyButton.attr({ disabled: false });
        }
    }

    async function testLatency() {
        if (running) return;
        running = true;
        latencyButton.attr({ disabled: true });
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
            running = false;
            latencyButton.attr({ disabled: false });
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
        view("x").style({ justifyContent: "flex-end", gap: "6px" }).add([latencyButton, refreshButton, closeButton]),
    ]);
    refreshButton.on("click", () => void load());
    latencyButton.on("click", () => void testLatency());

    function close() {
        window.removeEventListener("pointerdown", onOutside, true);
        overlay.remove();
    }
    function onOutside(e: PointerEvent) {
        if (!card.el.contains(e.target as Node)) close();
    }
    closeButton.on("click", close);
    window.addEventListener("pointerdown", onOutside, true);
    void load();
}

export function createSettingsContent(op: SettingsContentOptions): SettingsContent {
    let sectionCleanup: (() => void) | undefined;
    const connectMessageCleanup = op.connectAvailable
        ? op.subscribeConnectMessages((message) => {
              appendConnectChat(message.from, {
                  mine: false,
                  text: message.text,
                  time: message.time,
              });
          })
        : undefined;
    const sections: Section[] = [
        {
            id: "appearance",
            name: "外观",
            build: () => {
                const themeInput = fieldStyle(input("text").sv(op.getIconTheme()));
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
                const refreshSelect = dynamicSelect();
                let fillRefresh = () => {};

                let resolutionControl: ElType<HTMLElement>;
                if (!modeAvailable) {
                    resolutionControl = txt(
                        op.scaleFollowsHost()
                            ? `${resolution.width} × ${resolution.height}`
                            : `${resolution.width} × ${resolution.height}（当前 wrap 不支持切换）`,
                    ).style({ opacity: "0.7" });
                } else {
                    const resolutionSelect = select(
                        resolutions.map((item) => ({
                            name: `${item.width} × ${item.height}`,
                            value: `${item.width}x${item.height}`,
                        })),
                    ).sv(`${resolution.width}x${resolution.height}`);
                    resolutionSelect.on("change", () => {
                        const [width, height] = resolutionSelect.gv.split("x").map(Number);
                        void op.setResolution(width, height).then((ok) => {
                            if (!ok) {
                                const current = op.getResolution();
                                resolutionSelect.sv(`${current.width}x${current.height}`);
                            }
                            fillRefresh();
                        });
                    });
                    resolutionControl = fieldStyle(resolutionSelect);
                }

                let refreshControl: ElType<HTMLElement>;
                if (!modeAvailable) {
                    refreshControl = txt(
                        op.scaleFollowsHost()
                            ? `${op.getRefreshRate()} Hz，跟随宿主桌面`
                            : `${op.getRefreshRate()} Hz（当前 wrap 不支持切换）`,
                    ).style({ opacity: "0.7" });
                } else {
                    fillRefresh = () => {
                        const rates = op.getRefreshRates();
                        refreshSelect.setList(
                            rates.map((rate) => ({
                                name: `${rate} Hz`,
                                value: String(rate),
                            })),
                        );
                        refreshSelect.el.sv(String(op.getRefreshRate()));
                    };
                    fillRefresh();
                    refreshSelect.el.on("change", () => {
                        void op.setRefreshRate(Number(refreshSelect.el.gv));
                    });
                    refreshControl = fieldStyle(refreshSelect.el);
                }

                // 预算线跟随当前输出刷新率；没有测量需求时不跑 rAF，点图表里的开始再采样
                const frameChart = createFrameChart({
                    windowMs: 4000,
                    height: 132,
                    refreshRate: () => op.getRefreshRate(),
                    autoStart: false,
                });
                sectionCleanup = () => frameChart.destroy();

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
            id: "scroll",
            name: "触摸板",
            build: () => {
                return view("y")
                    .style({ gap: px(sSize2.padding + 8) })
                    .add([
                        sectionTitle("触摸板", "物理触摸板的单指指针速度和双指滚动行为。"),
                        settingRow(
                            "指针速度",
                            "物理触摸板按 libinput 的速度曲线缩放单指移动；标准速度保持 1:1，数值越大同样手势移动越快。",
                            createSegmented(
                                [
                                    { name: "很慢", value: -0.5 },
                                    { name: "慢", value: -0.25 },
                                    { name: "标准", value: 0 },
                                    { name: "快", value: 0.25 },
                                    { name: "很快", value: 0.5 },
                                ],
                                op.getTouchpadSpeed,
                                op.setTouchpadSpeed,
                            ),
                        ),
                        settingRow(
                            "指针加速度",
                            "开启后物理触摸板使用 libinput 的自适应曲线：慢速移动更精细，快速移动加速；关闭后按固定倍率移动。",
                            createToggle(op.getTouchpadAcceleration, op.setTouchpadAcceleration),
                        ),
                        settingRow(
                            "滚动速度",
                            "双指滚动默认按手指位移 1:1 滚动；应用窗口和桌面界面共用同一倍率。",
                            createSegmented(
                                [
                                    { name: "0.5×", value: 0.5 },
                                    { name: "0.75×", value: 0.75 },
                                    { name: "1×", value: 1 },
                                    { name: "1.5×", value: 1.5 },
                                    { name: "2×", value: 2 },
                                    { name: "3×", value: 3 },
                                ],
                                op.getTouchpadScrollGain,
                                op.setTouchpadScrollGain,
                            ),
                        ),
                        settingRow(
                            "自然滚动",
                            "开启时内容跟随手指移动；关闭后方向相反，接近传统滚轮。",
                            createToggle(op.getNaturalScroll, op.setNaturalScroll),
                        ),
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
                            actions.add(actionButton("消息").on("click", () => openConnectMessageDialog(op, device)));
                            actions.add(actionButton("延迟").on("click", () => openConnectLatencyDialog(op, device)));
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

                renderList();
                const offConnect = op.subscribeConnect(renderList);
                const offLog = op.subscribeConnectLog(() => {
                    renderLog();
                    renderList();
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
                            "添加设备",
                            "输入对方配对 ID 和 PIN；把本机配对 ID/PIN 告诉对方完成配对。",
                            addButton,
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
    const content = view("y").style({
        flexGrow: "1",
        minWidth: "0",
        padding: px(sSize2.padding + 12),
        overflowY: "auto",
        boxSizing: "border-box",
    });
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
            connectMessageCleanup?.();
        },
    };
}
