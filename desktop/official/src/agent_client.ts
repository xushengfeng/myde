import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import {
    AGENT_PROTOCOL_VERSION,
    type AgentEndpoint,
    type AgentEventsBatch,
    type AgentInputUser,
    type AgentMessageNotification,
    type AgentStatusState,
    type HubGetResult,
    type HubSubscribeResult,
    type JsonRpcError,
    type JsonRpcId,
    type JsonRpcNotification,
    type RegisterParams,
    type RegisterResult,
} from "./agent_protocol";

export function defaultAgentDir(): string {
    const env = process.env;
    if (env.MYDE_AGENT_DIR) return env.MYDE_AGENT_DIR;
    return path.join(env.XDG_RUNTIME_DIR || os.tmpdir(), "myde", "agent");
}

export function readAgentEndpoint(dir = defaultAgentDir()): AgentEndpoint | undefined {
    try {
        const endpoint = JSON.parse(fs.readFileSync(path.join(dir, "endpoint.json"), "utf8")) as AgentEndpoint;
        if (!endpoint.socketPath || !endpoint.token) return undefined;
        return endpoint;
    } catch {
        return undefined;
    }
}

export interface AgentClientOptions {
    endpoint?: AgentEndpoint;
    dir?: string;
    adapter?: { name: string; version?: string };
    workspace?: string;
    timeoutMs?: number;
}

export interface AgentClient {
    readonly endpoint: AgentEndpoint;
    readonly registration: RegisterResult;
    request<T = unknown>(method: string, params?: unknown): Promise<T>;
    notify(method: string, params?: unknown): void;
    hubGet(key: string): Promise<HubGetResult>;
    hubGetAndSubscribe(key: string): Promise<HubSubscribeResult>;
    hubUnsubscribe(subscriptionId: string): Promise<void>;
    hubSet(key: string, value: unknown): Promise<unknown>;
    status(state: AgentStatusState): void;
    message(message: Partial<AgentMessageNotification> & { text: string }): void;
    onInputUser(callback: (input: AgentInputUser) => void): () => void;
    onEventsBatch(callback: (batch: AgentEventsBatch) => void): () => void;
    onNotification(method: string, callback: (params: unknown) => void): () => void;
    onClose(callback: () => void): () => void;
    close(): void;
}

class AgentRpcError extends Error {
    constructor(readonly rpc: JsonRpcError) {
        super(rpc.message);
    }
}

export async function connectAgentClient(options: AgentClientOptions = {}): Promise<AgentClient> {
    const endpoint = options.endpoint ?? readAgentEndpoint(options.dir);
    if (!endpoint) throw new Error("agent endpoint not found");
    const timeoutMs = options.timeoutMs ?? 10_000;
    const socket = net.createConnection(endpoint.socketPath);
    let buffer = "";
    let closed = false;
    let nextId = 1;
    const pending = new Map<
        JsonRpcId,
        { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
    >();
    const listeners = new Map<string, Set<(params: unknown) => void>>();
    const closeListeners = new Set<() => void>();

    function emit(method: string, params: unknown) {
        for (const callback of [...(listeners.get(method) ?? [])]) {
            try {
                callback(params);
            } catch (error) {
                console.error(`agent client: listener ${method} failed`, error);
            }
        }
    }

    function handleMessage(message: unknown) {
        if (typeof message !== "object" || message === null) return;
        if ("method" in message) {
            const notification = message as JsonRpcNotification;
            if (notification.method === "input.user") emit("input.user", notification.params);
            else if (notification.method === "events.batch") emit("events.batch", notification.params);
            else emit(notification.method, notification.params);
            return;
        }
        if ("id" in message && ("result" in message || "error" in message)) {
            const response = message as {
                id: JsonRpcId;
                result?: unknown;
                error?: JsonRpcError;
            };
            const entry = pending.get(response.id);
            if (!entry) return;
            pending.delete(response.id);
            clearTimeout(entry.timer);
            if (response.error) entry.reject(new AgentRpcError(response.error));
            else entry.resolve(response.result);
        }
    }

    const opened = new Promise<void>((resolve, reject) => {
        socket.once("connect", () => resolve());
        socket.once("error", (error) => reject(error));
    });
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf("\n");
        while (index >= 0) {
            const line = buffer.slice(0, index);
            buffer = buffer.slice(index + 1);
            if (line.endsWith("\r")) handleMessage(JSON.parse(line.slice(0, -1)));
            else if (line) handleMessage(JSON.parse(line));
            index = buffer.indexOf("\n");
        }
    });
    socket.on("error", (error) => {
        for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(error);
        }
        pending.clear();
    });
    socket.on("close", () => {
        closed = true;
        for (const entry of pending.values()) {
            clearTimeout(entry.timer);
            entry.reject(new Error("agent connection closed"));
        }
        pending.clear();
        for (const callback of [...closeListeners]) callback();
    });

    function request<T = unknown>(method: string, params?: unknown): Promise<T> {
        if (closed) return Promise.reject(new Error("agent connection closed"));
        const id = nextId++;
        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(new Error(`agent request timeout: ${method}`));
            }, timeoutMs);
            pending.set(id, {
                resolve: resolve as (value: unknown) => void,
                reject,
                timer,
            });
            socket.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
        });
    }

    function notify(method: string, params?: unknown) {
        if (closed) return;
        socket.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    }

    await opened;
    const registerParams: RegisterParams = {
        protocolVersion: AGENT_PROTOCOL_VERSION,
        token: endpoint.token,
        adapter: options.adapter ?? { name: "agent-client" },
        ...(options.workspace ? { workspace: options.workspace } : {}),
    };
    let registration: RegisterResult;
    try {
        registration = await request<RegisterResult>("register", registerParams);
    } catch (error) {
        socket.destroy();
        throw error;
    }

    const client: AgentClient = {
        endpoint,
        registration,
        request,
        notify,
        hubGet: (key) => request<HubGetResult>("hub.get", { key }),
        hubGetAndSubscribe: (key) => request<HubSubscribeResult>("hub.getAndSubscribe", { key }),
        hubUnsubscribe: (subscriptionId) => request<void>("hub.unsubscribe", { subscriptionId }),
        hubSet: (key, value) => request("hub.set", { key, value }),
        status: (state) => notify("status", { state }),
        message: (message) =>
            notify("message", {
                id: message.id,
                kind: message.kind ?? "reply",
                text: message.text,
                format: message.format ?? "markdown",
                ...(message.conversationId ? { conversationId: message.conversationId } : {}),
                ...(message.replyTo ? { replyTo: message.replyTo } : {}),
                at: message.at ?? Date.now(),
            }),
        onInputUser(callback) {
            const set = listeners.get("input.user") ?? new Set();
            set.add(callback as (params: unknown) => void);
            listeners.set("input.user", set);
            return () => set.delete(callback as (params: unknown) => void);
        },
        onEventsBatch(callback) {
            const set = listeners.get("events.batch") ?? new Set();
            set.add(callback as (params: unknown) => void);
            listeners.set("events.batch", set);
            return () => set.delete(callback as (params: unknown) => void);
        },
        onNotification(method, callback) {
            const set = listeners.get(method) ?? new Set();
            set.add(callback);
            listeners.set(method, set);
            return () => set.delete(callback);
        },
        onClose(callback) {
            closeListeners.add(callback);
            return () => closeListeners.delete(callback);
        },
        close() {
            if (closed) return;
            closed = true;
            socket.end();
            socket.destroy();
        },
    };
    return client;
}
