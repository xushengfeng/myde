import type { AgentHost, AgentHostEndpoint } from "../../../src/sys_api/agent_host";
import { resolveActionWatchKeys } from "./agent_action_watch";
import type {
    AgentAutomationEvent,
    AgentEndpoint,
    AgentEvent,
    AgentEventsBatch,
    AgentInputUser,
    AgentMessageNotification,
    AgentStateEvent,
    AgentStateReader,
    AgentStatusState,
    HubGetResult,
    HubSubscribeResult,
    JsonRpcError,
    JsonRpcId,
    JsonRpcRequest,
    RegisterParams,
    RegisterResult,
} from "./agent_protocol";
import type { Hub } from "./hub";
import type { Registry } from "./registry";
import type { UserRegistrySchema } from "./registry_schema";

const MAX_MESSAGE_LENGTH = 100_000;
const MAX_HISTORY = 200;
const DEFAULT_BATCH_WINDOW_MS = 32;
const DEFAULT_MAX_BATCH_EVENTS = 256;
const DEFAULT_TEMP_TTL_MS = 3_000;
const DEFAULT_TEMP_MAX_EVENTS = 8;
const DEFAULT_TEMP_WINDOW_MS = 60_000;
const DEFAULT_TEMP_MAX_EVENTS_PER_WINDOW = 16;
const DEFAULT_TEMP_MAX_SUBSCRIPTIONS_PER_WINDOW = 6;

type AgentEventInput = Omit<AgentStateEvent, "seq" | "at"> | Omit<AgentAutomationEvent, "seq" | "at">;

interface TemporarySubscription {
    timer: ReturnType<typeof setTimeout>;
    maxEvents: number;
    sentEvents: number;
}

interface Subscription {
    id: string;
    key: string;
    unsubscribe: () => void;
    lastSent: HubGetResult;
    temporary?: TemporarySubscription;
}

interface TemporaryBudget {
    events: number[];
    subscriptions: number[];
}

export interface TemporarySubscriptionOptions {
    ttlMs?: number;
    maxEventsPerSubscription?: number;
    windowMs?: number;
    maxEventsPerWindow?: number;
    maxSubscriptionsPerWindow?: number;
}

export interface AgentServerOptions {
    host: AgentHost;
    hub: Hub;
    user: Registry<UserRegistrySchema>;
    deviceId: string;
    batchWindowMs?: number;
    maxBatchEvents?: number;
    maxMessageLength?: number;
    now?: () => number;
    temporarySubscription?: TemporarySubscriptionOptions;
}

export interface AgentServer {
    start(): Promise<AgentEndpoint>;
    close(): Promise<void>;
    endpoint(): AgentEndpoint | undefined;
    isConnected(): boolean;
    status(): AgentStatusState | "offline";
    submitUserInput(text: string, surface?: string): boolean;
    emitAutomation(text: string, keys: readonly string[]): void;
    messages(): readonly AgentMessageNotification[];
    inputs(): readonly AgentInputUser[];
    onMessage(callback: (message: AgentMessageNotification) => void): () => void;
    onInput(callback: (input: AgentInputUser) => void): () => void;
    onStatus(callback: (status: AgentStatusState | "offline") => void): () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b || a === null || b === null) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!sameValue(a[i], b[i])) return false;
        }
        return true;
    }
    if (isRecord(a) && isRecord(b)) {
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length) return false;
        for (const key of aKeys) {
            if (!Object.hasOwn(b, key)) return false;
            if (!sameValue(a[key], b[key])) return false;
        }
        return true;
    }
    return false;
}

function sameState(a: HubGetResult, b: HubGetResult): boolean {
    if (a.exists !== b.exists) return false;
    if (!a.exists) return true;
    return sameValue(a.value, b.value);
}

function stateResult(value: unknown, exists: boolean): HubGetResult {
    return exists ? { exists: true, value } : { exists: false };
}

function jsonClone<T>(value: T): T {
    try {
        return JSON.parse(JSON.stringify(value)) as T;
    } catch {
        return value;
    }
}

function randomId(): string {
    const webCrypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    if (webCrypto?.randomUUID) return webCrypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function patternMatches(pattern: string, key: string): boolean {
    if (!pattern.includes("*")) return pattern === key;
    const escaped = pattern
        .split("*")
        .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${escaped}$`).test(key);
}

class RpcFailure extends Error {
    constructor(
        readonly code: number,
        message: string,
        readonly data?: unknown,
    ) {
        super(message);
    }
}

export function createAgentServer(options: AgentServerOptions): AgentServer {
    const now = options.now ?? Date.now;
    const batchWindowMs = Math.max(0, options.batchWindowMs ?? DEFAULT_BATCH_WINDOW_MS);
    const maxBatchEvents = Math.max(1, options.maxBatchEvents ?? DEFAULT_MAX_BATCH_EVENTS);
    const maxMessageLength = options.maxMessageLength ?? MAX_MESSAGE_LENGTH;
    const positiveNumber = (value: number | undefined, fallback: number) =>
        typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
    const tempConfig = {
        ttlMs: positiveNumber(options.temporarySubscription?.ttlMs, DEFAULT_TEMP_TTL_MS),
        maxEventsPerSubscription: Math.floor(
            positiveNumber(options.temporarySubscription?.maxEventsPerSubscription, DEFAULT_TEMP_MAX_EVENTS),
        ),
        windowMs: positiveNumber(options.temporarySubscription?.windowMs, DEFAULT_TEMP_WINDOW_MS),
        maxEventsPerWindow: Math.floor(
            positiveNumber(options.temporarySubscription?.maxEventsPerWindow, DEFAULT_TEMP_MAX_EVENTS_PER_WINDOW),
        ),
        maxSubscriptionsPerWindow: Math.floor(
            positiveNumber(
                options.temporarySubscription?.maxSubscriptionsPerWindow,
                DEFAULT_TEMP_MAX_SUBSCRIPTIONS_PER_WINDOW,
            ),
        ),
    };

    let endpoint: AgentEndpoint | undefined;
    let registered = false;
    let status: AgentStatusState | "offline" = "offline";
    let connectionSeq = 0;
    let started = false;
    let closed = false;
    let disposeScope: (() => void) | undefined;

    const subscriptions = new Map<string, Subscription>();
    const temporaryBudgets = new Map<string, TemporaryBudget>();
    const queue: AgentEvent[] = [];
    const stateQueue = new Map<string, AgentStateEvent>();
    let flushTimer: ReturnType<typeof setTimeout> | undefined;
    let batchId = 0;
    let eventSeq = 0;
    let subscriptionSeq = 0;
    let recheckPending = false;

    const messageHistory: AgentMessageNotification[] = [];
    const inputHistory: AgentInputUser[] = [];
    const messageListeners = new Set<(message: AgentMessageNotification) => void>();
    const inputListeners = new Set<(input: AgentInputUser) => void>();
    const statusListeners = new Set<(status: AgentStatusState | "offline") => void>();

    const readState: AgentStateReader = (key) => {
        try {
            if (!key.includes("*")) {
                const explain = options.hub.explain(key);
                const exists = explain.raw.has || explain.user.has || explain.store.has;
                return stateResult(explain.effective, exists);
            }
            if (!options.user.has(key)) return { exists: false };
            return stateResult(options.user.peek(key as never), true);
        } catch {
            return { exists: false };
        }
    };

    function setStatus(next: AgentStatusState | "offline") {
        if (status === next) return;
        status = next;
        for (const callback of [...statusListeners]) {
            try {
                callback(status);
            } catch (error) {
                console.error("agent: status listener failed", error);
            }
        }
    }

    function writeLine(payload: unknown) {
        options.host.sendLine(JSON.stringify(payload));
    }

    function sendResult(id: JsonRpcId, result: unknown) {
        writeLine({ jsonrpc: "2.0", id, result });
    }

    function sendError(id: JsonRpcId | undefined, error: JsonRpcError) {
        writeLine({ jsonrpc: "2.0", id: id ?? null, error });
    }

    function sendNotification(method: string, params?: unknown) {
        if (!registered) return;
        writeLine({ jsonrpc: "2.0", method, ...(params === undefined ? {} : { params }) });
    }

    function scheduleFlush() {
        if (flushTimer !== undefined) return;
        flushTimer = setTimeout(() => {
            flushTimer = undefined;
            flush();
        }, batchWindowMs);
    }

    function clearFlushTimer() {
        if (flushTimer === undefined) return;
        clearTimeout(flushTimer);
        flushTimer = undefined;
    }

    function removeStateEvent(key: string) {
        const existing = stateQueue.get(key);
        if (!existing) return;
        stateQueue.delete(key);
        const index = queue.indexOf(existing);
        if (index >= 0) queue.splice(index, 1);
    }

    function queueStateEvent(subscription: Subscription, next: HubGetResult) {
        if (subscription.temporary) {
            const budget = temporaryBudgets.get(subscription.key);
            if (
                subscription.temporary.sentEvents >= subscription.temporary.maxEvents ||
                (budget && budget.events.length >= tempConfig.maxEventsPerWindow)
            ) {
                removeSubscription(subscription.id);
                return;
            }
        }
        const queueKey = `${subscription.id}\0${subscription.key}`;
        removeStateEvent(queueKey);
        eventSeq++;
        const event: AgentStateEvent = {
            kind: "state",
            subscriptionId: subscription.id,
            key: subscription.key,
            exists: next.exists,
            ...(next.exists ? { value: jsonClone(next.value) } : {}),
            ...(subscription.temporary ? { temporary: true } : {}),
            seq: eventSeq,
            at: now(),
        };
        stateQueue.set(queueKey, event);
        queue.push(event);
        scheduleFlush();
    }

    function refreshSubscription(subscription: Subscription) {
        const current = readState(subscription.key);
        if (sameState(current, subscription.lastSent)) {
            removeStateEvent(`${subscription.id}\0${subscription.key}`);
            return;
        }
        queueStateEvent(subscription, current);
    }

    function pruneTemporaryBudget(budget: TemporaryBudget, at: number) {
        const cutoff = at - tempConfig.windowMs;
        while (budget.events.length > 0 && budget.events[0] < cutoff) budget.events.shift();
        while (budget.subscriptions.length > 0 && budget.subscriptions[0] < cutoff) budget.subscriptions.shift();
    }

    function getTemporaryBudget(key: string, at: number): TemporaryBudget {
        let budget = temporaryBudgets.get(key);
        if (!budget) {
            budget = { events: [], subscriptions: [] };
            temporaryBudgets.set(key, budget);
        }
        pruneTemporaryBudget(budget, at);
        return budget;
    }

    function canCreateTemporarySubscription(key: string, at: number): boolean {
        const budget = getTemporaryBudget(key, at);
        return (
            budget.events.length < tempConfig.maxEventsPerWindow &&
            budget.subscriptions.length < tempConfig.maxSubscriptionsPerWindow
        );
    }

    function isKeySubscribed(key: string): boolean {
        for (const subscription of subscriptions.values()) {
            if (patternMatches(subscription.key, key)) return true;
        }
        return false;
    }

    function addSubscription(key: string, temporary: boolean, at: number): Subscription {
        const id = `s${++subscriptionSeq}`;
        const current = readState(key);
        const subscription: Subscription = {
            id,
            key,
            lastSent: jsonClone(current),
            unsubscribe: () => {},
        };
        subscription.unsubscribe = options.user.get(key as never).subscribe(() => {
            if (!subscriptions.has(id)) return;
            refreshSubscription(subscription);
        });
        if (temporary) {
            const timer = setTimeout(() => {
                if (subscriptions.has(id)) removeSubscription(id);
            }, tempConfig.ttlMs);
            timer.unref?.();
            subscription.temporary = {
                timer,
                maxEvents: tempConfig.maxEventsPerSubscription,
                sentEvents: 0,
            };
            getTemporaryBudget(key, at).subscriptions.push(at);
        }
        subscriptions.set(id, subscription);
        return subscription;
    }

    function createTemporarySubscriptions(actionKey: string) {
        const at = now();
        for (const key of resolveActionWatchKeys(actionKey)) {
            if (isKeySubscribed(key)) continue;
            if (!canCreateTemporarySubscription(key, at)) continue;
            if (!readState(key).exists) continue;
            addSubscription(key, true, at);
        }
    }

    function scheduleRecheckAll() {
        if (recheckPending) return;
        recheckPending = true;
        void Promise.resolve().then(() => {
            recheckPending = false;
            for (const subscription of [...subscriptions.values()]) {
                refreshSubscription(subscription);
            }
        });
    }

    function enqueueEvent(event: AgentEventInput) {
        if (!registered) return;
        const full = { ...event, seq: ++eventSeq, at: now() } as AgentEvent;
        queue.push(full);
        if (queue.length >= maxBatchEvents) {
            clearFlushTimer();
            flush();
            return;
        }
        scheduleFlush();
    }

    function flush() {
        clearFlushTimer();
        if (queue.length === 0) return;
        const events = queue.splice(0, queue.length);
        stateQueue.clear();
        if (!registered) return;
        const removeIds = new Set<string>();
        for (const event of events) {
            if (event.kind !== "state") continue;
            const subscription = subscriptions.get(event.subscriptionId);
            if (!subscription) continue;
            subscription.lastSent = event.exists ? { exists: true, value: event.value } : { exists: false };
            if (subscription.temporary) {
                subscription.temporary.sentEvents++;
                const budget = getTemporaryBudget(subscription.key, event.at);
                budget.events.push(event.at);
                if (
                    subscription.temporary.sentEvents >= subscription.temporary.maxEvents ||
                    budget.events.length >= tempConfig.maxEventsPerWindow
                ) {
                    removeIds.add(subscription.id);
                }
            }
        }
        batchId++;
        const batch: AgentEventsBatch = { batchId, events };
        sendNotification("events.batch", batch);
        for (const id of removeIds) removeSubscription(id);
    }

    function removeSubscription(id: string) {
        const subscription = subscriptions.get(id);
        if (!subscription) return;
        if (subscription.temporary) clearTimeout(subscription.temporary.timer);
        subscription.unsubscribe();
        subscriptions.delete(id);
        for (const key of [...stateQueue.keys()]) {
            if (!key.startsWith(`${id}\0`)) continue;
            removeStateEvent(key);
        }
    }

    function clearConnectionState() {
        for (const id of [...subscriptions.keys()]) removeSubscription(id);
        subscriptions.clear();
        temporaryBudgets.clear();
        stateQueue.clear();
        queue.length = 0;
        clearFlushTimer();
        recheckPending = false;
        registered = false;
    }

    function handleRequest(req: JsonRpcRequest): Promise<unknown> | unknown {
        const params = isRecord(req.params) ? req.params : {};
        if (req.method === "register") {
            if (registered) {
                throw new RpcFailure(-32001, "already registered", { code: "invalid-argument" });
            }
            const register = req.params as Partial<RegisterParams> | undefined;
            if (!isRecord(register)) throw new RpcFailure(-32602, "invalid register params");
            const current = endpoint;
            if (!current) throw new RpcFailure(-32000, "agent server not started");
            if (register.token !== current.token) {
                throw new RpcFailure(-32002, "invalid token", { code: "auth" });
            }
            if (register.protocolVersion !== current.protocolVersion) {
                throw new RpcFailure(-32003, "unsupported protocol version", {
                    code: "version",
                    supported: current.protocolVersion,
                });
            }
            const adapter = register.adapter;
            if (!isRecord(adapter) || typeof adapter.name !== "string" || !adapter.name) {
                throw new RpcFailure(-32602, "invalid adapter info", { code: "invalid-argument" });
            }
            registered = true;
            setStatus("idle");
            const result: RegisterResult = {
                connectionId: `agent-${++connectionSeq}`,
                protocolVersion: current.protocolVersion,
                desktop: { deviceId: options.deviceId },
            };
            return result;
        }
        if (!registered) {
            throw new RpcFailure(-32004, "adapter is not registered", { code: "not-registered" });
        }
        switch (req.method) {
            case "hub.get": {
                const key = params.key;
                if (typeof key !== "string" || !key) {
                    throw new RpcFailure(-32602, "key must be a non-empty string", { code: "invalid-argument" });
                }
                return jsonClone(readState(key));
            }
            case "hub.getAndSubscribe": {
                const key = params.key;
                if (typeof key !== "string" || !key) {
                    throw new RpcFailure(-32602, "key must be a non-empty string", { code: "invalid-argument" });
                }
                const current = readState(key);
                const subscription = addSubscription(key, false, now());
                const result: HubSubscribeResult = {
                    subscriptionId: subscription.id,
                    exists: current.exists,
                    ...(current.exists ? { value: jsonClone(current.value) } : {}),
                };
                return result;
            }
            case "hub.unsubscribe": {
                const id = params.subscriptionId;
                if (typeof id !== "string" || !id) {
                    throw new RpcFailure(-32602, "subscriptionId must be a string", { code: "invalid-argument" });
                }
                removeSubscription(id);
                return {};
            }
            case "hub.set": {
                const key = params.key;
                if (typeof key !== "string" || !key) {
                    throw new RpcFailure(-32602, "key must be a non-empty string", { code: "invalid-argument" });
                }
                const actionKey = options.user.resolveActionKey(key);
                if (!actionKey) {
                    throw new RpcFailure(-32010, `key has no action: ${key}`, {
                        code: "read-only",
                        key,
                    });
                }
                createTemporarySubscriptions(actionKey);
                void options.user.invokeAction(key, params.value, "ai");
                return { accepted: true };
            }
            default:
                throw new RpcFailure(-32601, `method not found: ${req.method}`);
        }
    }

    function handleNotification(method: string, params: unknown) {
        if (!registered) return;
        if (method === "status") {
            if (!isRecord(params)) return;
            if (params.state === "busy" || params.state === "idle") setStatus(params.state);
            return;
        }
        if (method === "message") {
            if (!isRecord(params) || typeof params.text !== "string") return;
            const text = params.text.slice(0, maxMessageLength);
            const kind = params.kind === "report" ? "report" : "reply";
            const message: AgentMessageNotification = {
                id: typeof params.id === "string" && params.id ? params.id : randomId(),
                kind,
                text,
                format: "markdown",
                ...(typeof params.conversationId === "string" ? { conversationId: params.conversationId } : {}),
                ...(typeof params.replyTo === "string" ? { replyTo: params.replyTo } : {}),
                at: typeof params.at === "number" ? params.at : now(),
            };
            messageHistory.push(message);
            if (messageHistory.length > MAX_HISTORY) messageHistory.shift();
            for (const callback of [...messageListeners]) {
                try {
                    callback(message);
                } catch (error) {
                    console.error("agent: message listener failed", error);
                }
            }
        }
    }

    function handleLine(line: string) {
        if (!line.trim()) return;
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch {
            sendError(undefined, { code: -32700, message: "parse error" });
            return;
        }
        if (!isRecord(parsed) || parsed.jsonrpc !== "2.0" || typeof parsed.method !== "string") {
            sendError(undefined, { code: -32600, message: "invalid request" });
            return;
        }
        const hasId = Object.hasOwn(parsed, "id");
        if (!hasId) {
            handleNotification(parsed.method, parsed.params);
            return;
        }
        const id = parsed.id as JsonRpcId;
        const request = parsed as unknown as JsonRpcRequest;
        let outcome: Promise<unknown> | unknown;
        try {
            outcome = handleRequest(request);
        } catch (error) {
            reportRequestError(id, error);
            return;
        }
        Promise.resolve(outcome).then(
            (result) => sendResult(id, result),
            (error: unknown) => reportRequestError(id, error),
        );
    }

    function reportRequestError(id: JsonRpcId, error: unknown) {
        if (error instanceof RpcFailure) {
            sendError(id, {
                code: error.code,
                message: error.message,
                ...(error.data ? { data: error.data } : {}),
            });
        } else {
            sendError(id, { code: -32603, message: error instanceof Error ? error.message : String(error) });
        }
    }

    const unsubscribeLine = options.host.onLine((line) => handleLine(line));
    const unsubscribeConnect = options.host.onConnect(() => {
        registered = false;
    });
    const unsubscribeDisconnect = options.host.onDisconnect(() => {
        clearConnectionState();
        setStatus("offline");
    });

    async function start(): Promise<AgentEndpoint> {
        if (closed) throw new Error("agent server closed");
        if (started && endpoint) return endpoint;
        const startedEndpoint: AgentHostEndpoint = await options.host.start();
        endpoint = startedEndpoint;
        const scope = options.hub.scope(`agent.gateway.${randomId().slice(0, 8)}`, {
            reads: ["raw.*", "user.*", "store.*"],
        });
        for (const pattern of ["raw.*", "user.*", "store.*"]) {
            scope.on(pattern, () => {
                if (subscriptions.size === 0) return;
                scheduleRecheckAll();
            });
        }
        disposeScope = () => scope.dispose();
        started = true;
        return endpoint;
    }

    async function close(): Promise<void> {
        if (closed) return;
        closed = true;
        unsubscribeLine();
        unsubscribeConnect();
        unsubscribeDisconnect();
        disposeScope?.();
        disposeScope = undefined;
        clearConnectionState();
        await options.host.close();
        setStatus("offline");
    }

    return {
        start,
        close,
        endpoint: () => endpoint,
        isConnected: () => registered && options.host.connected(),
        status: () => status,
        submitUserInput(text: string, surface?: string) {
            if (!registered) return false;
            const input: AgentInputUser = {
                id: `in-${randomId()}`,
                text,
                at: now(),
                ...(surface ? { surface } : {}),
            };
            inputHistory.push(input);
            if (inputHistory.length > MAX_HISTORY) inputHistory.shift();
            for (const callback of [...inputListeners]) {
                try {
                    callback(input);
                } catch (error) {
                    console.error("agent: input listener failed", error);
                }
            }
            sendNotification("input.user", input);
            return true;
        },
        emitAutomation(text: string, keys: readonly string[]) {
            if (!registered) return;
            const affected = [...new Set((keys ?? []).filter((key) => typeof key === "string" && key))];
            if (affected.length === 0) return;
            const relevant = affected.some((key) => isKeySubscribed(key));
            if (!relevant) return;
            enqueueEvent({ kind: "automation", text, keys: affected });
        },
        messages: () => messageHistory,
        inputs: () => inputHistory,
        onMessage(callback) {
            messageListeners.add(callback);
            return () => messageListeners.delete(callback);
        },
        onInput(callback) {
            inputListeners.add(callback);
            return () => inputListeners.delete(callback);
        },
        onStatus(callback) {
            statusListeners.add(callback);
            return () => statusListeners.delete(callback);
        },
    };
}
