/**
 * 搜索提供器注册表与远端聚合。
 *
 * provider 定义是共享集合 `search.<dev>.provider`：本机发布自己的 provider，
 * 互联桥把定义同步给其他设备并把远端修改/动作转发回属主设备。
 * provider 的搜索代码、结果对象和 invoke 行为都留在属主设备；
 * 结果列表和每个结果的数据通过 provider 项下的动态子键同步：
 *
 *   search.<owner>.provider.<owner>/<id>.results
 *   search.<owner>.provider.<owner>/<id>.results.<owner>/<sid>
 *   search.<owner>.provider.<owner>/<id>.results.<owner>/<sid>.icon
 *   search.<owner>.provider.<owner>/<id>.results.<owner>/<sid>.invoke
 */

import type { ScriptModule } from "../../../src/sys_api/script_runner";
import type { Registry } from "./registry";
import type { SearchItemRef, SearchProvider, SearchResult } from "./search";
import {
    invokeProviderScript,
    loadProviderScript,
    type ProviderExec,
    type ProviderScriptRuntime,
    searchProviderScript,
    validateProviderCode,
} from "./search_provider_script";
import { makeUserId, parseUserId, sharedCollectionKey, sharedItemKey, userIdLocal } from "./user_registry_keys";

export type SearchProviderKind = "builtin" | "custom";

/**
 * provider 的输入过滤规则：对最终搜索词（别名替换后）执行正则匹配，不匹配就不运行该 provider。
 * 字符串是正则源码简写，也可以传 `{pattern, flags?}` 指定 flags（不支持 g/y）。
 */
export type SearchProviderFilter = string | { pattern: string; flags?: string };

export interface SearchProviderDefinition {
    id: string;
    name: string;
    description?: string;
    kind: SearchProviderKind;
    enabled: boolean;
    order?: number;
    limit?: number;
    /** 只有搜索词匹配该正则时才触发该 provider；省略表示所有搜索词都触发 */
    filter?: SearchProviderFilter;
    /** 自定义 provider 的 CommonJS 脚本（只在属主设备执行） */
    code?: string;
    createdAt: number;
    updatedAt: number;
}

export interface SearchProviderInput {
    id?: string;
    name: string;
    description?: string;
    kind?: "custom";
    enabled?: boolean;
    order?: number;
    limit?: number;
    filter?: SearchProviderFilter | null;
    /** 自定义 provider 的 CommonJS 脚本；必须导出 search，可选导出 invoke */
    code?: string;
}

export interface SearchProviderPatch {
    name?: string;
    description?: string;
    enabled?: boolean;
    order?: number;
    limit?: number;
    /** 传 null 或空字符串清除过滤 */
    filter?: SearchProviderFilter | null;
    code?: string;
}

export interface SearchProviderSearchRequest {
    requestId: string;
    query: string;
}

/** invoke 的值是目标设备 id（devid）；true/省略表示结果所属设备。具体行为由 provider 内部处理 */
export type SearchProviderInvokeValue = boolean | string;

export interface SearchProviderResultMeta {
    label: string;
    subtitle?: string;
    badge?: string;
    score?: number;
    /** 设备内稳定局部 id；优先级规则、selection ref 和内置 provider 的本地动作使用 */
    localId: string;
    variant?: string;
    /** 内部字段：该结果属于哪次搜索请求（同一 provider 可并发多个请求） */
    requestId?: string;
}

export interface SearchProviderResultEntry {
    deviceId: string;
    globalId: string;
    definition: SearchProviderDefinition;
}

export interface SearchProviderEffectiveEntry {
    deviceId: string;
    globalId: string;
    definition: SearchProviderDefinition;
}

export interface SearchProviderManagerOptions {
    localDeviceId: string;
    raw: Registry<any>;
    user: Registry<any>;
    load: () => unknown;
    save: (definitions: SearchProviderDefinition[]) => void;
    toPortableIcon?: (src: string) => Promise<string | undefined>;
    /** 请求端点击远端内置 apps 结果前：显示占位卡、markAutoPull */
    prepareRemoteLaunch?: (info: { deviceId: string; appId: string; title: string }) => void;
    /** 在指定设备启动应用；devid 非本机时通过互联的应用启动动作转发 */
    launchAppOnDevice?: (info: {
        deviceId: string;
        app: string;
        actionId?: string;
        args?: string[];
    }) => void | Promise<void>;
    /** 点击远端窗口结果：在本地虚拟屏里跳到对应的镜像/待拉取窗口；无本地窗口时返回 false */
    jumpToRemoteWindow?: (info: { deviceId: string; windowId: string }) => boolean;
    /** 跨设备请求：让发起设备为属主设备上的应用准备启动占位并 markAutoPull */
    requestRemoteLaunchPrepare?: (info: { deviceId: string; appId: string; title: string }) => Promise<void> | void;
    /** 自定义 provider 脚本可调用的命令执行能力 */
    exec?: ProviderExec;
    /** 自定义 provider 脚本 vm 运行时（由桌面加载器提供） */
    scriptRunner?: ProviderScriptRuntime;
    now?: () => number;
}

type RuntimeEntry = {
    provider: SearchProvider;
    name: string;
    description?: string;
    defaultOrder: number;
    defaultLimit: number;
};

type RequestState = {
    requestId: string;
    query: string;
    at: number;
    globalIds: string[];
};

type StoredResult = {
    providerId: string;
    globalId: string;
    requestId: string;
    result: SearchResult;
    meta: SearchProviderResultMeta;
};

const PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_NAME_LENGTH = 100;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_FILTER_PATTERN_LENGTH = 256;
const MAX_ACTIVE_REQUESTS = 8;
const REMOTE_SEARCH_TIMEOUT_MS = 700;
const REMOTE_ICON_TIMEOUT_MS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeOptionalNumber(value: unknown, field: string, integer = false): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} 必须是有限数字`);
    if (integer && !Number.isInteger(value)) throw new Error(`${field} 必须是整数`);
    if (Math.abs(value) > 1_000_000) throw new Error(`${field} 超出范围`);
    return value;
}

function normalizeName(value: unknown) {
    if (typeof value !== "string") throw new Error("name 必须是字符串");
    const text = value.trim();
    if (!text) throw new Error("name 不能为空");
    if (text.length > MAX_NAME_LENGTH) throw new Error(`name 超过 ${MAX_NAME_LENGTH} 字符`);
    return text;
}

function normalizeDescription(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") throw new Error("description 必须是字符串");
    const text = value.trim();
    if (text.length > MAX_DESCRIPTION_LENGTH) throw new Error(`description 超过 ${MAX_DESCRIPTION_LENGTH} 字符`);
    return text || undefined;
}

function normalizeLimit(value: unknown): number | undefined {
    const limit = normalizeOptionalNumber(value, "limit", true);
    if (limit === undefined) return undefined;
    if (limit < 1 || limit > 100) throw new Error("limit 必须在 1~100 之间");
    return limit;
}

function normalizeFilter(value: unknown): SearchProviderFilter | undefined {
    if (value === undefined || value === null) return undefined;
    let pattern: string;
    let flags = "";
    let isString = false;
    if (typeof value === "string") {
        pattern = value;
        isString = true;
    } else if (isRecord(value)) {
        if (typeof value.pattern !== "string") throw new Error("filter.pattern 必须是字符串");
        pattern = value.pattern;
        if (value.flags !== undefined && value.flags !== null) {
            if (typeof value.flags !== "string") throw new Error("filter.flags 必须是字符串");
            flags = value.flags;
        }
    } else {
        throw new Error("filter 必须是正则表达式字符串或 {pattern, flags?}");
    }
    if (!pattern) return undefined;
    if (pattern.length > MAX_FILTER_PATTERN_LENGTH) {
        throw new Error(`filter.pattern 超过 ${MAX_FILTER_PATTERN_LENGTH} 字符`);
    }
    if (!/^[imsdu]*$/.test(flags)) throw new Error("filter.flags 只支持 i/m/s/d/u，且不能重复");
    try {
        new RegExp(pattern, flags);
    } catch (error) {
        throw new Error(`filter 正则无效：${error instanceof Error ? error.message : String(error)}`);
    }
    if (isString) return pattern;
    return { pattern, ...(flags ? { flags } : {}) };
}

/** 判断搜索词是否触发该 provider；未设置 filter 总是触发 */
export function matchesSearchProviderFilter(filter: SearchProviderFilter | undefined, query: string): boolean {
    if (!filter) return true;
    const pattern = typeof filter === "string" ? filter : filter.pattern;
    const flags = typeof filter === "string" ? "" : (filter.flags ?? "");
    try {
        return new RegExp(pattern, flags).test(query);
    } catch {
        return false;
    }
}

function normalizeProviderId(value: unknown): string {
    if (typeof value !== "string" || !PROVIDER_ID_PATTERN.test(value)) {
        throw new Error("provider id 必须是 1-64 位字母、数字、下划线或连字符");
    }
    return value;
}

function normalizeStoredDefinition(value: unknown, forcedId?: string): SearchProviderDefinition | undefined {
    if (!isRecord(value)) return undefined;
    try {
        const id = forcedId ?? normalizeProviderId(value.id);
        const name = normalizeName(value.name);
        const kind = value.kind === "custom" ? "custom" : "builtin";
        const enabled = value.enabled !== false;
        const description = normalizeDescription(value.description);
        const order = normalizeOptionalNumber(value.order, "order");
        const limit = normalizeLimit(value.limit);
        const filter = normalizeFilter(value.filter);
        const code = kind === "custom" && value.code !== undefined ? validateProviderCode(value.code) : undefined;
        const createdAt = typeof value.createdAt === "number" && Number.isFinite(value.createdAt) ? value.createdAt : 0;
        const updatedAt =
            typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) ? value.updatedAt : createdAt;
        return {
            id,
            name,
            ...(description !== undefined ? { description } : {}),
            kind,
            enabled,
            ...(order !== undefined ? { order } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(filter !== undefined ? { filter } : {}),
            ...(code !== undefined ? { code } : {}),
            createdAt,
            updatedAt,
        };
    } catch {
        return undefined;
    }
}

function normalizeUpdate(input: unknown): SearchProviderPatch {
    if (!isRecord(input)) throw new Error("provider 更新值必须是对象");
    const patch: SearchProviderPatch = {};
    if ("name" in input) patch.name = normalizeName(input.name);
    if ("description" in input) patch.description = normalizeDescription(input.description);
    if ("enabled" in input) {
        if (typeof input.enabled !== "boolean") throw new Error("enabled 必须是 bool");
        patch.enabled = input.enabled;
    }
    if ("order" in input) patch.order = normalizeOptionalNumber(input.order, "order");
    if ("limit" in input) patch.limit = normalizeLimit(input.limit);
    if ("filter" in input) patch.filter = normalizeFilter(input.filter) ?? null;
    if ("code" in input) patch.code = validateProviderCode(input.code);
    return patch;
}

function parseInvokeValue(value: SearchProviderInvokeValue): { devid?: string } {
    return typeof value === "string" && value ? { devid: value } : {};
}

function parseSearchRequest(value: unknown): { requestId: string; query: string } {
    if (typeof value === "string") {
        return { requestId: "", query: value };
    }
    if (!isRecord(value)) throw new Error("搜索请求必须是 {requestId, query} 对象");
    const query = typeof value.query === "string" ? value.query.trim() : "";
    if (!query) throw new Error("搜索 query 不能为空");
    const requestId = typeof value.requestId === "string" ? value.requestId : "";
    if (requestId && !SAFE_ID_PATTERN.test(requestId)) throw new Error("requestId 格式非法");
    return { requestId, query };
}

function metaFromResult(result: SearchResult, requestId: string): SearchProviderResultMeta {
    return {
        label: result.title,
        ...(result.subtitle !== undefined ? { subtitle: result.subtitle } : {}),
        ...(result.badge !== undefined ? { badge: result.badge } : {}),
        ...(result.score !== undefined ? { score: result.score } : {}),
        localId: result.localId ?? result.id,
        ...(result.variant !== undefined ? { variant: result.variant } : {}),
        requestId,
    };
}

function parseMeta(value: unknown): SearchProviderResultMeta | undefined {
    if (!isRecord(value)) return undefined;
    if (typeof value.label !== "string" || typeof value.localId !== "string") return undefined;
    return {
        label: value.label,
        ...(typeof value.subtitle === "string" ? { subtitle: value.subtitle } : {}),
        ...(typeof value.badge === "string" ? { badge: value.badge } : {}),
        ...(typeof value.score === "number" && Number.isFinite(value.score) ? { score: value.score } : {}),
        localId: value.localId,
        ...(typeof value.variant === "string" ? { variant: value.variant } : {}),
        ...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
    };
}

function storedKey(providerId: string, globalId: string): string {
    return `${providerId}\u0000${globalId}`;
}

export class SearchProviderManager {
    private readonly localDeviceId: string;
    private readonly raw: Registry<any>;
    private readonly user: Registry<any>;
    private readonly load: () => unknown;
    private readonly save: (definitions: SearchProviderDefinition[]) => void;
    private readonly deps: Pick<
        SearchProviderManagerOptions,
        | "toPortableIcon"
        | "prepareRemoteLaunch"
        | "launchAppOnDevice"
        | "jumpToRemoteWindow"
        | "requestRemoteLaunchPrepare"
        | "exec"
    >;
    private readonly scriptRunner?: ProviderScriptRuntime;
    private readonly now: () => number;
    private readonly runtimes = new Map<string, RuntimeEntry>();
    private readonly definitions = new Map<string, SearchProviderDefinition>();
    private readonly compiledScripts = new Map<string, { code: string; module: ScriptModule }>();
    private readonly activeRequests = new Map<string, Map<string, RequestState>>();
    private readonly storedResults = new Map<string, StoredResult>();
    private nextSeq = 1;
    private requestSeq = 1;

    constructor(options: SearchProviderManagerOptions) {
        this.localDeviceId = options.localDeviceId;
        this.raw = options.raw;
        this.user = options.user;
        this.load = options.load;
        this.save = options.save;
        this.deps = {
            toPortableIcon: options.toPortableIcon,
            prepareRemoteLaunch: options.prepareRemoteLaunch,
            launchAppOnDevice: options.launchAppOnDevice,
            jumpToRemoteWindow: options.jumpToRemoteWindow,
            requestRemoteLaunchPrepare: options.requestRemoteLaunchPrepare,
            exec: options.exec,
        };
        this.scriptRunner = options.scriptRunner;
        this.now = options.now ?? Date.now;
    }

    registerRuntime(
        id: string,
        name: string,
        provider: SearchProvider,
        defaults?: { description?: string; order?: number; limit?: number },
    ): void {
        normalizeProviderId(id);
        this.runtimes.set(id, {
            provider,
            name,
            description: defaults?.description,
            defaultOrder: defaults?.order ?? provider.order ?? 100,
            defaultLimit: defaults?.limit ?? provider.limit ?? 8,
        });
    }

    init(): void {
        const loaded = this.load();
        if (Array.isArray(loaded)) {
            for (const raw of loaded) {
                const def = normalizeStoredDefinition(raw);
                if (def) this.definitions.set(def.id, def);
            }
        }
        let dirty = false;
        for (const [id, runtime] of this.runtimes) {
            const existing = this.definitions.get(id);
            if (existing) {
                // 内置 provider 的 kind 由代码决定
                if (existing.kind !== "builtin") {
                    existing.kind = "builtin";
                    dirty = true;
                }
                continue;
            }
            const now = this.now();
            this.definitions.set(id, {
                id,
                name: runtime.name,
                ...(runtime.description !== undefined ? { description: runtime.description } : {}),
                kind: "builtin",
                enabled: true,
                order: runtime.defaultOrder,
                limit: runtime.defaultLimit,
                createdAt: now,
                updatedAt: now,
            });
            dirty = true;
        }
        if (dirty) this.persist();
        this.user.setSetCallback(`search.${this.localDeviceId}.provider.create` as never, async (value: unknown) => {
            this.create(value as SearchProviderInput);
        });
        for (const definition of this.definitions.values()) {
            this.registerDefinitionActions(definition.id);
            this.writeRawDefinition(definition);
        }
        this.publishList();
    }

    localDefinition(id: string): SearchProviderDefinition | undefined {
        return this.definitions.get(id);
    }

    create(input: SearchProviderInput): SearchProviderDefinition {
        if (!isRecord(input)) throw new Error("创建 provider 的值必须是对象");
        const providedId =
            input.id !== undefined && input.id !== "" ? normalizeProviderId(input.id) : this.generateProviderId();
        if (this.definitions.has(providedId) || this.runtimes.has(providedId)) {
            throw new Error(`搜索 provider 已存在: ${providedId}`);
        }
        const name = normalizeName(input.name);
        const description = normalizeDescription(input.description);
        if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new Error("enabled 必须是 bool");
        const order = normalizeOptionalNumber(input.order, "order");
        const limit = normalizeLimit(input.limit);
        const filter = normalizeFilter(input.filter);
        const code = input.code !== undefined ? validateProviderCode(input.code) : undefined;
        const module = code !== undefined ? this.compileCustomScript(providedId, code) : undefined;
        const now = this.now();
        const definition: SearchProviderDefinition = {
            id: providedId,
            name,
            ...(description !== undefined ? { description } : {}),
            kind: "custom",
            enabled: input.enabled !== false,
            ...(order !== undefined ? { order } : {}),
            ...(limit !== undefined ? { limit } : {}),
            ...(filter !== undefined ? { filter } : {}),
            ...(code !== undefined ? { code } : {}),
            createdAt: now,
            updatedAt: now,
        };
        this.definitions.set(providedId, definition);
        if (code !== undefined && module) this.compiledScripts.set(providedId, { code, module });
        this.persist();
        this.registerDefinitionActions(providedId);
        this.writeRawDefinition(definition);
        this.publishList();
        return definition;
    }

    update(id: string, input: unknown): SearchProviderDefinition {
        const existing = this.definitions.get(id);
        if (!existing) throw new Error(`搜索 provider 不存在: ${id}`);
        const patch = normalizeUpdate(input);
        if (patch.code !== undefined && existing.kind !== "custom") {
            throw new Error(`内置搜索 provider 不支持 code: ${id}`);
        }
        const module = patch.code !== undefined ? this.compileCustomScript(id, patch.code) : undefined;
        const next: SearchProviderDefinition = {
            ...existing,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            ...(patch.order !== undefined ? { order: patch.order } : {}),
            ...(patch.limit !== undefined ? { limit: patch.limit } : {}),
            ...(patch.code !== undefined ? { code: patch.code } : {}),
            updatedAt: this.now(),
        };
        if (patch.filter === null) delete next.filter;
        else if (patch.filter !== undefined) next.filter = patch.filter;
        this.definitions.set(id, next);
        if (patch.code !== undefined && module) this.compiledScripts.set(id, { code: patch.code, module });
        this.persist();
        this.writeRawDefinition(next);
        return next;
    }

    delete(id: string): boolean {
        const existing = this.definitions.get(id);
        if (!existing) return false;
        if (existing.kind === "builtin") throw new Error(`内置搜索 provider 不能删除: ${id}`);
        this.definitions.delete(id);
        this.compiledScripts.delete(id);
        this.persist();
        this.clearRawResultKeys(id);
        this.publishList();
        this.raw.deleteData(this.rawBase(id) as never);
        return true;
    }

    applyRemoteUpdate(id: string, input: unknown): void {
        this.update(id, input);
    }

    applyRemoteDelete(id: string): void {
        this.delete(id);
    }

    /** 所有设备（本机 + 远端同步）的 provider 定义 */
    effectiveDefinitions(): SearchProviderEffectiveEntry[] {
        const out = new Map<string, SearchProviderEffectiveEntry>();
        for (const key of this.user.keys()) {
            const match = /^search\.([^.]+)\.provider$/.exec(key);
            if (!match) continue;
            const deviceId = match[1];
            const ids = this.user.peek(key);
            if (!Array.isArray(ids)) continue;
            for (const globalId of ids) {
                if (typeof globalId !== "string") continue;
                const itemKey = `search.${deviceId}.provider.${globalId}`;
                const value = this.user.peek(itemKey);
                const localId = userIdLocal(globalId);
                const def = normalizeStoredDefinition(value, localId);
                if (!def) continue;
                out.set(`${deviceId}\u0000${def.id}`, { deviceId, globalId, definition: def });
            }
        }
        for (const def of this.definitions.values()) {
            const globalId = makeUserId(this.localDeviceId, def.id);
            const key = `${this.localDeviceId}\u0000${def.id}`;
            if (!out.has(key)) out.set(key, { deviceId: this.localDeviceId, globalId, definition: def });
        }
        return [...out.values()];
    }

    /** 给 SearchEngine 的 provider：本机 runtime 包装 + 远端 provider 代理 */
    engineProviders(): SearchProvider[] {
        const local: SearchProvider[] = [];
        for (const [id, runtime] of this.runtimes) {
            const manager = this;
            local.push({
                id,
                get order() {
                    return manager.definitions.get(id)?.order ?? runtime.defaultOrder;
                },
                get limit() {
                    return manager.definitions.get(id)?.limit ?? runtime.defaultLimit;
                },
                search(query: string, signal: AbortSignal) {
                    const def = manager.definitions.get(id);
                    if (!def?.enabled || !matchesSearchProviderFilter(def.filter, query)) return [];
                    return runtime.provider.search(query, signal);
                },
            });
        }
        for (const definition of this.definitions.values()) {
            if (this.runtimes.has(definition.id) || definition.kind !== "custom") continue;
            local.push(this.customEngineProvider(definition.id));
        }
        const remote: SearchProvider[] = [];
        for (const entry of this.effectiveDefinitions()) {
            const { deviceId, definition } = entry;
            if (deviceId === this.localDeviceId || !definition.enabled) continue;
            const limit = definition.limit ?? 8;
            remote.push({
                id: `remote:${deviceId}:${definition.id}`,
                order: definition.order ?? 100,
                limit,
                search: (query, signal) =>
                    matchesSearchProviderFilter(definition.filter, query)
                        ? this.searchRemoteProvider(deviceId, definition.id, query, signal, limit)
                        : [],
            });
        }
        return [...local, ...remote];
    }

    /** 属主设备收到远端 provider.search 动作后本地执行并发布结果 */
    async handleSearchRequest(providerId: string, value: unknown): Promise<void> {
        const request = parseSearchRequest(value);
        const query = request.query;
        const requestId = request.requestId || this.generateRequestId();
        const definition = this.definitions.get(providerId);
        if (!definition) throw new Error(`搜索 provider 不存在: ${providerId}`);
        if (!definition.enabled || !matchesSearchProviderFilter(definition.filter, query)) {
            this.writeRequestState(providerId, requestId, query, []);
            return;
        }
        const runtime = this.runtimes.get(providerId);
        const limit = definition.limit ?? runtime?.defaultLimit ?? 8;
        let results: SearchResult[] = [];
        try {
            const abort = new AbortController();
            if (runtime) {
                results = await runtime.provider.search(query, abort.signal);
            } else if (definition.kind === "custom") {
                results = await this.searchCustomProvider(definition, query, abort.signal);
            }
            results = results.slice(0, limit);
        } catch (error) {
            console.warn(`[search] provider ${providerId} 搜索失败:`, error);
            results = [];
        }
        this.writeRequestState(providerId, requestId, query, results);
    }

    /** 属主设备执行结果 invoke：具体行为在本机 result.run 内部；devid 选择其他设备时由内置 apps provider 处理转发 */
    async invokeResult(
        providerId: string,
        globalResultId: string,
        value: SearchProviderInvokeValue,
        requesterDeviceId?: string,
    ): Promise<void> {
        const stored = this.storedResults.get(storedKey(providerId, globalResultId));
        if (!stored) throw new Error("搜索结果不存在或已过期");
        const { devid } = parseInvokeValue(value);
        const targetDevice = devid || this.localDeviceId;
        const { meta, result } = stored;
        if (targetDevice !== this.localDeviceId) {
            if (providerId !== "apps" || meta.localId === "settings" || !this.deps.launchAppOnDevice) {
                throw new Error("该搜索结果不支持在其他设备执行");
            }
            await this.deps.launchAppOnDevice({
                deviceId: targetDevice,
                app: meta.localId,
                ...(meta.variant ? { actionId: meta.variant } : {}),
            });
            return;
        }
        await Promise.resolve().then(() => result.run({ ...(requesterDeviceId ? { requesterDeviceId } : {}) }));
    }

    private customEngineProvider(id: string): SearchProvider {
        const manager = this;
        return {
            id,
            get order() {
                return manager.definitions.get(id)?.order ?? 100;
            },
            get limit() {
                return manager.definitions.get(id)?.limit ?? 8;
            },
            search(query: string, signal: AbortSignal) {
                const def = manager.definitions.get(id);
                if (!def?.enabled || def.kind !== "custom" || !matchesSearchProviderFilter(def.filter, query))
                    return [];
                return manager.searchCustomProvider(def, query, signal);
            },
        };
    }

    private compileCustomScript(providerId: string, code: string): ScriptModule {
        return loadProviderScript(code, `search-provider-${providerId}.js`, this.scriptRunner);
    }

    private getCustomScript(definition: SearchProviderDefinition): ScriptModule {
        if (!definition.code) throw new Error(`自定义搜索 provider 缺少 code: ${definition.id}`);
        const cached = this.compiledScripts.get(definition.id);
        if (cached && cached.code === definition.code) return cached.module;
        const module = this.compileCustomScript(definition.id, definition.code);
        this.compiledScripts.set(definition.id, { code: definition.code, module });
        return module;
    }

    private async searchCustomProvider(
        definition: SearchProviderDefinition,
        query: string,
        signal: AbortSignal,
    ): Promise<SearchResult[]> {
        if (!definition.code) return [];
        if (signal.aborted) return [];
        const runtime = this.scriptRunner;
        if (!runtime) throw new Error("当前环境未提供自定义 provider 脚本运行时");
        const module = this.getCustomScript(definition);
        return await searchProviderScript({
            module,
            runtime,
            exec: this.deps.exec,
            providerId: definition.id,
            query,
            signal,
            invoke: (raw, invokeQuery, requesterDeviceId) =>
                this.runCustomInvoke(definition.id, raw, invokeQuery, requesterDeviceId),
        });
    }

    private async runCustomInvoke(
        providerId: string,
        rawResult: Record<string, unknown>,
        query: string,
        requesterDeviceId?: string,
    ): Promise<void> {
        const definition = this.definitions.get(providerId);
        if (!definition) throw new Error(`搜索 provider 不存在: ${providerId}`);
        if (definition.kind !== "custom" || !definition.code) {
            throw new Error(`搜索 provider 没有可执行脚本: ${providerId}`);
        }
        const runtime = this.scriptRunner;
        if (!runtime) throw new Error("当前环境未提供自定义 provider 脚本运行时");
        const module = this.getCustomScript(definition);
        const resultTitle = typeof rawResult.title === "string" ? rawResult.title.trim() : undefined;
        await invokeProviderScript({
            module,
            runtime,
            exec: this.deps.exec,
            launchapp: async (app, options) => {
                if (!this.deps.launchAppOnDevice) throw new Error("当前环境未提供应用启动能力");
                const requester = requesterDeviceId || this.localDeviceId;
                if (requester !== this.localDeviceId) {
                    if (!this.deps.requestRemoteLaunchPrepare) {
                        throw new Error("当前环境未提供远端启动占位准备能力");
                    }
                    await this.deps.requestRemoteLaunchPrepare({
                        deviceId: requester,
                        appId: app,
                        title: options?.title ?? resultTitle ?? app,
                    });
                }
                await this.deps.launchAppOnDevice({
                    deviceId: this.localDeviceId,
                    app,
                    ...(options?.actionId ? { actionId: options.actionId } : {}),
                    ...(options?.args?.length ? { args: options.args } : {}),
                });
            },
            result: rawResult,
            query,
        });
    }

    private writeRequestState(providerId: string, requestId: string, query: string, results: SearchResult[]): void {
        const rawBase = this.rawBase(providerId);
        const now = this.now();
        const globalIds: string[] = [];
        for (const result of results) {
            const sid = this.generateSid();
            const globalId = makeUserId(this.localDeviceId, sid);
            const meta = metaFromResult(result, requestId);
            this.storedResults.set(storedKey(providerId, globalId), {
                providerId,
                globalId,
                requestId,
                result,
                meta,
            });
            globalIds.push(globalId);
            this.raw.setData(`${rawBase}.results.${globalId}` as never, meta as never);
            this.registerLocalResultAction(providerId, globalId);
            this.publishIcon(providerId, globalId, result);
        }

        let requests = this.activeRequests.get(providerId);
        if (!requests) {
            requests = new Map();
            this.activeRequests.set(providerId, requests);
        }
        requests.set(requestId, { requestId, query, at: now, globalIds });
        while (requests.size > MAX_ACTIVE_REQUESTS) {
            const oldest = requests.keys().next().value;
            if (oldest === undefined || oldest === requestId) break;
            this.removeRequest(providerId, oldest, false);
        }
        const ids = [...requests.values()].flatMap((item) => item.globalIds);
        this.raw.setData(`${rawBase}.results` as never, ids as never);
        this.raw.setData(
            `${rawBase}.requests.${requestId}` as never,
            { query, at: now, count: results.length } as never,
        );
    }

    private removeRequest(providerId: string, requestId: string, writeList = true): void {
        const requests = this.activeRequests.get(providerId);
        const state = requests?.get(requestId);
        if (!requests || !state) return;
        requests.delete(requestId);
        const rawBase = this.rawBase(providerId);
        for (const globalId of state.globalIds) {
            this.raw.deleteData(`${rawBase}.results.${globalId}` as never);
            this.raw.deleteData(`${rawBase}.results.${globalId}.icon` as never);
            this.storedResults.delete(storedKey(providerId, globalId));
        }
        this.raw.deleteData(`${rawBase}.requests.${requestId}` as never);
        if (writeList) {
            const ids = [...requests.values()].flatMap((item) => item.globalIds);
            this.raw.setData(`${rawBase}.results` as never, ids as never);
        }
    }

    private publishIcon(providerId: string, globalId: string, result: SearchResult): void {
        if (!result.icon) return;
        const key = this.storedKeyFor(providerId, globalId);
        void result
            .icon()
            .then(async (src) => {
                if (!src) return;
                const portable = this.deps.toPortableIcon
                    ? await this.deps.toPortableIcon(src).catch(() => undefined)
                    : src;
                if (!portable) return;
                if (!this.storedResults.has(key)) return;
                this.raw.setData(`${this.rawBase(providerId)}.results.${globalId}.icon` as never, portable as never);
            })
            .catch(() => undefined);
    }

    private async searchRemoteProvider(
        deviceId: string,
        providerId: string,
        query: string,
        signal: AbortSignal,
        limit: number,
    ): Promise<SearchResult[]> {
        const base = this.baseFor(deviceId, providerId);
        const itemKey = base as never;
        const actionKey = `${base}.search` as never;
        if (!this.user.has(itemKey) || !this.user.hasSetCallback(actionKey)) return [];
        const requestId = this.generateRequestId();
        const accepted = await this.user.invokeAction(actionKey, { requestId, query }, "user");
        if (!accepted) return [];
        const requestKey = `${base}.requests.${requestId}`;
        const done = await this.waitForUserKey(requestKey, signal, REMOTE_SEARCH_TIMEOUT_MS);
        if (!done) return [];
        const ids = this.user.peek(`${base}.results` as never);
        if (!Array.isArray(ids)) return [];
        const results: SearchResult[] = [];
        for (const globalId of ids) {
            if (typeof globalId !== "string") continue;
            const meta = parseMeta(this.user.peek(`${base}.results.${globalId}` as never));
            if (!meta || meta.requestId !== requestId) continue;
            results.push(this.createRemoteResult(deviceId, providerId, globalId, meta));
            if (results.length >= limit) break;
        }
        return results;
    }

    private createRemoteResult(
        deviceId: string,
        providerId: string,
        globalId: string,
        meta: SearchProviderResultMeta,
    ): SearchResult {
        const ref: SearchItemRef = {
            provider: providerId,
            device: deviceId,
            localId: meta.localId,
            ...(meta.variant !== undefined ? { variant: meta.variant } : {}),
        };
        return {
            id: globalId,
            title: meta.label,
            ...(meta.subtitle !== undefined ? { subtitle: meta.subtitle } : {}),
            ...(meta.badge !== undefined ? { badge: meta.badge } : {}),
            ...(meta.score !== undefined ? { score: meta.score } : {}),
            device: deviceId,
            localId: meta.localId,
            ...(meta.variant !== undefined ? { variant: meta.variant } : {}),
            ref,
            remote: true,
            icon: () => this.resolveRemoteIcon(deviceId, providerId, globalId),
            run: () => this.runRemoteResult(deviceId, providerId, globalId, meta),
        };
    }

    private async runRemoteResult(
        deviceId: string,
        providerId: string,
        globalId: string,
        meta: SearchProviderResultMeta,
    ): Promise<void> {
        if (providerId === "windows") {
            if (this.deps.jumpToRemoteWindow?.({ deviceId, windowId: meta.localId })) return;
        }
        if (providerId === "apps" && meta.localId !== "settings") {
            this.deps.prepareRemoteLaunch?.({ deviceId, appId: meta.localId, title: meta.label });
        }
        const actionKey = `${this.baseFor(deviceId, providerId)}.results.${globalId}.invoke` as never;
        if (!this.user.hasSetCallback(actionKey)) throw new Error("远程搜索动作尚未就绪");
        const accepted = await this.user.invokeAction(actionKey, true, "user");
        if (!accepted) throw new Error("远程搜索动作调用失败");
    }

    private async resolveRemoteIcon(
        deviceId: string,
        providerId: string,
        globalId: string,
    ): Promise<string | undefined> {
        const key = `${this.baseFor(deviceId, providerId)}.results.${globalId}.icon`;
        const read = () => {
            const value = this.user.peek(key as never);
            return typeof value === "string" && value ? value : undefined;
        };
        const current = read();
        if (current) return current;
        await this.waitForUserKey(key, new AbortController().signal, REMOTE_ICON_TIMEOUT_MS);
        return read();
    }

    private waitForUserKey(key: string, signal: AbortSignal, timeoutMs: number): Promise<boolean> {
        if (this.user.has(key as never)) return Promise.resolve(true);
        if (signal.aborted) return Promise.resolve(false);
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value: boolean) => {
                if (settled) return;
                settled = true;
                off();
                clearTimeout(timer);
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            };
            const timer = setTimeout(() => finish(false), timeoutMs);
            const off = this.user.onAny((changed) => {
                if (changed === key) finish(true);
            });
            const onAbort = () => finish(false);
            signal.addEventListener("abort", onAbort, { once: true });
        });
    }

    private baseFor(deviceId: string, providerId: string): string {
        return sharedItemKey("search.provider", deviceId, makeUserId(deviceId, providerId));
    }

    private rawListKey(): string {
        return sharedCollectionKey("search.provider", this.localDeviceId);
    }

    private rawBase(providerId: string): string {
        return sharedItemKey("search.provider", this.localDeviceId, makeUserId(this.localDeviceId, providerId));
    }

    private storedKeyFor(providerId: string, globalId: string): string {
        return storedKey(providerId, globalId);
    }

    private registerDefinitionActions(id: string): void {
        const base = this.baseFor(this.localDeviceId, id);
        this.user.setSetCallback(`${base}.update` as never, async (value: unknown) => {
            this.update(id, value);
        });
        this.user.setSetCallback(`${base}.delete` as never, async () => {
            this.delete(id);
        });
        this.user.setSetCallback(`${base}.search` as never, async (value: unknown) => {
            await this.handleSearchRequest(id, value);
        });
    }

    private registerLocalResultAction(providerId: string, globalResultId: string): void {
        const key = `${this.baseFor(this.localDeviceId, providerId)}.results.${globalResultId}.invoke`;
        this.user.setSetCallback(key as never, async (value: unknown) => {
            await this.invokeResult(providerId, globalResultId, value as SearchProviderInvokeValue);
        });
    }

    private writeRawDefinition(definition: SearchProviderDefinition): void {
        this.raw.setData(this.rawBase(definition.id) as never, { ...definition } as never);
    }

    private publishList(): void {
        this.raw.setData(
            this.rawListKey() as never,
            [...this.definitions.keys()].map((id) => makeUserId(this.localDeviceId, id)) as never,
        );
    }

    private persist(): void {
        this.save([...this.definitions.values()].map((definition) => ({ ...definition })));
    }

    private clearRawResultKeys(providerId: string): void {
        const rawBase = this.rawBase(providerId);
        this.activeRequests.delete(providerId);
        for (const key of [...this.storedResults.keys()]) {
            if (key.startsWith(`${providerId}\u0000`)) this.storedResults.delete(key);
        }
        for (const key of this.raw.keys()) {
            if (key.startsWith(`${rawBase}.results`) || key.startsWith(`${rawBase}.requests`)) {
                this.raw.deleteData(key as never);
            }
        }
    }

    private generateProviderId(): string {
        let id: string;
        do {
            id = `p_${this.nextSeq++}_${Math.random().toString(36).slice(2, 8)}`;
        } while (this.definitions.has(id) || this.runtimes.has(id));
        return id;
    }

    private generateRequestId(): string {
        return `q_${this.requestSeq++}_${Math.random().toString(36).slice(2, 10)}`;
    }

    private generateSid(): string {
        return `s_${this.nextSeq++}_${Math.random().toString(36).slice(2, 8)}`;
    }
}

export function parseProviderRefGlobalId(globalId: string): { deviceId: string; sid: string } | undefined {
    const parsed = parseUserId(globalId);
    if (!parsed) return undefined;
    return { deviceId: parsed.deviceId, sid: parsed.localId };
}
