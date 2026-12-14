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

/**
 * 响应式数据编程
 * 使用 setData 直接设置数据，支持订阅和双向绑定
 */
export class Registry<T = object> {
    private data = new Map<string, unknown>();
    private subscribers = new Map<string, Set<(value: unknown) => void>>();
    private setCallbacks = new Map<string, (value: unknown) => Promise<void>>();
    private pendingBinds = new Map<string, Set<(value: unknown) => void>>();
    private anySubscribers = new Set<(id: string, value: unknown) => void>();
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

    private wildcardCallback(pattern: string) {
        for (const [key, cb] of this.setCallbacks) {
            if (this.matchesPattern(pattern, key)) return cb;
        }
        return undefined;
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

    setSetCallback<K extends keyof T & string>(id: K, callback: (value: T[K]) => Promise<void>) {
        this.setCallbacks.set(id, callback as (value: unknown) => Promise<void>);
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
        const set = (value: T) => Promise.resolve(this.wildcardCallback(pattern)?.(value));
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
            const setcallback = this.setCallbacks.get(id);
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
                set: setcallback ? (v) => setcallback(v) : undefined,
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
            set: (v) => {
                return Promise.resolve(this.setCallbacks.get(id)?.(v));
            },
        };
    }
    buildVarId<K extends keyof T & string>(idTemp: K, ids: string[]) {
        let r = idTemp as string;
        let offset = 0;
        let iids = ids;
        for (let i = 0; i < idTemp.length; i++) {
            const index = r.indexOf("[]", offset);
            if (index === -1) {
                return r as K;
            }
            offset = index + 2;
            const id = iids.at(0);
            if (id === undefined) {
                return idTemp;
            }
            iids = iids.slice(1);
            r = `${r.slice(0, index)}.${id}${r.slice(index + 2)}`;
        }
        return r as K;
    }
}
