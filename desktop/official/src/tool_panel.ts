import type { ElType } from "dkh-ui";
import { txt } from "dkh-ui";
import { timingFunction } from "myde-ui";
import { createAnimationGear } from "./clock";
import type { Registry } from "./registry";
import type { UserRegistrySchema } from "./registry_schema";
import { attachBatteryFx, attachOrbitFx, attachRippleFx } from "./tool_fx";
import { createToolPool, type ToolPoolOptions } from "./tool_pool";
import { aLineText, aNumberText, gTextStyle, px, sSize, sSize2, ui, uToggleRow } from "./ui";

/**
 * 工具栏弹窗的装配：外层 L1 宽度、固定高度列表、L2 信息行，以及网络 / 蓝牙 / 互联 / 电源的弹窗结构。
 * 真实弹窗的数据来自 registry（见 main.ts），`test/ui_example/ui_demo.ts` 用同一套函数装静态样例，
 * 改弹窗结构只改这里。
 */

/** 开关行接受的控件；uSwitch 的 toggle 满足 */
export type ToggleControl = { el: ElType<HTMLElement>; toggle?: () => void };

/** 弹窗的 L1 容器：固定宽度，列表隐藏时也不改变弹窗宽度 */
export function tPanel(els: ElType<HTMLElement>[]) {
    const panel = ui.bar(els);
    panel.el.style({ width: px(sSize(6)) });
    return panel.el;
}

/** 弹窗里的固定高度 L2 列表容器 */
export function tListPanel(rows: ElType<HTMLElement> | ElType<HTMLElement>[], height = sSize(1.5) * 4) {
    return ui
        .barItem()
        .style({ height: px(height) })
        .add(rows);
}

const LIST_SHOW_DURATION = 220;

/**
 * 可整体出现 / 消失的固定高度 L2 列表。
 *
 * 内部列表仍是固定高度，不做增长；这里只动画外层高度、透明度和
 * 底部 margin，让最后一个 L2 出现 / 消失时不会留下 L1 的 gap。
 */
function tAnimatedListPanel(rows: ElType<HTMLElement> | ElType<HTMLElement>[], height = sSize(1.5) * 4) {
    const gap = sSize2.padding;
    const bar = ui.barItem().style({
        height: "0px",
        marginBottom: px(-gap),
        opacity: "0",
        overflow: "hidden",
    });
    bar.add(rows);

    const gear = createAnimationGear(
        { height: 0, opacity: 0 },
        { transition: { duration: LIST_SHOW_DURATION, map: timingFunction.easeInOut } },
    );
    gear.setUpdateCallback((value) => {
        bar.style({
            height: px(value.height),
            opacity: `${value.opacity}`,
            marginBottom: px(-gap * (1 - value.height / height)),
        });
    });
    gear.moveTo({ height: 0, opacity: 0 }, 0);

    let visible = false;
    return {
        el: bar,
        setVisible(next: boolean) {
            if (next === visible) return;
            visible = next;
            gear.moveTo(
                { height: next ? height : 0, opacity: next ? 1 : 0 },
                { duration: LIST_SHOW_DURATION, map: timingFunction.easeInOut },
            );
        },
    };
}

const weekdayNames = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"] as const;

function pad2(value: number) {
    return value.toString().padStart(2, "0");
}

/** 本地时区相对 UTC 的偏移，例如 UTC+08:00 */
function utcOffsetLabel(date: Date) {
    const total = -date.getTimezoneOffset();
    const sign = total < 0 ? "-" : "+";
    const minutes = Math.abs(total);
    return `UTC${sign}${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/**
 * 时钟弹窗：大号时分秒 + 日期星期 + 时区。
 * 时间来自 registry 的 `time.*`，由 main.ts 每秒对齐刷新。
 */
export function createClockPanel(registry: Registry<UserRegistrySchema>, deviceId: string) {
    const timeText = aNumberText({ fontSize: 36, lineHeight: 40 });
    const dateText = aLineText().style({
        ...gTextStyle.body,
        color: gTextStyle.color.primary,
        width: "100%",
        textAlign: "center",
    });
    const zoneText = aLineText().style({
        ...gTextStyle.caption,
        color: gTextStyle.color.secondary,
        width: "100%",
        textAlign: "center",
    });

    const timeRow = tInfoRow(timeText.el).style({ justifyContent: "center", height: px(sSize(1.5)) });
    const infoRow = ui
        .barItem()
        .style({
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: px(2),
            padding: `${px(6)} ${px(sSize2.paddingx)}`,
            boxSizing: "border-box",
        })
        .add([dateText, zoneText]);

    const el = tPanel([timeRow, infoRow]);

    let hour = 0;
    let minute = 0;
    let second = 0;
    const renderTime = () => timeText.sv(`${pad2(hour)}:${pad2(minute)}:${pad2(second)}`);

    let year = 0;
    let month = 1;
    let day = 1;
    let weekday = 0;
    const renderDate = () => {
        dateText.sv(`${year}年${month}月${day}日 ${weekdayNames[weekday] ?? ""}`);
        zoneText.sv(utcOffsetLabel(new Date()));
    };

    const unsubs = [
        registry.get(registry.buildVarId("time[].hour", [deviceId])).getAndSubscribe((v) => {
            hour = v;
            renderTime();
        }),
        registry.get(registry.buildVarId("time[].minute", [deviceId])).getAndSubscribe((v) => {
            minute = v;
            renderTime();
        }),
        registry.get(registry.buildVarId("time[].second", [deviceId])).getAndSubscribe((v) => {
            second = v;
            renderTime();
        }),
        registry.get(registry.buildVarId("time[].year", [deviceId])).getAndSubscribe((v) => {
            year = v;
            renderDate();
        }),
        registry.get(registry.buildVarId("time[].month", [deviceId])).getAndSubscribe((v) => {
            month = v;
            renderDate();
        }),
        registry.get(registry.buildVarId("time[].day", [deviceId])).getAndSubscribe((v) => {
            day = v;
            renderDate();
        }),
        registry.get(registry.buildVarId("time[].weekday", [deviceId])).getAndSubscribe((v) => {
            weekday = v;
            renderDate();
        }),
    ];

    return {
        el,
        unmount: () => {
            for (const unsub of unsubs) unsub();
        },
    };
}

/** 单行 L2 信息条：垂直居中，左右留 paddingx */
export function tInfoRow(content: ElType<HTMLElement> | ElType<HTMLElement>[], op?: { gap?: number }) {
    const row = ui.barItem().style({
        height: px(sSize(1.5)),
        display: "flex",
        alignItems: "center",
        padding: `0 ${px(sSize2.paddingx)}`,
        boxSizing: "border-box",
    });
    if (op?.gap !== undefined) row.style({ gap: px(op.gap) });
    row.add(content);
    return row;
}

/** 互联弹窗的本机 ID 行：标签 + 可选中、右对齐、单行省略的 ID */
export function tConnectIdRow(idValue: ElType<HTMLElement>) {
    idValue.style({
        ...gTextStyle.caption,
        color: gTextStyle.color.secondary,
        fontFamily: gTextStyle.monoFamily,
        flexGrow: "1",
        minWidth: "0",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
        textAlign: "right",
        userSelect: "text",
    });
    return tInfoRow(
        [
            aLineText()
                .sv("本机 ID")
                .style({
                    ...gTextStyle.caption,
                    color: gTextStyle.color.secondary,
                    flexShrink: "0",
                }),
            idValue,
        ],
        { gap: sSize2.paddingx },
    );
}

/** 电池信息行 + 电量动效；registry 订阅和静态预览共用 */
export function tBatteryBar(info: ElType<HTMLElement>) {
    const el = tInfoRow(info);
    return { el, fx: attachBatteryFx(el) };
}

function createTogglePanel(op: {
    label: string;
    icon: string;
    control: ToggleControl;
    list: ElType<HTMLElement> | ElType<HTMLElement>[];
    extra?: ElType<HTMLElement>[];
    fx: { kind: "ripple"; color: string; from: "bottom" | "left" } | { kind: "orbit"; color: string };
}) {
    const row = uToggleRow(op.label, op.control, { icon: op.icon });
    const fx =
        op.fx.kind === "orbit"
            ? attachOrbitFx(row, { color: op.fx.color })
            : attachRippleFx(row, { color: op.fx.color, from: op.fx.from });
    const listBar = tAnimatedListPanel(op.list);
    return {
        el: tPanel([row, ...(op.extra ?? []), listBar.el]),
        setActive: (active: boolean) => fx.setActive(active),
        setVisible: (visible: boolean) => fx.setVisible(visible),
        setListVisible: (visible: boolean) => listBar.setVisible(visible),
    };
}

/** Wi-Fi 弹窗：开关行 + 接入点列表 */
export function tWifiPanel(op: { control: ToggleControl; list: ElType<HTMLElement> | ElType<HTMLElement>[] }) {
    return createTogglePanel({
        label: "Wi-Fi",
        icon: "wifi",
        control: op.control,
        list: op.list,
        fx: { kind: "ripple", color: "rgba(34, 197, 94, 0.65)", from: "bottom" },
    });
}

/** 蓝牙弹窗：开关行 + 设备列表 */
export function tBluePanel(op: { control: ToggleControl; list: ElType<HTMLElement> | ElType<HTMLElement>[] }) {
    return createTogglePanel({
        label: "蓝牙",
        icon: "blue",
        control: op.control,
        list: op.list,
        fx: { kind: "ripple", color: "rgba(0, 122, 255, 0.6)", from: "left" },
    });
}

/** 互联弹窗：开关行 + 本机 ID + 设备列表 */
export function tConnectPanel(op: {
    control: ToggleControl;
    idValue: ElType<HTMLElement>;
    list: ElType<HTMLElement> | ElType<HTMLElement>[];
}) {
    return createTogglePanel({
        label: "互联",
        icon: "connect",
        control: op.control,
        list: op.list,
        extra: [tConnectIdRow(op.idValue)],
        fx: { kind: "orbit", color: "rgba(139, 92, 246, 0.75)" },
    });
}

/** 电源弹窗：电池信息 + 性能模式 + 设备电池列表；没有电池时隐藏第一条 L2 */
export function tPowerPanel(op: {
    info: ElType<HTMLElement>;
    profiles?: ElType<HTMLElement>;
    devices?: ElType<HTMLElement>;
}) {
    const battery = tBatteryBar(op.info);
    const profilesBar = op.profiles
        ? ui
              .barItem()
              .style({ height: px(sSize(1)) })
              .add(op.profiles)
        : undefined;
    // 设备列表自己按内容增长，并负责空提示，不再套固定高度
    const devicesBar = op.devices ? ui.barItem().add(op.devices) : undefined;

    let visible = false;
    let batteryVisible = true;
    const syncBattery = () => {
        battery.el.style({ display: batteryVisible ? "flex" : "none" });
        battery.fx.setVisible(visible && batteryVisible);
    };

    return {
        el: tPanel([battery.el, ...(profilesBar ? [profilesBar] : []), ...(devicesBar ? [devicesBar] : [])]),
        fx: battery.fx,
        setVisible: (next: boolean) => {
            visible = next;
            syncBattery();
        },
        setBatteryVisible: (next: boolean) => {
            batteryVisible = next;
            syncBattery();
        },
        setProfilesVisible: (next: boolean) => profilesBar?.style({ display: next ? "" : "none" }),
    };
}

/** Wi-Fi 弹窗 + registry 订阅：开关状态、接入点列表显隐与点击连接 */
export function createWifiPanel(registry: Registry<UserRegistrySchema>, op?: ToolPoolOptions) {
    const pool = createToolPool(registry, op);
    const deviceId = op?.localDeviceId ?? "local";
    const panel = tWifiPanel({ control: pool.wifiToggle(), list: pool.wifiAccessPoints().el });
    registry.get(registry.buildVarId("wifi[].enabled", [deviceId])).getAndSubscribe((v) => {
        panel.setActive(v);
        panel.setListVisible(v);
    });
    return panel;
}

/** 蓝牙弹窗 + registry 订阅：开关状态、设备列表显隐与点击连接 */
export function createBluePanel(registry: Registry<UserRegistrySchema>, op?: ToolPoolOptions) {
    const pool = createToolPool(registry, op);
    const deviceId = op?.localDeviceId ?? "local";
    const panel = tBluePanel({ control: pool.blueToggle(), list: pool.blueDevices().el });
    registry.get(registry.buildVarId("blue[].power", [deviceId])).getAndSubscribe((v) => {
        panel.setActive(v);
        panel.setListVisible(v);
    });
    return panel;
}

/** 互联弹窗 + registry 订阅：开关状态、本机 ID、设备列表显隐与点击连接 */
export function createConnectPanel(registry: Registry<UserRegistrySchema>, op?: ToolPoolOptions) {
    const pool = createToolPool(registry, op);
    const deviceId = op?.localDeviceId ?? "local";
    const idValue = txt("");
    registry.get(registry.buildVarId("connect[].id", [deviceId])).getAndSubscribe((id) => idValue.sv(id));
    const panel = tConnectPanel({ control: pool.connectToggle(), idValue, list: pool.connectDevices().el });
    registry.get(registry.buildVarId("connect[].enabled", [deviceId])).getAndSubscribe((v) => {
        panel.setActive(v);
        panel.setListVisible(v);
    });
    return panel;
}

/** 电源弹窗 + registry 订阅：电量、充电、性能模式、设备列表 */
export function createPowerPanel(registry: Registry<UserRegistrySchema>, op?: ToolPoolOptions) {
    const pool = createToolPool(registry, op);
    const deviceId = op?.localDeviceId ?? "local";
    const panel = tPowerPanel({
        info: pool.powerBattery().el,
        profiles: pool.powerProfiles().el,
        devices: pool.powerDevices().el,
    });
    const key = <K extends keyof UserRegistrySchema & string>(template: K) => registry.buildVarId(template, [deviceId]);
    registry.get(key("power.battery[]")).getAndSubscribe((v) => panel.fx.setPercentage(v));
    registry.get(key("power.battery.charging[]")).getAndSubscribe((v) => panel.fx.setCharging(v));
    registry.get(key("power.battery.present[]")).getAndSubscribe((v) => panel.setBatteryVisible(v));
    registry.get(key("power.profile[]")).getAndSubscribe((v) => panel.fx.setProfile(v));
    registry.get(key("power.profiles[]")).getAndSubscribe((ids) => panel.setProfilesVisible(ids.length > 0));
    return panel;
}
