/**
 * myde 官方桌面 pi adapter（以 pi extension 形式加载）。
 *
 * 用法（推荐固定 session 的启动脚本）：
 *   ./desktop/official/agent/pi/start.sh
 *
 * extension 直接连接桌面的 agent socket；模型通过 hub_get / hub_set 等工具读写统一 key，
 * 桌面的用户操作、动作结果、自动策略描述和合并后的状态变化会作为可见上下文送给模型。
 * 这是单 session 的 personal AI 式 adapter：固定 session 目录、禁止运行中新建/切换/分叉会话，
 * 订阅的 key 随 session 保存，断线重连或重启后自动恢复订阅。
 */

import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import { type AgentClient, connectAgentClient, readAgentEndpoint } from "../../src/agent_client";
import type {
    AgentEndpoint,
    AgentEvent,
    AgentEventsBatch,
    AgentMessageNotification,
    AgentStatusState,
} from "../../src/agent_protocol";

const RECONNECT_MS = 2000;
const SYSTEM_PROMPT_MARKER = "<!-- myde-agent -->";
const STATE_ENTRY = "myde-pi-state";
const EVENT_FLUSH_URGENT_MS = 32;
const EVENT_FLUSH_IDLE_MS = 120;
const EVENT_FLUSH_BUSY_MS = 500;
const HIGH_FREQUENCY_KEY_PATTERNS = [/^time\.[^.]+\.second$/, /^media\.[^.]+\.set\..+\.currentTime$/];

interface PiMessageLike {
    role?: string;
    content?: unknown;
}

function extractText(message: PiMessageLike | undefined): string {
    if (!message) return "";
    const content = message.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    const parts: string[] = [];
    for (const part of content) {
        if (typeof part === "string") {
            parts.push(part);
        } else if (part && typeof part === "object" && (part as { type?: unknown }).type === "text") {
            const text = (part as { text?: unknown }).text;
            if (typeof text === "string") parts.push(text);
        }
    }
    return parts.join("");
}

function formatEventTime(at: number): string {
    const date = new Date(at);
    const pad = (value: number, width = 2) => String(value).padStart(width, "0");
    const offsetMinutes = -date.getTimezoneOffset();
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const absOffset = Math.abs(offsetMinutes);
    const timezone = `${sign}${pad(Math.floor(absOffset / 60))}:${pad(absOffset % 60)}`;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${timezone}`;
}

function isHighFrequencyKey(key: string): boolean {
    return HIGH_FREQUENCY_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

function formatBatch(events: AgentEvent[], batchIds: number[]): string {
    let hasHighFrequency = false;
    const lines = events.map((event) => {
        const time = `[${formatEventTime(event.at)}]`;
        if (event.kind === "state") {
            const high = isHighFrequencyKey(event.key);
            if (high) hasHighFrequency = true;
            return `${time}[state]${high ? "[高频]" : ""} sub=${event.subscriptionId} key=${event.key} exists=${event.exists} value=${JSON.stringify(event.value)}`;
        }
        if (event.kind === "operation") {
            return `${time}[operation] actor=${event.actor} key=${event.key} value=${JSON.stringify(event.value)}`;
        }
        if (event.kind === "result") {
            return `${time}[result] actor=${event.actor} key=${event.key} ok=${event.ok}${event.error ? ` error=${event.error}` : ""}`;
        }
        return `${time}[automation] ${event.text}`;
    });
    const batchLabel =
        batchIds.length === 0
            ? ""
            : batchIds.length === 1
              ? `#${batchIds[0]}`
              : `#${batchIds[0]}..${batchIds[batchIds.length - 1]}`;
    const hint = hasHighFrequency
        ? "\n提示：本次包含高频事件（time.<dev>.second 每秒更新，media...currentTime 播放时约 10Hz 更新）。若当前任务不需要持续跟踪，优先调用 hub_unsubscribe(subscriptionId) 取消对应订阅，避免后续事件不断触发回合（暂不支持策略过滤）。"
        : "";
    return `myde 桌面事件批次 ${batchLabel}（行首为桌面本地时间；无因果关系保证，结合当前状态自行判断）：\n${lines.join("\n")}${hint}`;
}

function systemPrompt(deviceId: string): string {
    return `${SYSTEM_PROMPT_MARKER}
你正在连接 myde 官方桌面。桌面已经把本机和互联设备聚合为统一的 key 空间（当前本机 deviceId: ${deviceId || "未知"}）：
- 使用工具 hub_get(key) 读取当前状态；hub_get_and_subscribe(key) 读取并订阅变化；hub_unsubscribe(subscriptionId) 取消订阅。
- 使用工具 hub_set(key, value) 提交动作/操作。工具返回 accepted 只表示桌面收到了操作，不代表执行成功，也不保证最终状态与操作一致。
- 事件会作为 user 触发的上下文消息到达：state 是合并后的当前状态变化（同一窗口内的中间状态已合并），operation 是用户或 AI 登记的操作，result 只在动作失败时出现（ok=false/error），成功不单独发 result，以 state 事件和 hub_get 为准；automation 是自动策略运行的文字描述。
- 每条事件行首带桌面本地时间戳 [YYYY-MM-DD HH:mm:ss.SSS±HH:MM]（含本地时区偏移）；state 事件带 sub=<subscriptionId>，可直接用于 hub_unsubscribe；高频 key 的 state 事件标记 [高频]。
- 没有 opId，操作和失败结果可能不是一一对应的：失败 result 可能是用户抢先操作、自动策略或其他操作产生的；automation 事件只是说明策略运行过，不指定它改了哪些 key。请结合上下文和状态自行判断。
- 高频 key：time.<dev>.second（每秒更新）、media.<dev>.set.<id>.currentTime（播放时约每 100ms 更新）。订阅前确认确有需要；如果事件频繁出现且当前任务不需要持续跟踪，直接调用 hub_unsubscribe(subscriptionId) 取消对应订阅，不要被高频事件拖入重复回合或反复回复（目前没有策略过滤）。
- key 中设备段可以用 * 只读聚合访问整个网络，例如 notification.*.set、media.*.set；* 只能用于读取/订阅，不能用 hub_set 写。
- 只有需要回应/报告用户时才调用普通文本回复；执行桌面操作通过 hub_set，不要假定操作会立刻在状态里体现。不需要为了查 key 去读 myde 源码或调用系统命令，下面的 key 规则已经足够。
- 必须优先使用 myde 工具（hub_get / hub_get_and_subscribe / hub_unsubscribe / hub_set）完成桌面状态读取和操作。只有这些工具确实无法完成、或缺少对应 key/能力时，才考虑底层系统能力；调用 bash/read/edit/write 等 pi 底层工具前，必须先用普通文本向用户说明需要做什么、为什么 hub 工具做不到并询问是否允许，等待用户明确同意后再调用。不要直接调用 gdbus、shell 或读取系统文件。

统一 key 规则：
1. 共享集合按设备放在顶层：<entity>.<dev>.<set>（notification/media/app/tray/clipboard 的 set；brightness 的 displays；power 的 devices）。
   - hub_get("notification.<dev>.set") 返回该集合的 item id 列表；item id 是全局 <deviceId>/<encodeURIComponent(localId)>，包含斜杠是正常的。
   - 集合项数据 key 是 <entity>.<dev>.<set>.<itemId>，设备段会重复，例如 power.<dev>.devices.<dev>/%2Forg%2F...%2Fbattery_BAT0。
   - 先用 hub_get("power.*.devices")、hub_get("brightness.*.displays") 等取 id 列表，再用列表里的完整 id 拼 item key。
2. 单设备命名空间在实体后插入设备段：<entity>.<dev>.<field>，列表项 key 以列表返回的 item id 拼在列表 key 后（如 wifi.<dev>.accessPoints.<ssid>、display.<dev>.screens.<id>、volume.<dev>.outputs.<id>）。
3. 集合项的动作挂在 item key 后：<itemKey><动作后缀>，用 hub_set 传参数；动作参数语义见下方值语义。

值语义（都是桌面直接提供给 UI 的当前有效值，按字面语义使用，不要自行用其他数据改写或推翻；即使认为与底层系统状态不一致，也以 hub 返回值为准；缺少所需信息时说明限制并按规则询问用户是否允许调用底层）：
- time.<dev>.hour/minute/second（0-23/0-59/0-59）、year/month(1-12)/day/weekday(0=周日) 为本地时间，只读；其中 time.<dev>.second 每秒变化，属于高频 key。
- power.battery.<dev> 是主电池电量百分比 0-100；power.battery.present.<dev> 表示是否存在主电池；power.battery.charging.<dev> 表示是否正在充电（true=充电中，false=未充电，含已充满、未接电源等，与桌面电池弹窗的“充电中/未充电”一致）。
- power.profile.<dev> 是当前性能模式 id，值见 power.profiles.<dev>（如 power-saver / balanced / performance，对应静音/平衡/性能）；hub_set 该 key 为目标模式 id。power.profiles.<dev> 返回可用模式 item id 列表，项为 {name,label}。
- power.<dev>.devices 是设备 item id 列表；项为 {name, percentage(0-100), status(Charging/Discharging/Empty/Fully charged/Pending charge/Pending discharge/Unknown), type(Battery/Line Power/UPS 等), online(仅 Line Power：是否接通市电), path, primary(是否主电池), deviceId}；非电池设备 percentage 可能为 0、status 可能为 Unknown；该列表只读。
- wifi.<dev>.enabled 为 Wi-Fi 开关 bool，hub_set bool 切换；wifi.<dev>.accessPoints 为已保存/当前连接的网络 item id 列表，项为 {ssid, connected}，只读。
- connect.<dev>.enabled 为互联总开关 bool，hub_set 切换；connect.<dev>.id 是本机互联 id；connect.<dev>.devices 项为 {id, name, connected, remembered}，只读。
- blue.<dev>.power 为蓝牙开关 bool，hub_set 切换；blue.<dev>.devices 项为 {address, name, connected}，只读。
- notification.<dev>.set 项字段 title/content 文本、id 全局 id/sourceId、appName、appIcon/image 可直接显示的图片、actions 动作名列表、expireTimeout、replacesId、closed、reason（0 活动/1 超时/2 用户关闭/3 CloseNotification）、time(毫秒时间戳)；动作 .delete 传 true 关闭删除。
- media.<dev>.set 项字段 title、artist 字符串数组、cover 图片 URL/data URL、duration 时长秒；动作 .play 传 true 播放/false 暂停，.next/.previous 传 true，.currentTime 传跳转秒数；<itemKey>.currentTime 同时是当前播放进度状态（播放时约每 100ms 更新，属于高频 key）。
- app.<dev>.set 项字段 desktopFile/name/nameLocal/comment/commentLocal/icon/exec/env/actions 快捷动作列表；动作 .launch 传 true 启动应用本身，传字符串启动 actions 中对应 id 的动作；app.<dev>.refresh 传 true 重新扫描应用列表。
- tray.<dev>.set 项字段 icon/title/itemIsMenu；.menu 是只读菜单项数组（id/type/label/enabled/visible/shortcut/toggleType/toggleState/children）；动作 .active 传 true 触发点击，.menuClick 传菜单项数字 id 点击该菜单项。
- clipboard.<dev>.set 项字段 id/mimes/text/appid/seat/time/kind(clipboard 或 drag)/size/origin；动作 .copy 传 true 复制该项，.delete 传 true 删除该项；clipboard.<dev>.clear 传 clipboard/drag/all 清空对应历史。
- brightness.<dev>.displays 项为 {name, kind(backlight 或 ddc), writable}；item key + .brightness 是 0-100 亮度百分比（读值），动作 key 同样是 <itemKey>.brightness，传 0-100 数值设置亮度。
- display.<dev>.screens 项为 {id, index, name, width, height, refreshRate, modes:[{width,height,refreshRate}], primary}；动作 .setMode 传 {width,height,refreshRate?}，.setRefreshRate 传 Hz 数值。
- volume.<dev>.outputs/inputs/streams 项为 {id,name,description?,isDefault,volume,muted}（streams 另有 type、pid、applicationName、mediaClass 等）；volume 是 0-1 归一化值，不是百分比；动作 .setVolume 传 0-1 数值，.setMuted 传 bool。默认设备状态在 volume.<dev>.output.default.volume/muted、volume.<dev>.input.default.volume/muted；对应动作后缀 .setVolume/.setMuted。
- fingerprint.<dev>.devices 项为 {id,path,name,scanType,numEnrollStages,enrolledFingers,fingerPresent,fingerNeeded,claimed,default}；fingerprint.<dev>.verify 为当前验证会话 {state, match, done, hint, error?, active, owners, reason?, ...}，state 为 idle/starting/verifying/matched/failed/done/unavailable；动作 .verify.request/.verify.stop 传命名空间字符串（申请/释放验证租约，同名重复申请只续期），.refresh 传 true 重新枚举设备。

桌面是 key 的权威来源，不确定时先用 hub_get 读取（不存在返回 exists=false）；动作效果以 state 事件和 hub_get 为准，动作失败会通过 result 事件通知。
`;
}

export default function (pi: ExtensionAPI) {
    let client: AgentClient | undefined;
    let endpoint: AgentEndpoint | undefined;
    let closed = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let agentBusy = false;
    let lastTrigger: "reply" | "report" = "reply";
    let sessionStarted = false;
    /** 模型要求订阅的 key；按 session 持久化，重连/重启后自动恢复 */
    const desiredKeys = new Set<string>();
    const keyToSubscription = new Map<string, string>();
    const subscriptionToKey = new Map<string, string>();
    /** 暂存待发送事件：state 按 (subscriptionId,key) 只留最终值，其他事件按顺序保留 */
    let pendingEvents: AgentEvent[] = [];
    let pendingBatchIds: number[] = [];
    let pendingEventTimer: ReturnType<typeof setTimeout> | undefined;

    function clearPendingEvents() {
        if (pendingEventTimer !== undefined) clearTimeout(pendingEventTimer);
        pendingEventTimer = undefined;
        pendingEvents = [];
        pendingBatchIds = [];
    }

    function mergePendingEvent(event: AgentEvent) {
        if (event.kind === "state") {
            const index = pendingEvents.findIndex(
                (existing) =>
                    existing.kind === "state" &&
                    existing.subscriptionId === event.subscriptionId &&
                    existing.key === event.key,
            );
            if (index >= 0) pendingEvents.splice(index, 1);
        }
        pendingEvents.push(event);
    }

    function flushPendingEvents() {
        if (pendingEvents.length === 0) return;
        const events = pendingEvents;
        const batchIds = pendingBatchIds;
        pendingEvents = [];
        pendingBatchIds = [];
        lastTrigger = "report";
        notifyModel(formatBatch(events, batchIds));
    }

    function schedulePendingFlush() {
        const urgent = pendingEvents.some((event) => event.kind !== "state");
        if (pendingEventTimer !== undefined) {
            if (!urgent) return;
            clearTimeout(pendingEventTimer);
            pendingEventTimer = setTimeout(() => {
                pendingEventTimer = undefined;
                flushPendingEvents();
            }, EVENT_FLUSH_URGENT_MS);
            return;
        }
        const delay = urgent ? EVENT_FLUSH_URGENT_MS : agentBusy ? EVENT_FLUSH_BUSY_MS : EVENT_FLUSH_IDLE_MS;
        pendingEventTimer = setTimeout(() => {
            pendingEventTimer = undefined;
            flushPendingEvents();
        }, delay);
    }

    function persistState() {
        try {
            pi.appendEntry(STATE_ENTRY, { keys: [...desiredKeys] });
        } catch (error) {
            console.warn("[myde-pi] 保存订阅状态失败:", error);
        }
    }

    async function resubscribeAll() {
        const active = client;
        if (!active || !sessionStarted || desiredKeys.size === 0) return;
        keyToSubscription.clear();
        subscriptionToKey.clear();
        for (const key of desiredKeys) {
            if (client !== active) return;
            try {
                const result = await active.hubGetAndSubscribe(key);
                if (client !== active) return;
                keyToSubscription.set(key, result.subscriptionId);
                subscriptionToKey.set(result.subscriptionId, key);
            } catch (error) {
                console.warn(`[myde-pi] 恢复订阅 ${key} 失败:`, error instanceof Error ? error.message : String(error));
            }
        }
    }

    function snapshot(): AgentClient | undefined {
        if (!client) {
            console.warn("[myde-pi] 未连接桌面 agent socket，请先启动 myde 官方桌面");
        }
        return client;
    }

    function notifyModel(text: string) {
        if (!client) return;
        try {
            pi.sendMessage(
                {
                    customType: "myde-events",
                    content: text,
                    display: true,
                },
                {
                    triggerTurn: true,
                    deliverAs: agentBusy ? "steer" : "followUp",
                },
            );
        } catch (error) {
            console.warn("[myde-pi] 发送事件上下文失败:", error);
        }
    }

    function handleEvents(batch: AgentEventsBatch) {
        if (!batch.events.length) return;
        pendingBatchIds.push(batch.batchId);
        for (const event of batch.events) mergePendingEvent(event);
        schedulePendingFlush();
    }

    function handleInput(text: string) {
        lastTrigger = "reply";
        try {
            if (agentBusy) pi.sendUserMessage(text, { deliverAs: "steer" });
            else pi.sendUserMessage(text);
        } catch (error) {
            console.warn("[myde-pi] 转发用户输入失败:", error);
        }
    }

    function updateStatus(state: AgentStatusState) {
        client?.status(state);
    }

    async function connectOnce(): Promise<boolean> {
        if (closed || client) return Boolean(client);
        const ep = readAgentEndpoint();
        if (!ep) return false;
        try {
            const connected = await connectAgentClient({
                endpoint: ep,
                adapter: { name: "pi", version: "0.1.0" },
                workspace: process.cwd(),
            });
            if (closed) {
                connected.close();
                return false;
            }
            client = connected;
            endpoint = ep;
            connected.onInputUser((input) => handleInput(input.text));
            connected.onEventsBatch(handleEvents);
            connected.onClose(() => {
                if (client !== connected) return;
                client = undefined;
                agentBusy = false;
                clearPendingEvents();
                keyToSubscription.clear();
                subscriptionToKey.clear();
                scheduleReconnect();
            });
            connected.status(agentBusy ? "busy" : "idle");
            void resubscribeAll();
            return true;
        } catch (error) {
            console.warn("[myde-pi] 连接桌面失败:", error instanceof Error ? error.message : String(error));
            return false;
        }
    }

    function scheduleReconnect() {
        if (closed || client || reconnectTimer !== undefined) return;
        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined;
            void connectOnce().then((connected) => {
                if (!connected) scheduleReconnect();
            });
        }, RECONNECT_MS);
    }

    void connectOnce().then((connected) => {
        if (!connected) scheduleReconnect();
    });

    pi.on("before_agent_start", async (event) => {
        if (event.systemPrompt.includes(SYSTEM_PROMPT_MARKER)) return;
        const deviceId = client?.registration.desktop.deviceId ?? endpoint?.deviceId ?? "";
        return { systemPrompt: `${event.systemPrompt}\n\n${systemPrompt(deviceId)}` };
    });

    pi.on("agent_start", () => {
        agentBusy = true;
        updateStatus("busy");
    });

    pi.on("agent_end", (event) => {
        agentBusy = false;
        updateStatus("idle");
        const messages = (event as { messages?: PiMessageLike[] }).messages ?? [];
        for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (message?.role !== "assistant") continue;
            const text = extractText(message).trim();
            if (!text) continue;
            const notification: AgentMessageNotification = {
                id: `pi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                kind: lastTrigger,
                text,
                format: "markdown",
                at: Date.now(),
            };
            client?.message(notification);
            break;
        }
    });

    pi.on("session_start", (_event, ctx) => {
        sessionStarted = true;
        const entries = ctx.sessionManager.getEntries() as Array<{
            type?: string;
            customType?: string;
            data?: unknown;
        }>;
        for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry?.type !== "custom" || entry.customType !== STATE_ENTRY) continue;
            const keys = (entry.data as { keys?: unknown } | undefined)?.keys;
            if (Array.isArray(keys)) {
                desiredKeys.clear();
                for (const key of keys) {
                    if (typeof key === "string" && key) desiredKeys.add(key);
                }
            }
            break;
        }
        void resubscribeAll();
    });

    // 单 session：桌面 AI 的上下文只有一个线性会话；新建、切换、分叉、树导航都拒绝。
    // 上下文压缩仍允许，因为还是同一个 session。
    pi.on("session_before_switch", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许新建或切换会话", "warning");
        return { cancel: true };
    });

    pi.on("session_before_fork", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许分叉或克隆会话", "warning");
        return { cancel: true };
    });

    pi.on("session_before_tree", (_event, ctx) => {
        if (ctx.hasUI) ctx.ui.notify("myde 单会话模式不允许切换会话树", "warning");
        return { cancel: true };
    });

    pi.on("session_shutdown", () => {
        closed = true;
        sessionStarted = false;
        if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
        reconnectTimer = undefined;
        clearPendingEvents();
        keyToSubscription.clear();
        subscriptionToKey.clear();
        client?.close();
        client = undefined;
    });

    pi.registerTool({
        name: "hub_get",
        label: "MyDE Hub Get",
        description: "读取 myde 桌面统一 key 空间的当前值。支持设备通配符聚合，例如 notification.*.set。",
        promptSnippet: "读取 myde 桌面状态 key 的当前值",
        promptGuidelines: ["使用 hub_get 读取 myde 桌面的状态；key 不存在时返回 exists=false。"],
        parameters: Type.Object({
            key: Type.String({ description: "myde 统一 key，例如 power.profile.<deviceId> 或 notification.*.set" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const result = await active.hubGet(params.key);
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_get 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_get_and_subscribe",
        label: "MyDE Hub Subscribe",
        description: "读取 myde 桌面 key 当前值并订阅后续状态变化；变化会以事件上下文消息送达。",
        promptSnippet: "订阅 myde 桌面状态 key 的变化",
        promptGuidelines: [
            "需要在后台持续关注某个状态（通知、媒体、电量、Wi-Fi 等）时使用 hub_get_and_subscribe。",
            "订阅 key 支持 notification.*.set 这类跨设备聚合通配符。",
            "避免订阅 time.<dev>.second、media.<dev>.set.<id>.currentTime 等高频 key；若必须订阅且事件频繁出现，及时用 hub_unsubscribe 取消。",
        ],
        parameters: Type.Object({
            key: Type.String({ description: "要订阅的 myde 统一 key" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const oldId = keyToSubscription.get(params.key);
                if (oldId) {
                    await active.hubUnsubscribe(oldId).catch(() => {});
                    keyToSubscription.delete(params.key);
                    subscriptionToKey.delete(oldId);
                }
                const result = await active.hubGetAndSubscribe(params.key);
                desiredKeys.add(params.key);
                keyToSubscription.set(params.key, result.subscriptionId);
                subscriptionToKey.set(result.subscriptionId, params.key);
                persistState();
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_get_and_subscribe 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_unsubscribe",
        label: "MyDE Hub Unsubscribe",
        description: "取消一个 myde 状态订阅。",
        promptSnippet: "取消 myde 状态订阅",
        promptGuidelines: [
            "不再需要某个状态事件时，或高频事件持续触发且当前任务不需要时，使用 hub_unsubscribe 取消订阅。",
        ],
        parameters: Type.Object({
            subscriptionId: Type.String({ description: "hub_get_and_subscribe 返回的 subscriptionId" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                await active.hubUnsubscribe(params.subscriptionId);
                const key = subscriptionToKey.get(params.subscriptionId);
                if (key) {
                    subscriptionToKey.delete(params.subscriptionId);
                    keyToSubscription.delete(key);
                    desiredKeys.delete(key);
                    persistState();
                }
                return { content: [{ type: "text", text: JSON.stringify({ ok: true }) }], details: { ok: true } };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_unsubscribe 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });

    pi.registerTool({
        name: "hub_set",
        label: "MyDE Hub Set",
        description:
            "向 myde 桌面提交一个动作/意图。返回 accepted 只表示桌面收到操作，结果通过事件观察，不保证与操作一一对应。",
        promptSnippet: "提交 myde 桌面动作或意图",
        promptGuidelines: [
            "执行桌面动作（如打开应用、删除通知、播放控制、设置性能模式）使用 hub_set。",
            "hub_set 返回 accepted 不代表成功；不要等待与之一一对应的状态变化，结合后续 state 事件、hub_get 和失败 result 判断。",
        ],
        parameters: Type.Object({
            key: Type.String({ description: "动作或意图 key，例如 notification.<dev>.set.<id>.delete" }),
            value: Type.Any({ description: "动作参数，例如 true、字符串、数字或对象" }),
        }),
        async execute(_toolCallId, params) {
            const active = snapshot();
            if (!active) {
                return { content: [{ type: "text", text: "未连接 myde 桌面" }], details: { ok: false } };
            }
            try {
                const result = await active.hubSet(params.key, params.value);
                return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `hub_set 失败：${error instanceof Error ? error.message : String(error)}`,
                        },
                    ],
                    details: { ok: false },
                };
            }
        },
    });
}
