import { describe, expect, it } from "vitest";
import type { ShareExport } from "../src/share_fs";
import {
    mapIncomingClipboardMime,
    mapLocalToVirtual,
    mapOutgoingClipboardMime,
    mapOutgoingClipboardText,
} from "../src/share_paths";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (data: Uint8Array) => new TextDecoder().decode(data);

const exports: ShareExport[] = [
    { localPath: "/home/b", remotePath: "/", writable: true },
    { localPath: "/home/b/photos", remotePath: "/photos", writable: false },
];

function mapper(table: Record<string, string>) {
    return (path: string) => table[path];
}

describe("共享路径 · 本机 → 虚拟", () => {
    it("按最长前缀和叠加规则映射", () => {
        expect(mapLocalToVirtual(exports, "/home/b/photos/a.jpg")).toBe("/photos/a.jpg");
        expect(mapLocalToVirtual(exports, "/home/b/work/a.txt")).toBe("/work/a.txt");
        expect(mapLocalToVirtual(exports, "/home/b")).toBe("/");
        expect(mapLocalToVirtual(exports, "/etc/passwd")).toBeUndefined();
    });

    it("虚拟路径被更深的导出遮住时不强行映射", () => {
        const shadowed: ShareExport[] = [
            { localPath: "/", remotePath: "/", writable: true },
            { localPath: "/srv/private", remotePath: "/photos", writable: true },
        ];
        expect(mapLocalToVirtual(shadowed, "/srv/private/a.jpg")).toBe("/photos/a.jpg");
        expect(mapLocalToVirtual(shadowed, "/photos/a.jpg")).toBeUndefined();
        expect(mapLocalToVirtual(shadowed, "/srv/other.txt")).toBe("/srv/other.txt");
    });

    it("归一化 ..，不会把路径映射到导出根外", () => {
        expect(mapLocalToVirtual(exports, "/home/b/../etc/passwd")).toBeUndefined();
        expect(mapLocalToVirtual(exports, "/home/b/photos/../a.jpg")).toBe("/a.jpg");
    });
});

describe("共享路径 · 出站文本", () => {
    const table = mapper({
        "/home/b/photos/a.jpg": "/photos/a.jpg",
        "/home/b/work/a b.txt": "/work/a b.txt",
    });

    it("整段路径和带引号路径", () => {
        const result = mapOutgoingClipboardText("/home/b/photos/a.jpg\n", table);
        expect(result.text).toBe("/photos/a.jpg\n");
        expect(result.paths).toEqual(["/photos/a.jpg"]);
        expect(mapOutgoingClipboardText('"/home/b/photos/a.jpg"', table).text).toBe('"/photos/a.jpg"');
    });

    it("file:// URI 保持 URI 形式", () => {
        const result = mapOutgoingClipboardText("file:///home/b/work/a%20b.txt", table);
        expect(result.text).toBe("file:///work/a%20b.txt");
        expect(result.paths).toEqual(["/work/a b.txt"]);
    });

    it("正文里的路径不改", () => {
        expect(mapOutgoingClipboardText("见 /home/b/photos/a.jpg", table)).toEqual({
            text: "见 /home/b/photos/a.jpg",
            paths: [],
        });
    });

    it("text/uri-list 只改能映射的 file 行", () => {
        const result = mapOutgoingClipboardMime(
            "text/uri-list",
            encode("# 注释\r\nfile:///home/b/photos/a.jpg\r\nfile:///etc/passwd\r\n"),
            table,
        );
        expect(result && decode(result.data)).toBe("# 注释\r\nfile:///photos/a.jpg\r\nfile:///etc/passwd\r\n");
        expect(result?.paths).toEqual(["/photos/a.jpg"]);
    });
});

describe("共享路径 · 入站文本", () => {
    const mount = "/run/user/1000/myde/devices";
    const device = "B";

    it("虚拟路径换成挂载路径", () => {
        const data = encode("/photos/a.jpg\n");
        expect(decode(mapIncomingClipboardMime("text/plain", data, ["/photos/a.jpg"], mount, device) ?? data)).toBe(
            "/run/user/1000/myde/devices/B/photos/a.jpg\n",
        );
    });

    it("设备根映射到挂载目录本身", () => {
        const data = encode("/");
        expect(decode(mapIncomingClipboardMime("text/plain", data, ["/"], mount, device) ?? data)).toBe(
            "/run/user/1000/myde/devices/B",
        );
    });

    it("uri-list 保持 URI 并只改命中项", () => {
        const data = encode("file:///photos/a.jpg\nfile:///photos/b.jpg\n");
        const mapped = mapIncomingClipboardMime("text/uri-list", data, ["/photos/a.jpg"], mount, device);
        expect(decode(mapped ?? data)).toBe(
            "file:///run/user/1000/myde/devices/B/photos/a.jpg\nfile:///photos/b.jpg\n",
        );
    });

    it("没有命中时不改动", () => {
        const data = encode("hello");
        expect(mapIncomingClipboardMime("text/plain", data, ["/photos/a.jpg"], mount, device)).toBeUndefined();
    });
});
