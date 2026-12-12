// 纯 node 环境没有 location，此时只依赖 process.env
const deEnv =
    typeof location === "undefined" ? {} : JSON.parse(new URLSearchParams(location.search).get("env") ?? "{}");

export function getEnv() {
    return {
        ...process.env,
        ...deEnv,
    } as Record<string, string>;
}

/** 把单个 locale（如 `zh_CN.UTF-8@variant`）展开成 .desktop 本地化字段的候选键，从具体到宽泛 */
function localeVariants(locale: string): string[] {
    const value = locale.trim();
    const base = value.split(/[.@]/)[0];
    // C/POSIX 没有语言信息
    if (!base || base === "C" || base === "POSIX") return [];
    const m = /^([A-Za-z]{2,3})(?:_([A-Za-z0-9]+))?(?:\.[^@]*)?(?:@(.+))?$/.exec(value);
    if (!m) return [value];
    const [, lang, country, modifier] = m;
    const variants: string[] = [];
    if (modifier) variants.push(`${lang}${country ? `_${country}` : ""}@${modifier}`);
    if (country) variants.push(`${lang}_${country}`);
    variants.push(lang);
    return variants;
}

/**
 * 当前会话语言，展开成查找 `.desktop` 本地化字段（`Name[zh_CN]` / `Name[zh]`）的候选列表。
 *
 * 优先级：`LANGUAGE`（冒号分隔的优先列表）> `LC_ALL` > `LC_MESSAGES` > `LANG`；
 * `C`/`POSIX` 视为没有语言。
 */
export function getLanguages(): string[] {
    const env = getEnv();
    const source = [env.LANGUAGE, env.LC_ALL, env.LC_MESSAGES, env.LANG].find((value) => value?.trim()) ?? "";
    const languages: string[] = [];
    for (const part of source.split(":")) {
        for (const variant of localeVariants(part)) {
            if (!languages.includes(variant)) languages.push(variant);
        }
    }
    return languages;
}
