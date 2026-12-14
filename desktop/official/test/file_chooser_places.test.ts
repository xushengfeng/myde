// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FileChooserRequest } from "../../../src/desktop-api";
import { createFileChooserContent, deviceFilePlaces } from "../src/file_chooser";

function request(overrides: Partial<FileChooserRequest> = {}): FileChooserRequest {
    return {
        id: "test",
        appId: "myde.test",
        parentWindow: "",
        modal: false,
        title: "选择",
        mode: "open",
        acceptLabel: "选择",
        multiple: false,
        directory: true,
        filters: [],
        choices: [],
        currentName: "",
        files: [],
        cancel: async () => {},
        fail: async () => {},
        onCancel: () => () => {},
        accept: async () => ({ ok: true }),
        ...overrides,
    };
}

describe("文件选择器 · 设备位置", () => {
    const listed: string[] = [];

    beforeEach(() => {
        listed.length = 0;
        document.body.innerHTML = "";
        (globalThis as { myde?: unknown }).myde = {
            MSysApi: {
                getEnv: () => ({ HOME: "/home/demo" }),
                nativefs: {
                    list: async (path: string) => {
                        listed.push(path);
                        return { path, entries: [] };
                    },
                },
                portal: {
                    browse: {
                        places: async () => [
                            { id: "home", label: "主目录", path: "/home/demo", icon: "user-home" },
                            { id: "root", label: "根目录", path: "/", icon: "drive-harddisk" },
                        ],
                    },
                },
            },
        };
    });

    it("按设备 id 生成挂载点下的固定位置", () => {
        const places = deviceFilePlaces("/run/user/1000/myde/devices/", [
            { targetId: "b", name: "笔记本", connected: true },
            { targetId: "a", name: "台式机", connected: false },
        ]);
        expect(places).toEqual([
            { id: "device:b", label: "笔记本", path: "/run/user/1000/myde/devices/b", icon: "remote" },
            {
                id: "device:a",
                label: "台式机",
                path: "/run/user/1000/myde/devices/a",
                icon: "remote",
                offline: true,
            },
        ]);
    });

    it("跳过非法的设备 id 和重复项", () => {
        const places = deviceFilePlaces("/devices", [
            { targetId: "good", name: "好", connected: true },
            { targetId: "good", name: "重复", connected: true },
            { targetId: "bad/id", name: "坏", connected: true },
        ]);
        expect(places.map((place) => place.path)).toEqual(["/devices/good"]);
    });

    it("没有挂载点时不提供设备位置", () => {
        expect(deviceFilePlaces("", [{ targetId: "a", name: "A", connected: true }])).toEqual([]);
    });

    it("在左侧列出设备位置，点击后进入对应目录", async () => {
        const content = createFileChooserContent({
            request: request(),
            close: () => {},
            places: deviceFilePlaces("/devices", [
                { targetId: "a", name: "台式机", connected: true },
                { targetId: "b", name: "笔记本", connected: false },
            ]),
        });
        document.body.appendChild(content.el.el);

        const text = document.body.textContent ?? "";
        expect(text).toContain("台式机");
        expect(text).toContain("笔记本");

        const offline = [...document.querySelectorAll("div")].find((node) => node.textContent === "笔记本");
        expect(offline?.title).toContain("离线");

        const label = [...document.querySelectorAll("div")].find((node) => node.textContent === "台式机");
        if (!label) throw new Error("找不到设备位置");
        label.click();

        await vi.waitFor(() => expect(listed).toContain("/devices/a"));
        expect(document.body.textContent).toContain("台式机");
        content.dispose();
    });
});
