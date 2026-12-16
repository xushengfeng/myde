import { isStateSettingAction, resolveActionWatchKeys } from "./agent_action_watch";
import type { Registry, RegistryActionContext, RegistryOperationOrigin } from "./registry";

/**
 * Hub 是桌面的状态观测与操作边界。
 *
 * - raw 是本机副作用 IO 的实际观测；
 * - view 是上层统一状态视图：本地 raw 观测镜像 + remote 层写入的远端副本；
 * - 操作意图在 remote 层之后、raw 执行之前汇合，由操作边界统一发布 intent；
 * - 不再有 store 层，也不在 hub 里保存业务/策略记忆。
 */

export type KeyPattern = string | RegExp;
export type OperationOrigin = RegistryOperationOrigin;

export interface HubLayer {
    get<T = unknown>(key: string): T | undefined;
    has(key: string): boolean;
    keys(): string[];
}

export type ObservationSource = "raw" | "remote" | "view";

export interface ObservationEvent {
    key: string;
    value: unknown;
    exists: boolean;
    source: ObservationSource;
    at: number;
}

export interface OperationIntent {
    seq: number;
    key: string;
    value: unknown;
    origin: OperationOrigin;
    /** 该操作 key 自身及可能影响的 state key */
    affectedKeys: string[];
    at: number;
}

export interface HubReadResult {
    exists: boolean;
    value?: unknown;
}

export interface HubOptions {
    /** 本机副作用 IO 的观测层 */
    raw: Registry<any>;
    /** 顶层统一状态视图（UI 读这里；本地 raw 镜像和远端副本写这里） */
    view: Registry<any>;
    /** 操作执行入口；动作回调注册在这里（可以与 view 是同一个 registry） */
    actions?: Registry<any>;
    now?: () => number;
}

export interface Hub {
    readonly raw: HubLayer;
    readonly view: HubLayer;
    get<T = unknown>(key: string): T | undefined;
    read(key: string): HubReadResult;
    /** remote 层把远端观测写入只读副本（不进 raw，不再广播） */
    applyRemote(key: string, value: unknown, exists?: boolean): void;
    operate(key: string, value: unknown, origin: OperationOrigin): Promise<boolean>;
    resolveActionKey(key: string): string | undefined;
    onObservation(pattern: KeyPattern, callback: (event: ObservationEvent) => void): () => void;
    /** 只订阅本机 raw 观测（互联广播用） */
    onRaw(pattern: KeyPattern, callback: (event: ObservationEvent) => void): () => void;
    onIntent(pattern: KeyPattern, callback: (intent: OperationIntent) => void): () => void;
    dispose(): void;
}

interface ObservationRoute {
    pattern: KeyPattern;
    rawOnly: boolean;
    callback: (event: ObservationEvent) => void;
}

interface IntentRoute {
    pattern: KeyPattern;
    callback: (intent: OperationIntent) => void;
}

const globCache = new Map<string, RegExp>();

function matchPattern(pattern: KeyPattern, key: string): boolean {
    if (pattern instanceof RegExp) {
        pattern.lastIndex = 0;
        return pattern.test(key);
    }
    let regexp = globCache.get(pattern);
    if (!regexp) {
        const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
        regexp = new RegExp(`^${escaped}$`);
        globCache.set(pattern, regexp);
    }
    return regexp.test(key);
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
    if (typeof a === "object" && typeof b === "object") {
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length) return false;
        for (const key of aKeys) {
            if (!Object.hasOwn(b, key)) return false;
            if (!sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) {
                return false;
            }
        }
        return true;
    }
    return false;
}

function isSame(a: unknown, b: unknown): boolean {
    return sameValue(a, b);
}

export function createHub(options: HubOptions): Hub {
    const rawReg = options.raw;
    const viewReg = options.view;
    const actionsReg = options.actions;
    const now = options.now ?? Date.now;

    let disposed = false;
    let suppressView = 0;
    let seq = 0;
    const lastRaw = new Map<string, unknown>();
    const observationRoutes: ObservationRoute[] = [];
    const intentRoutes: IntentRoute[] = [];

    interface PendingTask {
        run: () => Promise<boolean>;
        resolve: (ok: boolean) => void;
    }
    interface KeyExecutor {
        running: boolean;
        setPending?: PendingTask;
        queue: PendingTask[];
    }
    const executors = new Map<string, KeyExecutor>();

    function pumpExecutor(key: string, executor: KeyExecutor) {
        if (executor.running) return;
        let task: PendingTask | undefined;
        if (executor.setPending) {
            task = executor.setPending;
            executor.setPending = undefined;
        } else {
            task = executor.queue.shift();
        }
        if (!task) {
            executors.delete(key);
            return;
        }
        executor.running = true;
        let result: Promise<boolean>;
        try {
            result = Promise.resolve(task.run());
        } catch {
            result = Promise.resolve(false);
        }
        void result.then(
            (ok) => {
                executor.running = false;
                task.resolve(ok);
                pumpExecutor(key, executor);
            },
            () => {
                executor.running = false;
                task.resolve(false);
                pumpExecutor(key, executor);
            },
        );
    }

    function scheduleAction(key: string, mode: "set" | "command", run: () => Promise<boolean>): Promise<boolean> {
        return new Promise<boolean>((resolve) => {
            let executor = executors.get(key);
            if (!executor) {
                executor = { running: false, queue: [] };
                executors.set(key, executor);
            }
            const task: PendingTask = { run, resolve };
            if (mode === "set") {
                if (executor.setPending) executor.setPending.resolve(true);
                executor.setPending = task;
            } else {
                executor.queue.push(task);
            }
            pumpExecutor(key, executor);
        });
    }

    const rawLayer: HubLayer = {
        get: <T = unknown>(key: string) => rawReg.peek(key) as T | undefined,
        has: (key: string) => rawReg.has(key),
        keys: () => rawReg.keys(),
    };
    const viewLayer: HubLayer = {
        get: <T = unknown>(key: string) => viewReg.peek(key) as T | undefined,
        has: (key: string) => viewReg.has(key),
        keys: () => viewReg.keys(),
    };

    function writeViewSuppressed(key: string, value: unknown, exists: boolean): boolean {
        suppressView++;
        try {
            if (!exists || value === undefined) {
                if (!viewReg.has(key)) return false;
                (viewReg.deleteData as (id: string) => unknown)(key);
                return true;
            }
            if (viewReg.has(key) && isSame(viewReg.peek(key), value)) return false;
            (viewReg.setData as (id: string, data: unknown) => void)(key, value);
            return true;
        } finally {
            suppressView--;
        }
    }

    function emitObservation(event: ObservationEvent) {
        for (const route of [...observationRoutes]) {
            if (route.rawOnly && event.source !== "raw") continue;
            if (!matchPattern(route.pattern, event.key)) continue;
            try {
                route.callback(event);
            } catch (error) {
                console.error("hub: observation listener failed", error);
            }
        }
    }

    function publishObservation(key: string, value: unknown, source: ObservationSource) {
        if (disposed) return;
        emitObservation({
            key,
            value,
            exists: value !== undefined,
            source,
            at: now(),
        });
    }

    // 启动时把已有本机 raw 观测镜像到视图，不额外发出变更事件
    for (const key of rawReg.keys()) {
        const value = rawReg.peek(key);
        lastRaw.set(key, value);
        if (value === undefined) continue;
        writeViewSuppressed(key, value, true);
    }

    const unsubscribeRaw = rawReg.onAny((key, value) => {
        if (disposed) return;
        if (value === undefined) {
            if (lastRaw.has(key) && lastRaw.get(key) === undefined) {
                // 仍确保视图删除；无变化不重复通知
                writeViewSuppressed(key, undefined, false);
                return;
            }
            lastRaw.set(key, undefined);
            writeViewSuppressed(key, undefined, false);
            publishObservation(key, undefined, "raw");
            return;
        }
        if (lastRaw.has(key) && isSame(lastRaw.get(key), value)) return;
        lastRaw.set(key, value);
        writeViewSuppressed(key, value, true);
        publishObservation(key, value, "raw");
    });

    const unsubscribeView = viewReg.onAny((key, value) => {
        if (disposed || suppressView > 0) return;
        publishObservation(key, value, "view");
    });

    function applyRemote(key: string, value: unknown, exists = true) {
        if (disposed) return;
        const nextExists = exists && value !== undefined;
        const changed = writeViewSuppressed(key, value, nextExists);
        if (!changed && nextExists) return;
        if (!changed && !nextExists && !viewReg.has(key)) {
            // 删除本来就不存在也保留通知语义（断开/删除清理）
            publishObservation(key, undefined, "remote");
            return;
        }
        publishObservation(key, nextExists ? value : undefined, "remote");
    }

    function read(key: string): HubReadResult {
        if (key.includes("*")) {
            if (!viewReg.has(key)) return { exists: false };
            return { exists: true, value: viewReg.peek(key) };
        }
        if (viewReg.has(key)) return { exists: true, value: viewReg.peek(key) };
        if (rawReg.has(key)) return { exists: true, value: rawReg.peek(key) };
        return { exists: false };
    }

    function originFromContext(context: RegistryActionContext): OperationOrigin {
        if (context.origin) return { ...context.origin };
        if (context.actor === "ai") return { kind: "ai" };
        if (context.actor === "remote") {
            return context.from ? { kind: "remote", from: context.from } : { kind: "remote" };
        }
        if (context.actor === "user") return { kind: "ui" };
        return { kind: "policy", id: context.actor };
    }

    function emitIntent(key: string, value: unknown, origin: OperationOrigin) {
        if (disposed) return;
        const affectedKeys: string[] = [];
        const addKey = (item: string) => {
            if (!item || affectedKeys.includes(item)) return;
            affectedKeys.push(item);
        };
        addKey(key);
        for (const item of resolveActionWatchKeys(key)) addKey(item);
        const intent: OperationIntent = {
            seq: ++seq,
            key,
            value,
            origin,
            affectedKeys,
            at: now(),
        };
        for (const route of [...intentRoutes]) {
            const matched =
                matchPattern(route.pattern, intent.key) ||
                intent.affectedKeys.some((item) => matchPattern(route.pattern, item));
            if (!matched) continue;
            try {
                route.callback(intent);
            } catch (error) {
                console.error("hub: intent listener failed", error);
            }
        }
    }

    if (actionsReg) {
        actionsReg.setActionInterceptor((request, run) => {
            const origin = originFromContext(request.context);
            emitIntent(request.key, request.value, origin);
            const mode = isStateSettingAction(request.key) ? "set" : "command";
            return scheduleAction(request.key, mode, run);
        });
    }

    function operate(key: string, value: unknown, origin: OperationOrigin): Promise<boolean> {
        if (!actionsReg || disposed) return Promise.resolve(false);
        const actor =
            origin.kind === "ui"
                ? "user"
                : origin.kind === "remote"
                  ? "remote"
                  : origin.kind === "policy"
                    ? "policy"
                    : "ai";
        return actionsReg.invokeAction(key as never, value, actor, {
            origin,
            ...(origin.kind === "remote" && origin.from ? { from: origin.from } : {}),
        });
    }

    function onObservation(pattern: KeyPattern, callback: (event: ObservationEvent) => void) {
        const route: ObservationRoute = { pattern, rawOnly: false, callback };
        observationRoutes.push(route);
        return () => {
            const index = observationRoutes.indexOf(route);
            if (index >= 0) observationRoutes.splice(index, 1);
        };
    }

    function onRaw(pattern: KeyPattern, callback: (event: ObservationEvent) => void) {
        const route: ObservationRoute = { pattern, rawOnly: true, callback };
        observationRoutes.push(route);
        return () => {
            const index = observationRoutes.indexOf(route);
            if (index >= 0) observationRoutes.splice(index, 1);
        };
    }

    function onIntent(pattern: KeyPattern, callback: (intent: OperationIntent) => void) {
        const route: IntentRoute = { pattern, callback };
        intentRoutes.push(route);
        return () => {
            const index = intentRoutes.indexOf(route);
            if (index >= 0) intentRoutes.splice(index, 1);
        };
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        unsubscribeRaw();
        unsubscribeView();
        actionsReg?.setActionInterceptor(undefined);
        observationRoutes.length = 0;
        intentRoutes.length = 0;
        for (const executor of executors.values()) {
            executor.setPending?.resolve(false);
            executor.setPending = undefined;
            for (const task of executor.queue) task.resolve(false);
            executor.queue.length = 0;
        }
        executors.clear();
        lastRaw.clear();
    }

    return {
        raw: rawLayer,
        view: viewLayer,
        get: <T = unknown>(key: string) => read(key).value as T | undefined,
        read,
        applyRemote,
        operate,
        resolveActionKey: (key: string) => actionsReg?.resolveActionKey(key),
        onObservation,
        onRaw,
        onIntent,
        dispose,
    };
}
