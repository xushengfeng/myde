/**
 * hub key 通配匹配。
 *
 * key 是扁平字符串，点号不是可任意拆分结构的边界（item id 里也可能含点）；
 * 这里不解析 key，只做整串锚定的模式匹配：
 * - 没有 `*` 时按字面量精确比较；
 * - `*` 只匹配一个不含 `.` 的段，不跨点；
 * - 模式恰好为 `*` 时作为“匹配任意 key”的兜底（hub 观察/意图路由使用）。
 *
 * 当前约定 `*` 只用于设备段；item id 里的点作为字面量参与匹配，不需要拆分。
 */

const regexpCache = new Map<string, RegExp>();
const MAX_CACHE_SIZE = 512;

function escapeRegExp(text: string): string {
    return text.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

export function matchesKeyPattern(pattern: string, key: string): boolean {
    if (!pattern.includes("*")) return pattern === key;
    if (pattern === "*") return true;
    let regexp = regexpCache.get(pattern);
    if (!regexp) {
        const source = pattern
            .split("*")
            .map((part) => escapeRegExp(part))
            .join("[^.]+");
        regexp = new RegExp(`^${source}$`);
        if (regexpCache.size >= MAX_CACHE_SIZE) regexpCache.clear();
        regexpCache.set(pattern, regexp);
    }
    return regexp.test(key);
}
