import { describe, expect, it, vi } from "vitest";
import {
    fetchAsDataUrl,
    fileUriPath,
    isPortableImageSource,
    type PortableImageDeps,
    portableImage,
} from "../src/portable_image";

function makeDeps(over: Partial<PortableImageDeps> = {}) {
    const readImage = vi.fn(async (path: string) => `data:image/png;base64,${btoa(path)}`);
    const fetchImage = vi.fn(async (src: string) => `data:image/png;base64,${btoa(src)}`);
    const resolveIcon = vi.fn(async (src: string) => `blob:${src}`);
    const deps: PortableImageDeps = { readImage, fetchImage, resolveIcon, ...over };
    return { deps, readImage, fetchImage, resolveIcon };
}

describe("portable image · 来源分类", () => {
    it("data 和 http(s) 已经可以跨设备使用", () => {
        expect(isPortableImageSource("data:image/png;base64,AA")).toBe(true);
        expect(isPortableImageSource("http://example.com/a.png")).toBe(true);
        expect(isPortableImageSource("HTTPS://example.com/a.png")).toBe(true);
        expect(isPortableImageSource("file:///a.png")).toBe(false);
        expect(isPortableImageSource("/a.png")).toBe(false);
        expect(isPortableImageSource("blob:abc")).toBe(false);
        expect(isPortableImageSource("firefox")).toBe(false);
    });

    it("file URI 只接受本机路径", () => {
        expect(fileUriPath("file:///home/a/cover%20art.png")).toBe("/home/a/cover art.png");
        expect(fileUriPath("file://localhost/a.png")).toBe("/a.png");
        expect(fileUriPath("file://other/a.png")).toBeUndefined();
        expect(fileUriPath("https://example.com/a.png")).toBeUndefined();
        expect(fileUriPath("not a uri")).toBeUndefined();
    });
});

describe("portable image · 转换", () => {
    it("已经可传输的来源原样返回，不读取文件", async () => {
        const { deps, readImage, fetchImage, resolveIcon } = makeDeps();
        const url = "https://example.com/a.png";
        await expect(portableImage(url, 48, deps)).resolves.toBe(url);
        await expect(portableImage("data:image/png;base64,AA", 48, deps)).resolves.toBe("data:image/png;base64,AA");
        expect(readImage).not.toHaveBeenCalled();
        expect(fetchImage).not.toHaveBeenCalled();
        expect(resolveIcon).not.toHaveBeenCalled();
    });

    it("绝对路径和 file URI 读取本机文件", async () => {
        const { deps, readImage } = makeDeps();
        await expect(portableImage("/home/a/cover.png", 48, deps)).resolves.toBe(
            `data:image/png;base64,${btoa("/home/a/cover.png")}`,
        );
        await expect(portableImage("file:///home/a/cover%20art.png", 48, deps)).resolves.toBe(
            `data:image/png;base64,${btoa("/home/a/cover art.png")}`,
        );
        expect(readImage).toHaveBeenNthCalledWith(1, "/home/a/cover.png");
        expect(readImage).toHaveBeenNthCalledWith(2, "/home/a/cover art.png");
    });

    it("blob URL 读取内容后转 data URL", async () => {
        const { deps, fetchImage } = makeDeps();
        await expect(portableImage("blob:http://local/abc", 24, deps)).resolves.toBe(
            `data:image/png;base64,${btoa("blob:http://local/abc")}`,
        );
        expect(fetchImage).toHaveBeenCalledWith("blob:http://local/abc");
    });

    it("图标名先按本机主题解析，再转 data URL", async () => {
        const { deps, resolveIcon, fetchImage } = makeDeps();
        await expect(portableImage("firefox", 48, deps)).resolves.toBe(`data:image/png;base64,${btoa("blob:firefox")}`);
        expect(resolveIcon).toHaveBeenCalledWith("firefox", 48);
        expect(fetchImage).toHaveBeenCalledWith("blob:firefox");
    });

    it("解析结果已经是 data URL 时直接使用", async () => {
        const { deps, fetchImage } = makeDeps({
            resolveIcon: vi.fn(async () => "data:image/svg+xml;base64,AA"),
        });
        await expect(portableImage("firefox", 48, deps)).resolves.toBe("data:image/svg+xml;base64,AA");
        expect(fetchImage).not.toHaveBeenCalled();
    });

    it("转换失败保留原值，本地显示不受影响", async () => {
        const { deps } = makeDeps({
            readImage: vi.fn(async () => {
                throw new Error("read failed");
            }),
            fetchImage: vi.fn(async () => undefined),
            resolveIcon: vi.fn(async () => undefined),
        });
        await expect(portableImage("/home/a/cover.png", 48, deps)).resolves.toBe("/home/a/cover.png");
        await expect(portableImage("blob:abc", 48, deps)).resolves.toBe("blob:abc");
        await expect(portableImage("firefox", 48, deps)).resolves.toBe("firefox");
    });

    it("转换结果超过上限时压缩，压缩失败保留原值", async () => {
        const large = `data:image/png;base64,${"A".repeat(400)}`;
        const readImage = vi.fn(async () => large);
        const fitImage = vi.fn(async () => "data:image/jpeg;base64,small");
        const deps: PortableImageDeps = {
            readImage,
            fetchImage: vi.fn(),
            resolveIcon: vi.fn(),
            maxLength: 100,
            fitImage,
        };
        await expect(portableImage("/home/a/cover.png", 48, deps)).resolves.toBe("data:image/jpeg;base64,small");
        expect(fitImage).toHaveBeenCalledWith(large, 100);

        const tooBig = vi.fn(async () => large);
        await expect(portableImage("/home/a/cover.png", 48, { ...deps, fitImage: tooBig })).resolves.toBe(
            "/home/a/cover.png",
        );
    });

    it("空值保持不变", async () => {
        const { deps, resolveIcon } = makeDeps();
        await expect(portableImage(undefined, 48, deps)).resolves.toBeUndefined();
        await expect(portableImage("", 48, deps)).resolves.toBe("");
        await expect(portableImage("   ", 48, deps)).resolves.toBe("");
        expect(resolveIcon).not.toHaveBeenCalled();
    });
});

describe("portable image · 字节抓取", () => {
    it("把响应的字节和 content-type 编成 data URL", async () => {
        const fetchMock = vi.fn(
            async () =>
                new Response(new Uint8Array([1, 2, 3]), {
                    status: 200,
                    headers: { "content-type": "image/webp" },
                }),
        );
        vi.stubGlobal("fetch", fetchMock);
        try {
            await expect(fetchAsDataUrl("blob:abc")).resolves.toBe(
                `data:image/webp;base64,${btoa(String.fromCharCode(1, 2, 3))}`,
            );
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it("请求失败或超过上限时返回 undefined", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => new Response(null, { status: 404 })),
        );
        try {
            await expect(fetchAsDataUrl("https://example.com/missing.png")).resolves.toBeUndefined();
        } finally {
            vi.unstubAllGlobals();
        }

        vi.stubGlobal(
            "fetch",
            vi.fn(
                async () =>
                    new Response(new Uint8Array(16), {
                        status: 200,
                        headers: { "content-type": "image/png" },
                    }),
            ),
        );
        try {
            await expect(fetchAsDataUrl("blob:big", 8)).resolves.toBeUndefined();
        } finally {
            vi.unstubAllGlobals();
        }
    });
});
