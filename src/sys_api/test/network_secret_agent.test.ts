import { dbusClient, type dbusIO, dbusServer } from "myde-dbus";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { networkSecretAgent } from "../network_secret_agent";
import { secretStorage, secretStorageSet } from "../secret_storage";
import { DBusTestEnv } from "./utils/dbus_env/dbus-env";

const NM_BUS = "org.freedesktop.NetworkManager";
const AGENT_MANAGER_PATH = "/org/freedesktop/NetworkManager/AgentManager";
const AGENT_MANAGER_IFACE = "org.freedesktop.NetworkManager.AgentManager";
const AGENT_PATH = "/org/freedesktop/NetworkManager/SecretAgent";
const AGENT_IFACE = "org.freedesktop.NetworkManager.SecretAgent";

const SECRETS_BUS = "org.freedesktop.secrets";
const SECRETS_PATH = "/org/freedesktop/secrets";
const COLLECTION_PATH = "/org/freedesktop/secrets/collection/test";
const SESSION_PATH = "/org/freedesktop/secrets/session/test";

const UUID = "11111111-2222-3333-4444-555555555555";
const SETTING = "802-11-wireless-security";

type Variant = { signature: string; value: unknown[] };
type Attrs = [string, string][];
type SecretPair = [string, Variant];
/** a{sa{sv}} 的 method return body：[setting -> entries] */
type SecretsBody = [[string, SecretPair[]][]];

interface FakeItem {
    path: string;
    attributes: Record<string, string>;
    label: string;
    value: string;
    locked?: boolean;
}

function variant(signature: string, ...value: unknown[]): Variant {
    return { signature, value };
}

/** a{sa{sv}}：connection 设置的 uuid */
function connection(uuid: string) {
    return [["connection", [["uuid", variant("s", uuid)]]]];
}

/** myde-dbus 在含 v / 嵌套字典的签名上泛型过深，测试里用这个松散接口 */
type LooseCall = {
    call(method: string, signature?: string, ...args: unknown[]): { as<T>(): Promise<T>; await(): Promise<void> };
};

function loose(iface: unknown) {
    return iface as LooseCall;
}

describe("networkSecretAgent", () => {
    let env: DBusTestEnv;
    let nmServer: dbusServer;
    let secretsServer: dbusServer;
    let systemBus: dbusIO;
    let secretBus: dbusIO;
    let secret: secretStorage;
    let secretSet: secretStorageSet;
    let agent: networkSecretAgent;
    let registeredIdentifier: string | undefined;

    async function agentInterface() {
        const uniqueName = systemBus.getUniqueName();
        if (!uniqueName) throw new Error("agent 没有唯一名");
        const client = new dbusClient({ io: systemBus });
        const service = await client.getService(uniqueName);
        const object = await service.getObject(AGENT_PATH);
        return object.getInterface(AGENT_IFACE);
    }

    const items = new Map<string, FakeItem>();
    let itemSeq = 0;
    let storedByAgent: FakeItem | undefined;
    let deletedPaths: string[] = [];
    let unlockCalls = 0;
    /** 模拟 ksecretd：collection 锁着时 SearchItems 返回空，item 属性也读不到 */
    let collectionLocked = false;

    function matches(attributes: Record<string, string>, filter: Attrs) {
        return filter.every(([key, value]) => attributes[key] === value);
    }

    function addItem(attributes: Record<string, string>, label: string, value: string) {
        const path = `${COLLECTION_PATH}/item/${++itemSeq}`;
        const item: FakeItem = { path, attributes, label, value };
        items.set(path, item);
        registerItem(item);
        return item;
    }

    function registerItem(item: FakeItem) {
        secretsServer.addObject(item.path, "org.freedesktop.Secret.Item", {
            Delete: () => {
                items.delete(item.path);
                deletedPaths.push(item.path);
                secretsServer.removeObject(item.path);
                return { signature: "o", value: ["/"] };
            },
        });
        secretsServer.addObject(item.path, "org.freedesktop.DBus.Properties", {
            Get: (_iface: string, name: string) => {
                if (name === "Attributes") {
                    return variant("v", variant("a{ss}", Object.entries(item.attributes)));
                }
                if (name === "Label") return variant("v", variant("s", item.label));
                if (name === "Locked") return variant("v", variant("b", false));
                throw Object.assign(new Error("no such property"), {
                    name: "org.freedesktop.DBus.Error.UnknownProperty",
                });
            },
        });
    }

    beforeAll(async () => {
        env = new DBusTestEnv();
        await env.start();

        // 假 NM：只负责 AgentManager.Register
        nmServer = new dbusServer(await env.createConnection(), NM_BUS);
        await nmServer.init();
        nmServer.addObject(AGENT_MANAGER_PATH, AGENT_MANAGER_IFACE, {
            Register: (identifier: string) => {
                registeredIdentifier = identifier;
            },
            RegisterWithCapabilities: (identifier: string) => {
                registeredIdentifier = identifier;
            },
            Unregister: () => undefined,
        });

        // 假 Secret Service
        secretsServer = new dbusServer(await env.createConnection(), SECRETS_BUS);
        await secretsServer.init();
        secretsServer.addObject(SECRETS_PATH, "org.freedesktop.Secret.Service", {
            OpenSession: () => ({ signature: "vo", value: [variant("s", ""), SESSION_PATH] }),
            ReadAlias: () => ({ signature: "o", value: [COLLECTION_PATH] }),
            SearchItems: (filter: Attrs) => {
                if (collectionLocked) return { signature: "aoao", value: [[], []] };
                const matched = [...items.values()].filter((item) => matches(item.attributes, filter));
                const unlocked = matched.filter((item) => !item.locked).map((item) => item.path);
                const locked = matched.filter((item) => item.locked).map((item) => item.path);
                return { signature: "aoao", value: [unlocked, locked] };
            },
            GetSecrets: (paths: string[]) => {
                const result = paths.flatMap((path) => {
                    const item = items.get(path);
                    return item ? [[path, [SESSION_PATH, [], Array.from(Buffer.from(item.value)), "text/plain"]]] : [];
                });
                return { signature: "a{o(oayays)}", value: [result] };
            },
            Unlock: (paths: string[]) => {
                unlockCalls++;
                for (const path of paths) {
                    if (path === COLLECTION_PATH) collectionLocked = false;
                    const item = items.get(path);
                    if (item) item.locked = false;
                }
                return { signature: "aoo", value: [paths, "/"] };
            },
            CreateCollection: () => ({ signature: "oo", value: [COLLECTION_PATH, "/"] }),
        });

        // CreateItem / Delete 在 Collection 接口上，不在 Service 上
        secretsServer.addObject(COLLECTION_PATH, "org.freedesktop.Secret.Collection", {
            CreateItem: (
                properties: [string, Variant][],
                secretValue: [string, number[], number[], string],
                replace: boolean,
            ) => {
                const attributesVariant = properties.find(
                    ([key]) => key === "org.freedesktop.Secret.Item.Attributes",
                )?.[1];
                const attributes = Object.fromEntries((attributesVariant?.value[0] as Attrs) ?? []);
                const labelVariant = properties.find(([key]) => key === "org.freedesktop.Secret.Item.Label")?.[1];
                const label = (labelVariant?.value[0] as string) ?? "";
                const text = Buffer.from(secretValue[2]).toString("utf8");

                const existing = [...items.values()].find(
                    (item) =>
                        JSON.stringify(Object.entries(item.attributes).sort()) ===
                        JSON.stringify(Object.entries(attributes).sort()),
                );
                if (existing && replace) {
                    existing.value = text;
                    existing.label = label;
                    storedByAgent = existing;
                    return { signature: "oo", value: [existing.path, "/"] };
                }

                storedByAgent = addItem(attributes, label, text);
                return { signature: "oo", value: [storedByAgent.path, "/"] };
            },
        });
        secretsServer.addObject(COLLECTION_PATH, "org.freedesktop.DBus.Properties", {
            Get: (_iface: string, name: string) => {
                if (name === "Locked") return variant("v", variant("b", collectionLocked));
                if (name === "Label") return variant("v", variant("s", "Default"));
                throw Object.assign(new Error("no such property"), {
                    name: "org.freedesktop.DBus.Error.UnknownProperty",
                });
            },
        });

        systemBus = await env.createConnection();
        secretBus = await env.createConnection();
        secret = new secretStorage(secretBus);
        secretSet = new secretStorageSet([secret]);
        await secretSet.init();
        agent = new networkSecretAgent({ systemBus, secret: secretSet });
        await agent.init();
    });

    afterAll(async () => {
        agent?.destroy();
        secretSet?.destroy();
        secret?.destroy();
        await env?.stop();
    });

    it("registers with NetworkManager", () => {
        expect(agent.isRegistered()).toBe(true);
        expect(registeredIdentifier).toBe("org.myde.networkmanagement");
    });

    it("returns a secret stored in the keyring", async () => {
        addItem(
            {
                server: "Network Management",
                type: "plaintext",
                user: `${UUID};${SETTING}`,
                "xdg:schema": "org.qt.keychain",
            },
            `Network Management/${UUID};${SETTING}`,
            "from-keyring",
        );

        const iface = await agentInterface();

        const [secrets] = await loose(iface)
            .call(
                "GetSecrets",
                "a{sa{sv}}osasu",
                connection(UUID),
                "/org/freedesktop/NetworkManager/Connection/1",
                SETTING,
                ["psk"],
                0,
            )
            .as<SecretsBody>();

        const [, values] = secrets[0];
        expect(Object.fromEntries(values.map(([key, value]) => [key, value.value[0]]))).toEqual({
            psk: "from-keyring",
        });
    });

    it("only unlocks a locked wallet when interaction is allowed", async () => {
        const attributes = {
            server: "Network Management",
            type: "plaintext",
            user: "locked-uuid;802-11-wireless-security",
            "xdg:schema": "org.qt.keychain",
        };
        const item = addItem(attributes, "locked item", "locked-secret");
        item.locked = true;
        unlockCalls = 0;

        // 开机自动连接不带 ALLOW_INTERACTION，不能弹钱包解锁框
        expect(await secretSet.find(attributes, false)).toBeUndefined();
        expect(unlockCalls).toBe(0);

        const hit = await secretSet.find(attributes, true);
        expect(hit?.value.toString("utf8")).toBe("locked-secret");
        expect(unlockCalls).toBe(1);
    });

    it("unlocks the collection when a locked one hides SearchItems results", async () => {
        const attributes = {
            server: "Network Management",
            type: "plaintext",
            user: "hidden-uuid;802-11-wireless-security",
            "xdg:schema": "org.qt.keychain",
        };
        addItem(attributes, "hidden item", "hidden-secret");
        collectionLocked = true;
        unlockCalls = 0;

        // 非交互请求不能弹框，collection 锁着时只能返回 miss
        expect(await secretSet.find(attributes, false)).toBeUndefined();
        expect(collectionLocked).toBe(true);
        expect(unlockCalls).toBe(0);

        const hit = await secretSet.find(attributes, true);
        expect(hit?.value.toString("utf8")).toBe("hidden-secret");
        expect(collectionLocked).toBe(false);
        expect(unlockCalls).toBe(1);
    });

    it("asks the desktop and saves the secret when allowed", async () => {
        const uuid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
        let prompted = 0;
        agent.setRequestSecret(async (request) => {
            prompted++;
            expect(request.settingName).toBe(SETTING);
            return "typed-in";
        });

        const iface = await agentInterface();

        const [secrets] = await loose(iface)
            .call(
                "GetSecrets",
                "a{sa{sv}}osasu",
                connection(uuid),
                "/org/freedesktop/NetworkManager/Connection/2",
                SETTING,
                ["psk"],
                1,
            )
            .as<SecretsBody>();

        expect(prompted).toBe(1);
        const [, values] = secrets[0];
        expect(Object.fromEntries(values.map(([key, value]) => [key, value.value[0]]))).toEqual({
            psk: "typed-in",
        });
        expect(storedByAgent?.attributes.user).toBe(`${uuid};${SETTING}`);
        expect(storedByAgent?.value).toBe("typed-in");
    });

    it("falls back to the next bus when the first has no Secret Service", async () => {
        const emptyEnv = new DBusTestEnv();
        await emptyEnv.start();
        try {
            const emptyStore = new secretStorage(await emptyEnv.createConnection());
            const fallback = new secretStorageSet([emptyStore, secret]);
            await fallback.init();
            expect(fallback.primary).toBe(secret);
            expect(fallback.all).toHaveLength(2);
            expect(fallback.all.filter((store) => store.isReady())).toEqual([secret]);

            const hit = await fallback.find(
                {
                    server: "Network Management",
                    type: "plaintext",
                    user: `${UUID};${SETTING}`,
                    "xdg:schema": "org.qt.keychain",
                },
                false,
            );
            expect(hit?.value.toString("utf8")).toBe("from-keyring");
            // 不要 destroy 共享的 secret，后面的 SaveSecrets 还要用
            emptyStore.destroy();
        } finally {
            await emptyEnv.stop();
        }
    });

    it("registers even when no Secret Service is available yet", async () => {
        const emptyEnv = new DBusTestEnv();
        await emptyEnv.start();
        try {
            const emptyStore = new secretStorage(await emptyEnv.createConnection());
            const emptySet = new secretStorageSet([emptyStore]);
            // keyring daemon 可能晚于桌面启动（D-Bus 激活），初始化失败不能把 agent 挡掉
            await expect(emptySet.init()).resolves.toBeUndefined();
            expect(emptySet.primary).toBeUndefined();
            expect(await emptySet.find({ server: "Network Management" }, false)).toBeUndefined();
            emptyStore.destroy();
        } finally {
            await emptyEnv.stop();
        }
    });

    it("saves and deletes secrets", async () => {
        const uuid = "99999999-8888-7777-6666-555555555555";
        const iface = await agentInterface();

        const withSecret = [
            ["connection", [["uuid", variant("s", uuid)]]],
            [SETTING, [["psk", variant("s", "saved-by-nm")]]],
        ];
        await loose(iface)
            .call("SaveSecrets", "a{sa{sv}}o", withSecret, "/org/freedesktop/NetworkManager/Connection/3")
            .await();

        const stored = [...items.values()].find((item) => item.attributes.user === `${uuid};${SETTING}`);
        expect(stored?.value).toBe("saved-by-nm");

        deletedPaths = [];
        await loose(iface)
            .call("DeleteSecrets", "a{sa{sv}}o", connection(uuid), "/org/freedesktop/NetworkManager/Connection/3")
            .await();
        expect(deletedPaths).toContain(stored?.path);
        expect([...items.values()].some((item) => item.attributes.user === `${uuid};${SETTING}`)).toBe(false);
    });
});
