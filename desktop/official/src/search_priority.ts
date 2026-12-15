/**
 * 搜索优先级规则。
 *
 * 规则是共享集合 `search.<dev>.priority`：本机负责持久化自己创建的规则，互联桥把规则
 * 同步给其他设备；每条规则按 provider / device / localId / variant 匹配搜索结果并
 * 给结果匹配分加 boost。`device: "$local"` 在搜索时解析为当前设备 id。
 */

import type { Registry } from "./registry";
import { makeUserId, sharedCollectionKey, sharedItemKey } from "./user_registry_keys";

export interface SearchPriorityMatch {
    provider?: string;
    device?: string;
    localId?: string;
    variant?: string;
}

export interface SearchPriorityRule {
    id: string;
    match: SearchPriorityMatch;
    boost: number;
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface SearchPriorityRuleInput {
    id?: string;
    match?: SearchPriorityMatch;
    boost: number;
    enabled?: boolean;
}

export interface SearchPriorityRulePatch {
    match?: SearchPriorityMatch;
    boost?: number;
    enabled?: boolean;
}

export interface SearchPriorityItem {
    provider: string;
    device: string;
    localId: string;
    variant?: string;
}

const RULE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MATCH_FIELDS = ["provider", "device", "localId", "variant"] as const;
const MAX_MATCH_LENGTH = 256;
const MAX_BOOST = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeMatchField(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new Error(`match.${field} 必须是字符串`);
    const text = value.trim();
    if (!text) return undefined;
    if (text.length > MAX_MATCH_LENGTH) throw new Error(`match.${field} 超过 ${MAX_MATCH_LENGTH} 字符`);
    return text;
}

export function normalizeSearchPriorityMatch(input: unknown): SearchPriorityMatch {
    if (input === undefined || input === null) return {};
    if (!isRecord(input)) throw new Error("match 必须是对象");
    const match: SearchPriorityMatch = {};
    for (const field of MATCH_FIELDS) {
        const value = normalizeMatchField(input[field], field);
        if (value !== undefined) match[field] = value;
    }
    return match;
}

export function normalizeSearchPriorityBoost(value: unknown): number {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("boost 必须是有限数字");
    if (Math.abs(value) > MAX_BOOST) throw new Error(`boost 绝对值不能超过 ${MAX_BOOST}`);
    return value;
}

export function normalizeSearchPriorityRuleId(value: unknown): string {
    if (typeof value !== "string" || !RULE_ID_PATTERN.test(value)) {
        throw new Error("规则 id 必须是 1-64 位字母、数字、下划线或连字符");
    }
    return value;
}

function normalizeStoredRule(value: unknown, requireLocalId: boolean): SearchPriorityRule | undefined {
    if (!isRecord(value)) return undefined;
    try {
        const id = requireLocalId
            ? normalizeSearchPriorityRuleId(value.id)
            : typeof value.id === "string" && value.id
              ? value.id
              : "";
        if (!id && !requireLocalId) return undefined;
        const match = normalizeSearchPriorityMatch(value.match);
        const boost = normalizeSearchPriorityBoost(value.boost);
        const enabled = value.enabled !== false;
        const createdAt = typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : 0;
        const updatedAt = typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt;
        return { id, match, boost, enabled, createdAt, updatedAt };
    } catch {
        return undefined;
    }
}

export function normalizeSearchPriorityUpdate(input: unknown): SearchPriorityRulePatch {
    if (!isRecord(input)) throw new Error("规则更新值必须是对象");
    const patch: SearchPriorityRulePatch = {};
    if ("match" in input) patch.match = normalizeSearchPriorityMatch(input.match);
    if ("boost" in input) patch.boost = normalizeSearchPriorityBoost(input.boost);
    if ("enabled" in input) {
        if (typeof input.enabled !== "boolean") throw new Error("enabled 必须是 bool");
        patch.enabled = input.enabled;
    }
    return patch;
}

function globToRegExp(pattern: string): RegExp {
    const escaped = pattern
        .split("*")
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${escaped}$`);
}

function matchPattern(pattern: string | undefined, value: string): boolean {
    if (pattern === undefined || pattern === "" || pattern === "*") return true;
    if (!pattern.includes("*")) return pattern === value;
    return globToRegExp(pattern).test(value);
}

export function searchPriorityRuleMatches(
    rule: SearchPriorityRule,
    item: SearchPriorityItem,
    localDeviceId: string,
): boolean {
    if (!rule.enabled) return false;
    const { match } = rule;
    if (!matchPattern(match.provider, item.provider)) return false;
    if (match.device !== undefined && match.device !== "" && match.device !== "*") {
        if (match.device === "$local") {
            if (item.device !== localDeviceId) return false;
        } else if (!matchPattern(match.device, item.device)) {
            return false;
        }
    }
    if (!matchPattern(match.localId, item.localId)) return false;
    if (match.variant !== undefined && match.variant !== "" && match.variant !== "*") {
        if (!item.variant || !matchPattern(match.variant, item.variant)) return false;
    }
    return true;
}

export function sumSearchPriorityBoost(
    rules: readonly SearchPriorityRule[],
    item: SearchPriorityItem,
    localDeviceId: string,
): number {
    let boost = 0;
    for (const rule of rules) {
        if (searchPriorityRuleMatches(rule, item, localDeviceId)) boost += rule.boost;
    }
    return boost;
}

export interface SearchPriorityStoreOptions {
    localDeviceId: string;
    raw: Registry<any>;
    user: Registry<any>;
    load: () => unknown;
    save: (rules: SearchPriorityRule[]) => void;
    onChange?: () => void;
    now?: () => number;
}

/**
 * 本机搜索优先级规则的持久化与共享集合桥接。
 *
 * raw 里保存本机拥有的规则（全局 item id），互联桥广播到对端；
 * 其他设备的规则由互联桥写入 user，effectiveRules() 扫描 user 上的全部规则用于匹配。
 */
export class SearchPriorityStore {
    private readonly localDeviceId: string;
    private readonly raw: Registry<any>;
    private readonly user: Registry<any>;
    private readonly load: () => unknown;
    private readonly save: (rules: SearchPriorityRule[]) => void;
    private readonly onChange?: () => void;
    private readonly now: () => number;
    private readonly rules = new Map<string, SearchPriorityRule>();
    private effectiveCache: SearchPriorityRule[] | undefined;
    private nextSeq = 1;

    constructor(options: SearchPriorityStoreOptions) {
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
                const rule = normalizeStoredRule(raw, true);
                if (rule) this.rules.set(rule.id, rule);
            }
        }
        this.user.onAny(() => {
            this.effectiveCache = undefined;
        });
        this.registerCreateAction();
        for (const rule of this.rules.values()) {
            this.registerRuleActions(rule.id);
            this.writeRawRule(rule);
        }
        this.publishList();
    }

    create(input: SearchPriorityRuleInput): SearchPriorityRule {
        if (!isRecord(input)) throw new Error("创建规则的值必须是对象");
        const match = normalizeSearchPriorityMatch(input.match);
        const boost = normalizeSearchPriorityBoost(input.boost);
        if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
            throw new Error("enabled 必须是 bool");
        }
        const providedId = input.id !== undefined && input.id !== "" ? normalizeSearchPriorityRuleId(input.id) : undefined;
        const id = providedId ?? this.generateId();
        if (this.rules.has(id)) throw new Error(`搜索优先级规则已存在: ${id}`);
        const now = this.now();
        const rule: SearchPriorityRule = {
            id,
            match,
            boost,
            enabled: input.enabled !== false,
            createdAt: now,
            updatedAt: now,
        };
        this.rules.set(id, rule);
        this.effectiveCache = undefined;
        this.persist();
        this.registerRuleActions(id);
        this.writeRawRule(rule);
        this.publishList();
        this.onChange?.();
        return rule;
    }

    update(id: string, input: unknown): SearchPriorityRule {
        const existing = this.rules.get(id);
        if (!existing) throw new Error(`搜索优先级规则不存在: ${id}`);
        const patch = normalizeSearchPriorityUpdate(input);
        const next: SearchPriorityRule = {
            ...existing,
            ...(patch.match !== undefined ? { match: patch.match } : {}),
            ...(patch.boost !== undefined ? { boost: patch.boost } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            updatedAt: this.now(),
        };
        this.rules.set(id, next);
        this.effectiveCache = undefined;
        this.persist();
        this.writeRawRule(next);
        this.onChange?.();
        return next;
    }

    delete(id: string): boolean {
        if (!this.rules.has(id)) return false;
        this.rules.delete(id);
        this.effectiveCache = undefined;
        this.persist();
        this.raw.deleteData(this.rawItemKey(id) as never);
        this.publishList();
        this.onChange?.();
        return true;
    }

    /** 互联桥在属主设备上收到远端规则动作时调用 */
    applyRemoteUpdate(id: string, input: unknown): void {
        if (!this.rules.has(id)) return;
        this.update(id, input);
    }

    applyRemoteDelete(id: string): void {
        this.delete(id);
    }

    /** 所有设备（本机 + 互联同步来的远端）当前生效的规则 */
    effectiveRules(): SearchPriorityRule[] {
        if (this.effectiveCache) return this.effectiveCache;
        const out = new Map<string, SearchPriorityRule>();
        for (const key of this.user.keys()) {
            const match = /^search\.([^.]+)\.priority$/.exec(key);
            if (!match) continue;
            const deviceId = match[1];
            const ids = this.user.peek(key);
            if (!Array.isArray(ids)) continue;
            for (const id of ids) {
                if (typeof id !== "string") continue;
                const itemKey = `search.${deviceId}.priority.${id}`;
                const value = this.user.peek(itemKey);
                const rule = normalizeStoredRule(value, false);
                if (rule) out.set(itemKey, rule);
            }
        }
        // 互联桥尚未把本机规则镜像到 user 时也保证本机规则生效
        for (const rule of this.rules.values()) {
            const globalId = makeUserId(this.localDeviceId, rule.id);
            const itemKey = `search.${this.localDeviceId}.priority.${globalId}`;
            if (!out.has(itemKey)) out.set(itemKey, rule);
        }
        this.effectiveCache = [...out.values()];
        return this.effectiveCache;
    }

    boostFor(item: SearchPriorityItem): number {
        return sumSearchPriorityBoost(this.effectiveRules(), item, this.localDeviceId);
    }

    private generateId(): string {
        let id: string;
        do {
            id = `r_${this.nextSeq++}_${Math.random().toString(36).slice(2, 8)}`;
        } while (this.rules.has(id));
        return id;
    }

    private persist(): void {
        this.save([...this.rules.values()].map((rule) => ({ ...rule, match: { ...rule.match } })));
    }

    private rawListKey(): string {
        return sharedCollectionKey("search.priority", this.localDeviceId);
    }

    private rawItemKey(ruleId: string): string {
        return sharedItemKey("search.priority", this.localDeviceId, makeUserId(this.localDeviceId, ruleId));
    }

    private writeRawRule(rule: SearchPriorityRule): void {
        this.raw.setData(this.rawItemKey(rule.id) as never, { ...rule } as never);
    }

    private publishList(): void {
        this.raw.setData(
            this.rawListKey() as never,
            [...this.rules.keys()].map((id) => makeUserId(this.localDeviceId, id)) as never,
        );
    }

    private userCreateKey(): string {
        return `search.${this.localDeviceId}.priority.create`;
    }

    private userRuleBase(ruleId: string): string {
        return sharedItemKey(
            "search.priority",
            this.localDeviceId,
            makeUserId(this.localDeviceId, ruleId),
        );
    }

    private registerCreateAction(): void {
        this.user.setSetCallback(this.userCreateKey() as never, async (value: unknown) => {
            this.create(value as SearchPriorityRuleInput);
        });
    }

    private registerRuleActions(ruleId: string): void {
        const base = this.userRuleBase(ruleId);
        this.user.setSetCallback(`${base}.update` as never, async (value: unknown) => {
            this.update(ruleId, value);
        });
        this.user.setSetCallback(`${base}.delete` as never, async () => {
            this.delete(ruleId);
        });
    }
}
