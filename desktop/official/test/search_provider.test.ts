import { describe, expect, it } from "vitest";
import { createConnectPair, sleep, waitFor } from "../../../src/connect/test_utils";
import { createHub } from "../src/hub";
import { createInterconnectBridge, type InterconnectActions } from "../src/interconnect";
import { Registry } from "../src/registry";
import { SearchEngine, type SearchProvider, type SearchResult } from "../src/search";
import { SearchProviderManager } from "../src/search_provider";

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
        const hubA = createHub({ raw: rawA, user: userA });
        const hubB = createHub({ raw: rawB, user: userB });

        let savedA: unknown[] = [];
        let savedB: unknown[] = [];
        let invokedB = 0;
        let preparedA: unknown;
        let launchedB: unknown;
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
                searchProviderInvoke: (uid, resultId, value) => managerA.invokeResult(uid, resultId, value as never),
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
                searchProviderInvoke: (uid, resultId, value) => managerB.invokeResult(uid, resultId, value as never),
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
        expect([...rawA.keys()].some((key) => key.startsWith("search.test.results"))).toBe(false);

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
        const storedIds = rawB.peek("search.provider.apps.results") as string[];
        const storedId = storedIds.find(
            (id) =>
                (rawB.peek(`search.provider.apps.results.${id}`) as { requestId?: string }).requestId === "req_custom",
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

        bridgeA.dispose();
        bridgeB.dispose();
        hubA.dispose();
        hubB.dispose();
    });
});
