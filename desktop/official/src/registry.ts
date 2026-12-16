/**
 * 订阅者是 UI 或派生视图，单个回调出错不能让写入方和其他订阅者停摆：
 * 例如桥在断连清理时删 item，若某个 UI 仍未处理 undefined 而抛错，
 * 清理循环会被中断，留下远端残影。
 */
function notify<Args extends unknown[]>(callback: (...args: Args) => void, ...args: Args) {
    try {
        callback(...args);
    } catch (error) {
        console.error("registry: subscriber failed", error);
    }
}

function buildVarId<T extends string>(idTemp: T, ids: string[]): T {
    let r = idTemp as string;
    let offset = 0;
    let iids = ids;
    for (let i = 0; i < idTemp.length; i++) {
        const index = r.indexOf("[]", offset);
        if (index === -1) {
            return r as T;
        }
        offset = index + 2;
        const id = iids.at(0);
        if (id === undefined) {
            return idTemp;
        }
        iids = iids.slice(1);
        r = `${r.slice(0, index)}.${id}${r.slice(index + 2)}`;
    }
    return r as T;
}

/** 用设备 id 填入模板第一个 `[]`，后续 ids 依次填入剩余占位符 */
export function buildLocalKey<K extends string>(deviceId: string, template: K, ...ids: string[]): K {
    return buildVarId(template, [deviceId, ...ids]);
}

function patternToRegExp(pattern: string) {
    const escaped = pattern
        .split("*")
        .map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${escaped}$`);
}

export interface BindingSource<T> {
    get: () => Promise<T>;
    subscribe: (cb: (value: T) => void) => () => void;
    getAndSubscribe: (cb: (value: T, isFirst: boolean) => void) => () => void;
    set?: (value: T) => Promise<void>;
}

export interface RegistryOperationOrigin {
    kind: "ui" | "ai" | "remote" | "policy";
    id?: string;
    from?: string;
}

export interface RegistryActionContext {
    actor: string;
    from?: string;
    /** 操作来源；由操作边界用于发布意图，不参与回调分派 */
    origin?: RegistryOperationOrigin;
}

export interface RegistryActionRequest {
    /** 解析后的具体动作 key（通配已展开） */
    key: string;
    value: unknown;
    context: RegistryActionContext;
}

export type RegistryActionInterceptor = (
    request: RegistryActionRequest,
    run: () => Promise<boolean>,
) => Promise<boolean>;

export type RegistryActionEvent =
    | { phase: "operation"; key: string; value: unknown; actor: string }
    | { phase: "result"; key: string; value: unknown; actor: string; ok: boolean; error?: string };

/**
 * 响应式数据编程
 * 使用 setData 直接设置数据，支持订阅和双向绑定
 */
export class Registry<T = object> {
    private data = new Map<string, unknown>();
    private subscribers = new Map<string, Set<(value: unknown) => void>>();
    private setCallbacks = new Map<string, (value: unknown, context: RegistryActionContext) => Promise<void> | void>();
    private actionRouter?: (
        pattern: string,
    ) =>
        | { key: string; callback: (value: unknown, context: RegistryActionContext) => Promise<void> | void }
        | undefined;
    private actionInterceptor?: RegistryActionInterceptor;
    private pendingBinds = new Map<string, Set<(value: unknown) => void>>();
    private anySubscribers = new Set<(id: string, value: unknown) => void>();
    private actionSubscribers = new Set<(event: RegistryActionEvent) => void>();
    /** 带 `*` 的只读聚合/匹配 key 的订阅者 */
    private patternSubscribers = new Map<string, Set<(value: unknown) => void>>();
    private patternWaiters = new Map<string, Set<(value: unknown) => void>>();
    private patternRegex = new Map<string, RegExp>();

    private matchesPattern(pattern: string, key: string) {
        if (!pattern.includes("*")) return pattern === key;
        let regex = this.patternRegex.get(pattern);
        if (!regex) {
            regex = patternToRegExp(pattern);
            this.patternRegex.set(pattern, regex);
        }
        return regex.test(key);
    }

    private wildcardValue(pattern: string): unknown {
        let found = false;
        let first: unknown;
        const arrays: unknown[][] = [];
        let allArrays = true;
        for (const [key, value] of this.data) {
            if (!this.matchesPattern(pattern, key) || value === undefined) continue;
            if (!found) {
                first = value;
                found = true;
            }
            if (Array.isArray(value)) arrays.push(value);
            else allArrays = false;
        }
        if (!found) return undefined;
        if (allArrays) return arrays.length === 1 ? arrays[0] : arrays.flat();
        return first;
    }

    private resolvePatternWaiters(pattern: string) {
        const waiters = this.patternWaiters.get(pattern);
        if (!waiters) return;
        const value = this.wildcardValue(pattern);
        if (value === undefined) return;
        this.patternWaiters.delete(pattern);
        for (const resolve of waiters) resolve(value);
    }

    private notifyPatterns(changedKey: string) {
        for (const [pattern, subs] of [...this.patternSubscribers]) {
            if (!this.matchesPattern(pattern, changedKey)) continue;
            const value = this.wildcardValue(pattern);
            for (const cb of [...subs]) notify(cb, value);
        }
        for (const pattern of [...this.patternWaiters.keys()]) {
            if (this.matchesPattern(pattern, changedKey)) this.resolvePatternWaiters(pattern);
        }
    }

    private resolveAction(pattern: string):
        | {
              key: string;
              callback: (value: unknown, context: RegistryActionContext) => Promise<void> | void;
              local: boolean;
          }
        | undefined {
        if (!String(pattern).includes("*")) {
            const callback = this.setCallbacks.get(pattern);
            if (callback) return { key: pattern, callback, local: true };
            const route = this.actionRouter?.(pattern);
            return route ? { key: route.key, callback: route.callback, local: false } : undefined;
        }
        for (const [key, callback] of this.setCallbacks) {
            if (this.matchesPattern(pattern, key)) return { key, callback, local: true };
        }
        const route = this.actionRouter?.(pattern);
        return route ? { key: route.key, callback: route.callback, local: false } : undefined;
    }

    private notifyAction(event: RegistryActionEvent) {
        for (const cb of [...this.actionSubscribers]) notify(cb, event);
    }

    /** 观察动作调用与执行结果；动作不是状态写入，通过这里单独观察 */
    onAction(callback: (event: RegistryActionEvent) => void) {
        this.actionSubscribers.add(callback);
        return () => {
            this.actionSubscribers.delete(callback);
        };
    }

    hasSetCallback(id: string) {
        return this.resolveAction(id) !== undefined;
    }

    /** 解析后的具体动作 key（通配 key 或路由会解析到实际回调 key） */
    resolveActionKey(id: string) {
        return this.resolveAction(id)?.key;
    }

    /** 操作边界拦截本机动作执行（远端路由动作不拦截，由属主执行时拦截） */
    setActionInterceptor(interceptor: RegistryActionInterceptor | undefined) {
        this.actionInterceptor = interceptor;
    }

    /**
     * 调用动作回调。actor 只用于事件观察，不参与分派；
     * 回调失败时发出 result 事件并返回 false，不向调用方抛出。
     */
    invokeAction(
        id: string,
        value: unknown,
        actor = "user",
        context?: { from?: string; origin?: RegistryOperationOrigin },
    ): Promise<boolean> {
        const action = this.resolveAction(id);
        if (!action) return Promise.resolve(false);
        const actionContext: RegistryActionContext = {
            actor,
            ...(context?.from ? { from: context.from } : {}),
            ...(context?.origin ? { origin: context.origin } : {}),
        };
        const run = (): Promise<boolean> => {
            this.notifyAction({ phase: "operation", key: action.key, value, actor });
            let result: Promise<void>;
            try {
                result = Promise.resolve(action.callback(value, actionContext));
            } catch (error) {
                result = Promise.reject(error);
            }
            return result.then(
                () => {
                    this.notifyAction({ phase: "result", key: action.key, value, actor, ok: true });
                    return true;
                },
                (error: unknown) => {
                    this.notifyAction({
                        phase: "result",
                        key: action.key,
                        value,
                        actor,
                        ok: false,
                        error: error instanceof Error ? error.message : String(error),
                    });
                    return false;
                },
            );
        };
        if (action.local && this.actionInterceptor) {
            try {
                return this.actionInterceptor({ key: action.key, value, context: actionContext }, run);
            } catch (error) {
                console.error("registry: action interceptor failed", error);
                return Promise.resolve(false);
            }
        }
        return run();
    }

    setData<K extends keyof T & string>(id: K, data: T[K]) {
        if (String(id).includes("*")) throw new Error(`registry: wildcard key is read-only: ${String(id)}`);
        this.data.set(id, data);

        // 通知所有订阅者
        const subs = this.subscribers.get(id);
        if (subs) {
            for (const cb of subs) {
                notify(cb, data);
            }
        }

        // 通知不区分 key 的观察者
        for (const cb of this.anySubscribers) {
            notify(cb, id, data);
        }

        // 解决 pending 的 get 请求
        const pending = this.pendingBinds.get(id);
        if (pending) {
            for (const cb of pending) {
                notify(cb, data);
            }
            this.pendingBinds.delete(id);
        }

        this.notifyPatterns(id);
    }

    /** 观察所有写入，供 hub 之类需要按 key 分发的层使用 */
    onAny(callback: (id: string, value: unknown) => void) {
        this.anySubscribers.add(callback);
        return () => {
            this.anySubscribers.delete(callback);
        };
    }

    /** 同步读取当前值；不存在时返回 undefined，不创建 pending 绑定 */
    peek<K extends keyof T & string>(id: K): T[K] | undefined {
        if (String(id).includes("*")) return this.wildcardValue(String(id)) as T[K] | undefined;
        return this.data.get(id) as T[K] | undefined;
    }

    has(id: string) {
        if (id.includes("*")) {
            for (const key of this.data.keys()) {
                if (this.matchesPattern(id, key)) return true;
            }
            return false;
        }
        return this.data.has(id);
    }

    keys(): string[] {
        return Array.from(this.data.keys());
    }

    /** 删除一个键；订阅者会收到 undefined，调用方需要能处理 */
    deleteData(id: string) {
        if (id.includes("*")) throw new Error(`registry: wildcard key is read-only: ${id}`);
        if (!this.data.has(id)) return false;
        this.data.delete(id);
        const subs = this.subscribers.get(id);
        if (subs) {
            for (const cb of subs) {
                notify(cb, undefined);
            }
        }
        for (const cb of this.anySubscribers) {
            notify(cb, id, undefined);
        }
        this.notifyPatterns(id);
        return true;
    }

    setSetCallback<K extends keyof T & string>(
        id: K,
        callback: (value: T[K], context: RegistryActionContext) => Promise<void> | void,
    ) {
        this.setCallbacks.set(id, callback as (value: unknown, context: RegistryActionContext) => Promise<void> | void);
    }

    /** 移除动作回调（集合项被删除时清理动态注册的回调） */
    deleteSetCallback<K extends keyof T & string>(id: K) {
        return this.setCallbacks.delete(id);
    }

    /** 没有显式注册回调的动作 key 交给路由解析（互联桥用它转发远端动作） */
    setActionRouter(
        router:
            | ((pattern: string) =>
                  | {
                        key: string;
                        callback: (value: unknown, context: RegistryActionContext) => Promise<void> | void;
                    }
                  | undefined)
            | undefined,
    ) {
        this.actionRouter = router;
    }

    private getWildcard<T>(pattern: string): BindingSource<T> {
        const subscribePattern = (cb: (value: T, isFirst: boolean) => void, first: boolean) => {
            let pendingFirst = first;
            const wrapped = (value: unknown) => {
                if (pendingFirst) {
                    pendingFirst = false;
                    cb(value as T, true);
                    return;
                }
                cb(value as T, false);
            };
            const subs = this.patternSubscribers.get(pattern) ?? new Set();
            subs.add(wrapped);
            this.patternSubscribers.set(pattern, subs);
            return () => {
                subs.delete(wrapped);
                if (subs.size === 0) this.patternSubscribers.delete(pattern);
            };
        };
        const set = (value: T) => this.invokeAction(pattern, value, "user").then(() => {});
        const get = () => {
            const current = this.wildcardValue(pattern);
            if (current !== undefined) return Promise.resolve(current as T);
            const promise = Promise.withResolvers<T>();
            const waiters = this.patternWaiters.get(pattern) ?? new Set();
            waiters.add((value) => promise.resolve(value as T));
            this.patternWaiters.set(pattern, waiters);
            return promise.promise;
        };
        const currentValue = this.wildcardValue(pattern) as T | undefined;
        if (currentValue !== undefined) {
            return {
                get,
                subscribe: (cb) => subscribePattern((value) => cb(value), false),
                getAndSubscribe: (cb) => {
                    cb(currentValue, true);
                    return subscribePattern(cb, false);
                },
                set,
            };
        }
        return {
            get,
            subscribe: (cb) => subscribePattern((value) => cb(value), false),
            getAndSubscribe: (cb) => subscribePattern(cb, true),
            set,
        };
    }

    get<K extends keyof T & string>(id: K): BindingSource<T[K]> {
        if (String(id).includes("*")) return this.getWildcard<T[K]>(String(id));
        const currentValue = this.data.get(id) as T[K] | undefined;

        // 如果数据已经存在，直接返回
        if (currentValue !== undefined) {
            const setcallback = this.hasSetCallback(id);
            return {
                get: () => Promise.resolve(this.data.get(id) as T[K]),
                subscribe: (cb) => {
                    const subs = this.subscribers.get(id) ?? new Set();
                    const wrappedCb = (v: unknown) => cb(v as T[K]);
                    subs.add(wrappedCb);
                    this.subscribers.set(id, subs);
                    return () => subs.delete(wrappedCb);
                },
                getAndSubscribe: (cb) => {
                    cb(this.data.get(id) as T[K], true);
                    const subs = this.subscribers.get(id) ?? new Set();
                    const wrappedCb = (v: unknown) => cb(v as T[K], false);
                    subs.add(wrappedCb);
                    this.subscribers.set(id, subs);
                    return () => subs.delete(wrappedCb);
                },
                set: setcallback ? (v) => this.invokeAction(id, v, "user").then(() => {}) : undefined,
            };
        }

        // 数据尚未存在，创建 pending 绑定
        const promiseWithResolvers = Promise.withResolvers<T[K]>();
        let resolved = false;

        const pending = this.pendingBinds.get(id) ?? new Set();
        pending.add((v: unknown) => {
            if (!resolved) {
                resolved = true;
                promiseWithResolvers.resolve(v as T[K]);
            }
            const subs = this.subscribers.get(id);
            if (subs) {
                for (const cb of subs) cb(v);
            }
        });
        this.pendingBinds.set(id, pending);

        return {
            get: () => promiseWithResolvers.promise,
            subscribe: (cb) => {
                const subs = this.subscribers.get(id) ?? new Set();
                const wrappedCb = (v: unknown) => cb(v as T[K]);
                subs.add(wrappedCb);
                this.subscribers.set(id, subs);
                return () => subs.delete(wrappedCb);
            },
            getAndSubscribe: (cb) => {
                promiseWithResolvers.promise.then((v) => {
                    if (!resolved) {
                        cb(v, true);
                    }
                });
                const subs = this.subscribers.get(id) ?? new Set();
                const wrappedCb = (v: unknown) => cb(v as T[K], false);
                subs.add(wrappedCb);
                this.subscribers.set(id, subs);
                return () => subs.delete(wrappedCb);
            },
            set: (v) => this.invokeAction(id, v, "user").then(() => {}),
        };
    }
    buildVarId<K extends keyof T & string>(idTemp: K, ids: string[]) {
        return buildVarId(idTemp, ids);
    }
}
