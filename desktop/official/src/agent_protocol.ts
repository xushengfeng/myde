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

export type AgentEventKind = "state" | "operation" | "result" | "automation";

export interface AgentStateEvent {
    kind: "state";
    subscriptionId: string;
    key: string;
    exists: boolean;
    value?: unknown;
    seq: number;
    at: number;
}

export interface AgentOperationEvent {
    kind: "operation";
    actor: string;
    key: string;
    value?: unknown;
    seq: number;
    at: number;
}

export interface AgentResultEvent {
    kind: "result";
    actor: string;
    key: string;
    ok: boolean;
    error?: string;
    seq: number;
    at: number;
}

export interface AgentAutomationEvent {
    kind: "automation";
    text: string;
    seq: number;
    at: number;
}

export type AgentEvent = AgentStateEvent | AgentOperationEvent | AgentResultEvent | AgentAutomationEvent;

export interface AgentEventsBatch {
    batchId: number;
    events: AgentEvent[];
}

export type AgentStateReader = (key: string) => HubGetResult;

export interface AgentClientHandlers {
    onInputUser?: (input: AgentInputUser) => void;
    onEventsBatch?: (batch: AgentEventsBatch) => void;
}
