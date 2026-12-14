/**
 * 剪贴板里的共享路径映射。
 *
 * 源端把本机路径换成导出表里的虚拟路径，任何对端都能用自己的
 * `<挂载点>/<设备 id>` 前缀解析；只处理“整段路径”和 `text/uri-list`，
 * 正文里夹带的路径保持原样。
 */

import type { ShareExport } from "./share_fs";

export type SharePathMapper = (localPath: string) => string | undefined;

interface Rule {
    local: string;
    remote: string;
}

type TextTransform = {
    text: string;
    /** 替换后的路径（源端是虚拟路径，消费端是挂载路径） */
    mapped: string[];
};

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/** 归一化 POSIX 绝对路径：折叠重复斜杠，消掉 `.`/`..`；非绝对路径返回 undefined。 */
function normalizePath(path: string): string | undefined {
    if (!path.startsWith("/") || path.includes("\0")) return undefined;
    const parts: string[] = [];
    for (const part of path.split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") {
            parts.pop();
            continue;
        }
        parts.push(part);
    }
    return parts.length > 0 ? `/${parts.join("/")}` : "/";
}

function under(path: string, root: string): boolean {
    return root === "/" || path === root || path.startsWith(`${root}/`);
}

function effectiveRules(exports: readonly ShareExport[]): Rule[] {
    const byRemote = new Map<string, Rule>();
    for (const item of exports) {
        const local = normalizePath(item.localPath);
        const remote = normalizePath(item.remotePath || "/");
        if (!local || !remote || byRemote.has(remote)) continue;
        byRemote.set(remote, { local, remote });
    }
    return [...byRemote.values()].sort((a, b) => b.remote.length - a.remote.length);
}

function matchVirtual(rules: Rule[], path: string): Rule | undefined {
    for (const rule of rules) {
        if (rule.remote === path || rule.remote === "/" || path.startsWith(`${rule.remote}/`)) return rule;
    }
    return undefined;
}

/**
 * 本机路径在导出表里实际可见的虚拟路径。
 *
 * 和 `OverlayShareFs` 一样按最长远程前缀叠加；如果候选虚拟路径被更深的导出
 * 遮住，会换下一个包含该本机路径的导出。
 */
export function mapLocalToVirtual(exports: readonly ShareExport[], localPath: string): string | undefined {
    const local = normalizePath(localPath);
    if (!local) return undefined;
    const rules = effectiveRules(exports);
    const candidates = rules.filter((rule) => under(local, rule.local)).sort((a, b) => b.local.length - a.local.length);
    for (const rule of candidates) {
        const rel =
            rule.local === "/" ? local.slice(1) : local === rule.local ? "" : local.slice(rule.local.length + 1);
        const virtual = rule.remote === "/" ? `/${rel}` : rel ? `${rule.remote}/${rel}` : rule.remote;
        if (matchVirtual(rules, virtual) === rule) return virtual;
    }
    return undefined;
}

type PlainCandidate = {
    value: string;
    quote: string;
    trailing: string;
    uri: boolean;
};

function plainCandidate(text: string): PlainCandidate | undefined {
    let end = text.length;
    while (end > 0 && (text[end - 1] === "\n" || text[end - 1] === "\r")) end--;
    const trailing = text.slice(end);
    let body = text.slice(0, end);
    let quote = "";
    if (body.length >= 2) {
        const first = body[0];
        if ((first === '"' || first === "'") && body[body.length - 1] === first) {
            quote = first;
            body = body.slice(1, -1);
        }
    }
    if (body.includes("\n") || body.includes("\r") || body.includes("\0")) return undefined;
    if (body.startsWith("/")) return { value: body, quote, trailing, uri: false };
    if (/^file:/i.test(body)) return { value: body, quote, trailing, uri: true };
    return undefined;
}

function parseFileUri(value: string): string | undefined {
    if (!/^file:/i.test(value)) return undefined;
    try {
        const url = new URL(value);
        if (url.protocol !== "file:") return undefined;
        if (url.username || url.password) return undefined;
        if (url.hostname && url.hostname !== "localhost") return undefined;
        const path = decodeURIComponent(url.pathname);
        return normalizePath(path);
    } catch {
        return undefined;
    }
}

function toFileUri(path: string): string {
    return `file://${path
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/")}`;
}

function transformPlain(text: string, map: SharePathMapper): TextTransform | undefined {
    const candidate = plainCandidate(text);
    if (!candidate) return undefined;
    const local = candidate.uri ? parseFileUri(candidate.value) : normalizePath(candidate.value);
    if (!local) return undefined;
    const mapped = map(local);
    if (!mapped) return undefined;
    const replacement = normalizePath(mapped);
    if (!replacement) return undefined;
    const value = candidate.uri ? toFileUri(replacement) : replacement;
    return {
        text: `${candidate.quote}${value}${candidate.quote}${candidate.trailing}`,
        mapped: [replacement],
    };
}

function transformUriList(text: string, map: SharePathMapper): TextTransform | undefined {
    const parts = text.split(/(\r\n|\n|\r)/);
    const mapped: string[] = [];
    for (let index = 0; index < parts.length; index += 2) {
        const line = parts[index];
        const start = line.search(/\S/);
        if (start < 0) continue;
        const end = line.trimEnd().length;
        const value = line.slice(start, end);
        if (value.startsWith("#") || !/^file:/i.test(value)) continue;
        const local = parseFileUri(value);
        if (!local) continue;
        const virtual = map(local);
        if (!virtual) continue;
        const replacement = normalizePath(virtual);
        if (!replacement) continue;
        parts[index] = `${line.slice(0, start)}${toFileUri(replacement)}${line.slice(end)}`;
        mapped.push(replacement);
    }
    return mapped.length > 0 ? { text: parts.join(""), mapped } : undefined;
}

/** 源端：把文本预览里的路径换成虚拟路径。 */
export function mapOutgoingClipboardText(text: string, map: SharePathMapper): { text: string; paths: string[] } {
    const plain = transformPlain(text, map);
    if (plain) return { text: plain.text, paths: plain.mapped };
    const uriList = transformUriList(text, map);
    if (uriList) return { text: uriList.text, paths: uriList.mapped };
    return { text, paths: [] };
}

function utf8Mime(mime: string): boolean {
    const match = /;\s*charset\s*=\s*"?([^";]+)"?/i.exec(mime);
    if (!match) return true;
    const charset = match[1].trim().toLowerCase();
    return charset === "utf-8" || charset === "utf8" || charset === "us-ascii" || charset === "ascii";
}

function decode(data: Uint8Array): string | undefined {
    try {
        return utf8Decoder.decode(data);
    } catch {
        return undefined;
    }
}

/** 源端：把一个文本 mime 的字节换成虚拟路径表示，并返回替换的虚拟路径。 */
export function mapOutgoingClipboardMime(
    mime: string,
    data: Uint8Array,
    map: SharePathMapper,
): { data: Uint8Array; paths: string[] } | undefined {
    if (!utf8Mime(mime)) return undefined;
    const text = decode(data);
    if (text === undefined) return undefined;
    const lower = mime.toLowerCase();
    const result = /^text\/plain(;|$)/.test(lower)
        ? transformPlain(text, map)
        : /^text\/uri-list(;|$)/.test(lower)
          ? transformUriList(text, map)
          : undefined;
    if (!result) return undefined;
    return { data: utf8Encoder.encode(result.text), paths: result.mapped };
}

const DEVICE_ID = /^[A-Za-z0-9._-]+$/;

function joinMount(mountpoint: string, deviceId: string): string | undefined {
    if (!DEVICE_ID.test(deviceId)) return undefined;
    const base = normalizePath(mountpoint);
    if (!base) return undefined;
    return base === "/" ? `/${deviceId}` : `${base}/${deviceId}`;
}

function joinMountPath(root: string, virtual: string): string {
    return virtual === "/" ? root : `${root}${virtual}`;
}

/** 消费端：把源端发来的虚拟路径换成自己的挂载路径。 */
export function mapIncomingClipboardMime(
    mime: string,
    data: Uint8Array,
    virtualPaths: readonly string[],
    mountpoint: string,
    deviceId: string,
): Uint8Array | undefined {
    const root = joinMount(mountpoint, deviceId);
    if (!root) return undefined;
    const wanted = new Set<string>();
    for (const item of virtualPaths) {
        const virtual = normalizePath(item);
        if (virtual) wanted.add(virtual);
    }
    if (wanted.size === 0 || !utf8Mime(mime)) return undefined;
    const text = decode(data);
    if (text === undefined) return undefined;
    const map: SharePathMapper = (virtual) => {
        const normalized = normalizePath(virtual);
        if (!normalized || !wanted.has(normalized)) return undefined;
        return joinMountPath(root, normalized);
    };
    const lower = mime.toLowerCase();
    const result = /^text\/plain(;|$)/.test(lower)
        ? transformPlain(text, map)
        : /^text\/uri-list(;|$)/.test(lower)
          ? transformUriList(text, map)
          : undefined;
    if (!result) return undefined;
    return utf8Encoder.encode(result.text);
}
