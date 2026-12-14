/**
 * 通知里的图片 hint。
 *
 * D-Bus 的 `a{sv}` 在运行时可能是「键 + variant」数组，也可能是普通对象；
 * 这里统一成普通对象，并取出应用提供的大图（`image-data` / `image_path` 等），
 * 大图的原始字节不再保留在 registry 里，避免整条通知超过互联消息上限。
 */

export type NotificationArt = { kind: "pixels"; value: unknown } | { kind: "source"; value: string };

/** 通知 hint 里承载图片的键；取图后从 hints 中删除。 */
export const NOTIFICATION_IMAGE_HINTS = [
    "image-data",
    "image_data",
    "icon_data",
    "icon-data",
    "image-path",
    "image_path",
] as const;

function unwrapVariant(value: unknown): unknown {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const variant = value as { signature?: unknown; value?: unknown };
    if (typeof variant.signature !== "string" || !Array.isArray(variant.value)) return value;
    return variant.value.length === 1 ? variant.value[0] : variant.value;
}

/**
 * 归一化 `a{sv}` hints。
 *
 * 数组形式按 `[key, variant]` 解析；对象形式只拆 variant 包装，其他值保持不变
 * （包括 BigInt）。
 */
export function normalizeNotificationHints(hints: unknown): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (Array.isArray(hints)) {
        for (const entry of hints) {
            if (!Array.isArray(entry) || entry.length < 2) continue;
            const [key, value] = entry;
            if (typeof key !== "string" || !key) continue;
            out[key] = unwrapVariant(value);
        }
        return out;
    }
    if (hints && typeof hints === "object") {
        for (const [key, value] of Object.entries(hints)) out[key] = unwrapVariant(value);
    }
    return out;
}

/**
 * 从 hints 里取出应用提供的图，并从 hints 中删掉原始图片数据。
 *
 * 优先像素（`image-data`），其次文件/URI（`image_path`）；两者同时存在时
 * 像素版本更接近应用想显示的内容。
 */
export function takeNotificationArt(hints: Record<string, unknown>): NotificationArt | undefined {
    let art: NotificationArt | undefined;
    for (const key of ["image-data", "image_data", "icon_data", "icon-data"]) {
        const value = hints[key];
        if (value === undefined || value === null) continue;
        art = { kind: "pixels", value };
        break;
    }
    if (!art) {
        for (const key of ["image-path", "image_path"]) {
            const value = hints[key];
            if (typeof value !== "string" || !value) continue;
            art = { kind: "source", value };
            break;
        }
    }
    for (const key of NOTIFICATION_IMAGE_HINTS) delete hints[key];
    return art;
}

export type NotificationPixels = {
    width: number;
    height: number;
    /** RGB / RGBA 字节，可直接塞进 canvas */
    rgba: Uint8ClampedArray;
};

/** 单个方向的上限，避免异常 hint 申请过大的 canvas */
const MAX_PIXELS_PER_SIDE = 2048;
const MAX_PIXELS = 4 * 1024 * 1024;

/**
 * 解析通知的 `image-data` / `icon_data` `(iiibiiay)`：宽、高、行跨度、是否有
 * alpha、每样本位数、通道数和像素字节。像素来自 gdk-pixbuf，顺序是 RGB /
 * RGBA（alpha 在最后），不是 StatusNotifierItem IconPixmap 的 ARGB32。
 * 格式不认识时返回 undefined。
 */
export function notificationPixelsToRgba(value: unknown): NotificationPixels | undefined {
    if (!Array.isArray(value) || value.length < 7) return undefined;
    const [rawWidth, rawHeight, rawStride, rawAlpha, rawBits, rawChannels, rawData] = value;
    if (
        typeof rawWidth !== "number" ||
        typeof rawHeight !== "number" ||
        typeof rawStride !== "number" ||
        typeof rawAlpha !== "boolean" ||
        typeof rawBits !== "number" ||
        typeof rawChannels !== "number"
    ) {
        return undefined;
    }
    const width = Math.floor(rawWidth);
    const height = Math.floor(rawHeight);
    const stride = Math.floor(rawStride);
    const channels = Math.floor(rawChannels);
    if (width <= 0 || height <= 0 || width > MAX_PIXELS_PER_SIDE || height > MAX_PIXELS_PER_SIDE) return undefined;
    if (width * height > MAX_PIXELS) return undefined;
    if (rawBits !== 8 || (channels !== 3 && channels !== 4)) return undefined;
    if (!rawData || typeof rawData !== "object") return undefined;
    const data = rawData as ArrayLike<number>;
    if (!Number.isFinite(stride) || stride < width * channels) return undefined;
    if (data.length < stride * height) return undefined;

    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
        const sourceRow = y * stride;
        const targetRow = y * width * 4;
        for (let x = 0; x < width; x++) {
            const source = sourceRow + x * channels;
            const target = targetRow + x * 4;
            // gdk-pixbuf 的通道顺序：R,G,B[,A]；没有 alpha 时忽略第 4 字节
            rgba[target] = data[source];
            rgba[target + 1] = data[source + 1];
            rgba[target + 2] = data[source + 2];
            rgba[target + 3] = channels === 4 && rawAlpha ? data[source + 3] : 255;
        }
    }
    return { width, height, rgba };
}

/** desktop-entry hint → `.desktop` 文件名（去掉扩展名）；不是有效字符串时返回 undefined。 */
export function desktopEntryHintId(hint: unknown): string | undefined {
    if (typeof hint !== "string") return undefined;
    const id = hint.trim().replace(/\.desktop$/i, "");
    return id || undefined;
}

/**
 * 按 desktop-entry hint 找应用。
 *
 * hint 的值是 `.desktop` 文件名前缀，但大小写不一定一致（Firefox 发 "Firefox"，
 * 实际文件是 firefox.desktop），所以文件名、应用名和本地化名都按小写比较。
 */
export function matchDesktopEntry<T extends { desktopFile: string; name: string; nameLocal?: string }>(
    apps: readonly T[],
    hint: unknown,
): T | undefined {
    const id = desktopEntryHintId(hint);
    if (!id) return undefined;
    const wanted = id.toLowerCase();
    return apps.find(
        (app) =>
            app.desktopFile.toLowerCase() === wanted ||
            app.name.toLowerCase() === wanted ||
            app.nameLocal?.toLowerCase() === wanted,
    );
}
