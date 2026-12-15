import { describe, expect, it } from "vitest";
import { exec } from "./exec";

describe("exec", () => {
    it("收集 stdout/stderr 和退出码", async () => {
        const result = await exec(process.execPath, [
            "-e",
            'process.stdout.write("out\\n"); process.stderr.write("err\\n");',
        ]);
        expect(result.ok).toBe(true);
        expect(result.code).toBe(0);
        expect(result.signal).toBeNull();
        expect(result.stdout).toBe("out\n");
        expect(result.stderr).toBe("err\n");
        expect(result.stdoutTruncated).toBe(false);
        expect(result.stderrTruncated).toBe(false);
        expect(result.timedOut).toBe(false);
        expect(result.aborted).toBe(false);
        expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("非零退出码通过结果返回而不 reject", async () => {
        const result = await exec(process.execPath, ["-e", "process.exit(7)"]);
        expect(result.ok).toBe(false);
        expect(result.code).toBe(7);
        expect(result.signal).toBeNull();
    });

    it("按参数数组传递，参数里的 shell 语法保持字面值", async () => {
        const raw = "$HOME; echo hacked";
        const result = await exec(process.execPath, ["-e", "process.stdout.write(process.argv[1])", raw], {
            env: { TEST_EXEC_ARG: "value" },
        });
        expect(result.code).toBe(0);
        expect(result.stdout).toBe(raw);
    });

    it("支持 cwd、env 覆盖和删除、stdin 输入", async () => {
        const previousRemove = process.env.TEST_EXEC_REMOVE;
        process.env.TEST_EXEC_REMOVE = "outer";
        try {
            const result = await exec(
                process.execPath,
                [
                    "-e",
                    "let data=''; process.stdin.on('data', (c) => data += c); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ cwd: process.cwd(), env: process.env.TEST_EXEC_ENV, removed: process.env.TEST_EXEC_REMOVE, data })));",
                ],
                {
                    cwd: "/tmp",
                    env: { TEST_EXEC_ENV: "yes", TEST_EXEC_REMOVE: undefined },
                    input: "hello stdin",
                },
            );
            expect(result.code).toBe(0);
            expect(JSON.parse(result.stdout)).toEqual({
                cwd: "/tmp",
                env: "yes",
                data: "hello stdin",
            });
        } finally {
            if (previousRemove === undefined) delete process.env.TEST_EXEC_REMOVE;
            else process.env.TEST_EXEC_REMOVE = previousRemove;
        }
    });

    it("超过 maxOutputBytes 时截断并继续读空流", async () => {
        const result = await exec(process.execPath, ["-e", "process.stdout.write('x'.repeat(100000))"], {
            maxOutputBytes: 16,
        });
        expect(result.ok).toBe(true);
        expect(result.stdout).toBe("x".repeat(16));
        expect(result.stdoutTruncated).toBe(true);
        expect(result.stderrTruncated).toBe(false);
    });

    it("超时会终止进程并在结果里标记 timedOut", async () => {
        const result = await exec(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
            timeoutMs: 100,
        });
        expect(result.ok).toBe(false);
        expect(result.timedOut).toBe(true);
        expect(result.aborted).toBe(false);
        expect(result.code).toBeNull();
    });

    it("AbortSignal 取消会终止进程并标记 aborted", async () => {
        const controller = new AbortController();
        const pending = exec(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], {
            signal: controller.signal,
        });
        setTimeout(() => controller.abort(), 50);
        const result = await pending;
        expect(result.ok).toBe(false);
        expect(result.aborted).toBe(true);
        expect(result.code).toBeNull();
    });

    it("已经取消的 signal 不启动进程", async () => {
        const controller = new AbortController();
        controller.abort();
        const result = await exec(process.execPath, ["-e", "process.exit(1)"], {
            signal: controller.signal,
        });
        expect(result.aborted).toBe(true);
        expect(result.code).toBeNull();
    });

    it("进程启动失败时 reject", async () => {
        await expect(exec("/definitely/not/existing/program")).rejects.toThrow(/启动/);
    });

    it("校验参数", async () => {
        await expect(exec("")).rejects.toThrow(TypeError);
        await expect(exec("echo", [1 as unknown as string])).rejects.toThrow(TypeError);
        await expect(exec("echo", [], { timeoutMs: -1 })).rejects.toThrow(TypeError);
        await expect(exec("echo", [], { maxOutputBytes: 0 })).rejects.toThrow(TypeError);
        await expect(exec("echo", [], { input: 1 as unknown as string })).rejects.toThrow(TypeError);
    });
});
