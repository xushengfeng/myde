import { describe, expect, it } from "vitest";
import { callScriptModule, loadScriptModule } from "./script_runner";

describe("script_runner", () => {
    it("加载并执行同步/异步导出函数，输入输出走 JSON", async () => {
        const module = loadScriptModule(
            `module.exports = {
                add({ a, b }) { return a + b; },
                async echo({ text }) { return { text: text + "!" }; },
            };`,
            { filename: "basic.js" },
        );
        expect(module.hasFunction("add")).toBe(true);
        expect(module.hasFunction("echo")).toBe(true);
        expect(module.hasExport("missing")).toBe(false);
        await expect(callScriptModule(module, "add", { a: 2, b: 3 })).resolves.toBe(5);
        await expect(callScriptModule(module, "echo", { text: "hi" })).resolves.toEqual({ text: "hi!" });
    });

    it("支持简单 ESM 导出（具名/default/导出列表），不支持 import", async () => {
        const named = loadScriptModule(
            `export async function search({ text }) { return { text }; }
             export const invoke = () => "x";`,
        );
        expect(named.hasFunction("search")).toBe(true);
        expect(named.hasFunction("invoke")).toBe(true);
        await expect(callScriptModule(named, "search", { text: "esm" })).resolves.toEqual({ text: "esm" });
        await expect(callScriptModule(named, "invoke", null)).resolves.toBe("x");

        const defaultObject = loadScriptModule(
            `const search = ({ n }) => n + 1; const invoke = () => "ok"; export default { search, invoke };`,
        );
        expect(defaultObject.hasFunction("search")).toBe(true);
        expect(defaultObject.hasFunction("invoke")).toBe(true);
        await expect(callScriptModule(defaultObject, "search", { n: 1 })).resolves.toBe(2);
        await expect(callScriptModule(defaultObject, "invoke", null)).resolves.toBe("ok");

        const defaultFunction = loadScriptModule(`export default async ({ n }) => n * 2;`);
        expect(defaultFunction.hasFunction("search")).toBe(true);
        await expect(callScriptModule(defaultFunction, "search", { n: 3 })).resolves.toBe(6);

        const list = loadScriptModule(`const impl = (x) => x + "!"; export { impl as search };`);
        await expect(callScriptModule(list, "search", "hi")).resolves.toBe("hi!");

        const literal = loadScriptModule(`const s = "export default not code"; module.exports = { search: () => s };`);
        await expect(callScriptModule(literal, "search", null)).resolves.toBe("export default not code");

        expect(() => loadScriptModule(`import fs from "node:fs"; export const search = () => [];`)).toThrow(/import/);
        expect(() => loadScriptModule(`export { search } from "./x.js";`)).toThrow(/re-export/);
    });

    it("helper 参数/返回值 JSON 交换，错误转成脚本错误", async () => {
        const module = loadScriptModule(`module.exports = {
            async search({ value, helper }) {
                const result = await helper(value, { nested: true });
                return { result, count: result.length };
            },
        };`);
        const seen: unknown[] = [];
        const result = await callScriptModule(
            module,
            "search",
            { value: "x" },
            {
                helpers: {
                    async helper(args) {
                        seen.push(args);
                        return { len: (args[0] as string).length, flag: (args[1] as { nested: boolean }).nested };
                    },
                },
            },
        );
        expect(seen).toEqual([["x", { nested: true }]]);
        expect(result).toEqual({ result: { len: 1, flag: true }, count: undefined });
        await expect(
            callScriptModule(
                module,
                "search",
                { value: "x" },
                {
                    helpers: {
                        helper() {
                            throw new Error("boom");
                        },
                    },
                },
            ),
        ).rejects.toThrow(/boom/);
    });

    it("helper 支持嵌套对象", async () => {
        const module = loadScriptModule(
            `module.exports = {
                async run({ value, api }) {
                    return { text: await api.text.echo(value), count: await api.count() };
                },
            };`,
        );
        const result = await callScriptModule(
            module,
            "run",
            { value: "x" },
            {
                helpers: {
                    api: {
                        text: { echo: (args) => `${args[0]}!` },
                        count: () => 2,
                    },
                },
            },
        );
        expect(result).toEqual({ text: "x!", count: 2 });
        await expect(
            callScriptModule(module, "run", { value: "x" }, { helpers: { api: { bad: "x" as never } } }),
        ).rejects.toThrow(/helper api\.bad/);
    });

    it("每次调用使用独立上下文，不共享模块顶层状态", async () => {
        const module = loadScriptModule(`let count = 0; module.exports = { bump() { return ++count; } };`);
        await expect(callScriptModule(module, "bump", null)).resolves.toBe(1);
        await expect(callScriptModule(module, "bump", null)).resolves.toBe(1);
    });

    it("校验脚本与返回值", async () => {
        expect(() => loadScriptModule("module.exports = ;")).toThrow(/编译失败/);
        expect(() => loadScriptModule("module.exports = 1;")).toThrow(/module\.exports/);
        const module = loadScriptModule("module.exports = { bad() { return () => {}; } };");
        await expect(callScriptModule(module, "bad", null)).rejects.toThrow();
        await expect(callScriptModule(module, "missing", null)).rejects.toThrow(/未导出函数/);
        await expect(callScriptModule(module, "bad", () => {})).rejects.toThrow(/无法序列化/);
    });

    it("超时和取消", async () => {
        const hanging = loadScriptModule("module.exports = { async wait() { await new Promise(() => {}); } };");
        await expect(callScriptModule(hanging, "wait", null, { timeoutMs: 30 })).rejects.toThrow(/超时/);

        const looping = loadScriptModule("module.exports = { loop() { while (true) {} } };");
        await expect(callScriptModule(looping, "loop", null, { syncTimeoutMs: 30, timeoutMs: 200 })).rejects.toThrow(
            /脚本执行失败/,
        );

        const controller = new AbortController();
        const pending = callScriptModule(hanging, "wait", null, { timeoutMs: 500, signal: controller.signal });
        setTimeout(() => controller.abort(), 20);
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });

        controller.abort();
        await expect(callScriptModule(hanging, "wait", null, { signal: controller.signal })).rejects.toMatchObject({
            name: "AbortError",
        });
    });
});
