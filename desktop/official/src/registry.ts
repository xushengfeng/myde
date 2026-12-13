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

    setData<K extends keyof T & string>(id: K, data: T[K]) {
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
        return this.data.get(id) as T[K] | undefined;
    }

    has(id: string) {
        return this.data.has(id);
    }

    keys(): string[] {
        return Array.from(this.data.keys());
    }

    /** 删除一个键；订阅者会收到 undefined，调用方需要能处理 */
    deleteData(id: string) {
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
        return true;
    }

    setSetCallback<K extends keyof T & string>(id: K, callback: (value: T[K]) => Promise<void>) {
        this.setCallbacks.set(id, callback as (value: unknown) => Promise<void>);
    }

    get<K extends keyof T & string>(id: K): BindingSource<T[K]> {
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
