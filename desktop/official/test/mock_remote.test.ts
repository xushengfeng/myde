import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DesktopRunner, startDesktopRunner } from "../../../src/test_runner/desktop_runner";

let desktop: DesktopRunner;

const pendingIds = () =>
    desktop.evaluate<string[]>(
        `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
    );

const placeholderSelector = "[data-internal-window^='remote-pending:']";

const mirrorCanvas = (id: string) =>
    desktop.evaluate<{ width: number; height: number; nonBlank: boolean } | null>(`
        (() => {
            const root = document.querySelector("[data-internal-window='${id}']");
            const canvas = root?.querySelector("canvas");
            if (!canvas || canvas.width < 2) return null;
            const ctx = canvas.getContext("2d");
            if (!ctx) return null;
            const d = ctx.getImageData(0, 0, Math.min(8, canvas.width), Math.min(8, canvas.height)).data;
            let sum = 0;
            for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
            return { width: canvas.width, height: canvas.height, nonBlank: sum > 0 };
        })()
    `);

describe("远程互联 mock", () => {
    beforeAll(async () => {
        desktop = await startDesktopRunner({ desktop: ":desktop-mock", timeout: 60000, showWindow: true });
        await desktop.waitFor("document.documentElement.dataset.desktopMockReady === '1'", 60000);
    });

    afterAll(async () => {
        if (desktop) await desktop.close();
    });

    it("默认远端窗口进入待拉取", async () => {
        await desktop.waitFor(
            `document.querySelectorAll("[data-internal-window^='remote-pending:']").length === 2`,
            10000,
        );
        const ids = await pendingIds();
        expect(ids).toContain("remote-pending:remote/w1");
        expect(ids).toContain("remote-pending:remote/w2");
        const text = await desktop.evaluate<string>("document.body.innerText");
        expect(text).toContain("Remote Editor");
        expect(text).toContain("Remote Terminal");
    });

    it("拉取后收到真实视频帧，输入转发到源端", async () => {
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === "拉取窗口");
            el?.click();
        })()`);
        const id = "remote-window:remote/w1";
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}'] canvas")`, 10000);
        // 让镜像的盒动画/切屏走完
        await desktop.evaluate("__desktopMock.clock.step(2000); __desktopMock.clock.resume()");
        await desktop.waitFor(
            `(() => {
                const canvas = document.querySelector("[data-internal-window='${id}'] canvas");
                if (!canvas) return false;
                const ctx = canvas.getContext("2d");
                if (!ctx) return false;
                const d = ctx.getImageData(0, 0, 4, 4).data;
                return d.some((value) => value > 0);
            })()`,
            15000,
        );
        const frame = await mirrorCanvas(id);
        expect(frame?.nonBlank).toBe(true);
        expect(frame?.width).toBeGreaterThan(100);

        const point = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const canvas = document.querySelector("[data-internal-window='${id}'] canvas");
                if (!canvas) return null;
                const rect = canvas.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(point).toBeTruthy();
        if (!point) return;
        await desktop.mouse({ type: "move", x: point.x, y: point.y });
        await desktop.mouse({ type: "down", x: point.x, y: point.y });
        await desktop.mouse({ type: "up", x: point.x, y: point.y });
        await desktop.waitFor(`__desktopMock.remote.inputs.some((item) => item.key === "input.pointer")`, 5000);
    });

    it("增删改源窗口实时同步", async () => {
        await desktop.evaluate(`
            __desktopMock.remote.updateWindow("w1", { title: "Remote Editor Renamed" })
        `);
        await desktop.waitFor(`document.body.innerText.includes("Remote Editor Renamed")`, 5000);

        const handle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "notes",
                clientId: "remote-notes",
                appid: "mock.remote.notes",
                title: "Remote Notes",
                width: 500,
                height: 360,
            })
        `);
        expect(handle).toBeTruthy();
        await desktop.waitFor(
            `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].some((el) =>
                el.textContent?.includes("Remote Notes"),
            )`,
            5000,
        );

        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(handle)})`);
        await desktop.waitFor(
            `![...document.querySelectorAll("[data-internal-window^='remote-pending:']")].some((el) =>
                el.textContent?.includes("Remote Notes"),
            )`,
            5000,
        );
    });

    it("自动拉取的镜像开在后台屏：不切屏、不飞出，排在待拉取和常规之间", async () => {
        // 前置依赖上一个拉取测试：w1（clientId remote-editor）被手动拉取，自动拉取标记已打上
        const before = await desktop.evaluate<{ current: string; focus?: string }>(`
            (() => {
                const state = __mydeTest.state();
                return { current: state.current, focus: state.focus };
            })()
        `);
        const handle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "fly",
                clientId: "remote-editor",
                appid: "mock.remote.editor",
                title: "Fly Window",
                width: 700,
                height: 500,
            })
        `);
        const id = `remote-window:remote/${handle}`;
        // 不点任何按钮：命中客户端标记的新窗口直接以镜像出现，且不建待拉取 mask
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 10000);
        const pending = await desktop.evaluate<string[]>(
            `[...document.querySelectorAll("[data-internal-window^='remote-pending:']")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
        );
        expect(pending).not.toContain(`remote-pending:remote/${handle}`);

        // 等一次重排：后台屏按「待拉取 → 后台 → 常规」定位
        await desktop.evaluate("__desktopMock.clock.step(10000); __desktopMock.clock.resume()");
        const state = await desktop.evaluate<{
            current: string;
            focus?: string;
            screens: { id: string; pendingRemote: boolean; background: boolean; used: number; windows: string[] }[];
            windows: { handle: string; screen: string }[];
        }>("__mydeTest.state()");
        // 不切屏、不抢焦点：用户当前在做的事不被打断
        expect(state.current, "自动拉取不切屏").toBe(before.current);
        expect(state.focus, "自动拉取不抢焦点").not.toBe(id);

        // 屏是后台屏：排在所有待拉取之后、常规屏之前，不占最近使用
        const screenId = state.windows.find((win) => win.handle === id)?.screen;
        const index = state.screens.findIndex((screen) => screen.id === screenId);
        expect(index).toBeGreaterThanOrEqual(0);
        expect(state.screens[index].background, "自动拉取占后台屏").toBe(true);
        expect(state.screens[index].pendingRemote).toBe(false);
        expect(
            state.screens.slice(0, index).every((screen) => screen.pendingRemote || screen.background),
            "后台屏排在待拉取之后",
        ).toBe(true);
        expect(
            state.screens.slice(index + 1).every((screen) => !screen.pendingRemote),
            "后台屏排在常规屏之前",
        ).toBe(true);

        // 直接出现在最终盒子：没有 64×64 起飞，也不在 launch 飞行层
        const uiScale = await desktop.evaluate<number>(
            `Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--desktop-ui-scale")) || 1`,
        );
        const probe = await desktop.evaluate<{ width: number; z: string | null }>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                const slot = root?.parentElement;
                return {
                    width: root ? parseFloat(root.style.width) : 0,
                    z: slot ? getComputedStyle(slot).zIndex : null,
                };
            })()
        `);
        expect(probe.width, "直接落到源窗口尺寸").toBeCloseTo(700 * uiScale, 0);
        expect(probe.z, "不走 launch 飞行层").not.toBe("5000");
    }, 30000);

    it("远程图标启动：占位卡从图标起飞，首窗到达原地替换成镜像", async () => {
        // 注入互联同步形态的远端应用条目：启动台格子（右上角远程徽标）渲染出来
        await desktop.evaluate(
            `__mydeTest.userRegistry.setData("app.remote.set.remote/remote-editor.desktop", {
                id: "remote-editor.desktop",
                desktopFile: "remote-editor.desktop",
                name: "Mock Remote App",
                nameLocal: "Mock Remote App",
                comment: "",
                commentLocal: "",
                icon: "",
                exec: "",
            })`,
        );
        const tileSelector = "[data-app-tile='remote/remote-editor.desktop']";
        await desktop.waitFor(`!!document.querySelector("${tileSelector}")`, 5000);
        const tile = await desktop.evaluate<{ label: string; badge: boolean }>(`
            (() => {
                const tile = document.querySelector("${tileSelector}");
                return {
                    label: tile?.textContent?.trim() ?? "",
                    // 图标位里除了图标还有一个右上角远程徽标
                    badge: (tile?.firstElementChild?.childElementCount ?? 0) >= 2,
                };
            })()
        `);
        expect(tile.label).toContain("Mock Remote App");
        expect(tile.badge).toBe(true);

        // 点图标启动：占位卡从图标位起飞（和本地图标启动同一套 launch 动画）
        await desktop.evaluate(
            `(() => {
                const tile = document.querySelector("${tileSelector}");
                tile?.firstElementChild?.firstElementChild?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
            })()`,
        );
        const placeholderSelector = "[data-internal-window^='remote-pending:']";
        await desktop.waitFor(
            `[...document.querySelectorAll("${placeholderSelector}")].some((el) => el.textContent?.includes("正在启动应用"))`,
            5000,
        );
        const startBox = await desktop.evaluate<number>(`
            (() => {
                const el = [...document.querySelectorAll("${placeholderSelector}")].find((item) =>
                    item.textContent?.includes("正在启动应用"),
                );
                return el ? parseFloat(el.style.width) : 0;
            })()
        `);
        // 起飞盒是图标位大小的小盒
        expect(startBox).toBeLessThan(150);

        // 首窗在飞行途中就到达：占位卡等飞行落定后原地替换成镜像
        const handle = await desktop.evaluate<string>(
            `__desktopMock.remote.addWindow({
                id: "w-launch",
                clientId: "client-launch",
                appid: "remote-editor",
                title: "Launched",
                width: 700,
                height: 500,
            })`,
        );
        await desktop.evaluate("__desktopMock.clock.step(3000); __desktopMock.clock.resume()");
        const id = `remote-window:remote/${handle}`;
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${id}']")`, 10000);

        const pending = await desktop.evaluate<string[]>(
            `[...document.querySelectorAll("${placeholderSelector}")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
        );
        // 不建待拉取 mask；启动占位卡收掉
        expect(pending).not.toContain(`remote-pending:remote/${handle}`);
        expect(pending.some((item) => item.includes("launch"))).toBe(false);
        // 原地替换不播出场：镜像一出来就是最终尺寸（不是从图标位再飞一次）
        const width = await desktop.evaluate<number>(`
            (() => {
                const root = document.querySelector("[data-internal-window='${id}']");
                return root ? parseFloat(root.style.width) : 0;
            })()
        `);
        expect(width).toBeGreaterThan(600);
    }, 30000);

    it("子窗口（对话框）挂父镜像：不建 mask 不占屏，父关子随关", async () => {
        // 顶层窗口 w-child-parent + 它的对话框 w-child
        const parentHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-child-parent",
                clientId: "client-fam",
                appid: "mock.remote.fam",
                title: "Parent",
                width: 640,
                height: 480,
            })
        `);
        const childHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-child",
                clientId: "client-fam",
                appid: "mock.remote.fam",
                title: "Save As",
                width: 360,
                height: 240,
                parent: "w-child-parent",
                modal: true,
            })
        `);

        // 子窗口不进待拉取 mask
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-pending:remote/${parentHandle}']")`,
            10000,
        );
        const beforePull = await desktop.evaluate<string[]>(
            `[...document.querySelectorAll("${placeholderSelector}")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
        );
        expect(beforePull).not.toContain(`remote-pending:remote/${childHandle}`);

        // 手动拉取父窗口：子窗口整棵带出，开成挂父的子镜像
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find(
                (item) => item.textContent?.trim() === "拉取窗口" &&
                    item.closest("[data-internal-window='remote-pending:remote/${parentHandle}']"),
            );
            el?.click();
        })()`);
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-window:remote/${parentHandle}']")`,
            10000,
        );
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-window:remote/${childHandle}']")`,
            10000,
        );
        const afterPull = await desktop.evaluate<string[]>(
            `[...document.querySelectorAll("${placeholderSelector}")].map((el) => el.getAttribute("data-internal-window") ?? "")`,
        );
        expect(afterPull).not.toContain(`remote-pending:remote/${childHandle}`);

        // 子镜像也有实时画面：子窗口不会因为 parent 被源端/接收端拒掉
        const childId = `remote-window:remote/${childHandle}`;
        await desktop.waitFor(
            `(() => {
                const canvas = document.querySelector("[data-internal-window='${childId}'] canvas");
                if (!canvas || canvas.width < 2) return false;
                const ctx = canvas.getContext("2d");
                if (!ctx) return false;
                const d = ctx.getImageData(0, 0, 4, 4).data;
                return d.some((value) => value > 0);
            })()`,
            15000,
        );

        // 子镜像的指针输入也转发到源端子窗口
        await desktop.evaluate("__desktopMock.clock.step(3000); __desktopMock.clock.resume()");
        const childPoint = await desktop.evaluate<{ x: number; y: number } | null>(`
            (() => {
                const canvas = document.querySelector("[data-internal-window='${childId}'] canvas");
                if (!canvas) return null;
                const rect = canvas.getBoundingClientRect();
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            })()
        `);
        expect(childPoint).toBeTruthy();
        if (childPoint) {
            await desktop.evaluate("__desktopMock.remote.clearInputs()");
            await desktop.mouse({ type: "move", x: childPoint.x, y: childPoint.y });
            await desktop.mouse({ type: "down", x: childPoint.x, y: childPoint.y });
            await desktop.mouse({ type: "up", x: childPoint.x, y: childPoint.y });
            await desktop.waitFor(
                `__desktopMock.remote.inputs.some((item) =>
                    item.key === "input.pointer" && item.args[0] === ${JSON.stringify(childHandle)})`,
                5000,
            );
        }

        // 子镜像没有自己的屏：槽归属和父镜像同一张屏（screen id 存在槽的 data-window-screen 上）
        const sameScreen = await desktop.evaluate<boolean>(`
            (() => {
                const parent = document.querySelector("[data-internal-window='remote-window:remote/${parentHandle}']");
                const child = document.querySelector("[data-internal-window='remote-window:remote/${childHandle}']");
                const screenOf = (el) => el?.parentElement?.dataset?.windowScreen ?? null;
                return !!parent && !!child && screenOf(parent) === screenOf(child);
            })()
        `);
        expect(sameScreen).toBe(true);

        // 父镜像关闭：子镜像跟着收（关标题栏的关闭按钮，和用户操作同一条路）
        await desktop.evaluate(`(() => {
            const root = document.querySelector("[data-internal-window='remote-window:remote/${parentHandle}']");
            const btn = root?.querySelector("[data-client-control='close']");
            btn?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        })()`);
        await desktop.waitFor(
            `!document.querySelector("[data-internal-window='remote-window:remote/${childHandle}']")`,
            10000,
        );
    }, 30000);

    it("子窗口也按接收方显示器重排：超出可用区的对话框被夹住并同步给源端", async () => {
        const parentHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-scale-parent",
                clientId: "client-scale",
                appid: "mock.remote.scale",
                title: "Scale Parent",
                width: 640,
                height: 480,
            })
        `);
        const childHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-scale-child",
                clientId: "client-scale",
                appid: "mock.remote.scale",
                title: "Scale Dialog",
                width: 2400,
                height: 1800,
                parent: "w-scale-parent",
            })
        `);
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-pending:remote/${parentHandle}']")`,
            10000,
        );
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find(
                (item) => item.textContent?.trim() === "拉取窗口" &&
                    item.closest("[data-internal-window='remote-pending:remote/${parentHandle}']"),
            );
            el?.click();
        })()`);
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-window:remote/${childHandle}']")`,
            10000,
        );

        const uiScale = await desktop.evaluate<number>(
            `Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--desktop-ui-scale")) || 1`,
        );
        const available = await desktop.evaluate<{ width: number; height: number }>("__mydeTest.state().available");
        const expected = {
            width: Math.round(available.width / uiScale),
            height: Math.round(available.height / uiScale),
        };
        // 源端子窗口收到 window.move：尺寸被接收方窗口管理夹到可用区
        await desktop.waitFor(
            `(() => {
                const win = __desktopMock.remote.listWindows().find(
                    (item) => item.handle === ${JSON.stringify(childHandle)},
                );
                return !!win && win.width === ${expected.width} && win.height === ${expected.height};
            })()`,
            10000,
        );

        // 子镜像跟着源端提交后的尺寸
        await desktop.evaluate("__desktopMock.clock.step(3000); __desktopMock.clock.resume()");
        const mirrorRect = await desktop.evaluate<{ width: number; height: number }>(`
            (() => {
                const rect = document.querySelector(
                    "[data-internal-window='remote-window:remote/${childHandle}']",
                )?.getBoundingClientRect();
                return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
            })()
        `);
        expect(mirrorRect.width).toBeCloseTo(expected.width * uiScale, 0);
        expect(mirrorRect.height).toBeCloseTo(expected.height * uiScale, 0);

        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(childHandle)})`);
        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(parentHandle)})`);
    }, 30000);

    it("界面缩放不为 1 时，子窗口镜像按视觉尺寸出场并落定", async () => {
        const parentHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-hidpi-parent",
                clientId: "client-hidpi",
                appid: "mock.remote.hidpi",
                title: "HiDPI Parent",
                width: 640,
                height: 480,
            })
        `);
        const childHandle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "w-hidpi-child",
                clientId: "client-hidpi",
                appid: "mock.remote.hidpi",
                title: "HiDPI Dialog",
                width: 360,
                height: 240,
                parent: "w-hidpi-parent",
            })
        `);
        await desktop.evaluate("__mydeTest.applyUiScale(2)");
        await desktop.waitFor(
            `!!document.querySelector("[data-internal-window='remote-pending:remote/${parentHandle}']")`,
            10000,
        );
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find(
                (item) => item.textContent?.trim() === "拉取窗口" &&
                    item.closest("[data-internal-window='remote-pending:remote/${parentHandle}']"),
            );
            el?.click();
        })()`);
        const childId = `remote-window:remote/${childHandle}`;
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${childId}']")`, 10000);
        await desktop.evaluate("__desktopMock.clock.step(3000); __desktopMock.clock.resume()");
        const rect = await desktop.evaluate<{ width: number; height: number }>(`
            (() => {
                const rect = document.querySelector("[data-internal-window='${childId}']")?.getBoundingClientRect();
                return { width: rect?.width ?? 0, height: rect?.height ?? 0 };
            })()
        `);
        expect(rect.width).toBeCloseTo(360 * 2, 0);
        expect(rect.height).toBeCloseTo(240 * 2, 0);

        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(childHandle)})`);
        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(parentHandle)})`);
        await desktop.evaluate("__mydeTest.applyUiScale(1)");
    }, 30000);

    it("远端窗口都有预览角标：窗口图标 + 连接图标", async () => {
        const uid = "mock.remote.badge";
        // 注入远端应用条目：窗口 appid 能解析出窗口图标（mock getDesktopIcon 返回 data URL）
        await desktop.evaluate(`
            __mydeTest.userRegistry.setData("app.remote.set.remote/${uid}", {
                id: "${uid}",
                desktopFile: "${uid}",
                name: "Badge App",
                nameLocal: "Badge App",
                comment: "",
                commentLocal: "",
                icon: "badge-icon",
                exec: "",
            });
        `);
        const handle = await desktop.evaluate<string>(`
            __desktopMock.remote.addWindow({
                id: "badge-window",
                clientId: "badge-client",
                appid: "${uid}",
                title: "Badge Window",
                width: 600,
                height: 400,
            })
        `);
        const pendingId = `remote-pending:remote/${handle}`;
        const badgeOf = (windowId: string) => `
            (() => {
                const el = document.querySelector("[data-internal-window='${windowId}'] [data-desktop-ui='window-overview-badge']");
                if (!el) return null;
                return {
                    text: el.textContent ?? "",
                    svgs: el.querySelectorAll("svg").length,
                    images: el.querySelectorAll("img").length,
                };
            })()
        `;
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${pendingId}']")`, 10000);
        const pendingBadge = await desktop.evaluate<{ text: string; svgs: number; images: number } | null>(
            badgeOf(pendingId),
        );
        expect(pendingBadge, "待拉取窗口也应该有角标").toBeTruthy();
        expect(pendingBadge?.text).toContain("Badge Window");
        expect(pendingBadge?.svgs, "连接图标").toBeGreaterThanOrEqual(1);
        await desktop.waitFor(
            `document.querySelector("[data-internal-window='${pendingId}'] [data-desktop-ui='window-overview-badge'] img") !== null`,
            5000,
        );

        // 待拉取窗口的标题栏、信息卡和角标都要跟着源窗口标题更新
        await desktop.evaluate(
            `__desktopMock.remote.updateWindow(${JSON.stringify(handle)}, { title: "Badge Renamed" })`,
        );
        await desktop.waitFor(
            `(document.querySelector("[data-internal-window='${pendingId}'] [data-client-titlebar]")?.textContent ?? "").includes("Badge Renamed")`,
            5000,
        );
        expect((await desktop.evaluate<{ text: string }>(badgeOf(pendingId)))?.text).toContain("Badge Renamed");
        expect(
            await desktop.evaluate<string>(
                `__mydeTest.state().windows.find((w) => w.handle === "${pendingId}")?.title ?? ""`,
            ),
            "搜索/虚拟屏用的内部标题也要更新",
        ).toContain("Badge Renamed");

        // 拉取后的镜像同样有「窗口图标 + 连接图标」角标
        await desktop.evaluate(`(() => {
            const el = [...document.querySelectorAll("button")].find(
                (item) => item.textContent?.trim() === "拉取窗口" &&
                    item.closest("[data-internal-window='${pendingId}']"),
            );
            el?.click();
        })()`);
        const mirrorId = `remote-window:remote/${handle}`;
        await desktop.waitFor(`!!document.querySelector("[data-internal-window='${mirrorId}']")`, 10000);
        await desktop.waitFor(
            `document.querySelector("[data-internal-window='${mirrorId}'] [data-desktop-ui='window-overview-badge'] img") !== null`,
            5000,
        );
        const mirrorBadge = await desktop.evaluate<{ text: string; svgs: number; images: number }>(badgeOf(mirrorId));
        expect(mirrorBadge.text).toContain("Badge Renamed");
        expect(mirrorBadge.svgs, "连接图标").toBeGreaterThanOrEqual(1);
        expect(mirrorBadge.images, "窗口图标").toBeGreaterThanOrEqual(1);

        // 服务端装饰的镜像标题栏：应用图标 + 原始标题（不带设备名）
        await desktop.waitFor(
            `document.querySelector("[data-internal-window='${mirrorId}'] [data-client-titlebar] img") !== null`,
            5000,
        );
        const titlebarText = await desktop.evaluate<string>(
            `document.querySelector("[data-internal-window='${mirrorId}'] [data-client-titlebar]")?.textContent ?? ""`,
        );
        expect(titlebarText).toContain("Badge Renamed");
        expect(titlebarText).not.toContain("模拟远程设备");

        // 拉取后源窗口再改标题：标题栏、角标、内部标题都跟着更新
        await desktop.evaluate(
            `__desktopMock.remote.updateWindow(${JSON.stringify(handle)}, { title: "Badge Final" })`,
        );
        await desktop.waitFor(
            `(document.querySelector("[data-internal-window='${mirrorId}'] [data-client-titlebar]")?.textContent ?? "").includes("Badge Final")`,
            5000,
        );
        expect((await desktop.evaluate<{ text: string }>(badgeOf(mirrorId)))?.text).toContain("Badge Final");
        expect(
            await desktop.evaluate<string>(
                `__mydeTest.state().windows.find((w) => w.handle === "${mirrorId}")?.title ?? ""`,
            ),
        ).toContain("Badge Final");

        await desktop.evaluate(`__desktopMock.remote.removeWindow(${JSON.stringify(handle)})`);
        await desktop.evaluate(`__mydeTest.userRegistry.deleteData("app.remote.set.remote/${uid}")`);
    }, 30000);
});
