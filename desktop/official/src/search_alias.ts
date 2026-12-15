/**
 * 搜索输入别名。
 *
 * 与优先级规则一样是互联共享集合 `search.<dev>.alias`：本机持久化自己的规则，
 * 互联桥同步其他设备的规则；搜索前把完全匹配的输入替换成规范搜索词。
 */

import type { Registry } from "./registry";
import { makeUserId, sharedCollectionKey, sharedItemKey } from "./user_registry_keys";

export interface SearchAlias {
    id: string;
    /** 用户输入的完整别名（trim 后精确匹配） */
    match: string;
    /** 替换后的规范搜索词 */
    replace: string;
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface SearchAliasInput {
    id?: string;
    match: string;
    replace: string;
    enabled?: boolean;
}

export interface SearchAliasPatch {
    match?: string;
    replace?: string;
    enabled?: boolean;
}

const RULE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MATCH_LENGTH = 200;
const MAX_REPLACE_LENGTH = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeText(value: unknown, field: string, maxLength: number): string {
    if (typeof value !== "string") throw new Error(`${field} 必须是字符串`);
    const text = value.trim();
    if (!text) throw new Error(`${field} 不能为空`);
    if (text.length > maxLength) throw new Error(`${field} 超过 ${maxLength} 字符`);
    return text;
}

export function normalizeSearchAliasId(value: unknown): string {
    if (typeof value !== "string" || !RULE_ID_PATTERN.test(value)) {
        throw new Error("别名 id 必须是 1-64 位字母、数字、下划线或连字符");
    }
    return value;
}

function normalizeStoredAlias(value: unknown, requireLocalId: boolean): SearchAlias | undefined {
    if (!isRecord(value)) return undefined;
    try {
        const id = requireLocalId
            ? normalizeSearchAliasId(value.id)
            : typeof value.id === "string" && value.id
              ? value.id
              : "";
        if (!id) return undefined;
        const match = normalizeText(value.match, "match", MAX_MATCH_LENGTH);
        const replace = normalizeText(value.replace, "replace", MAX_REPLACE_LENGTH);
        const enabled = value.enabled !== false;
        const createdAt = typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : 0;
        const updatedAt =
            typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt;
        return { id, match, replace, enabled, createdAt, updatedAt };
    } catch {
        return undefined;
    }
}

export function normalizeSearchAliasUpdate(input: unknown): SearchAliasPatch {
    if (!isRecord(input)) throw new Error("别名更新值必须是对象");
    const patch: SearchAliasPatch = {};
    if ("match" in input) patch.match = normalizeText(input.match, "match", MAX_MATCH_LENGTH);
    if ("replace" in input) patch.replace = normalizeText(input.replace, "replace", MAX_REPLACE_LENGTH);
    if ("enabled" in input) {
        if (typeof input.enabled !== "boolean") throw new Error("enabled 必须是 bool");
        patch.enabled = input.enabled;
    }
    return patch;
}

export interface SearchAliasStoreOptions {
    localDeviceId: string;
    raw: Registry<any>;
    user: Registry<any>;
    load: () => unknown;
    save: (aliases: SearchAlias[]) => void;
    onChange?: () => void;
    now?: () => number;
}

export class SearchAliasStore {
    private readonly localDeviceId: string;
    private readonly raw: Registry<any>;
    private readonly user: Registry<any>;
    private readonly load: () => unknown;
    private readonly save: (aliases: SearchAlias[]) => void;
    private readonly onChange?: () => void;
    private readonly now: () => number;
    private readonly aliases = new Map<string, SearchAlias>();
    private effectiveCache: SearchAlias[] | undefined;
    private nextSeq = 1;

    constructor(options: SearchAliasStoreOptions) {
        this.localDeviceId = options.localDeviceId;
        this.raw = options.raw;
        this.user = options.user;
        this.load = options.load;
        this.save = options.save;
        this.onChange = options.onChange;
        this.now = options.now ?? Date.now;
    }

    init(): void {
        const loaded = this.load();
        if (Array.isArray(loaded)) {
            for (const raw of loaded) {
                const alias = normalizeStoredAlias(raw, true);
                if (alias) this.aliases.set(alias.id, alias);
            }
        }
        this.user.onAny(() => {
            this.effectiveCache = undefined;
        });
        this.registerCreateAction();
        for (const alias of this.aliases.values()) {
            this.registerAliasActions(alias.id);
            this.writeRawAlias(alias);
        }
        this.publishList();
    }

    create(input: SearchAliasInput): SearchAlias {
        if (!isRecord(input)) throw new Error("创建别名的值必须是对象");
        const match = normalizeText(input.match, "match", MAX_MATCH_LENGTH);
        const replace = normalizeText(input.replace, "replace", MAX_REPLACE_LENGTH);
        if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new Error("enabled 必须是 bool");
        const providedId = input.id !== undefined && input.id !== "" ? normalizeSearchAliasId(input.id) : undefined;
        const id = providedId ?? this.generateId();
        if (this.aliases.has(id)) throw new Error(`搜索别名已存在: ${id}`);
        const now = this.now();
        const alias: SearchAlias = {
            id,
            match,
            replace,
            enabled: input.enabled !== false,
            createdAt: now,
            updatedAt: now,
        };
        this.aliases.set(id, alias);
        this.effectiveCache = undefined;
        this.persist();
        this.registerAliasActions(id);
        this.writeRawAlias(alias);
        this.publishList();
        this.onChange?.();
        return alias;
    }

    update(id: string, input: unknown): SearchAlias {
        const existing = this.aliases.get(id);
        if (!existing) throw new Error(`搜索别名不存在: ${id}`);
        const patch = normalizeSearchAliasUpdate(input);
        const next: SearchAlias = {
            ...existing,
            ...(patch.match !== undefined ? { match: patch.match } : {}),
            ...(patch.replace !== undefined ? { replace: patch.replace } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            updatedAt: this.now(),
        };
        this.aliases.set(id, next);
        this.effectiveCache = undefined;
        this.persist();
        this.writeRawAlias(next);
        this.onChange?.();
        return next;
    }

    delete(id: string): boolean {
        if (!this.aliases.has(id)) return false;
        this.aliases.delete(id);
        this.effectiveCache = undefined;
        this.persist();
        this.raw.deleteData(this.rawItemKey(id) as never);
        this.publishList();
        this.onChange?.();
        return true;
    }

    applyRemoteUpdate(id: string, input: unknown): void {
        if (!this.aliases.has(id)) return;
        this.update(id, input);
    }

    applyRemoteDelete(id: string): void {
        this.delete(id);
    }

    effectiveAliases(): SearchAlias[] {
        if (this.effectiveCache) return this.effectiveCache;
        const out = new Map<string, SearchAlias>();
        for (const key of this.user.keys()) {
            const match = /^search\.([^.]+)\.alias$/.exec(key);
            if (!match) continue;
            const deviceId = match[1];
            const ids = this.user.peek(key);
            if (!Array.isArray(ids)) continue;
            for (const id of ids) {
                if (typeof id !== "string") continue;
                const itemKey = `search.${deviceId}.alias.${id}`;
                const alias = normalizeStoredAlias(this.user.peek(itemKey), false);
                if (alias) out.set(itemKey, alias);
            }
        }
        for (const alias of this.aliases.values()) {
            const globalId = makeUserId(this.localDeviceId, alias.id);
            const itemKey = `search.${this.localDeviceId}.alias.${globalId}`;
            if (!out.has(itemKey)) out.set(itemKey, alias);
        }
        this.effectiveCache = [...out.values()];
        return this.effectiveCache;
    }

    resolve(query: string): string | undefined {
        const trimmed = query.trim();
        if (!trimmed) return undefined;
        for (const alias of this.effectiveAliases()) {
            if (alias.enabled && alias.match === trimmed) return alias.replace;
        }
        return undefined;
    }

    private generateId(): string {
        let id: string;
        do {
            id = `a_${this.nextSeq++}_${Math.random().toString(36).slice(2, 8)}`;
        } while (this.aliases.has(id));
        return id;
    }

    private persist(): void {
        this.save([...this.aliases.values()].map((alias) => ({ ...alias })));
    }

    private rawListKey(): string {
        return sharedCollectionKey("search.alias", this.localDeviceId);
    }

    private rawItemKey(aliasId: string): string {
        return sharedItemKey("search.alias", this.localDeviceId, makeUserId(this.localDeviceId, aliasId));
    }

    private writeRawAlias(alias: SearchAlias): void {
        this.raw.setData(this.rawItemKey(alias.id) as never, { ...alias } as never);
    }

    private publishList(): void {
        this.raw.setData(
            this.rawListKey() as never,
            [...this.aliases.keys()].map((id) => makeUserId(this.localDeviceId, id)) as never,
        );
    }

    private userRuleBase(aliasId: string): string {
        return sharedItemKey("search.alias", this.localDeviceId, makeUserId(this.localDeviceId, aliasId));
    }

    private registerCreateAction(): void {
        this.user.setSetCallback(`search.${this.localDeviceId}.alias.create` as never, async (value: unknown) => {
            this.create(value as SearchAliasInput);
        });
    }

    private registerAliasActions(aliasId: string): void {
        const base = this.userRuleBase(aliasId);
        this.user.setSetCallback(`${base}.update` as never, async (value: unknown) => {
            this.update(aliasId, value);
        });
        this.user.setSetCallback(`${base}.delete` as never, async () => {
            this.delete(aliasId);
        });
    }
}
