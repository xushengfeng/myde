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
    AgentEventsBatch,
    AgentMessageNotification,
    AgentStatusState,
} from "../../src/agent_protocol";

const RECONNECT_MS = 2000;
const SYSTEM_PROMPT_MARKER = "<!-- myde-agent -->";
const STATE_ENTRY = "myde-pi-state";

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

function formatBatch(batch: AgentEventsBatch): string {
    const lines = batch.events.map((event) => {
        if (event.kind === "state") {
            return `[state] key=${event.key} exists=${event.exists} value=${JSON.stringify(event.value)}`;
        }
        if (event.kind === "operation") {
            return `[operation] actor=${event.actor} key=${event.key} value=${JSON.stringify(event.value)}`;
        }
        if (event.kind === "result") {
            return `[result] actor=${event.actor} key=${event.key} ok=${event.ok}${event.error ? ` error=${event.error}` : ""}`;
        }
        return `[automation] ${event.text}`;
    });
    return `myde 桌面事件批次 #${batch.batchId}（无因果关系保证，结合当前状态自行判断）：\n${lines.join("\n")}`;
}

function systemPrompt(deviceId: string): string {
    return `${SYSTEM_PROMPT_MARKER}
你正在连接 myde 官方桌面。桌面已经把本机和互联设备聚合为统一的 key 空间（当前本机 deviceId: ${deviceId || "未知"}）：
- 使用工具 hub_get(key) 读取当前状态；hub_get_and_subscribe(key) 读取并订阅变化；hub_unsubscribe(subscriptionId) 取消订阅。
- 使用工具 hub_set(key, value) 提交动作/操作。工具返回 accepted 只表示桌面收到了操作，不代表执行成功，也不保证最终状态与操作一致。
- 事件会作为 user 触发的上下文消息到达：state 是合并后的当前状态变化（同一窗口内的中间状态已合并），operation 是用户或 AI 登记的操作，result 是动作的执行结果，automation 是自动策略运行的文字描述。
- 没有 opId，操作和结果可能不是一一对应的：result 可能是用户抢先操作、自动策略或其他操作产生的；automation 事件只是说明策略运行过，不指定它改了哪些 key。请结合上下文和状态自行判断。
- key 中设备段可以用 * 只读聚合访问整个网络，例如 notification.*.set、media.*.set；具体 item/action 的 id 是全局 <deviceId>/<localId>。
- 常见 key：power.profile.<dev>、wifi.<dev>.enabled、notification.<dev>.set、media.<dev>.set、app.<dev>.set、tray.<dev>.set、clipboard.<dev>.set、brightness.<dev>.displays、power.<dev>.devices、connect.<dev>.enabled。可以用 notification.*.set、media.*.set 等直接看全网络聚合。
- 只有需要回应/报告用户时才调用普通文本回复；执行桌面操作通过 hub_set，不要假定操作会立刻在状态里体现。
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
        lastTrigger = "report";
        notifyModel(formatBatch(batch));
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
        promptGuidelines: ["不再需要某个状态事件时使用 hub_unsubscribe 取消订阅。"],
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
            "hub_set 返回 accepted 不代表成功；不要等待与之一一对应的状态变化，结合后续 result/state 事件判断。",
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
