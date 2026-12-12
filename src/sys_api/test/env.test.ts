import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getLanguages } from "../env";

const keys = ["LANGUAGE", "LC_ALL", "LC_MESSAGES", "LANG"] as const;
const saved: Partial<Record<(typeof keys)[number], string>> = {};

function clearLocale() {
    for (const key of keys) {
        saved[key] = process.env[key];
        delete process.env[key];
    }
}

function restoreLocale() {
    for (const key of keys) {
        const value = saved[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
}

describe("getLanguages", () => {
    beforeEach(clearLocale);
    afterEach(restoreLocale);

    it("展开 LANGUAGE 的优先列表", () => {
        process.env.LANGUAGE = "zh_CN:zh";
        expect(getLanguages()).toEqual(["zh_CN", "zh"]);
    });

    it("去掉编码并展开国家与语言", () => {
        process.env.LC_ALL = "zh_CN.UTF-8";
        expect(getLanguages()).toEqual(["zh_CN", "zh"]);
    });

    it("保留修饰符", () => {
        process.env.LANG = "sr_RS.UTF-8@latin";
        expect(getLanguages()).toEqual(["sr_RS@latin", "sr_RS", "sr"]);
    });

    it("LANGUAGE 优先于 LC_ALL 与 LANG", () => {
        process.env.LANGUAGE = "en_US";
        process.env.LC_ALL = "zh_CN.UTF-8";
        process.env.LANG = "ja_JP.UTF-8";
        expect(getLanguages()).toEqual(["en_US", "en"]);
    });

    it("C/POSIX 视为没有语言", () => {
        process.env.LANG = "C";
        expect(getLanguages()).toEqual([]);
        process.env.LANG = "C.UTF-8";
        expect(getLanguages()).toEqual([]);
    });
});
