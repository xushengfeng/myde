/** 官方桌面 AI agent 接入协议：Unix socket + NDJSON + JSON-RPC 2.0。 */

export const AGENT_PROTOCOL_VERSION = 1;

export interface AgentEndpoint {
    protocolVersion: number;
    socketPath: string;
    token: string;
    pid: number;
    deviceId: string;
    createdAt: number;
}

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
    jsonrpc: "2.0";
    id: JsonRpcId;
    method: string;
    params?: unknown;
}

export interface JsonRpcNotification {
    jsonrpc: "2.0";
    method: string;
    params?: unknown;
}

export interface JsonRpcError {
    code: number;
    message: string;
    data?: unknown;
}

export interface RegisterParams {
    protocolVersion: number;
    token: string;
    adapter: { name: string; version?: string };
    pid?: number;
    workspace?: string;
}

export interface RegisterResult {
    connectionId: string;
    protocolVersion: number;
    desktop: { deviceId: string };
}

export interface HubGetResult {
    exists: boolean;
    value?: unknown;
}

export interface HubSubscribeResult extends HubGetResult {
    subscriptionId: string;
}

export type AgentStatusState = "busy" | "idle";

export interface AgentStatusNotification {
    state: AgentStatusState;
}

export interface AgentMessageNotification {
    id: string;
    kind: "reply" | "report";
    text: string;
    format?: "markdown";
    conversationId?: string;
    replyTo?: string;
    at: number;
}

export interface AgentInputUser {
    id: string;
    text: string;
    at: number;
    conversationId?: string;
    surface?: string;
}

export type AgentEventKind = "state" | "automation";

export interface AgentStateEvent {
    kind: "state";
    subscriptionId: string;
    key: string;
    exists: boolean;
    value?: unknown;
    /** AI 操作后短时临时订阅触发的提醒，最终给 AI 时加标签 */
    temporary?: boolean;
    seq: number;
    at: number;
}

export interface AgentAutomationEvent {
    kind: "automation";
    text: string;
    /** 自动化影响到的 state key，adapter 用它判断是否与放行的值相关 */
    keys: string[];
    seq: number;
    at: number;
}

export type AgentEvent = AgentStateEvent | AgentAutomationEvent;

export interface AgentEventsBatch {
    batchId: number;
    events: AgentEvent[];
}

export type AgentStateReader = (key: string) => HubGetResult;

export interface AgentClientHandlers {
    onInputUser?: (input: AgentInputUser) => void;
    onEventsBatch?: (batch: AgentEventsBatch) => void;
}
