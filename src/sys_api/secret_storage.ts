import { dbusClient, type dbusInterface, type dbusIO } from "myde-dbus";

const SECRETS_BUS = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const SERVICE_IFACE = "org.freedesktop.Secret.Service";
const COLLECTION_IFACE = "org.freedesktop.Secret.Collection";
const ITEM_IFACE = "org.freedesktop.Secret.Item";
const PROMPT_IFACE = "org.freedesktop.Secret.Prompt";

/** Secret Service 的 secret 结构 `(oayays)` */
export type SecretValue = [session: string, parameters: number[], value: number[], contentType: string];

/** GetSecrets 的 `a{o(oayays)}` 返回值 */
type SecretsMap = [item: string, secret: SecretValue][];

/** 绕开 myde-dbus 在含 `v` 签名上的深泛型；只影响类型，不影响解码 */
type LooseInterface = {
    call(method: string, signature?: string, ...args: unknown[]): { as<T>(): Promise<T>; await(): Promise<void> };
};

export interface SecretSearchResult {
    /** 已解锁、可以直接读取的 item */
    unlocked: string[];
    /** 仍然锁定的 item，需要 Unlock */
    locked: string[];
}

export interface SecretStorageOptions {
    /** 解锁/创建 collection 时等待用户操作的超时；超时返回空结果而不是一直挂着 */
    promptTimeout?: number;
}

export interface SecretHit {
    store: secretStorage;
    item: string;
    value: Buffer;
}

/**
 * Secret Service（`org.freedesktop.secrets`）客户端。
 *
 * 这是消费方，不是实现方：gnome-keyring、KWallet/ksecretd 等都可以作为后端。
 * 只访问会话总线；调用方负责传入连接内部总线或宿主总线的 `dbusIO`。
 */
export class secretStorage {
    private dbus: dbusIO;
    private client: dbusClient;
    private promptTimeout: number;
    // @ts-expect-error 初始化后才可用
    private serviceIface: dbusInterface;
    private session: string | undefined;
    private ready = false;

    constructor(dbus: dbusIO, options?: SecretStorageOptions) {
        this.dbus = dbus;
        this.client = new dbusClient({ io: dbus });
        this.promptTimeout = options?.promptTimeout ?? 10000;
    }

    async init() {
        if (this.ready) return;
        await this.dbus.connect();
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(SERVICE_PATH);
        this.serviceIface = await object.getInterface(SERVICE_IFACE);
        this.session = await this.openSession();
        this.ready = true;
    }

    isReady() {
        return this.ready;
    }

    private get loose() {
        return this.serviceIface as unknown as LooseInterface;
    }

    /** 打开 plain 会话；不需要 DH 加密（所有调用都在同一用户的会话总线上） */
    private async openSession() {
        // 返回值是 (v, o)；v 是 plain 会话的回显，不需要。
        const [, session] = await this.loose
            .call("OpenSession", "sv", "plain", { signature: "s", value: [""] })
            .as<[unknown, string]>();
        return session;
    }

    async getDefaultCollection() {
        const [collection] = await this.serviceIface.call("ReadAlias", "s", "default").as<"o">();
        return collection;
    }

    async searchItems(attributes: Record<string, string>): Promise<SecretSearchResult> {
        const [unlocked, locked] = await this.serviceIface
            .call("SearchItems", "a{ss}", Object.entries(attributes))
            .as<"aoao">();
        return { unlocked, locked };
    }

    /**
     * 默认 collection 是否锁定。collection 锁着时 SearchItems 可能什么都返回不了，
     * 不能只靠 item 的 locked 列表判断要不要解锁。
     */
    async isCollectionLocked(collection?: string): Promise<boolean> {
        const path = collection ?? (await this.getDefaultCollection());
        if (path === "/") return false;
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(path);
        const iface = await object.getInterface(COLLECTION_IFACE);
        const [locked] = await iface.get<"b">("Locked");
        return locked;
    }

    /** 解锁默认 collection；已经解锁时直接返回 true，不弹提示 */
    async unlockCollection(timeout = this.promptTimeout): Promise<boolean> {
        const collection = await this.getDefaultCollection();
        if (collection === "/") return false;
        if (!(await this.isCollectionLocked(collection))) return true;
        await this.unlock([collection], timeout);
        return !(await this.isCollectionLocked(collection));
    }

    /** 解锁 item；被提示阻塞时按 timeout 放弃。
     * 返回最终已解锁的 item，可能少于传入的列表。
     */
    async unlock(items: string[], timeout = this.promptTimeout): Promise<string[]> {
        if (items.length === 0) return [];
        const [unlocked, prompt] = await this.serviceIface.call("Unlock", "ao", items).as<"aoo">();
        if (prompt !== "/") {
            const done = await this.prompt(prompt, timeout);
            if (!done) return unlocked;
        }
        return unlocked;
    }

    /** 批量读取 secret；返回 item path → 文本内容 */
    async getSecrets(items: string[]): Promise<Map<string, Buffer>> {
        if (items.length === 0) return new Map();
        let result = await this.querySecrets(items);
        if (result.size === 0) {
            // 解锁/重载 keyring 后旧会话可能失效；重开一次再读
            this.session = await this.openSession();
            result = await this.querySecrets(items);
        }
        return result;
    }

    private async querySecrets(items: string[]): Promise<Map<string, Buffer>> {
        const result = new Map<string, Buffer>();
        if (items.length === 0 || !this.session) return result;

        const [secrets] = await this.loose.call("GetSecrets", "aoo", items, this.session).as<[SecretsMap]>();
        for (const [path, secret] of secrets) {
            const value = secret[2];
            result.set(path, Buffer.from(value));
        }
        return result;
    }

    /** 读取单个 item；不存在或仍锁定时返回 undefined */
    async getSecret(item: string): Promise<Buffer | undefined> {
        const secrets = await this.getSecrets([item]);
        return secrets.get(item);
    }

    /**
     * 写入一个 item。已存在相同 attributes 的 item 时覆盖（replace=true）。
     * 返回 item path；需要用户确认/解锁时会等待提示，超时返回 undefined。
     */
    async store(attributes: Record<string, string>, label: string, value: string): Promise<string | undefined> {
        if (!this.session) return undefined;
        const collection = await this.ensureCollection();
        if (!collection) return undefined;

        const secret: SecretValue = [this.session, [], Array.from(Buffer.from(value, "utf8")), "text/plain"];
        const properties: [string, { signature: string; value: unknown }][] = [
            ["org.freedesktop.Secret.Item.Label", { signature: "s", value: [label] }],
            ["org.freedesktop.Secret.Item.Attributes", { signature: "a{ss}", value: [Object.entries(attributes)] }],
        ];

        // CreateItem 在 Collection 接口上，不在 Service 上（Service 只有 CreateCollection）
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(collection);
        const collectionIface = await object.getInterface(COLLECTION_IFACE);
        const [item, prompt] = await (collectionIface as unknown as LooseInterface)
            .call("CreateItem", "a{sv}(oayays)b", properties, secret, true)
            .as<[string, string]>();
        if (prompt !== "/" && !(await this.prompt(prompt))) return undefined;
        return item;
    }

    /** 读取 item 的属性，用于按前缀过滤 */
    async getAttributes(item: string): Promise<Record<string, string>> {
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(item);
        const iface = await object.getInterface(ITEM_IFACE);
        const [attributes] = await iface.get<"a{ss}">("Attributes");
        return Object.fromEntries(attributes);
    }

    /** 删除单个 item */
    async deleteItem(item: string) {
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(item);
        const iface = await object.getInterface(ITEM_IFACE);
        const [prompt] = await iface.call("Delete").as<"o">();
        if (prompt !== "/") await this.prompt(prompt);
    }

    /** 删除匹配 attributes 的所有 item */
    async remove(attributes: Record<string, string>) {
        const { unlocked, locked } = await this.searchItems(attributes);
        const items = unlocked.length > 0 ? unlocked : await this.unlock(locked);
        for (const item of items) {
            try {
                await this.deleteItem(item);
            } catch {
                // item 可能已经被别的 agent 删除
            }
        }
    }

    /** 没有默认 collection 时创建一个；创建失败返回 undefined */
    private async ensureCollection() {
        let collection = await this.getDefaultCollection();
        if (collection !== "/") return collection;

        const properties: [string, { signature: string; value: unknown }][] = [
            ["org.freedesktop.Secret.Collection.Label", { signature: "s", value: ["Default"] }],
        ];
        const [created, prompt] = await this.loose
            .call("CreateCollection", "a{sv}s", properties, "default")
            .as<[string, string]>();
        if (prompt !== "/" && !(await this.prompt(prompt))) return undefined;
        if (created === "/") return undefined;
        collection = created;
        return collection;
    }

    /** 调用 Secret Service 的 Prompt 对象并等待 Completed；超时返回 false */
    private async prompt(path: string, timeout = this.promptTimeout): Promise<boolean> {
        const service = await this.client.getService(SECRETS_BUS);
        const object = await service.getObject(path);
        const iface = await object.getInterface(PROMPT_IFACE);

        const done = Promise.withResolvers<boolean>();
        const off = await iface.on<"bv">("Completed", (ok) => {
            done.resolve(ok);
        });
        const timer = setTimeout(() => {
            void iface
                .call("Dismiss")
                .await()
                .catch(() => {});
            done.resolve(false);
        }, timeout);
        try {
            await iface.call("Prompt", "s", "").await();
            return await done.promise;
        } catch {
            return false;
        } finally {
            clearTimeout(timer);
            off();
        }
    }

    /** 关闭并清空会话；桌面退出时调用 */
    destroy() {
        const session = this.session;
        this.session = undefined;
        this.ready = false;
        if (!session) return;
        void (async () => {
            try {
                const service = await this.client.getService(SECRETS_BUS);
                const object = await service.getObject(session);
                const iface = await object.getInterface("org.freedesktop.Secret.Session");
                await iface.call("Close").await();
            } catch {
                // 总线已断开
            }
        })();
    }
}

/**
 * 多条会话总线上的 Secret Service 集合，按传入顺序查找。
 *
 * 典型用法是 `[宿主总线, 内部总线]`：宿主总线由登录管理器/PAM 解锁，
 * 没有可用的 `org.freedesktop.secrets` 或没有对应 item 时再退到内部总线
 * 上复制过去的钱包。写入优先使用找到 item 的那一条，其次第一条可用的。
 */
export class secretStorageSet {
    private providers: secretStorage[];
    /** 每条总线最近一次初始化是否失败，用于避免每次查询都重复打日志 */
    private failed = new WeakSet<secretStorage>();
    /** 合并同时发生的重试，避免同一总线被并发打开多个会话 */
    private pendingEnsure?: Promise<boolean>;

    constructor(providers: secretStorage[]) {
        this.providers = [...providers];
    }

    /**
     * 第一次尝试连接所有总线；没有可用的 Secret Service 时不抛错。
     *
     * keyring daemon 可能由 D-Bus 按需激活，激活用的 Wayland 显示要等桌面
     * 的 server 起来才存在（例如 ksecretd 的解锁框）。此时初始化失败不代表
     * 之后也不可用，所以失败的总线保留下来，真正查询/写入时再重试。
     */
    async init() {
        await this.ensure();
    }

    /** 重试所有尚未就绪的总线，返回是否至少有一条可用 */
    private ensure(): Promise<boolean> {
        this.pendingEnsure ??= this.tryEnsure().finally(() => {
            this.pendingEnsure = undefined;
        });
        return this.pendingEnsure;
    }

    private async tryEnsure(): Promise<boolean> {
        const pending = this.providers.filter((store) => !store.isReady());
        if (pending.length > 0) {
            const results = await Promise.allSettled(pending.map((store) => store.init()));
            for (let index = 0; index < results.length; index++) {
                const result = results[index];
                const store = pending[index];
                if (result.status === "fulfilled") {
                    this.failed.delete(store);
                    continue;
                }
                const position = this.providers.indexOf(store) + 1;
                if (!this.failed.has(store)) {
                    this.failed.add(store);
                    console.warn(`[secret] 第 ${position} 条总线的 Secret Service 不可用:`, result.reason);
                }
            }
        }
        return this.providers.some((store) => store.isReady());
    }

    /** 第一条可用的总线；桌面可以把这一份当作 MSysApi.secretStorage */
    get primary() {
        return this.providers.find((store) => store.isReady());
    }

    get all(): readonly secretStorage[] {
        return this.providers;
    }

    /** 按顺序找 attributes 对应的 secret，找到即返回；interactive 控制解锁提示的等待时间 */
    async find(attributes: Record<string, string>, interactive: boolean): Promise<SecretHit | undefined> {
        await this.ensure();
        for (const store of this.providers) {
            if (!store.isReady()) continue;
            try {
                // collection 锁着时 SearchItems 可能返回空，先按交互请求解锁一次
                if (interactive) await store.unlockCollection(120000);
                const { unlocked, locked } = await store.searchItems(attributes);
                let items = unlocked;
                // 非交互请求（例如开机自动连接）不能弹解锁框；钱包锁着时只能放弃，
                // 等用户手动连接、NM 带上 ALLOW_INTERACTION 再来。
                if (items.length === 0 && locked.length > 0) {
                    if (!interactive) continue;
                    // Unlock 返回的是调用时已经解锁的对象；提示完成后列表通常是空的，
                    // 必须重新查一次才能拿到刚解锁的 item
                    await store.unlock(locked, 120000);
                    items = (await store.searchItems(attributes)).unlocked;
                }
                const item = items[0];
                if (!item) continue;
                const value = await store.getSecret(item);
                if (value) return { store, item, value };
            } catch (error) {
                console.warn("[secret] 查询失败:", error);
            }
        }
        return undefined;
    }

    /** 找 item 所在的总线，不触发解锁；用于 SaveSecrets 尽量写回原钱包 */
    async findStore(attributes: Record<string, string>): Promise<secretStorage | undefined> {
        await this.ensure();
        for (const store of this.providers) {
            if (!store.isReady()) continue;
            try {
                const { unlocked, locked } = await store.searchItems(attributes);
                if (unlocked.length > 0 || locked.length > 0) return store;
            } catch (error) {
                console.warn("[secret] 查询失败:", error);
            }
        }
        return undefined;
    }

    /** 写入；preferred 失败时按顺序重试其它总线 */
    async store(
        attributes: Record<string, string>,
        label: string,
        value: string,
        preferred?: secretStorage,
    ): Promise<secretStorage | undefined> {
        await this.ensure();
        const order = preferred
            ? [preferred, ...this.providers.filter((store) => store !== preferred)]
            : this.providers;
        for (const store of order) {
            if (!store.isReady()) continue;
            try {
                const item = await store.store(attributes, label, value);
                if (item) return store;
            } catch (error) {
                console.warn("[secret] 写入失败:", error);
            }
        }
        return undefined;
    }

    /** 删除某条连接在所有总线上的 secret（按 KDE 的 user 属性前缀匹配） */
    async removeConnection(uuid: string) {
        await this.ensure();
        for (const store of this.providers) {
            if (!store.isReady()) continue;
            try {
                const { unlocked, locked } = await store.searchItems({
                    server: "Network Management",
                    type: "plaintext",
                    "xdg:schema": "org.qt.keychain",
                });
                const items = [...unlocked, ...(await store.unlock(locked, 2000))];
                for (const item of items) {
                    try {
                        const attributes = await store.getAttributes(item);
                        if (attributes.user?.startsWith(`${uuid};`)) await store.deleteItem(item);
                    } catch {
                        // item 可能已经被别的 agent 删除
                    }
                }
            } catch (error) {
                console.warn("[secret] 删除失败:", error);
            }
        }
    }

    destroy() {
        for (const store of this.providers) store.destroy();
        this.providers = [];
    }
}
