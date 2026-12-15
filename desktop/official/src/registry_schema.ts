import type { MenuItem } from "../../../src/sys_api/menu";
import type { DesktopScreen, DesktopState, DesktopWindow } from "./desktop_view";
import type { SearchAlias, SearchAliasInput, SearchAliasPatch } from "./search_alias";
import type { SearchPriorityRule, SearchPriorityRuleInput, SearchPriorityRulePatch } from "./search_priority";
import type {
    SearchProviderDefinition,
    SearchProviderInput,
    SearchProviderPatch,
    SearchProviderSearchRequest,
} from "./search_provider";
import type { SearchApiRequest, SearchApiResult, SearchSelectionEvent, SearchSelectRequest } from "./search_selection";

/** 特殊 id 类型，表示可以用 registry.get 获取 */
export type id<T extends string = string> = string & { __brand: T };

/**
 * 托盘菜单在 registry 里的形态。
 *
 * 本机菜单项带 `click`；远端菜单项只同步数据，点击通过 `tray.list[].menuClick`
 * 回传到属主设备。`icon` 是解析好的可传输图标，远端不需要再调用 `iconUrl`。
 */
export type TrayMenuEntry = Omit<MenuItem, "click" | "iconUrl" | "children"> & {
    click?: () => void;
    iconUrl?: MenuItem["iconUrl"];
    icon?: string;
    children?: TrayMenuEntry[];
};

/** RegistrySchema 定义所有键值对类型 */
export interface RegistrySchema {
    "power.battery": number;
    "power.battery.charging": boolean;
    /** 是否存在用于第一条 L2 的电池；台式机等没有电池时为 false */
    "power.battery.present": boolean;
    "power.lidClosed": boolean;
    "power.devices": id<"power.devices[]">[];
    "power.devices[]": {
        name: string;
        percentage: number;
        status:
            | "Charging"
            | "Discharging"
            | "Empty"
            | "Fully charged"
            | "Pending charge"
            | "Pending discharge"
            | "Unknown";
        /** UPower 设备类型；UI 层据此过滤 */
        type?: string;
        /** Line Power 是否接通市电（UPower Online）；其他类型不提供 */
        online?: boolean;
        /** 设备 path；本地唯一定位 */
        path?: string;
        /** 是否是本机主电池；UI 层决定是否在设备列表里重复显示 */
        primary?: boolean;
        /** 本机设备 id 或互联来源设备 id */
        deviceId?: string;
    };
    "power.profiles": id<"power.profiles[]">[];
    "power.profiles[]": {
        name: string;
        label: string;
    };
    "power.profile": string;
    "wifi.enabled": boolean;
    "wifi.accessPoints": id<"wifi.accessPoints[]">[];
    "wifi.accessPoints[]": {
        ssid: string;
        connected: boolean;
    };
    "connect.enabled": boolean;
    "connect.id": string;
    "connect.devices": id<"connect.devices[]">[];
    "connect.devices[]": {
        id: string;
        name: string;
        connected: boolean;
        remembered: boolean;
    };
    "blue.power": boolean;
    "blue.devices": id<"blue.devices[]">[];
    "blue.devices[]": {
        address: string;
        name: string;
        connected: boolean;
    };
    "notification.list": id<"notification.list[]">[];
    "notification.list[]": {
        /** summary */
        title: string;
        /** body */
        content: string;
        id: number;
        appName: string;
        /** 官方桌面写 registry 前转成可直接显示的 data URL */
        appIcon: string;
        /** 应用提供的大图（通知 image hint）转成的 data URL */
        image?: string;
        actions: string[];
        hints: Record<string, unknown>;
        expireTimeout: number;
        replacesId: number;
        closed: boolean;
        /** 1 超时 / 2 用户关闭 / 3 CloseNotification；活动通知为 0 */
        reason: number;
        /** 通知到达时间（毫秒时间戳） */
        time: number;
    };
    "notification.list[].delete": boolean;
    "media.list": id<"media.list[]">[];
    "media.list[]": {
        title: string;
        /** 官方桌面转成 data URL（超过 512 KiB 会压缩）；http(s) 封面保持 URL */
        cover: string;
        artist: string[];
        duration: number;
    };
    "media.list[].play": boolean;
    "media.list[].next": boolean;
    "media.list[].previous": boolean;
    "media.list[].currentTime": number;
    "tray.list": id<"tray.list[]">[];
    "tray.list[]": {
        /** 官方桌面写 registry 前转成可直接显示的 data URL */
        icon: string;
        title: string;
        itemIsMenu: boolean;
    };
    "tray.list[].active": boolean;
    "tray.list[].menu": TrayMenuEntry[];
    /** 远端菜单项点击：值是菜单 id，路由回属主设备 */
    "tray.list[].menuClick": number;
    "volume.outputs": id<"volume.outputs[]">[];
    "volume.outputs[]": {
        /** pactl id 的字符串形式；source / source-output 为负数 */
        id: string;
        name: string;
        description?: string;
        isDefault: boolean;
        /** raw 观测值 */
        volume: number;
        muted: boolean;
    };
    "volume.outputs[].setVolume": number;
    "volume.outputs[].setMuted": boolean;
    "volume.inputs": id<"volume.inputs[]">[];
    "volume.inputs[]": {
        id: string;
        name: string;
        description?: string;
        isDefault: boolean;
        volume: number;
        muted: boolean;
    };
    "volume.inputs[].setVolume": number;
    "volume.inputs[].setMuted": boolean;
    "volume.streams": id<"volume.streams[]">[];
    "volume.streams[]": {
        id: string;
        name: string;
        pid?: number;
        type: "input" | "output";
        applicationName?: string;
        mediaClass?: string;
        volume?: number;
        muted?: boolean;
    };
    "volume.streams[].setVolume": number;
    "volume.streams[].setMuted": boolean;
    "volume.output.default.muted": boolean;
    "volume.input.default.muted": boolean;
    "volume.output.default.volume": number;
    "volume.input.default.volume": number;
    /** user 动作：作用于当前默认输出 */
    "volume.output.default.setVolume": number;
    "volume.output.default.setMuted": boolean;
    /** user 动作：作用于当前默认输入 */
    "volume.input.default.setVolume": number;
    "volume.input.default.setMuted": boolean;
    "app.list": id<"app.list[]">[];
    "app.list[]": {
        id: string;
        desktopFile: string;
        name: string;
        nameLocal: string;
        comment: string;
        commentLocal: string;
        icon: string;
        exec: string;
        /** Exec 静态参数模板，保留字段码 */
        args: string[];
        /** .desktop 文件路径（%k 展开用） */
        desktopPath?: string;
        env?: Record<string, string>;
        /** `.desktop` 的 Actions；远端应用右键菜单和搜索共用 */
        actions?: {
            id: string;
            name: string;
            nameLocal: string;
            icon: string;
            exec: string;
            args: string[];
            env?: Record<string, string>;
        }[];
    };
    /** user 动作：true 启动应用，字符串启动对应 Action id；对象可带启动参数 */
    "app.list[].launch": boolean | string | { actionId?: string; args?: string[] };
    /** user 动作：重新扫描 .desktop */
    "app.refresh": boolean;
    "display.screens": id<"display.screens[]">[];
    "display.screens[]": {
        /** 当前 wrap 的下标；单屏时为 "0" */
        id: string;
        index: number;
        name: string;
        width: number;
        height: number;
        refreshRate: number;
        modes: { width: number; height: number; refreshRate: number }[];
        primary: boolean;
    };
    /** user 动作；不传 refreshRate 时保留当前刷新率 */
    "display.screens[].setMode": { width: number; height: number; refreshRate?: number };
    "display.screens[].setRefreshRate": number;
    /** 官方桌面虚拟屏和窗口；raw 里是本机集合，经互联同步到 user 后 id 带设备前缀 */
    "desktop.virtualScreens": id<"desktop.virtualScreens[]">[];
    "desktop.virtualScreens[]": DesktopScreen;
    "desktop.windows": id<"desktop.windows[]">[];
    "desktop.windows[]": DesktopWindow;
    "desktop.windows[].focus": true;
    "clipboard.list": id<"clipboard.list[]">[];
    "clipboard.list[]": {
        id: string;
        mimes: string[];
        text: string;
        appid: string;
        seat: string;
        time: number;
        kind: "clipboard" | "drag";
        size: number;
        /** 来自互联设备时记录设备 id */
        origin?: string;
    };
    /** user 动作 */
    "clipboard.list[].copy": boolean;
    "clipboard.list[].delete": boolean;
    "clipboard.clear": "clipboard" | "drag" | "all";
    "fingerprint.devices": id<"fingerprint.devices[]">[];
    "fingerprint.devices[]": {
        id: string;
        path: string;
        name: string;
        scanType: string;
        numEnrollStages: number;
        enrolledFingers: string[];
        fingerPresent: boolean;
        fingerNeeded: boolean;
        claimed: boolean;
        default: boolean;
    };
    "fingerprint.verify": {
        state: "idle" | "starting" | "verifying" | "matched" | "failed" | "done" | "unavailable";
        device?: string;
        finger?: string;
        result?: string;
        match: boolean;
        done: boolean;
        hint: string;
        error?: string;
        /** 是否还有命名空间在申请验证 */
        active: boolean;
        /** 当前申请的命名空间 */
        owners: string[];
        /** 本次会话结束的原因；timeout 后需要继续的一方重新 request */
        reason?: "timeout" | "stopped" | "matched" | "unavailable";
        /** 触发 reason 的命名空间（超时/主动停止时） */
        endedOwner?: string;
    };
    /** user 动作：以命名空间申请识别；重复写同一个名字只续租，不重启验证 */
    "fingerprint.verify.request": string;
    /** user 动作：结束该命名空间的申请；最后一个命名空间结束才释放设备 */
    "fingerprint.verify.stop": string;
    /** user 动作：重新枚举设备 */
    "fingerprint.refresh": boolean;
    "brightness.displays": id<"brightness.displays[]">[];
    "brightness.displays[]": {
        name: string;
        kind: "backlight" | "ddc";
        writable: boolean;
    };
    "brightness.displays[].brightness": number;
    "time.hour": number;
    "time.minute": number;
    "time.second": number;
    "time.year": number;
    "time.month": number;
    "time.day": number;
    "time.weekday": number;

    "search.priority": id<"search.priority[]">[];
    "search.priority[]": SearchPriorityRule;
    "search.alias": id<"search.alias[]">[];
    "search.alias[]": SearchAlias;
    "search.provider": id<"search.provider[]">[];
    "search.provider[]": SearchProviderDefinition;
    "search.selection": SearchSelectionEvent;
    "search.results": SearchApiResult;
}

/**
 * user registry 的键空间。
 *
 * 键模板里的 `[]` 是占位符，由 `Registry.buildVarId(template, ids)` 替换：
 * - 共享集合按设备放在顶层：`notification.<dev>.set`；item id 保持全局 `<deviceId>/<localId>`，
 *   所以 item key 设备段重复，如 `notification.devA.set.devA/42`；
 * - `*` 作为设备段可用于只读聚合访问：`notification.*.set`、`notification.*.set.devA/42`；
 * - 单设备命名空间在实体位置带 `<deviceId>`，子项不再重复带前缀。
 */
export interface UserRegistrySchema {
    "time[].hour": number;
    "time[].minute": number;
    "time[].second": number;
    "time[].year": number;
    "time[].month": number;
    "time[].day": number;
    "time[].weekday": number;

    "power.battery[]": number;
    "power.battery.charging[]": boolean;
    "power.battery.present[]": boolean;
    "power.profile[]": string;
    "power.profiles[]": id<"power.profiles[][]">[];
    "power.profiles[][]": RegistrySchema["power.profiles[]"];
    "power[].devices": id<"power[].devices[]">[];
    "power[].devices[]": RegistrySchema["power.devices[]"];

    "wifi[].enabled": boolean;
    "wifi[].accessPoints": id<"wifi[].accessPoints[]">[];
    "wifi[].accessPoints[]": RegistrySchema["wifi.accessPoints[]"];

    "connect[].enabled": boolean;
    "connect[].id": string;
    "connect[].devices": id<"connect[].devices[]">[];
    "connect[].devices[]": RegistrySchema["connect.devices[]"];

    "blue[].power": boolean;
    "blue[].devices": id<"blue[].devices[]">[];
    "blue[].devices[]": RegistrySchema["blue.devices[]"];

    "notification[].set": id<"notification[].set[]">[];
    "notification[].set[]": Omit<RegistrySchema["notification.list[]"], "id"> & { id: string; sourceId?: number };
    "notification[].set[].delete": boolean;

    "media[].set": id<"media[].set[]">[];
    "media[].set[]": RegistrySchema["media.list[]"];
    "media[].set[].play": boolean;
    "media[].set[].next": boolean;
    "media[].set[].previous": boolean;
    "media[].set[].currentTime": number;

    "tray[].set": id<"tray[].set[]">[];
    "tray[].set[]": RegistrySchema["tray.list[]"];
    "tray[].set[].active": boolean;
    "tray[].set[].menu": TrayMenuEntry[];
    "tray[].set[].menuClick": number;

    "volume[].outputs": id<"volume[].outputs[]">[];
    "volume[].outputs[]": RegistrySchema["volume.outputs[]"];
    "volume[].outputs[].setVolume": number;
    "volume[].outputs[].setMuted": boolean;
    "volume[].inputs": id<"volume[].inputs[]">[];
    "volume[].inputs[]": RegistrySchema["volume.inputs[]"];
    "volume[].inputs[].setVolume": number;
    "volume[].inputs[].setMuted": boolean;
    "volume[].streams": id<"volume[].streams[]">[];
    "volume[].streams[]": RegistrySchema["volume.streams[]"];
    "volume[].streams[].setVolume": number;
    "volume[].streams[].setMuted": boolean;
    "volume[].output.default.muted": boolean;
    "volume[].input.default.muted": boolean;
    "volume[].output.default.volume": number;
    "volume[].input.default.volume": number;
    "volume[].output.default.setVolume": number;
    "volume[].output.default.setMuted": boolean;
    "volume[].input.default.setVolume": number;
    "volume[].input.default.setMuted": boolean;

    "app[].set": id<"app[].set[]">[];
    "app[].set[]": RegistrySchema["app.list[]"];
    "app[].set[].launch": boolean | string | { actionId?: string; args?: string[] };
    "app[].refresh": boolean;

    "display[].screens": id<"display[].screens[]">[];
    "display[].screens[]": RegistrySchema["display.screens[]"];
    "display[].screens[].setMode": RegistrySchema["display.screens[].setMode"];
    "display[].screens[].setRefreshRate": number;

    "desktop[].virtualScreens": id<"desktop[].virtualScreens[]">[];
    "desktop[].virtualScreens[]": DesktopScreen;
    "desktop[].windows": id<"desktop[].windows[]">[];
    "desktop[].windows[]": DesktopWindow;
    "desktop[].windows[].focus": true;
    "desktop[].state": DesktopState;

    "clipboard[].set": id<"clipboard[].set[]">[];
    "clipboard[].set[]": RegistrySchema["clipboard.list[]"];
    "clipboard[].set[].copy": boolean;
    "clipboard[].set[].delete": boolean;
    "clipboard[].clear": "clipboard" | "drag" | "all";

    "fingerprint[].devices": id<"fingerprint[].devices[]">[];
    "fingerprint[].devices[]": RegistrySchema["fingerprint.devices[]"];
    "fingerprint[].verify": RegistrySchema["fingerprint.verify"];
    "fingerprint[].verify.request": string;
    "fingerprint[].verify.stop": string;
    "fingerprint[].refresh": boolean;

    "brightness[].displays": id<"brightness[].displays[]">[];
    "brightness[].displays[]": RegistrySchema["brightness.displays[]"];
    "brightness[].displays[].brightness": number;

    "search[].priority": id<"search[].priority[]">[];
    "search[].priority[]": SearchPriorityRule;
    "search[].priority[].update": SearchPriorityRulePatch;
    "search[].priority[].delete": boolean;
    "search[].priority.create": SearchPriorityRuleInput;

    "search[].alias": id<"search[].alias[]">[];
    "search[].alias[]": SearchAlias;
    "search[].alias[].update": SearchAliasPatch;
    "search[].alias[].delete": boolean;
    "search[].alias.create": SearchAliasInput;

    "search[].provider": id<"search[].provider[]">[];
    "search[].provider[]": SearchProviderDefinition;
    "search[].provider[].update": SearchProviderPatch;
    "search[].provider[].delete": boolean;
    "search[].provider[].search": SearchProviderSearchRequest;
    "search[].provider.create": SearchProviderInput;

    "search[].selection": SearchSelectionEvent;
    "search[].results": SearchApiResult;
    "search[].search": string | SearchApiRequest;
    "search[].select": SearchSelectRequest | number | string;
}
