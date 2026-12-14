import { Registry } from "./registry";

/**
 * Hub 是桌面内部的状态总线：
 * - `raw` 默认只读，adapter 写观测值；
 * - `user` 默认只读，UI 写用户意图；
 * - `store` 是 hub 的权威状态，策略/脚本写这里；
 * - scope 是策略或任意自由代码的入口，读写都经过 hub 过滤和记录；
 *   scope 默认写 store，也可以在 writes 里显式允许后写 raw/user（用于桥接、测试或改用户基线）。
 *
 * 事件派发是同步的：每次外部输入（raw/user）或 store 写入都会开一个事务，
 * 事务内的所有写入记录在一起，然后统一派发给订阅者。异步工作请在 scope.tx
 * 里提交结果，不要在回调里直接改 Registry。
 *
 * ```ts
 * const hub = createHub({ raw: rawRegistry });
 * const lid = hub.scope("lid.power", {
 *     reads: ["raw.lidClosed"],
 *     writes: ["power.profile", "lid.power.*"],
 * });
 * lid.on("raw.lidClosed", (closed) => {
 *     lid.set("power.profile", closed ? "power-saver" : "balanced");
 * });
 * ```
 */

export type HubSource = "raw" | "user" | "store";
export type KeyPattern = string | RegExp;

export interface HubLayer {
    get<T = unknown>(key: string): T | undefined;
    has(key: string): boolean;
    keys(): string[];
}

export interface HubEvent {
    seq: number;
    txn: number;
    source: HubSource;
    key: string;
    value: unknown;
    origin: string;
    cause: string;
    at: number;
}

export interface HubChange {
    key: string;
    from: unknown;
    to: unknown;
    origin: string;
    source: HubSource;
}

export interface HubRejection {
    origin: string;
    key?: string;
    reason: string;
    detail?: string;
}

export interface HistoryEntry {
    seq: number;
    txn: number;
    origin: string;
    cause: string;
    at: number;
    changes: HubChange[];
    rejected: HubRejection[];
}

export interface Explain {
    key: string;
    raw: { has: boolean; value: unknown };
    user: { has: boolean; value: unknown };
    store: { has: boolean; value: unknown };
    effective: unknown;
    effectiveFrom: "raw" | "user" | "store" | "custom";
    stamps: { user: number; store: number };
    readers: string[];
    writers: string[];
    history: HistoryEntry[];
}

export interface Namespace {
    get<T = unknown>(key: string): T | undefined;
    has(key: string): boolean;
    set(key: string, value: unknown): void;
    delete(key: string): void;
    keys(): string[];
}

export interface ScopeOptions {
    /** 允许订阅的事件，如 `raw.lidClosed`、`store.*`；不填表示不限制 */
    reads?: KeyPattern[];
    /**
     * 允许写入的键，如 `store.power.profile`、`raw.lidClosed`、`lid.*`。
     * 不填表示只允许 store；raw/user 必须显式列出。
     */
    writes?: KeyPattern[];
    /** 是否接收自己写入引发的事件，默认 false，用来防自激 */
    self?: boolean;
}

export interface Scope {
    readonly id: string;
    readonly raw: HubLayer;
    readonly user: HubLayer;
    readonly store: HubLayer;
    on(event: string, cb: (value: unknown, event: HubEvent) => void): () => void;
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
    delete(key: string): void;
    /** 命名空间视图；source 默认 store，可传 raw/user */
    ns(name?: string, source?: HubSource): Namespace;
    tx<T>(fn: () => T): T;
    explain(key: string): Explain;
    history(key?: string, limit?: number): HistoryEntry[];
    dispose(): void;
}

export interface HubUserCompat {
    /** 旧本地 key → user 实际 key */
    toUserKey(key: string): string;
    /** user 实际 key → 旧本地 key；不是本机标量/列表项时返回 undefined */
    fromUserKey(key: string): string | undefined;
    /** 把 raw 的 UI 键镜像到 user；原来由 ui.mirror scope 完成 */
    mirrorRaw?: {
        keys: readonly string[];
        lists: readonly string[];
        origin?: string;
    };
}

export interface HubOptions {
    raw: Registry<any>;
    user?: Registry<any>;
    store?: Registry<any>;
    /** user key 做了 id 化时，由 hub 内部做旧本地 key ↔ user key 兼容 */
    userCompat?: HubUserCompat;
    /** 默认 store > user > raw；以后接 claim 栈时替换这里 */
    resolve?: (key: string, layers: { raw: HubLayer; user: HubLayer; store: HubLayer }) => unknown;
    /** 返回 false 的 key 不写入历史，避免 time.second 之类的高频键刷满 */
    record?: (event: { source: HubSource; key: string }) => boolean;
    historyLimit?: number;
    /** 单次事务最多派发多少步，防两个策略互相触发 */
    maxSteps?: number;
    now?: () => number;
}

export interface Hub {
    readonly raw: HubLayer;
    readonly user: HubLayer;
    readonly store: HubLayer;
    scope(id: string, options?: ScopeOptions): Scope;
    /** UI 写用户意图的入口；scope 不能写 user */
    userSet(key: string, value: unknown): void;
    get<T = unknown>(key: string): T | undefined;
    explain(key: string): Explain;
    history(key?: string, limit?: number): HistoryEntry[];
    clearHistory(): void;
    /** 直接推入事件，供测试或非 Registry 输入使用 */
    push(source: HubSource, key: string, value: unknown, origin?: string): void;
    scopes(): string[];
    dispose(): void;
}

interface Route {
    id: string;
    pattern: string;
    cb: (value: unknown, event: HubEvent) => void;
    self: boolean;
}

interface ScopeState {
    id: string;
    options: ScopeOptions;
    routes: Route[];
    disposed: boolean;
}

export function createHub(options: HubOptions): Hub {
    const rawReg = options.raw;
    const userReg = options.user ?? new Registry<any>();
    const storeReg = options.store ?? new Registry<any>();
    const now = options.now ?? Date.now;
    const historyLimit = options.historyLimit ?? 256;
    const maxSteps = options.maxSteps ?? 1000;
    const record = options.record ?? (() => true);
    const userCompat = options.userCompat;
    const toUserPhysical = (key: string) => (userCompat ? userCompat.toUserKey(key) : key);
    const fromUserPhysical = (key: string): string | undefined => (userCompat ? userCompat.fromUserKey(key) : key);
    const mirrorRaw = userCompat?.mirrorRaw;
    const mirrorKeys = new Set(mirrorRaw?.keys ?? []);
    const mirrorLists = mirrorRaw?.lists ?? [];
    const mirrorOrigin = mirrorRaw?.origin ?? "ui.mirror";

    const scopes = new Map<string, ScopeState>();
    const log: HistoryEntry[] = [];
    const queue: HubEvent[] = [];
    const seen = new Map<string, unknown>();
    const stamps = new Map<string, { user: number; store: number }>();
    let clock = 0;
    let seq = 0;
    let txnSeq = 0;
    let draining = false;
    let disposed = false;
    let active: HistoryEntry | undefined;

    const layers: { raw: HubLayer; user: HubLayer; store: HubLayer } = {
        raw: createLayer(rawReg),
        user: createUserLayer(userReg),
        store: createLayer(storeReg),
    };

    const unsubs = [
        rawReg.onAny((key, value) => {
            if (isDirect(`raw.${key}`)) return;
            push("raw", key, value, "raw");
        }),
        userReg.onAny((key, value) => {
            if (isDirect(`user.${key}`)) return;
            const logical = fromUserPhysical(key) ?? key;
            bump("user", logical);
            push("user", logical, value, "user", true);
        }),
    ];

    function createLayer(reg: Registry<any>): HubLayer {
        return {
            get: <T = unknown>(key: string) => reg.peek(key) as T | undefined,
            has: (key: string) => reg.has(key),
            keys: () => reg.keys(),
        };
    }

    function createUserLayer(reg: Registry<any>): HubLayer {
        return {
            get: <T = unknown>(key: string) => reg.peek(toUserPhysical(key)) as T | undefined,
            has: (key: string) => reg.has(toUserPhysical(key)),
            keys: () => reg.keys().map((key) => fromUserPhysical(key) ?? key),
        };
    }

    function isMirrorRawKey(key: string): boolean {
        if (mirrorKeys.has(key)) return true;
        return mirrorLists.some((list) => key === list || key.startsWith(`${list}.`));
    }

    function mirrorRawValue(key: string, value: unknown): unknown {
        const list = mirrorLists.find((item) => key === item);
        if (!list || !Array.isArray(value)) return value;
        const prefix = `${list}.`;
        return value.map((entry) =>
            typeof entry === "string" && entry.startsWith(prefix) ? entry.slice(prefix.length) : entry,
        );
    }

    function mirrorOneRawKey(key: string, value: unknown): void {
        if (!isMirrorRawKey(key)) return;
        if (value === undefined) {
            deleteLayer(mirrorOrigin, "user", key);
            return;
        }
        writeLayer(mirrorOrigin, "user", key, mirrorRawValue(key, value));
    }

    function seedRawMirror(): void {
        for (const key of rawReg.keys()) {
            if (!isMirrorRawKey(key)) continue;
            mirrorOneRawKey(key, rawReg.peek(key));
        }
    }

    function resolve(key: string): unknown {
        if (options.resolve) return options.resolve(key, layers);
        const hasUser = layers.user.has(key);
        const hasStore = layers.store.has(key);
        if (hasUser && hasStore) {
            const stamp = stamps.get(key);
            return (stamp?.store ?? 0) >= (stamp?.user ?? 0) ? layers.store.get(key) : layers.user.get(key);
        }
        if (hasStore) return layers.store.get(key);
        if (hasUser) return layers.user.get(key);
        return layers.raw.get(key);
    }

    function bump(layer: "user" | "store", key: string) {
        clock++;
        const stamp = stamps.get(key) ?? { user: 0, store: 0 };
        stamp[layer] = clock;
        stamps.set(key, stamp);
    }

    function registryOf(source: HubSource) {
        return source === "raw" ? rawReg : source === "user" ? userReg : storeReg;
    }

    const directWrites = new Map<string, number>();

    function beginDirect(id: string) {
        directWrites.set(id, (directWrites.get(id) ?? 0) + 1);
    }

    function endDirect(id: string) {
        const count = (directWrites.get(id) ?? 0) - 1;
        if (count > 0) directWrites.set(id, count);
        else directWrites.delete(id);
    }

    function isDirect(id: string) {
        return (directWrites.get(id) ?? 0) > 0;
    }

    if (mirrorRaw) seedRawMirror();

    function resolveSource(key: string): Explain["effectiveFrom"] {
        if (options.resolve) return "custom";
        const hasUser = layers.user.has(key);
        const hasStore = layers.store.has(key);
        if (hasUser && hasStore) {
            const stamp = stamps.get(key);
            return (stamp?.store ?? 0) >= (stamp?.user ?? 0) ? "store" : "user";
        }
        if (hasStore) return "store";
        if (hasUser) return "user";
        return "raw";
    }

    function get(key: string): unknown {
        if (key.startsWith("store.")) return layers.store.get(stripSource(key));
        if (key.startsWith("user.")) return layers.user.get(stripSource(key));
        if (key.startsWith("raw.")) return layers.raw.get(stripSource(key));
        return resolve(key);
    }

    function makeEvent(source: HubSource, key: string, value: unknown, origin: string): HubEvent {
        return {
            seq: ++seq,
            txn: 0,
            source,
            key,
            value,
            origin,
            cause: `${source}.${key}`,
            at: now(),
        };
    }

    function push(source: HubSource, key: string, value: unknown, origin = source, force = false) {
        if (disposed) return;
        const id = `${source}.${key}`;
        if (!force && seen.has(id) && Object.is(seen.get(id), value)) return;
        seen.set(id, value);
        queue.push(makeEvent(source, key, value, origin));
        if (!draining) {
            drain(origin, `${source}.${key}`, record({ source, key }));
        }
    }

    function drain(origin: string, cause: string, recorded: boolean) {
        if (draining || disposed) return;
        draining = true;
        const entry = begin(origin, cause);
        try {
            runQueue(entry);
        } finally {
            draining = false;
            commit(entry, recorded);
        }
    }

    function transaction<T>(origin: string, cause: string, fn: () => T, recorded = true): T {
        if (draining) return fn();
        if (disposed) throw new Error("hub disposed");
        draining = true;
        const entry = begin(origin, cause);
        try {
            const result = fn();
            runQueue(entry);
            return result;
        } finally {
            draining = false;
            commit(entry, recorded);
        }
    }

    function begin(origin: string, cause: string): HistoryEntry {
        const entry: HistoryEntry = {
            seq: ++seq,
            txn: ++txnSeq,
            origin,
            cause,
            at: now(),
            changes: [],
            rejected: [],
        };
        active = entry;
        return entry;
    }

    function runQueue(entry: HistoryEntry) {
        let steps = 0;
        while (queue.length > 0) {
            if (++steps > maxSteps) {
                reject("hub", undefined, "max-steps", `exceeded ${maxSteps} steps`);
                queue.length = 0;
                break;
            }
            const event = queue.shift();
            if (!event) break;
            event.txn = entry.txn;
            dispatch(event);
        }
    }

    function dispatch(event: HubEvent) {
        if (event.source === "raw" && event.origin === "raw" && mirrorRaw) mirrorOneRawKey(event.key, event.value);
        const states = [...scopes.values()];
        for (const state of states) {
            if (state.disposed) continue;
            for (const route of [...state.routes]) {
                if (!route.self && route.id === event.origin) continue;
                if (!match(route.pattern, `${event.source}.${event.key}`)) continue;
                try {
                    route.cb(event.value, event);
                } catch (error) {
                    reject(
                        route.id,
                        `${event.source}.${event.key}`,
                        "callback-error",
                        error instanceof Error ? error.message : String(error),
                    );
                }
            }
        }
    }

    function commit(entry: HistoryEntry, recorded: boolean) {
        active = undefined;
        if (!recorded && entry.changes.length === 0 && entry.rejected.length === 0) return;
        log.push(entry);
        if (log.length > historyLimit) {
            log.splice(0, log.length - historyLimit);
        }
    }

    function reject(origin: string, key: string | undefined, reason: string, detail?: string) {
        active?.rejected.push({ origin, key, reason, detail });
    }

    function writeLayer(origin: string, source: HubSource, key: string, value: unknown) {
        if (!draining) {
            transaction(
                origin,
                `${source}.${key}`,
                () => writeLayer(origin, source, key, value),
                record({ source, key }),
            );
            return;
        }
        const reg = registryOf(source);
        const physicalKey = source === "user" ? toUserPhysical(key) : key;
        const old = reg.peek(physicalKey);
        if (reg.has(physicalKey) && Object.is(old, value)) return;
        const id = `${source}.${key}`;
        const directId = `${source}.${physicalKey}`;
        beginDirect(directId);
        try {
            reg.setData(physicalKey, value);
        } finally {
            endDirect(directId);
        }
        if (source === "user") bump("user", key);
        else if (source === "store") bump("store", key);
        seen.set(id, value);
        if (record({ source, key })) {
            active?.changes.push({ key, from: old, to: value, origin, source });
        }
        queue.push(makeEvent(source, key, value, origin));
    }

    function deleteLayer(origin: string, source: HubSource, key: string) {
        if (!draining) {
            transaction(origin, `${source}.${key}`, () => deleteLayer(origin, source, key), record({ source, key }));
            return;
        }
        const reg = registryOf(source);
        const physicalKey = source === "user" ? toUserPhysical(key) : key;
        if (!reg.has(physicalKey)) return;
        const old = reg.peek(physicalKey);
        const id = `${source}.${key}`;
        const directId = `${source}.${physicalKey}`;
        beginDirect(directId);
        try {
            reg.deleteData(physicalKey);
        } finally {
            endDirect(directId);
        }
        if (source === "user") bump("user", key);
        else if (source === "store") bump("store", key);
        seen.set(id, undefined);
        if (record({ source, key })) {
            active?.changes.push({ key, from: old, to: undefined, origin, source });
        }
        queue.push(makeEvent(source, key, undefined, origin));
    }

    function scope(id: string, scopeOptions: ScopeOptions = {}): Scope {
        if (disposed) throw new Error("hub disposed");
        if (scopes.has(id)) throw new Error(`scope already exists: ${id}`);
        const state: ScopeState = { id, options: scopeOptions, routes: [], disposed: false };
        scopes.set(id, state);

        const ensureActive = () => {
            if (state.disposed) throw new Error(`scope disposed: ${id}`);
        };

        const ensureWritable = (source: HubSource, key: string) => {
            const full = `${source}.${key}`;
            const allowed =
                source === "store"
                    ? matchesAny(scopeOptions.writes, full, key)
                    : scopeOptions.writes !== undefined && matchesAny(scopeOptions.writes, full, key);
            if (!allowed) {
                reject(id, full, "write-denied", `scope ${id} cannot write ${full}`);
                throw new Error(`scope ${id} cannot write ${full}`);
            }
        };

        const set = (key: string, value: unknown) => {
            ensureActive();
            const parsed = parseWrite(key);
            ensureWritable(parsed.source, parsed.key);
            writeLayer(id, parsed.source, parsed.key, value);
        };

        const del = (key: string) => {
            ensureActive();
            const parsed = parseWrite(key);
            ensureWritable(parsed.source, parsed.key);
            deleteLayer(id, parsed.source, parsed.key);
        };

        const on = (event: string, cb: (value: unknown, event: HubEvent) => void) => {
            ensureActive();
            const pattern = normalizeEvent(event);
            if (!matchesAny(scopeOptions.reads, pattern)) {
                throw new Error(`scope ${id} cannot read ${event}`);
            }
            const route: Route = { id, pattern, cb, self: scopeOptions.self ?? false };
            state.routes.push(route);
            return () => {
                const index = state.routes.indexOf(route);
                if (index >= 0) state.routes.splice(index, 1);
            };
        };

        const ns = (name?: string, source: HubSource = "store") => createNamespace(id, name, source, set, del);

        return {
            id,
            raw: layers.raw,
            user: layers.user,
            store: layers.store,
            on,
            get: <T = unknown>(key: string) => get(key) as T | undefined,
            set,
            delete: del,
            ns,
            tx: <T>(fn: () => T) => {
                ensureActive();
                return transaction(id, `${id}.tx`, fn);
            },
            explain,
            history,
            dispose: () => {
                state.disposed = true;
                state.routes.length = 0;
                scopes.delete(id);
            },
        };
    }

    function createNamespace(
        scopeId: string,
        name: string | undefined,
        source: HubSource,
        set: Scope["set"],
        del: Scope["delete"],
    ): Namespace {
        const reg = registryOf(source);
        const prefix = name ? `${scopeId}.${name}` : scopeId;
        return {
            get: <T = unknown>(key: string) => reg.peek(`${prefix}.${key}`) as T | undefined,
            has: (key: string) => reg.has(`${prefix}.${key}`),
            set: (key, value) => set(`${source}.${prefix}.${key}`, value),
            delete: (key) => del(`${source}.${prefix}.${key}`),
            keys: () =>
                reg
                    .keys()
                    .filter((key) => key.startsWith(`${prefix}.`))
                    .map((key) => key.slice(prefix.length + 1)),
        };
    }

    function explain(key: string): Explain {
        const bare = stripSource(key);
        const candidates = [`raw.${bare}`, `user.${bare}`, `store.${bare}`];
        const readers: string[] = [];
        const writers: string[] = [];
        for (const state of scopes.values()) {
            if (state.disposed) continue;
            if (state.routes.some((route) => candidates.some((candidate) => match(route.pattern, candidate)))) {
                readers.push(state.id);
            }
            const writeKeys = [`raw.${bare}`, `user.${bare}`, `store.${bare}`, bare];
            if (state.options.writes && matchesAny(state.options.writes, ...writeKeys)) {
                writers.push(state.id);
            }
        }
        return {
            key: bare,
            raw: layerExplain(layers.raw, bare),
            user: layerExplain(layers.user, bare),
            store: layerExplain(layers.store, bare),
            effective: resolve(bare),
            effectiveFrom: resolveSource(bare),
            stamps: stamps.get(bare) ?? { user: 0, store: 0 },
            readers,
            writers,
            history: history(bare, 10),
        };
    }

    function layerExplain(layer: HubLayer, key: string) {
        return { has: layer.has(key), value: layer.get(key) };
    }

    function history(key?: string, limit = 50): HistoryEntry[] {
        const parsed = key === undefined ? undefined : parseKey(key);
        const entries =
            parsed === undefined
                ? log
                : log.filter((entry) => {
                      const change = entry.changes.some(
                          (item) => item.key === parsed.key && (!parsed.source || item.source === parsed.source),
                      );
                      const cause = parsed.source
                          ? entry.cause === `${parsed.source}.${parsed.key}`
                          : entry.cause === `raw.${parsed.key}` ||
                            entry.cause === `user.${parsed.key}` ||
                            entry.cause === `store.${parsed.key}`;
                      return change || cause;
                  });
        return entries.slice(-limit);
    }

    function clearHistory() {
        log.length = 0;
    }

    function userSet(key: string, value: unknown) {
        if (disposed) throw new Error("hub disposed");
        userReg.setData(toUserPhysical(key), value);
    }

    function dispose() {
        disposed = true;
        for (const unsubscribe of unsubs) unsubscribe();
        scopes.clear();
        queue.length = 0;
        log.length = 0;
        seen.clear();
        stamps.clear();
        directWrites.clear();
        active = undefined;
    }

    return {
        raw: layers.raw,
        user: layers.user,
        store: layers.store,
        scope,
        userSet,
        get: <T = unknown>(key: string) => get(key) as T | undefined,
        explain,
        history,
        clearHistory,
        push,
        scopes: () => [...scopes.keys()],
        dispose,
    };
}

function parseWrite(key: string): { source: HubSource; key: string } {
    if (key.startsWith("store.")) return { source: "store", key: key.slice("store.".length) };
    if (key.startsWith("raw.")) return { source: "raw", key: key.slice("raw.".length) };
    if (key.startsWith("user.")) return { source: "user", key: key.slice("user.".length) };
    return { source: "store", key };
}

function parseKey(key: string): { source?: HubSource; key: string } {
    if (key.startsWith("store.")) return { source: "store", key: key.slice("store.".length) };
    if (key.startsWith("raw.")) return { source: "raw", key: key.slice("raw.".length) };
    if (key.startsWith("user.")) return { source: "user", key: key.slice("user.".length) };
    return { key };
}

function stripSource(key: string) {
    if (key.startsWith("raw.") || key.startsWith("user.") || key.startsWith("store.")) {
        return key.slice(key.indexOf(".") + 1);
    }
    return key;
}

function normalizeEvent(event: string) {
    if (!event.startsWith("raw.") && !event.startsWith("user.") && !event.startsWith("store.")) {
        throw new Error(`event must start with raw./user./store.: ${event}`);
    }
    return event;
}

const globCache = new Map<string, RegExp>();

function match(pattern: KeyPattern, key: string) {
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

function matchesAny(patterns: KeyPattern[] | undefined, ...keys: string[]) {
    if (!patterns) return true;
    return patterns.some((pattern) => keys.some((key) => match(pattern, key)));
}
