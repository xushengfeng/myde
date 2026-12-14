import { describe, expect, it } from "vitest";
import {
    desktopEntryHintId,
    matchDesktopEntry,
    normalizeNotificationHints,
    notificationPixelsToRgba,
    takeNotificationArt,
} from "../src/notification_image";

const variant = (signature: string, ...value: unknown[]) => ({ value, signature });

describe("通知图片 · hints 归一化", () => {
    it("对象形式拆掉 variant，保留普通值", () => {
        const hints = normalizeNotificationHints({
            image_path: variant("s", "/tmp/a.png"),
            "sender-pid": 4242n,
            urgency: 1,
        });
        expect(hints).toEqual({ image_path: "/tmp/a.png", "sender-pid": 4242n, urgency: 1 });
    });

    it("数组形式按 [key, variant] 解析", () => {
        const struct = [2, 1, 8, true, 8, 4, [255, 1, 2, 3, 128, 4, 5, 6]];
        const hints = normalizeNotificationHints([
            ["image-data", variant("(iiibiiay)", struct)],
            ["sender-pid", variant("x", 4242n)],
            ["bad"],
            [1, variant("s", "ignored")],
        ]);
        expect(hints).toEqual({ "image-data": struct, "sender-pid": 4242n });
    });
});

describe("通知图片 · 取图", () => {
    it("优先 image-data，并把所有图片 hint 从 hints 里删掉", () => {
        const struct = [1, 1, 4, true, 8, 4, [255, 1, 2, 3]];
        const hints = {
            "image-data": struct,
            image_path: "/tmp/a.png",
            "image-path": "/tmp/b.png",
            "sender-pid": 1,
        };
        expect(takeNotificationArt(hints)).toEqual({ kind: "pixels", value: struct });
        expect(hints).toEqual({ "sender-pid": 1 });
    });

    it("没有像素时用 image_path", () => {
        const hints = { image_path: "file:///tmp/a.png" };
        expect(takeNotificationArt(hints)).toEqual({ kind: "source", value: "file:///tmp/a.png" });
        expect(hints).toEqual({});
    });

    it("没有图片时返回 undefined，其他 hint 不动", () => {
        const hints = { "sender-pid": 1, "desktop-entry": "app" };
        expect(takeNotificationArt(hints)).toBeUndefined();
        expect(hints).toEqual({ "sender-pid": 1, "desktop-entry": "app" });
    });
});

describe("通知图片 · 像素解析", () => {
    it("4 通道按 RGBA 处理", () => {
        const value = [2, 1, 8, true, 8, 4, [255, 10, 20, 30, 128, 40, 50, 60]];
        expect(notificationPixelsToRgba(value)).toEqual({
            width: 2,
            height: 1,
            rgba: new Uint8ClampedArray([255, 10, 20, 30, 128, 40, 50, 60]),
        });
    });

    it("没有 alpha 时忽略第 4 字节，3 通道按 RGB 处理", () => {
        expect(notificationPixelsToRgba([1, 1, 4, false, 8, 4, [7, 1, 2, 3]])?.rgba).toEqual(
            new Uint8ClampedArray([7, 1, 2, 255]),
        );
        expect(notificationPixelsToRgba([1, 1, 3, false, 8, 3, [1, 2, 3]])?.rgba).toEqual(
            new Uint8ClampedArray([1, 2, 3, 255]),
        );
    });

    it("按 rowstride 跳过行尾填充", () => {
        const value = [1, 2, 8, true, 8, 4, [255, 1, 2, 3, 9, 9, 9, 9, 128, 4, 5, 6, 9, 9, 9, 9]];
        expect(notificationPixelsToRgba(value)?.rgba).toEqual(new Uint8ClampedArray([255, 1, 2, 3, 128, 4, 5, 6]));
    });

    it("从 a{sv} hint 一路解析到 RGBA 像素", () => {
        const struct = [2, 1, 8, true, 8, 4, [255, 10, 20, 30, 128, 40, 50, 60]];
        const hints = normalizeNotificationHints([["image-data", variant("(iiibiiay)", struct)]]);
        const art = takeNotificationArt(hints);
        expect(art).toEqual({ kind: "pixels", value: struct });
        expect(notificationPixelsToRgba(art?.kind === "pixels" ? art.value : undefined)?.rgba).toEqual(
            new Uint8ClampedArray([255, 10, 20, 30, 128, 40, 50, 60]),
        );
    });

    it("格式或尺寸不对时拒绝", () => {
        expect(notificationPixelsToRgba(undefined)).toBeUndefined();
        expect(notificationPixelsToRgba([])).toBeUndefined();
        expect(notificationPixelsToRgba([1, 1, 4, true, 16, 4, [0, 0, 0, 0]])).toBeUndefined();
        expect(notificationPixelsToRgba([1, 1, 2, true, 8, 4, [0, 0]])).toBeUndefined();
        expect(notificationPixelsToRgba([2, 2, 4, true, 8, 4, [0, 0, 0, 0]])).toBeUndefined();
        expect(notificationPixelsToRgba([5000, 1, 20000, true, 8, 4, new Uint8Array(20000)])).toBeUndefined();
    });
});

describe("通知图标 · desktop-entry", () => {
    it("去掉 .desktop 后缀，空值忽略", () => {
        expect(desktopEntryHintId("Firefox")).toBe("Firefox");
        expect(desktopEntryHintId("firefox.desktop")).toBe("firefox");
        expect(desktopEntryHintId("  ")).toBeUndefined();
        expect(desktopEntryHintId(42)).toBeUndefined();
    });

    it("按文件名/应用名/本地化名忽略大小写匹配", () => {
        const apps = [
            { desktopFile: "firefox", name: "Firefox Web Browser", nameLocal: "Firefox 浏览器" },
            { desktopFile: "org.kde.ark", name: "Ark" },
        ];
        expect(matchDesktopEntry(apps, "Firefox")?.desktopFile).toBe("firefox");
        expect(matchDesktopEntry(apps, "FIREFOX.DESKTOP")?.desktopFile).toBe("firefox");
        expect(matchDesktopEntry(apps, "ark")?.desktopFile).toBe("org.kde.ark");
        expect(matchDesktopEntry(apps, "firefox 浏览器")?.desktopFile).toBe("firefox");
        expect(matchDesktopEntry(apps, "missing")).toBeUndefined();
        expect(matchDesktopEntry(apps, undefined)).toBeUndefined();
    });
});
