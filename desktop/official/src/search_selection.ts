/**
 * 搜索选择事件。桌面把最近一次搜索选择写入 `search.<dev>.selection`，
 * 互联广播给其他设备；adapter 默认订阅这个 key 并交给 AI。
 */

import type { SearchItemRef, SearchResult } from "./search";

export interface SearchItemSummary {
    /** 在原始结果列表中的下标（0-based） */
    index: number;
    ref: SearchItemRef;
    title: string;
    subtitle?: string;
    badge?: string;
    score?: number;
}

export interface SearchApiRequest {
    /** 搜索内容，自定义字符串（兼容 query/text 字段） */
    content?: string;
    query?: string;
    text?: string;
    /** 调用方手写的任意字符串提示，不自动推断 */
    actor?: string;
}

export interface SearchApiResult {
    query: string;
    resolvedQuery?: string;
    actor: string;
    at: number;
    results: SearchItemSummary[];
}

export interface SearchSelectRequest {
    /** 上次搜索 API 结果中的下标 */
    index?: number;
    /** 按搜索项身份或原始 result id 查找 */
    ref?: SearchItemRef;
    id?: string;
    /** 调用方手写的任意字符串提示；省略时沿用上次搜索请求的 actor */
    actor?: string;
}

export interface SearchSelectionEvent {
    /** 一次选择事件的唯一 id（设备和本地 seq 组成） */
    id: string;
    seq: number;
    at: number;
    /** 产生选择的设备 */
    device: string;
    /** 调用方手写的任意字符串提示，不自动推断 */
    actor: string;
    query: string;
    resolvedQuery?: string;
    selectedIndex: number;
    totalResults: number;
    truncated: boolean;
    selected: SearchItemSummary;
    /** 首项到选择项（含选择项），按原顺序；超长时截断但 selected 始终保留 */
    results: SearchItemSummary[];
}

const MAX_SELECTION_RESULTS = 20;
const MAX_SELECTION_BYTES = 8 * 1024;
const MAX_SUMMARY_TEXT = 500;

function clipText(value: string, max = MAX_SUMMARY_TEXT): string {
    return value.length > max ? `${value.slice(0, max)}…` : value;
}

export function searchResultRef(result: SearchResult, providerId: string, localDeviceId: string): SearchItemRef {
    return (
        result.ref ?? {
            provider: providerId,
            device: result.device ?? localDeviceId,
            localId: result.localId ?? result.id,
            ...(result.variant !== undefined ? { variant: result.variant } : {}),
        }
    );
}

export function summarizeSearchResult(
    result: SearchResult,
    index: number,
    providerId: string,
    localDeviceId: string,
): SearchItemSummary {
    return {
        index,
        ref: searchResultRef(result, providerId, localDeviceId),
        title: clipText(result.title),
        ...(result.subtitle ? { subtitle: clipText(result.subtitle) } : {}),
        ...(result.badge ? { badge: result.badge } : {}),
        ...(result.score !== undefined ? { score: result.score } : {}),
    };
}

export interface BuildSelectionOptions {
    device: string;
    seq: number;
    at: number;
    actor: string;
    query: string;
    resolvedQuery?: string;
    results: readonly SearchResult[];
    selectedIndex: number;
    providerIdOf: (result: SearchResult) => string;
    localDeviceId: string;
}

export function buildSearchSelection(options: BuildSelectionOptions): SearchSelectionEvent {
    const prefix: SearchItemSummary[] = [];
    const last = Math.min(Math.max(0, options.selectedIndex), Math.max(0, options.results.length - 1));
    for (let i = 0; i <= last; i++) {
        const result = options.results[i];
        if (!result) continue;
        prefix.push(summarizeSearchResult(result, i, options.providerIdOf(result), options.localDeviceId));
    }
    const selected = prefix.find((item) => item.index === last) ?? prefix[prefix.length - 1];
    let kept = prefix;
    let truncated = false;
    if (kept.length > MAX_SELECTION_RESULTS) {
        // 保留首项、靠近选择项的前置项和选择项
        const tailCount = MAX_SELECTION_RESULTS - 2;
        kept = [
            prefix[0],
            ...prefix.slice(Math.max(1, prefix.length - 1 - tailCount), prefix.length - 1),
            prefix[prefix.length - 1],
        ];
        truncated = true;
    }
    const sizeOf = (items: SearchItemSummary[]) =>
        JSON.stringify({
            id: `${options.device}-${options.seq}`,
            seq: options.seq,
            at: options.at,
            device: options.device,
            actor: options.actor,
            query: options.query,
            ...(options.resolvedQuery && options.resolvedQuery !== options.query
                ? { resolvedQuery: options.resolvedQuery }
                : {}),
            selectedIndex: last,
            totalResults: options.results.length,
            truncated: true,
            selected,
            results: items,
        }).length;
    while (sizeOf(kept) > MAX_SELECTION_BYTES && kept.length > 2) {
        kept = [kept[0], ...kept.slice(2)];
        truncated = true;
    }
    while (sizeOf(kept) > MAX_SELECTION_BYTES && kept.length > 1) {
        kept = kept.slice(1);
        truncated = true;
    }
    const selectedItem = kept[kept.length - 1] ?? selected;
    return {
        id: `${options.device}-${options.seq}`,
        seq: options.seq,
        at: options.at,
        device: options.device,
        actor: options.actor,
        query: options.query,
        ...(options.resolvedQuery && options.resolvedQuery !== options.query
            ? { resolvedQuery: options.resolvedQuery }
            : {}),
        selectedIndex: last,
        totalResults: options.results.length,
        truncated,
        selected: selectedItem,
        results: kept,
    };
}
