import { describe, expect, it } from "vitest";
import { expandDesktopExec, parseDesktopExec } from "./desktop_exec";

describe("desktop_exec", () => {
    it("解析引号参数和 env 前缀，保留字段码", () => {
        expect(parseDesktopExec('env A=1 B="two words" /usr/bin/app --flag "x y" %U')).toEqual({
            exec: "/usr/bin/app",
            args: ["--flag", "x y", "%U"],
            env: { A: "1", B: "two words" },
        });
    });

    it("无目标时去掉目标字段码，展开其他字段码", () => {
        const context = {
            name: "App",
            nameLocal: "应用",
            icon: "app-icon",
            desktopFile: "app",
            desktopPath: "/usr/share/applications/app.desktop",
        };
        expect(expandDesktopExec({ exec: "app", args: ["--new", "%U", "%i", "%c", "%k", "100%%"] }, context)).toEqual([
            ["--new", "--icon", "app-icon", "应用", "/usr/share/applications/app.desktop", "100%"],
        ]);
    });

    it("目标按 %f/%F 填本地路径，%u/%U 填 URL", () => {
        const context = { name: "App" };
        expect(
            expandDesktopExec({ exec: "app", args: ["--f", "%F", "--u", "%U"] }, context, {
                targets: ["/tmp/a b.txt", "https://example.com/x"],
            }),
        ).toEqual([["--f", "/tmp/a b.txt", "--u", "file:///tmp/a%20b.txt", "https://example.com/x"]]);
        expect(
            expandDesktopExec({ exec: "app", args: ["%U"] }, context, {
                targets: ["/tmp/a b.txt"],
            }),
        ).toEqual([["file:///tmp/a%20b.txt"]]);
    });

    it("单目标字段码多个目标时每条命令一个目标；没有目标字段码时追加目标", () => {
        expect(
            expandDesktopExec(
                { exec: "app", args: ["%f"] },
                { name: "App" },
                {
                    targets: ["/tmp/a", "/tmp/b"],
                },
            ),
        ).toEqual([["/tmp/a"], ["/tmp/b"]]);
        expect(
            expandDesktopExec(
                { exec: "app", args: ["--open"] },
                { name: "App" },
                {
                    targets: ["/tmp/a"],
                    extraArgs: ["--wait"],
                },
            ),
        ).toEqual([["--open", "/tmp/a", "--wait"]]);
    });
});
