import type { CpuInfo, CpuTopology, MemoryInfo, ProcessDetail, ProcessInfo } from "../../../src/sys_api/app_control";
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

export interface DesktopIdleEvent {
    /** 触发时的空闲整秒数；非空闲时为 0 */
    time: number;
    /** 配对触发此次事件的 idleTime promptId */
    id: string;
}

export interface DesktopIdleTimeInput {
    /** 空闲秒数阈值；<=0 取消该 promptId */
    t: number;
    /** 注册标识，触发时写入 desktop[].idle.id */
    promptId: string;
}

/** 在指定设备上发送一条新通知；`title` 必填，其余字段可选 */
export interface NotificationSendInput {
    title: string;
    content?: string;
    /** 默认 "MyDE" */
    appName?: string;
    /** 图标名、文件路径/URI、http(s) URL 或 data URL */
    appIcon?: string;
    /** 大图路径/URI、http(s) URL 或 data URL */
    image?: string;
    /** 毫秒；-1 用桌面默认超时，0 不自动过期 */
    expireTimeout?: number;
}

/**
 * 托盘菜单在 registry 里的形态。
 *
 * 本机菜单项带 `click`；远端菜单项只同步数据，点击通过 `tray[].set[].menuClick`
 * 回传到属主设备。`icon` 是解析好的可传输图标，远端不需要再调用 `iconUrl`。
 */
export type TrayMenuEntry = Omit<MenuItem, "click" | "iconUrl" | "children"> & {
    click?: () => void;
    iconUrl?: MenuItem["iconUrl"];
    icon?: string;
    children?: TrayMenuEntry[];
};

/**
 * 全层统一的 registry 键空间，raw / 统一状态视图 / 动作使用同一形状。
 *
 * key 是扁平字符串，Registry 按完整字符串存取，不是 JS 对象路径；点号只是命名约定，
 * 换成 UUID 语义也一样。一个 key 的值可以是 JS 对象，对象字段只属于 value 内部，
 * 不是独立 registry key；前缀相同的两个 key 之间也没有父子结构关系。
 *
 * 键模板里的 `[]` 是占位符，由 `Registry.buildVarId(template, ids)` 替换：
 * - 共享集合按设备放在顶层：`notification.<dev>.set`；item id 保持全局 `<deviceId>/<localId>`，
 *   所以 item key 设备段重复，如 `notification.devA.set.devA/42`；
 * - `*` 作为设备段可用于只读聚合访问：`notification.*.set`、`notification.*.set.devA/42`；
 * - 单设备命名空间在实体位置带 `<deviceId>`，子项不再重复带前缀。
 */
export interface RegistrySchema {
    "time[].hour": number;
    "time[].minute": number;
    "time[].second": number;
    "time[].year": number;
    "time[].month": number;
    "time[].day": number;
    "time[].weekday": number;

    "power.battery[]": number;
    "power.battery.charging[]": boolean;
    /** 是否存在用于第一条 L2 的电池；台式机等没有电池时为 false */
    "power.battery.present[]": boolean;
    "power[].lidClosed": boolean;
    "power.profile[]": string;
    "power.profiles[]": id<"power.profiles[][]">[];
    "power.profiles[][]": {
        name: string;
        label: string;
    };
    "power[].devices": id<"power[].devices[]">[];
    "power[].devices[]": {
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

    "wifi[].enabled": boolean;
    "wifi[].accessPoints": id<"wifi[].accessPoints[]">[];
    "wifi[].accessPoints[]": {
        ssid: string;
        connected: boolean;
    };

    "connect[].enabled": boolean;
    "connect[].id": string;
    "connect[].devices": id<"connect[].devices[]">[];
    "connect[].devices[]": {
        id: string;
        name: string;
        connected: boolean;
        remembered: boolean;
    };

    "blue[].power": boolean;
    "blue[].devices": id<"blue[].devices[]">[];
    "blue[].devices[]": {
        address: string;
        name: string;
        connected: boolean;
    };

    "notification[].set": id<"notification[].set[]">[];
    "notification[].set[]": {
        /** summary */
        title: string;
        /** body */
        content: string;
        id: string;
        sourceId?: number;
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
    "notification[].set[].delete": boolean;
    /** user 动作：在该设备发送一条新通知 */
    "notification[].send": NotificationSendInput;

    "media[].set": id<"media[].set[]">[];
    "media[].set[]": {
        title: string;
        /** 官方桌面转成 data URL（超过 512 KiB 会压缩）；http(s) 封面保持 URL */
        cover: string;
        artist: string[];
        duration: number;
    };
    "media[].set[].play": boolean;
    "media[].set[].next": boolean;
    "media[].set[].previous": boolean;
    "media[].set[].currentTime": number;

    "tray[].set": id<"tray[].set[]">[];
    "tray[].set[]": {
        /** 官方桌面写 registry 前转成可直接显示的 data URL */
        icon: string;
        title: string;
        itemIsMenu: boolean;
    };
    "tray[].set[].active": boolean;
    "tray[].set[].menu": TrayMenuEntry[];
    /** 远端菜单项点击：值是菜单 id，路由回属主设备 */
    "tray[].set[].menuClick": number;

    "volume[].outputs": id<"volume[].outputs[]">[];
    "volume[].outputs[]": {
        /** pactl id 的字符串形式；source / source-output 为负数 */
        id: string;
        name: string;
        description?: string;
        isDefault: boolean;
    };
    /** 状态观测兼动作：0-1 归一化音量 */
    "volume[].outputs[].volume": number;
    "volume[].outputs[].muted": boolean;
    "volume[].inputs": id<"volume[].inputs[]">[];
    "volume[].inputs[]": {
        id: string;
        name: string;
        description?: string;
        isDefault: boolean;
    };
    "volume[].inputs[].volume": number;
    "volume[].inputs[].muted": boolean;
    "volume[].streams": id<"volume[].streams[]">[];
    "volume[].streams[]": {
        id: string;
        name: string;
        pid?: number;
        type: "input" | "output";
        applicationName?: string;
        mediaClass?: string;
    };
    "volume[].streams[].volume": number;
    "volume[].streams[].muted": boolean;
    "volume[].output.default.muted": boolean;
    "volume[].input.default.muted": boolean;
    "volume[].output.default.volume": number;
    "volume[].input.default.volume": number;

    "app[].set": id<"app[].set[]">[];
    "app[].set[]": {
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
    "app[].set[].launch": boolean | string | { actionId?: string; args?: string[] };
    /** user 动作：重新扫描 .desktop */
    "app[].refresh": boolean;

    "display[].screens": id<"display[].screens[]">[];
    "display[].screens[]": {
        /** 当前 wrap 的下标；单屏时为 "0" */
        id: string;
        index: number;
        name: string;
        modes: { width: number; height: number; refreshRate: number }[];
        primary: boolean;
    };
    /** 当前分辨率（状态）；作为动作时传 {width,height,refreshRate?} 设置模式，不传 refreshRate 保留当前刷新率 */
    "display[].screens[].mode": { width: number; height: number; refreshRate?: number };
    /** 状态观测兼动作：当前刷新率 / 设置刷新率 Hz */
    "display[].screens[].refreshRate": number;

    /** 只读：已注册的空闲订阅 item id 列表（全局 `<dev>/<encodeURIComponent(promptId)>`）；由官方桌面写入并同步到互联设备 */
    "desktop[].idle": id<"desktop[].idle[]">[];
    /** 只读空闲订阅事件：item id 为 `<dev>/<encodeURIComponent(promptId)>`，非空闲时 time 为 0，每次空闲达到注册阈值时写入 {time: 空闲秒数, id: promptId}；由官方桌面写入并同步到互联设备 */
    "desktop[].idle[]": DesktopIdleEvent;
    /** user 动作：注册持久空闲触发。传 {t: 空闲秒数, promptId}，每次空闲达到 t 秒触发对应 desktop[].idle[] 项（id=promptId）；同一 promptId 覆盖，t<=0 取消该 promptId，null 清空全部 */
    "desktop[].idleTime": DesktopIdleTimeInput | null;
    /** 导航状态；只读 */
    "desktop[].state": DesktopState;
    "desktop[].virtualScreens": id<"desktop[].virtualScreens[]">[];
    "desktop[].virtualScreens[]": DesktopScreen;
    "desktop[].windows": id<"desktop[].windows[]">[];
    "desktop[].windows[]": DesktopWindow;
    "desktop[].windows[].focus": true;

    "clipboard[].set": id<"clipboard[].set[]">[];
    "clipboard[].set[]": {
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
    "clipboard[].set[].copy": boolean;
    "clipboard[].set[].delete": boolean;
    "clipboard[].clear": "clipboard" | "drag" | "all";

    "fingerprint[].devices": id<"fingerprint[].devices[]">[];
    "fingerprint[].devices[]": {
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
    "fingerprint[].verify": {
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
    "fingerprint[].verify.request": string;
    /** user 动作：结束该命名空间的申请；最后一个命名空间结束才释放设备 */
    "fingerprint[].verify.stop": string;
    /** user 动作：重新枚举设备 */
    "fingerprint[].refresh": boolean;

    "brightness[].displays": id<"brightness[].displays[]">[];
    "brightness[].displays[]": {
        name: string;
        kind: "backlight" | "ddc";
        writable: boolean;
    };
    "brightness[].displays[].brightness": number;

    /** 本机系统监控，不参与互联；默认约每秒采样一次 */
    "system[].time": number;
    "system[].uptime": number;
    "system[].cpu": CpuInfo;
    "system[].memory": MemoryInfo;
    "system[].topology": CpuTopology;
    /** 进程集合，item id 为 `<pid>-<startTime>`（startTime 区分 PID 复用） */
    "system[].processes": id<"system[].processes[]">[];
    "system[].processes[]": ProcessInfo;
    /** 进程补充信息；inspect 成功后写入，进程退出时移除 */
    "system[].processes[].detail": ProcessDetail | null;
    /** user 动作：true 读取一次进程详情写入 .detail */
    "system[].processes[].inspect": boolean;
    /** user 动作：true 结束该进程（SIGKILL） */
    "system[].processes[].kill": boolean;
    /** user 动作：true 结束该进程及其所有子进程（后序 SIGKILL） */
    "system[].processes[].killTree": boolean;
    /** user 动作：true 挂起该进程（SIGSTOP） */
    "system[].processes[].suspend": boolean;
    /** user 动作：true 恢复该进程（SIGCONT） */
    "system[].processes[].resume": boolean;
    /** user 动作：设置进程 nice 优先级 -20..19；当前值见进程项的 nice */
    "system[].processes[].priority": number;
    /** user 动作：设置进程 CPU 亲和度（允许的 CPU 编号列表）；当前值见 detail.affinity */
    "system[].processes[].affinity": number[];
    /** user 动作：true 立即刷新整机快照和 CPU 拓扑 */
    "system[].refresh": boolean;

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

export type UserRegistrySchema = RegistrySchema;
