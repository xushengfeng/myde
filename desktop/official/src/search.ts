import { normalizeLatin } from "./latin";

export type SearchItemRef = {
    /** 搜索提供器 id，例如 apps / windows / screens */
    provider: string;
    /** 搜索项所属设备 id；本机项也是本机 deviceId，远端项是属主设备 id */
    device: string;
    /** 设备内稳定局部 id；不同设备上的同一个 localId 可被同一条优先级规则匹配 */
    localId: string;
    /** 可选的变体，例如应用的快捷动作 id */
    variant?: string;
};

/** 搜索栏里的一行；`run` 在用户确认时执行，可以是异步的 */
export type SearchResult = {
    /** 同一 provider 内唯一，用于调试和去重 */
    id: string;
    title: string;
    subtitle?: string;
    /** 右侧来源标签，例如「应用」「窗口」「虚拟屏」 */
    badge?: string;
    /** 匹配得分；引擎用它做跨处理器混排，缺省时排在已评分结果之后 */
    score?: number;
    /** 优先级规则匹配使用的设备；缺省视为本机 */
    device?: string;
    /** 优先级规则匹配使用的设备内局部 id；缺省使用 result.id */
    localId?: string;
    /** 优先级规则匹配使用的变体（如快捷动作 id） */
    variant?: string;
    /** 引擎补全的搜索项身份（provider 由返回结果的处理器决定） */
    ref?: SearchItemRef;
    /** 结果行图标；异步加载，返回 undefined 时显示首字母 */
    icon?: () => Promise<string | undefined>;
    /** 右上角应用图标角标：动作有自己的图标时指向所属应用 */
    iconBadge?: () => Promise<string | undefined>;
    /** 来自互联设备：图标右下角显示连接图标 */
    remote?: boolean;
    /** 确认/触发结果；`requesterDeviceId` 是发起触发动作的设备（只对远端 provider 的 invoke 有意义） */
    run: (context?: { requesterDeviceId?: string }) => void | Promise<void>;
};

/**
 * 一个搜索处理器。内置处理器（应用/窗口/空桌面与启动台）和后续接入的处理器都走这个接口。
 *
 * `search` 可以是同步或异步；`signal` 在输入变化或搜索栏关闭时 abort。
 * 处理器应尽快返回，重 IO 自己缓存；被 abort 后可以继续完成，但引擎会丢弃结果。
 */
export type SearchProvider = {
    id: string;
    /** 同分时的展示顺序；内置为应用 10、窗口 20、空桌面/启动台 30 */
    order?: number;
    /** 该处理器最多返回几条，默认 8 */
    limit?: number;
    search(query: string, signal: AbortSignal): SearchResult[] | Promise<SearchResult[]>;
};

/** 交给 AI 的内容；后续接入 AI 面板时只需要注册一个 handler */
export type SearchAiRequest = {
    text: string;
};

export type SearchAiHandler = (request: SearchAiRequest) => boolean | void | Promise<boolean | void>;

export type SearchResponse = {
    /** 本次搜索序号，调用方可用它丢弃过期结果 */
    id: number;
    query: string;
    /** 命中别名后的实际搜索词；没有别名时与 query 相同 */
    resolvedQuery?: string;
    results: SearchResult[];
};

const DEFAULT_PROVIDER_LIMIT = 8;

function compact(text: string) {
    return text.replace(/ /g, "");
}

/**
 * 模糊匹配得分；不匹配返回 -Infinity。
 *
 * 顺序：完全相同 > 前缀 > 单词前缀 > 子串 > 子序列。
 * 候选里同时保留带空格和不带空格的拉丁形式，所以 `huo hu` 和 `huohu` 都能命中。
 */
export function scoreLatin(query: string, candidates: readonly string[]): number {
    const normalizedQuery = normalizeLatin(query);
    if (!normalizedQuery) return -Infinity;
    const compactQuery = compact(normalizedQuery);

    let best = -Infinity;
    for (const candidate of candidates) {
        const normalizedCandidate = normalizeLatin(candidate);
        if (!normalizedCandidate) continue;
        best = Math.max(
            best,
            scoreOne(normalizedQuery, normalizedCandidate),
            scoreOne(compactQuery, compact(normalizedCandidate)),
        );
    }
    return best;
}

function scoreOne(query: string, candidate: string): number {
    if (!query) return -Infinity;
    if (candidate === query) return 1200;

    if (candidate.startsWith(query)) {
        return 1000 - Math.min(200, (candidate.length - query.length) * 0.5);
    }

    const wordStart = ` ${candidate}`.indexOf(` ${query}`);
    if (wordStart >= 0) {
        return 900 - Math.min(200, wordStart * 2 + (candidate.length - query.length) * 0.2);
    }

    const index = candidate.indexOf(query);
    if (index >= 0) {
        return 800 - Math.min(250, index * 3 + (candidate.length - query.length) * 0.1);
    }

    // 子序列：允许 wjglq 命中 wenjianguanliqi，按间隔和起始位置扣分
    let queryIndex = 0;
    let firstMatch = -1;
    let lastMatch = -1;
    let gaps = 0;
    for (let i = 0; i < candidate.length && queryIndex < query.length; i++) {
        if (candidate[i] !== query[queryIndex]) continue;
        if (firstMatch < 0) firstMatch = i;
        else gaps += i - lastMatch - 1;
        lastMatch = i;
        queryIndex++;
    }
    if (queryIndex !== query.length) return -Infinity;
    return 600 - gaps - firstMatch * 2 - Math.max(0, candidate.length - query.length) * 0.05;
}

/**
 * 搜索收敛层。
 *
 * 处理器并发执行，结果按 `order` 拼起来；新搜索会 abort 上一次。
 * 返回 null 表示这次搜索已经被更新的输入取代，调用方不要渲染。
 */
export class SearchEngine {
    private providers: SearchProvider[] = [];
    private aiHandler?: SearchAiHandler;
    private scoreAdjustment?: (result: SearchResult, providerId: string) => number;
    private aliasResolver?: (query: string) => string | undefined;
    private getLocalDeviceId?: () => string;
    private providerLoader?: () => SearchProvider[];
    private seq = 0;
    private abort?: AbortController;

    register(provider: SearchProvider): () => void {
        this.providers = [...this.providers.filter((p) => p.id !== provider.id), provider].sort(
            (a, b) => (a.order ?? 100) - (b.order ?? 100),
        );
        return () => {
            this.providers = this.providers.filter((p) => p !== provider);
        };
    }

    /** 每次搜索时动态取得 provider（用于注册表里的本机和远端 provider） */
    setProviderLoader(loader: (() => SearchProvider[]) | undefined) {
        this.providerLoader = loader;
    }

    /** 注册 AI 处理器；参数为 undefined 时撤销 */
    setAiHandler(handler: SearchAiHandler | undefined) {
        this.aiHandler = handler;
    }

    /** 设置优先级分数调整器；返回加到该结果匹配分上的加权分 */
    setScoreAdjustment(adjustment: ((result: SearchResult, providerId: string) => number) | undefined) {
        this.scoreAdjustment = adjustment;
    }

    /** 设置搜索别名解析器；返回替换后的搜索词，没命中返回 undefined */
    setAliasResolver(resolver: ((query: string) => string | undefined) | undefined) {
        this.aliasResolver = resolver;
    }

    /** 提供当前设备 id，用于补齐搜索项身份和结果优先级匹配 */
    setLocalDeviceIdProvider(getter: (() => string) | undefined) {
        this.getLocalDeviceId = getter;
    }

    /** 取消当前搜索（关闭搜索栏时调用） */
    cancel() {
        this.seq++;
        this.abort?.abort();
        this.abort = undefined;
    }

    async search(query: string): Promise<SearchResponse | null> {
        this.abort?.abort();
        const abort = new AbortController();
        this.abort = abort;
        const id = ++this.seq;
        const trimmed = query.trim();

        if (!trimmed) return { id, query: trimmed, results: [] };

        const alias = this.aliasResolver?.(trimmed)?.trim();
        const effectiveQuery = alias || trimmed;
        const providers = [...this.providers, ...(this.providerLoader?.() ?? [])].sort(
            (a, b) => (a.order ?? 100) - (b.order ?? 100),
        );
        const scoreAdjustment = this.scoreAdjustment;
        const localDeviceId = this.getLocalDeviceId?.() ?? "";
        const batches = await Promise.all(
            providers.map(async (provider, providerIndex) => {
                if (abort.signal.aborted) return [];
                try {
                    const results = await provider.search(effectiveQuery, abort.signal);
                    return results.slice(0, provider.limit ?? DEFAULT_PROVIDER_LIMIT).map((result, resultIndex) => {
                        const ref: SearchItemRef = result.ref ?? {
                            provider: provider.id,
                            device: result.device ?? localDeviceId,
                            localId: result.localId ?? result.id,
                            ...(result.variant !== undefined ? { variant: result.variant } : {}),
                        };
                        const enriched: SearchResult = { ...result, ref };
                        const baseScore = enriched.score;
                        const boost = scoreAdjustment ? scoreAdjustment(enriched, provider.id) : 0;
                        const sortScore = baseScore === undefined ? undefined : baseScore + boost;
                        return { providerIndex, resultIndex, result: enriched, sortScore };
                    });
                } catch (error) {
                    if (!abort.signal.aborted) console.warn(`[search] ${provider.id} 搜索失败:`, error);
                    return [];
                }
            }),
        );

        if (abort.signal.aborted || id !== this.seq) return null;

        // 跨处理器按优先级调整后的得分混排；同分再按 provider.order 和处理器内部顺序
        const merged = batches.flat().sort((a, b) => {
            const scoreA = a.sortScore;
            const scoreB = b.sortScore;
            if (scoreA !== undefined || scoreB !== undefined) {
                const diff = (scoreB ?? -Infinity) - (scoreA ?? -Infinity);
                if (diff !== 0) return diff;
            }
            if (a.providerIndex !== b.providerIndex) return a.providerIndex - b.providerIndex;
            return a.resultIndex - b.resultIndex;
        });
        return {
            id,
            query: trimmed,
            ...(effectiveQuery !== trimmed ? { resolvedQuery: effectiveQuery } : {}),
            results: merged.map((item) => item.result),
        };
    }

    /**
     * 把搜索文字交给 AI。没有注册 handler 时返回 false，交给调用方提示“未接入”。
     */
    async askAi(text: string): Promise<boolean> {
        const handler = this.aiHandler;
        if (!handler) return false;
        try {
            const handled = await handler({ text });
            return handled !== false;
        } catch (error) {
            console.warn("[search] AI 处理失败:", error);
            return true;
        }
    }
}
