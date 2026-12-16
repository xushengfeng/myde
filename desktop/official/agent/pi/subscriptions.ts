/**
 * pi adapter 的桌面订阅管理。
 *
 * 模型直接订阅和过滤规则监听共用同一张按 key 引用计数的表：
 * - 同一 key 只向桌面建立一次 hub.getAndSubscribe；
 * - 模型取消自己的订阅时，如果仍有规则监听该 key，桌面订阅保留；
 * - 规则增删/停用只做 watch 集合差量；
 * - 断线重连清空 subscriptionId 和缓存值，连接后按需要重新订阅，并用当前值给规则发 initial。
 */

import type { AgentClient } from "../../src/agent_client";
import type { AgentStateEvent, HubGetResult, HubSubscribeResult } from "../../src/agent_protocol";

export interface HubSubscriptionHandlers {
    /** ruleIds 省略表示新建立了桌面订阅，需要通知该 key 的所有规则；传入时只通知新加入监听的规则 */
    onInitial: (key: string, result: HubSubscribeResult, ruleIds?: string[]) => void;
}

export interface SubscriptionError {
    key: string;
    error: string;
}

interface SubscriptionEntry {
    key: string;
    subscriptionId?: string;
    value?: HubGetResult;
    model: boolean;
    /** adapter 内置默认订阅（例如搜索 selection），模型不能退订 */
    default: boolean;
    rules: Set<string>;
    pending?: Promise<HubSubscribeResult>;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function subscriptionResult(entry: SubscriptionEntry): HubSubscribeResult | undefined {
    if (!entry.subscriptionId || !entry.value) return undefined;
    return {
        subscriptionId: entry.subscriptionId,
        exists: entry.value.exists,
        ...(entry.value.exists ? { value: entry.value.value } : {}),
    };
}

export class HubSubscriptions {
    private readonly entries = new Map<string, SubscriptionEntry>();
    private readonly bySubscriptionId = new Map<string, string>();
    private readonly getClient: () => AgentClient | undefined;
    private readonly handlers: HubSubscriptionHandlers;
    private generation = 0;

    constructor(getClient: () => AgentClient | undefined, handlers: HubSubscriptionHandlers) {
        this.getClient = getClient;
        this.handlers = handlers;
    }

    /** 同步模型直接订阅的 key 集合，保留规则引用 */
    setModelKeys(keys: Iterable<string>): void {
        const desired = new Set(keys);
        for (const entry of [...this.entries.values()]) {
            const shouldModel = desired.has(entry.key);
            if (entry.model === shouldModel) continue;
            entry.model = shouldModel;
            if (!shouldModel) this.releaseIfUnused(entry);
        }
        for (const key of desired) {
            const existing = this.entries.get(key);
            if (existing) {
                existing.model = true;
                continue;
            }
            this.entries.set(key, { key, model: true, default: false, rules: new Set() });
        }
    }

    /** 同步 adapter 默认订阅的 key 集合；默认订阅不随模型退订释放 */
    setDefaultKeys(keys: Iterable<string>): void {
        const desired = new Set(keys);
        for (const entry of [...this.entries.values()]) {
            const shouldDefault = desired.has(entry.key);
            if (entry.default === shouldDefault) continue;
            entry.default = shouldDefault;
            if (!shouldDefault) this.releaseIfUnused(entry);
        }
        for (const key of desired) {
            const existing = this.entries.get(key);
            if (existing) {
                existing.default = true;
                continue;
            }
            this.entries.set(key, { key, model: false, default: true, rules: new Set() });
        }
    }

    /**
     * 按当前启用规则的 {ruleId -> watch keys} 同步规则引用，并订阅所有缺少订阅的 key。
     * 返回订阅失败（不含断线和已取消）的错误列表。
     */
    async syncRuleWatches(active: Map<string, string[]>): Promise<SubscriptionError[]> {
        const desired = new Map<string, Set<string>>();
        for (const [ruleId, keys] of active) {
            for (const key of keys) {
                let set = desired.get(key);
                if (!set) {
                    set = new Set();
                    desired.set(key, set);
                }
                set.add(ruleId);
            }
        }
        for (const entry of [...this.entries.values()]) {
            const next = desired.get(entry.key) ?? new Set<string>();
            const added = [...next].filter((ruleId) => !entry.rules.has(ruleId));
            entry.rules = new Set(next);
            if (!entry.model && !entry.default && entry.rules.size === 0) {
                this.releaseIfUnused(entry);
                continue;
            }
            // 已有订阅时（例如模型先订阅了该 key，或另一条规则已经在监听），新加入的规则仍需拿到当前值作为 initial
            if (added.length > 0 && entry.subscriptionId && entry.value) {
                const result: HubSubscribeResult = {
                    subscriptionId: entry.subscriptionId,
                    exists: entry.value.exists,
                    ...(entry.value.exists ? { value: entry.value.value } : {}),
                };
                try {
                    this.handlers.onInitial(entry.key, result, added);
                } catch (error) {
                    console.warn(`[myde-pi] 新增规则监听 ${entry.key} 初始处理失败: ${errorMessage(error)}`);
                }
            }
        }
        for (const [key, ruleIds] of desired) {
            if (this.entries.has(key)) continue;
            this.entries.set(key, { key, model: false, default: false, rules: new Set(ruleIds) });
        }
        return this.subscribeMissing();
    }

    async subscribeModel(key: string): Promise<HubSubscribeResult> {
        const existing = this.entries.get(key);
        const entry: SubscriptionEntry = existing ?? { key, model: false, default: false, rules: new Set() };
        if (!existing) this.entries.set(key, entry);
        const wasModel = entry.model;
        entry.model = true;
        try {
            return await this.subscribeEntry(entry);
        } catch (error) {
            if (!existing) {
                entry.model = false;
                if (entry.rules.size === 0 && !entry.default) this.entries.delete(key);
            } else if (!wasModel && entry.rules.size === 0 && !entry.default) {
                entry.model = false;
            }
            throw error;
        }
    }

    async unsubscribeModel(subscriptionId: string): Promise<string | undefined> {
        const key = this.bySubscriptionId.get(subscriptionId);
        if (!key) return undefined;
        const entry = this.entries.get(key);
        if (!entry?.model) return undefined;
        entry.model = false;
        if (entry.rules.size === 0 && !entry.default) {
            const currentId = entry.subscriptionId;
            this.entries.delete(key);
            if (currentId) {
                this.bySubscriptionId.delete(currentId);
                await this.getClient()
                    ?.hubUnsubscribe(currentId)
                    .catch(() => {});
            }
        }
        return key;
    }

    /** 断线：保留消费者结构，清空桌面 subscriptionId 和缓存值 */
    disconnect(): void {
        this.generation++;
        for (const entry of this.entries.values()) {
            entry.subscriptionId = undefined;
            entry.value = undefined;
            entry.pending = undefined;
        }
        this.bySubscriptionId.clear();
    }

    dispose(): void {
        this.disconnect();
        this.entries.clear();
    }

    /**
     * 处理桌面 state 事件，更新缓存；返回订阅 key、模型是否直接订阅了该 key、是否为本地已知订阅。
     * 桌面也可能推送它自己建立的临时订阅事件（id 不在表中），此时按事件 key 交给上层与 filter 处理。
     * 事件 key 是订阅时的 key（含通配）。
     */
    handleStateEvent(event: AgentStateEvent): { key: string; model: boolean; known: boolean } {
        const key = this.bySubscriptionId.get(event.subscriptionId);
        if (!key) return { key: event.key, model: false, known: false };
        const entry = this.entries.get(key);
        if (!entry) return { key: event.key, model: false, known: false };
        entry.value = {
            exists: event.exists,
            ...(event.exists ? { value: event.value } : {}),
        };
        return { key, model: entry.model || entry.default, known: true };
    }

    private async subscribeMissing(): Promise<SubscriptionError[]> {
        if (!this.getClient()) return [];
        const tasks: Array<Promise<SubscriptionError | undefined>> = [];
        for (const entry of this.entries.values()) {
            if (entry.subscriptionId || entry.pending) continue;
            if (!entry.model && !entry.default && entry.rules.size === 0) continue;
            tasks.push(
                this.subscribeEntry(entry)
                    .then(() => undefined)
                    .catch((error): SubscriptionError | undefined => {
                        const message = errorMessage(error);
                        if (message === "subscription cancelled") return undefined;
                        return { key: entry.key, error: message };
                    }),
            );
        }
        const results = await Promise.all(tasks);
        return results.filter((item): item is SubscriptionError => item !== undefined);
    }

    private subscribeEntry(entry: SubscriptionEntry): Promise<HubSubscribeResult> {
        const cached = subscriptionResult(entry);
        if (cached) return Promise.resolve(cached);
        if (entry.pending) return entry.pending;
        const client = this.getClient();
        if (!client) return Promise.reject(new Error("未连接 myde 桌面"));
        const generation = this.generation;
        let tracked: Promise<HubSubscribeResult>;
        const request = client.hubGetAndSubscribe(entry.key).then((result) => {
            if (
                generation !== this.generation ||
                this.getClient() !== client ||
                this.entries.get(entry.key) !== entry ||
                (!entry.model && !entry.default && entry.rules.size === 0)
            ) {
                void client.hubUnsubscribe(result.subscriptionId).catch(() => {});
                throw new Error("subscription cancelled");
            }
            entry.subscriptionId = result.subscriptionId;
            entry.value = {
                exists: result.exists,
                ...(result.exists ? { value: result.value } : {}),
            };
            this.bySubscriptionId.set(result.subscriptionId, entry.key);
            try {
                this.handlers.onInitial(entry.key, result);
            } catch (error) {
                console.warn(`[myde-pi] 初始订阅处理 ${entry.key} 失败: ${errorMessage(error)}`);
            }
            return result;
        });
        tracked = request.finally(() => {
            if (entry.pending === tracked) entry.pending = undefined;
        });
        entry.pending = tracked;
        return tracked;
    }

    private releaseIfUnused(entry: SubscriptionEntry): void {
        if (entry.model || entry.default || entry.rules.size > 0) return;
        if (this.entries.get(entry.key) !== entry) return;
        const subscriptionId = entry.subscriptionId;
        this.entries.delete(entry.key);
        if (!subscriptionId) return;
        this.bySubscriptionId.delete(subscriptionId);
        void this.getClient()
            ?.hubUnsubscribe(subscriptionId)
            .catch(() => {});
    }
}
