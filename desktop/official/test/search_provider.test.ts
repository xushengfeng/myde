import { describe, expect, it } from "vitest";
import { createConnectPair, sleep, waitFor } from "../../../src/connect/test_utils";
import { callScriptModule, loadScriptModule } from "../../../src/sys_api/script_runner";
import { createHub } from "../src/hub";
import { createInterconnectBridge, type InterconnectActions } from "../src/interconnect";
import { Registry } from "../src/registry";
import { SearchEngine, type SearchProvider, type SearchResult } from "../src/search";
import { SearchProviderManager } from "../src/search_provider";
import { sharedCollectionKeys } from "../src/user_registry_keys";
import type { ProviderExec } from "../src/search_provider_script";

const baseActions: InterconnectActions = {
    notificationDelete() {},
    media() {},
    brightness() {},
    clipboardRead() {
        return undefined;
    },
    clipboardApply() {
        return undefined;
    },
    clipboardCopy() {},
    clipboardRemove() {},
    clipboardOrigin() {
        return undefined;
    },
    appLaunch() {},
    appIcon() {
        return Promise.resolve(undefined);
    },
    trayActivate() {},
    trayMenuClick() {},
};

function makeProvider(id: string, results: SearchResult[]): SearchProvider {
    return { id, order: 10, limit: 8, search: () => results };
}

describe("search provider registry", () => {
    it("provider 定义同步、远端搜索、结果 meta/icon 和 invoke", async () => {
        const { a, b } = await createConnectPair();
        const rawA = new Registry<any>();
        const rawB = new Registry<any>();
        const userA = new Registry<any>();
        const userB = new Registry<any>();
        const hubA = createHub({ raw: rawA, user: userA, mirrorRaw: { lists: sharedCollectionKeys("A") } });
        const hubB = createHub({ raw: rawB, user: userB, mirrorRaw: { lists: sharedCollectionKeys("B") } });

        let savedA: unknown[] = [];
        let savedB: unknown[] = [];
        let invokedB = 0;
        let preparedA: unknown;
        let launchedB: unknown;
        let launchedA: unknown;
        let preparedRemoteB: unknown;
        const scriptRunner = { loadScriptModule, callScriptModule };
        const execCalls: Array<{
            program: string;
            args: string[];
            options?: { timeoutMs?: number; env?: Record<string, string | undefined>; hasSignal?: boolean };
        }> = [];
        const fakeExec: ProviderExec = async (program, args = [], options) => {
            execCalls.push({
                program,
                args: [...args],
                ...(options
                    ? {
                          options: {
                              timeoutMs: options.timeoutMs,
                              env: options.env,
                              hasSignal: !!options.signal,
                          },
                      }
                    : {}),
            });
            const stdout =
                program === "search-cmd"
                    ? JSON.stringify([
                          {
                              title: `结果 ${args[0]}`,
                              subtitle: "脚本结果",
                              badge: "脚本",
                              score: 1100,
                              localId: "script-1",
                              variant: "v1",
                              icon: "data:image/png;base64,BBBB",
                              payload: { path: "/tmp/a", query: args[0] },
                          },
                      ])
                    : "";
            return {
                code: 0,
                signal: null,
                stdout,
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
                timedOut: false,
                aborted: false,
                ok: true,
                durationMs: 1,
            };
        };
        const resultB: SearchResult = {
            id: "file:1",
            title: "B 的文件",
            subtitle: "/tmp/x",
            badge: "文件",
            score: 900,
            localId: "org.gnome.Nautilus.desktop",
            icon: async () => "data:image/png;base64,AAAA",
            run: () => {
                invokedB++;
            },
        };

        let managerA!: SearchProviderManager;
        let managerB!: SearchProviderManager;
        const bridgeA = createInterconnectBridge({
            connect: a,
            hub: hubA,
            user: userA,
            actions: {
                ...baseActions,
                searchProviderUpdate: (uid, value) => managerA.applyRemoteUpdate(uid, value),
                searchProviderDelete: (uid) => managerA.applyRemoteDelete(uid),
                searchProviderSearch: (uid, value) => managerA.handleSearchRequest(uid, value),
                searchProviderInvoke: (uid, resultId, value, requester) =>
                    managerA.invokeResult(uid, resultId, value as never, requester),
            },
        });
        const bridgeB = createInterconnectBridge({
            connect: b,
            hub: hubB,
            user: userB,
            actions: {
                ...baseActions,
                searchProviderUpdate: (uid, value) => managerB.applyRemoteUpdate(uid, value),
                searchProviderDelete: (uid) => managerB.applyRemoteDelete(uid),
                searchProviderSearch: (uid, value) => managerB.handleSearchRequest(uid, value),
                searchProviderInvoke: (uid, resultId, value, requester) =>
                    managerB.invokeResult(uid, resultId, value as never, requester),
                remoteLaunchPrepare: (info) => {
                    preparedRemoteB = info;
                },
            },
        });
        managerA = new SearchProviderManager({
            localDeviceId: "A",
            raw: rawA,
            user: userA,
            load: () => savedA,
            save: (defs) => {
                savedA = defs;
            },
            prepareRemoteLaunch: (info) => {
                preparedA = info;
            },
            launchAppOnDevice: (info) => {
                launchedA = info;
            },
            requestRemoteLaunchPrepare: async (info) => {
                await bridgeA.requestRemoteLaunchPrepare(info.deviceId, info.appId, info.title);
            },
            exec: fakeExec,
            scriptRunner,
        });
        managerA.registerRuntime("test", "测试", makeProvider("test", []), { order: 10, limit: 8 });
        managerB = new SearchProviderManager({
            localDeviceId: "B",
            raw: rawB,
            user: userB,
            load: () => savedB,
            save: (defs) => {
                savedB = defs;
            },
            toPortableIcon: async (src) => src,
            launchAppOnDevice: (info) => {
                launchedB = info;
            },
            exec: fakeExec,
            scriptRunner,
        });
        managerB.registerRuntime("apps", "应用", makeProvider("apps", [resultB]), { order: 10, limit: 8 });
        managerA.init();
        managerB.init();
        await sleep(50);
        await waitFor(() => (userA.peek("search.B.provider") as unknown[] | undefined)?.length === 1);
        expect(userA.peek("search.A.provider")).toHaveLength(1);

        // 本地 provider 搜索不把结果写进本机 registry
        const localEngine = new SearchEngine();
        localEngine.setProviderLoader(() => managerA.engineProviders());
        await localEngine.search("x");
        expect([...rawA.keys()].some((key) => key.startsWith("search.A.provider.A/test.results"))).toBe(false);

        // A 通过 provider 项的 .search 动作请求 B 本地搜索
        const engine = new SearchEngine();
        engine.setLocalDeviceIdProvider(() => "A");
        engine.setProviderLoader(() => managerA.engineProviders());
        const response = await engine.search("文件");
        const remoteResult = response?.results.find((item) => item.remote);
        expect(remoteResult?.title).toBe("B 的文件");
        expect(remoteResult?.ref).toEqual({
            provider: "apps",
            device: "B",
            localId: "org.gnome.Nautilus.desktop",
        });
        expect(await remoteResult?.icon?.()).toBe("data:image/png;base64,AAAA");

        // 点击远端结果：先占位自动拉取，再经动态 invoke 动作回到属主设备执行
        await remoteResult!.run();
        await waitFor(() => invokedB === 1);
        expect(preparedA).toEqual({ deviceId: "B", appId: "org.gnome.Nautilus.desktop", title: "B 的文件" });

        const base = "search.B.provider.B/apps";
        const ids = userA.peek(`${base}.results`) as string[];
        expect(ids.length).toBeGreaterThan(0);
        expect((userA.peek(`${base}.results.${ids[0]}`) as { label: string }).label).toBe("B 的文件");
        expect(userA.peek(`${base}.results.${ids[0]}.icon`)).toBe("data:image/png;base64,AAAA");
        expect(userA.hasSetCallback(`${base}.results.${ids[0]}.invoke` as never)).toBe(true);

        // 属主设备收到带 dev 的 invoke 时选择目标设备启动
        await managerB.handleSearchRequest("apps", { requestId: "req_custom", query: "文件" });
        const rawAppsBase = "search.B.provider.B/apps";
        const storedIds = rawB.peek(`${rawAppsBase}.results`) as string[];
        const storedId = storedIds.find(
            (id) =>
                (rawB.peek(`${rawAppsBase}.results.${id}`) as { requestId?: string }).requestId === "req_custom",
        );
        expect(storedId).toBeTruthy();
        await managerB.invokeResult("apps", storedId!, "C");
        expect(launchedB).toEqual({
            deviceId: "C",
            app: "org.gnome.Nautilus.desktop",
        });
        const before = invokedB;
        await managerB.invokeResult("apps", storedId!, true);
        expect(invokedB).toBe(before + 1);

        // 自定义 provider 定义可创建、同步并在禁用后停止返回结果
        await userA.invokeAction("search.A.provider.create" as never, { id: "custom", name: "自定义" });
        await waitFor(() => (userB.peek("search.A.provider") as unknown[] | undefined)?.includes("A/custom") ?? false);
        await userA.invokeAction(`${base}.update` as never, { enabled: false });
        await waitFor(() => (userB.peek(`${base}`) as { enabled?: boolean } | undefined)?.enabled === false);

        // 自定义 provider 脚本：创建、同步、本地/远端搜索、结果 invoke 与 exec 注入
        const customCode = `module.exports = {
            async search({ query, api }) {
                const result = await api.exec("search-cmd", [query], { timeoutMs: 500, env: { MYDE_TEST: "1" } });
                return JSON.parse(result.stdout);
            },
            async invoke({ result, query, api }) {
                await api.launchapp("org.gnome.Nautilus.desktop", { args: [result.payload.path] });
                await api.exec("invoke-cmd", [result.localId, result.payload.path, query]);
            },
        };`;
        expect(
            await userA.invokeAction("search.A.provider.create" as never, {
                id: "custom_script",
                name: "脚本",
                description: "测试 exec 注入",
                order: 15,
                limit: 3,
                code: customCode,
            }),
        ).toBe(true);
        await waitFor(() =>
            ((userB.peek("search.A.provider") as unknown[] | undefined) ?? []).includes("A/custom_script"),
        );
        expect((userB.peek("search.A.provider.A/custom_script") as { code?: string }).code).toBe(customCode);

        const localCustomEngine = new SearchEngine();
        localCustomEngine.setLocalDeviceIdProvider(() => "A");
        localCustomEngine.setProviderLoader(() => managerA.engineProviders());
        const localResponse = await localCustomEngine.search("hello");
        const localCustom = localResponse?.results.find((item) => item.ref?.provider === "custom_script");
        expect(localCustom?.title).toBe("结果 hello");
        expect(localCustom?.ref).toEqual({
            provider: "custom_script",
            device: "A",
            localId: "script-1",
            variant: "v1",
        });
        expect(localCustom?.score).toBe(1100);
        expect(await localCustom?.icon?.()).toBe("data:image/png;base64,BBBB");
        expect(execCalls.find((call) => call.program === "search-cmd")?.args).toEqual(["hello"]);
        expect(execCalls.find((call) => call.program === "search-cmd")?.options).toMatchObject({
            timeoutMs: 500,
            env: { MYDE_TEST: "1" },
            hasSignal: true,
        });
        await localCustom!.run();
        expect(launchedA).toEqual({
            deviceId: "A",
            app: "org.gnome.Nautilus.desktop",
            args: ["/tmp/a"],
        });
        expect(preparedRemoteB).toBeUndefined();
        expect(execCalls.find((call) => call.program === "invoke-cmd")?.args).toEqual(["script-1", "/tmp/a", "hello"]);

        const remoteCustomEngine = new SearchEngine();
        remoteCustomEngine.setLocalDeviceIdProvider(() => "B");
        remoteCustomEngine.setProviderLoader(() => managerB.engineProviders());
        const remoteResponse = await remoteCustomEngine.search("hello");
        const remoteCustom = remoteResponse?.results.find((item) => item.ref?.provider === "custom_script");
        expect(remoteCustom?.title).toBe("结果 hello");
        expect(remoteCustom?.ref).toEqual({
            provider: "custom_script",
            device: "A",
            localId: "script-1",
            variant: "v1",
        });
        expect(await remoteCustom?.icon?.()).toBe("data:image/png;base64,BBBB");
        const remoteBase = "search.A.provider.A/custom_script";
        const remoteIds = userB.peek(`${remoteBase}.results`) as string[];
        expect(remoteIds?.length).toBeGreaterThan(0);
        const remoteMeta = userB.peek(`${remoteBase}.results.${remoteIds[0]}`) as Record<string, unknown>;
        expect(remoteMeta.label).toBe("结果 hello");
        expect(remoteMeta.payload).toBeUndefined();
        const beforeInvoke = execCalls.filter((call) => call.program === "invoke-cmd").length;
        launchedA = undefined;
        await remoteCustom!.run();
        await waitFor(() => execCalls.filter((call) => call.program === "invoke-cmd").length === beforeInvoke + 1);
        // launchapp 在发起设备（B）准备自动拉取占位，然后在属主设备（A）启动应用
        expect(preparedRemoteB).toEqual({
            deviceId: "A",
            appId: "org.gnome.Nautilus.desktop",
            title: "结果 hello",
        });
        expect(launchedA).toEqual({
            deviceId: "A",
            app: "org.gnome.Nautilus.desktop",
            args: ["/tmp/a"],
        });
        expect(execCalls.filter((call) => call.program === "invoke-cmd").at(-1)?.args).toEqual([
            "script-1",
            "/tmp/a",
            "hello",
        ]);

        // provider 过滤：只有搜索词匹配正则才触发，远端请求也在两端检查
        const filteredCode = `module.exports = {
            async search({ query, api }) {
                await api.exec("filter-cmd", [query]);
                return [{ title: "过滤 " + query }];
            },
        };`;
        expect(
            await userA.invokeAction("search.A.provider.create" as never, {
                id: "filtered",
                name: "过滤",
                filter: "^@",
                code: filteredCode,
            }),
        ).toBe(true);
        await waitFor(() => ((userB.peek("search.A.provider") as unknown[] | undefined) ?? []).includes("A/filtered"));
        const filterCount = () => execCalls.filter((call) => call.program === "filter-cmd").length;
        const localFilterEngine = new SearchEngine();
        localFilterEngine.setLocalDeviceIdProvider(() => "A");
        localFilterEngine.setProviderLoader(() => managerA.engineProviders());
        const beforeFilter = filterCount();
        const missed = await localFilterEngine.search("hello");
        expect(missed?.results.some((item) => item.ref?.provider === "filtered")).toBe(false);
        expect(filterCount()).toBe(beforeFilter);
        const hit = await localFilterEngine.search("@dir");
        expect(hit?.results.find((item) => item.ref?.provider === "filtered")?.title).toBe("过滤 @dir");
        expect(filterCount()).toBe(beforeFilter + 1);

        const remoteFilterEngine = new SearchEngine();
        remoteFilterEngine.setLocalDeviceIdProvider(() => "B");
        remoteFilterEngine.setProviderLoader(() => managerB.engineProviders());
        const beforeRemoteFilter = filterCount();
        const remoteMissed = await remoteFilterEngine.search("hello");
        expect(remoteMissed?.results.some((item) => item.ref?.provider === "filtered")).toBe(false);
        expect(filterCount()).toBe(beforeRemoteFilter);
        const remoteHit = await remoteFilterEngine.search("@remote");
        expect(remoteHit?.results.find((item) => item.ref?.provider === "filtered")?.title).toBe("过滤 @remote");
        expect(filterCount()).toBe(beforeRemoteFilter + 1);

        // 属主收到不匹配的 .search 也不执行脚本，直接写空完成状态
        const beforeDirectFilter = filterCount();
        await managerA.handleSearchRequest("filtered", { requestId: "filter_miss", query: "hello" });
        expect(filterCount()).toBe(beforeDirectFilter);
        expect(rawA.peek("search.A.provider.A/filtered.requests.filter_miss")).toMatchObject({ count: 0 });

        const filteredBase = "search.A.provider.A/filtered";
        expect(await userA.invokeAction(`${filteredBase}.update` as never, { filter: { pattern: "[" } })).toBe(false);
        expect(
            await userA.invokeAction(`${filteredBase}.update` as never, { filter: { pattern: "^hi", flags: "i" } }),
        ).toBe(true);
        const caseHit = await localFilterEngine.search("HI there");
        expect(caseHit?.results.some((item) => item.ref?.provider === "filtered")).toBe(true);
        expect(await userA.invokeAction(`${filteredBase}.update` as never, { filter: null })).toBe(true);
        const cleared = await localFilterEngine.search("anything");
        expect(cleared?.results.some((item) => item.ref?.provider === "filtered")).toBe(true);
        expect(
            await userA.invokeAction("search.A.provider.create" as never, {
                id: "bad_filter",
                name: "坏过滤",
                filter: "[",
            }),
        ).toBe(false);

        // 脚本必须导出 search，编译失败不能创建
        expect(
            await userA.invokeAction("search.A.provider.create" as never, {
                id: "bad_script",
                name: "坏脚本",
                code: "module.exports = {};",
            }),
        ).toBe(false);

        bridgeA.dispose();
        bridgeB.dispose();
        hubA.dispose();
        hubB.dispose();
    });
});
