/**
 * 图标和封面在互联里的可传输形式。
 *
 * registry 只传字符串，对端拿不到源设备的本地路径、图标名或 `blob:` URL；
 * 这里把这类图片来源换成内嵌的 data URL。`data:` 和 `http(s):` 本来就能
 * 跨设备访问，保持原样。转换失败时保留原值，调用方的本地显示不受影响。
 */

export type PortableImageDeps = {
    /** 图标名/主题图标 → 本机可读取的来源（通常是 blob: URL） */
    resolveIcon(src: string, size: number): Promise<string | undefined>;
    /** 本机图片文件 → data URL */
    readImage(path: string): Promise<string>;
    /** 本机可直接访问的来源（blob: 等）→ data URL */
    fetchImage(src: string): Promise<string | undefined>;
    /** 转换结果超过 `maxLength` 时压缩成更小的 data URL */
    maxLength?: number;
    fitImage?(src: string, maxLength: number): Promise<string | undefined>;
};

/** 已经能跨设备使用的来源，不需要转换。 */
export function isPortableImageSource(src: string): boolean {
    const value = src.toLowerCase();
    return value.startsWith("data:") || value.startsWith("http://") || value.startsWith("https://");
}

/** `file://` URI → 本机绝对路径；不是本机文件 URI 时返回 undefined。 */
export function fileUriPath(src: string): string | undefined {
    if (!/^file:/i.test(src)) return undefined;
    try {
        const url = new URL(src);
        if (url.protocol !== "file:" || url.username || url.password) return undefined;
        if (url.hostname && url.hostname !== "localhost") return undefined;
        const path = decodeURIComponent(url.pathname);
        return path.startsWith("/") ? path : undefined;
    } catch {
        return undefined;
    }
}

async function readLocal(deps: PortableImageDeps, path: string): Promise<string | undefined> {
    try {
        const data = await deps.readImage(path);
        return data.startsWith("data:") ? data : undefined;
    } catch {
        return undefined;
    }
}

async function fit(value: string, original: string, deps: PortableImageDeps): Promise<string> {
    if (!deps.maxLength || !value.startsWith("data:") || value.length <= deps.maxLength || !deps.fitImage) {
        return value;
    }
    const fitted = await deps.fitImage(value, deps.maxLength).catch(() => undefined);
    return fitted && fitted.length <= deps.maxLength ? fitted : original;
}

/**
 * 把本机图片来源换成对端可直接显示的形式。
 *
 * - `data:` / `http(s):` 原样返回；
 * - `file://`、绝对路径转 data URL；
 * - `blob:` 读取内容后转 data URL；
 * - 其他按图标名交给本机主题解析，再转 data URL。
 *
 * 任何一步失败都返回原值，保证本地 UI 仍按原来的方式显示。
 */
export async function portableImage(
    src: string | undefined,
    size: number,
    deps: PortableImageDeps,
): Promise<string | undefined> {
    if (!src) return src;
    const value = src.trim();
    if (!value) return "";
    if (isPortableImageSource(value)) return value;

    const path = fileUriPath(value);
    if (path) return fit((await readLocal(deps, path)) ?? value, value, deps);
    if (value.startsWith("/")) return fit((await readLocal(deps, value)) ?? value, value, deps);
    if (value.startsWith("blob:")) {
        return fit((await deps.fetchImage(value).catch(() => undefined)) ?? value, value, deps);
    }

    const resolved = await deps.resolveIcon(value, size).catch(() => undefined);
    if (!resolved || resolved === value) return value;
    if (isPortableImageSource(resolved)) return resolved;
    if (resolved.startsWith("blob:")) {
        return fit((await deps.fetchImage(resolved).catch(() => undefined)) ?? value, value, deps);
    }
    return resolved;
}

/** 单条 connect 消息的上限是 1 MiB，data URL 控制在这个大小以内。 */
export const MAX_IMAGE_BYTES = 512 * 1024;

/** 读取本机来源（`blob:`、`http(s):` 等）的字节并转成 data URL。 */
export async function fetchAsDataUrl(src: string, maxBytes = MAX_IMAGE_BYTES): Promise<string | undefined> {
    try {
        const res = await fetch(src);
        if (!res.ok) return undefined;
        const buf = new Uint8Array(await res.arrayBuffer());
        if (buf.byteLength > maxBytes) return undefined;
        const mime = res.headers.get("content-type") || "image/png";
        let binary = "";
        for (let i = 0; i < buf.length; i += 0x8000) {
            binary += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        }
        return `data:${mime};base64,${btoa(binary)}`;
    } catch {
        return undefined;
    }
}
