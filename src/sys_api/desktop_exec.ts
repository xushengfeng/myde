/**
 * `.desktop` 的 `Exec` 解析与字段码展开。
 *
 * 这里只做纯字符串处理，不依赖 node/环境，系统 api 和桌面页面共用。
 */

export type ParsedDesktopExec = {
    /** 可执行程序（已去掉 `env A=1` 前缀） */
    exec: string;
    /** 静态参数，保留 `%f`/`%F`/`%u`/`%U` 等字段码 */
    args: string[];
    /** 从 `env A=1 ...` 前缀解析出的环境变量 */
    env: Record<string, string>;
};

/** 展开字段码时用到的 `.desktop` 信息 */
export type DesktopExecContext = {
    name?: string;
    nameLocal?: string;
    icon?: string;
    desktopFile?: string;
    desktopPath?: string;
};

export type ExpandDesktopExecOptions = {
    /** 目标参数（本地路径或 URL），填到 `%f`/`%F`/`%u`/`%U` */
    targets?: readonly string[];
    /** 追加的原始参数（不做字段码解释） */
    extraArgs?: readonly string[];
};

/** 按 `.desktop` 语法切分 Exec 为参数 token；支持双引号和反斜杠转义 */
function splitExecTokens(exec: string): string[] {
    const tokens: string[] = [];
    let current = "";
    let inToken = false;
    let quoted = false;
    for (let i = 0; i < exec.length; i++) {
        const ch = exec[i];
        if (quoted) {
            if (ch === "\\") {
                const next = exec[i + 1];
                if (next === undefined) {
                    current += "\\";
                    break;
                }
                current += next;
                i++;
            } else if (ch === '"') {
                quoted = false;
            } else {
                current += ch;
            }
            continue;
        }
        if (ch === '"') {
            quoted = true;
            inToken = true;
            continue;
        }
        if (ch === "\\") {
            const next = exec[i + 1];
            if (next !== undefined) {
                current += next;
                i++;
                inToken = true;
            }
            continue;
        }
        if (/\s/.test(ch)) {
            if (inToken) {
                tokens.push(current);
                current = "";
                inToken = false;
            }
            continue;
        }
        current += ch;
        inToken = true;
    }
    if (inToken) tokens.push(current);
    return tokens;
}

function basename(value: string): string {
    const index = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
    return index >= 0 ? value.slice(index + 1) : value;
}

/** 解析 Exec：切分参数并剥离 `env A=1` 前缀；字段码保留在 args 里 */
export function parseDesktopExec(exec: string): ParsedDesktopExec {
    const tokens = splitExecTokens(exec.trim());
    if (tokens.length === 0) return { exec: "", args: [], env: {} };

    if (basename(tokens[0]) === "env") {
        const env: Record<string, string> = {};
        let i = 1;
        for (; i < tokens.length; i++) {
            const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(tokens[i]);
            if (!match) break;
            env[match[1]] = match[2];
        }
        // env 后面没有命令时不认，保持按照原命令处理
        if (i < tokens.length) {
            return { exec: tokens[i], args: tokens.slice(i + 1), env };
        }
    }
    return { exec: tokens[0], args: tokens.slice(1), env: {} };
}

function isUrl(value: string): boolean {
    return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value);
}

function fileUrlToPath(value: string): string | undefined {
    try {
        const url = new URL(value);
        if (url.protocol !== "file:") return undefined;
        return decodeURIComponent(url.pathname) || "/";
    } catch {
        return undefined;
    }
}

function pathToFileUrl(value: string): string {
    if (isUrl(value)) return value;
    const path = value.startsWith("/") ? value : `/${value}`;
    const encoded = path
        .split("/")
        .map((segment) => encodeURIComponent(segment))
        .join("/");
    return `file://${encoded}`;
}

type TargetInfo = {
    raw: string;
    /** `%f`/`%F` 用的本地路径；非本地 URL 时为空 */
    file?: string;
    /** `%u`/`%U` 用的 URL；本地路径会转成 file:// URL */
    url: string;
};

function describeTarget(raw: string): TargetInfo {
    if (isUrl(raw)) return { raw, file: fileUrlToPath(raw), url: raw };
    return { raw, file: raw, url: pathToFileUrl(raw) };
}

function hasTargetField(tokens: readonly string[]): boolean {
    return tokens.some((token) => /%[fFuU]/.test(token));
}

function hasSingleTargetField(tokens: readonly string[]): boolean {
    return tokens.some((token) => /%[fu]/.test(token));
}

function expandToken(token: string, ctx: DesktopExecContext, targets: readonly TargetInfo[]): string[] {
    if (token === "%F" || token === "%U") {
        return token === "%F"
            ? targets.flatMap((target) => (target.file !== undefined ? [target.file] : []))
            : targets.map((target) => target.url);
    }
    if (token === "%N") {
        return targets.flatMap((target) => (target.file !== undefined ? [basename(target.file)] : []));
    }
    if (token === "%i") {
        return ctx.icon ? ["--icon", ctx.icon] : [];
    }

    let out = "";
    let hadField = false;
    for (let i = 0; i < token.length; i++) {
        const ch = token[i];
        if (ch !== "%") {
            out += ch;
            continue;
        }
        const code = token[++i];
        if (code === undefined) {
            out += "%";
            break;
        }
        hadField = true;
        switch (code) {
            case "%":
                out += "%";
                break;
            case "f":
                out += targets.find((target) => target.file !== undefined)?.file ?? "";
                break;
            case "F":
                out += targets.flatMap((target) => (target.file !== undefined ? [target.file] : [])).join(" ");
                break;
            case "u":
                out += targets[0]?.url ?? "";
                break;
            case "U":
                out += targets.map((target) => target.url).join(" ");
                break;
            case "n":
                out += basename(targets.find((target) => target.file !== undefined)?.file ?? "");
                break;
            case "N":
                out += targets
                    .flatMap((target) => (target.file !== undefined ? [basename(target.file)] : []))
                    .join(" ");
                break;
            case "i":
                if (ctx.icon) out += `--icon ${ctx.icon}`;
                break;
            case "c":
                out += ctx.nameLocal || ctx.name || "";
                break;
            case "k":
                out += ctx.desktopPath || (ctx.desktopFile ? `${ctx.desktopFile}.desktop` : "");
                break;
            default:
                // 已废弃/保留字段码按规范丢弃
                break;
        }
    }
    if (out === "" && hadField) return [];
    return [out];
}

function expandArgs(
    tokens: readonly string[],
    ctx: DesktopExecContext,
    targets: readonly TargetInfo[],
    extraArgs: readonly string[],
): string[] {
    const out: string[] = [];
    const hasTargets = hasTargetField(tokens);
    for (const token of tokens) {
        out.push(...expandToken(token, ctx, targets));
    }
    if (!hasTargets && targets.length > 0) {
        out.push(...targets.map((target) => target.raw));
    }
    out.push(...extraArgs);
    return out;
}

/**
 * 展开 `.desktop` Exec 参数模板。
 *
 * - 有 `%f`/`%u` 且传入多个目标时每个目标返回一条命令的参数（符合桌面规范）
 * - `%F`/`%U` 把全部目标展开到同一条命令
 * - 没有目标字段码但传了目标时追加在末尾
 * - `extraArgs` 始终追加在最后，不做字段码解释
 *
 * 返回每条启动命令的参数数组；程序路径仍是模板的 `exec`。
 */
export function expandDesktopExec(
    template: { exec: string; args?: readonly string[] },
    context: DesktopExecContext,
    options: ExpandDesktopExecOptions = {},
): string[][] {
    const tokens = template.args ?? [];
    const targets = (options.targets ?? []).map(describeTarget);
    const extraArgs = options.extraArgs ?? [];

    if (hasSingleTargetField(tokens) && targets.length > 1) {
        return targets.map((target) => expandArgs(tokens, context, [target], extraArgs));
    }
    return [expandArgs(tokens, context, targets, extraArgs)];
}
