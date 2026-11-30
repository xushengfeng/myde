import { dbusClient, type dbusInterface, type dbusIO, dbusServer } from "myde-dbus";
import { EventEmitter } from "../event-emitter/event-emitter";
import type { secretStorageSet } from "./secret_storage";

const NM_BUS = "org.freedesktop.NetworkManager";
const AGENT_MANAGER_PATH = "/org/freedesktop/NetworkManager/AgentManager";
const AGENT_MANAGER_IFACE = "org.freedesktop.NetworkManager.AgentManager";
const AGENT_PATH = "/org/freedesktop/NetworkManager/SecretAgent";
const AGENT_IFACE = "org.freedesktop.NetworkManager.SecretAgent";
const AGENT_IDENTIFIER = "org.myde.networkmanagement";

/** KDE plasma-nm / QtKeychain 使用的 Secret Service 属性；沿用它可以读宿主已有的 Wi-Fi 密码 */
const KEYCHAIN_SCHEMA = "org.qt.keychain";
const KEYCHAIN_SERVER = "Network Management";

const GET_SECRETS_FLAG_ALLOW_INTERACTION = 0x1;

const SECRET_KEYS: Record<string, string[]> = {
    "802-11-wireless-security": ["psk", "wep-key0", "wep-key1", "wep-key2", "wep-key3", "leap-password"],
    "802-1x": ["password", "private-key-password", "phase2-private-key-password"],
};

type WireVariant = { signature: string; value: unknown[] };
type WireDict = [string, WireVariant][];
type ConnectionSettings = [string, WireDict][];

export interface NetworkSecretRequest {
    connection: ConnectionSettings;
    connectionPath: string;
    settingName: string;
    hints: string[];
    /** CancelGetSecrets 触发时中止 */
    signal: AbortSignal;
}

export type NetworkSecretEvents = {
    /** 注册成功/失败；桌面可以据此显示状态 */
    state: [state: "registered" | "unregistered", error?: Error];
};

export interface NetworkSecretAgentOptions {
    /** 系统总线连接（agent 必须注册在系统总线） */
    systemBus: dbusIO;
    /** 会话总线上的 Secret Service 集合（宿主优先，内部兜底） */
    secret: secretStorageSet;
    /** 没有已保存密码且 NM 允许交互时，由桌面弹出输入框；返回 undefined 表示取消 */
    requestSecret?: (request: NetworkSecretRequest) => Promise<string | undefined>;
    identifier?: string;
}

function errorName(name: string) {
    const error = new Error(name);
    error.name = `org.freedesktop.NetworkManager.SecretAgent.Error.${name}`;
    return error;
}

function settingVariant(connection: ConnectionSettings, setting: string, key: string) {
    const found = connection.find(([name]) => name === setting);
    return found?.[1].find(([name]) => name === key)?.[1];
}

function variantText(variant: WireVariant | undefined) {
    const value = variant?.value?.[0];
    return typeof value === "string" ? value : undefined;
}

function connectionUuid(connection: ConnectionSettings) {
    return variantText(settingVariant(connection, "connection", "uuid"));
}

function keychainAttributes(uuid: string, settingName: string) {
    return {
        server: KEYCHAIN_SERVER,
        type: "plaintext",
        user: `${uuid};${settingName}`,
        "xdg:schema": KEYCHAIN_SCHEMA,
    };
}

function keychainLabel(uuid: string, settingName: string) {
    return `${KEYCHAIN_SERVER}/${uuid};${settingName}`;
}

/** 把 keychain 里的字符串还原成 NM 的 secrets 字典 */
function buildSecrets(settingName: string, hints: string[], text: string) {
    let secrets: Record<string, string> = {};
    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            secrets = Object.fromEntries(
                Object.entries(parsed as Record<string, unknown>).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string",
                ),
            );
        }
    } catch {
        // KDE 对 PSK 存的就是密码本身，不是 JSON
    }

    if (Object.keys(secrets).length === 0) {
        const known = SECRET_KEYS[settingName] ?? [];
        const hinted = hints.find((hint) => !hint.startsWith("x-") && !hint.includes(":") && known.includes(hint));
        const key = hinted ?? (known.includes("psk") ? "psk" : known[0]);
        if (key) secrets[key] = text;
    }

    const entries: [string, { signature: string; value: unknown }][] = Object.entries(secrets).map(([key, value]) => [
        key,
        { signature: "s", value: [value] },
    ]);
    return [[settingName, entries]];
}

/**
 * NetworkManager secret agent。
 *
 * NM 是系统守护进程，不能直接访问用户 keyring；它通过系统总线上的
 * `org.freedesktop.NetworkManager.SecretAgent` 向用户会话要密码。本类就是
 * 这个 agent：把 NM 的连接设置映射到 Secret Service item（沿用 KDE 的属性），
 * 没有已保存密码时再交给桌面弹框。
 */
export class networkSecretAgent extends EventEmitter<NetworkSecretEvents> {
    private systemBus: dbusIO;
    private secret: secretStorageSet;
    private requestSecret?: NetworkSecretAgentOptions["requestSecret"];
    private identifier: string;
    private server: dbusServer | undefined;
    // @ts-expect-error 初始化后赋值
    private manager: dbusInterface;
    private registered = false;
    private pending = new Map<string, AbortController>();

    constructor(options: NetworkSecretAgentOptions) {
        super();
        this.systemBus = options.systemBus;
        this.secret = options.secret;
        this.requestSecret = options.requestSecret;
        this.identifier = options.identifier ?? AGENT_IDENTIFIER;
    }

    async init() {
        if (this.registered) return;
        await this.systemBus.connect();

        this.server = new dbusServer(this.systemBus);
        await this.server.init();
        this.server.addObject(AGENT_PATH, AGENT_IFACE, {
            GetSecrets: (connection, connectionPath, settingName, hints, flags) => {
                return this.getSecrets(connection, connectionPath, settingName, hints, flags);
            },
            SaveSecrets: (connection, connectionPath) => {
                return this.saveSecrets(connection, connectionPath);
            },
            DeleteSecrets: (connection, connectionPath) => {
                return this.deleteSecrets(connection, connectionPath);
            },
            CancelGetSecrets: (connectionPath, settingName) => {
                this.cancelGetSecrets(connectionPath, settingName);
            },
        });

        const client = new dbusClient({ io: this.systemBus });
        const service = await client.getService(NM_BUS);
        const object = await service.getObject(AGENT_MANAGER_PATH);
        this.manager = await object.getInterface(AGENT_MANAGER_IFACE);
        try {
            await this.manager.call("Register", "s", this.identifier).await();
        } catch (error) {
            this.server.removeObject(AGENT_PATH);
            this.server = undefined;
            this.emit("state", "unregistered", error instanceof Error ? error : new Error(String(error)));
            throw error;
        }
        this.registered = true;
        this.emit("state", "registered");
    }

    /** 更新桌面的密码输入回调；桌面 UI 就绪后再调用 */
    setRequestSecret(handler: NetworkSecretAgentOptions["requestSecret"]) {
        this.requestSecret = handler;
    }

    isRegistered() {
        return this.registered;
    }

    destroy() {
        const server = this.server;
        this.server = undefined;
        this.registered = false;
        if (server) server.removeObject(AGENT_PATH);
        void (async () => {
            try {
                await this.manager?.call("Unregister").await();
            } catch {
                // 总线已断开
            }
        })();
        for (const controller of this.pending.values()) controller.abort();
        this.pending.clear();
        this.emit("state", "unregistered");
    }

    private async getSecrets(
        connection: ConnectionSettings,
        connectionPath: string,
        settingName: string,
        hints: string[],
        flags: number,
    ) {
        const uuid = connectionUuid(connection);
        console.log(`[nm-agent] GetSecrets ${settingName} flags=${flags} uuid=${uuid ?? "?"}`);
        if (!uuid) throw errorName("NoSecrets");

        const attributes = keychainAttributes(uuid, settingName);
        const interactive = (flags & GET_SECRETS_FLAG_ALLOW_INTERACTION) !== 0;
        let text: string | undefined;
        try {
            const hit = await this.secret.find(attributes, interactive);
            if (hit) text = hit.value.toString("utf8");
            console.log(`[nm-agent] keyring ${hit ? "hit" : "miss"} ${uuid};${settingName}`);
        } catch (error) {
            console.warn("[nm-agent] 读取 keyring 失败:", error);
        }

        if (text === undefined && interactive && this.requestSecret) {
            text = await this.requestSecretFromDesktop(connection, connectionPath, settingName, hints);
            if (text !== undefined) {
                try {
                    await this.secret.store(attributes, keychainLabel(uuid, settingName), text);
                } catch (error) {
                    console.warn("[nm-agent] 保存 keyring 失败:", error);
                }
            }
        }

        if (text === undefined) throw errorName("NoSecrets");
        return { signature: "a{sa{sv}}", value: [buildSecrets(settingName, hints, text)] };
    }

    private async requestSecretFromDesktop(
        connection: ConnectionSettings,
        connectionPath: string,
        settingName: string,
        hints: string[],
    ) {
        if (!this.requestSecret) return undefined;
        const key = `${connectionPath}\0${settingName}`;
        const controller = new AbortController();
        this.pending.set(key, controller);
        try {
            return await this.requestSecret({
                connection,
                connectionPath,
                settingName,
                hints,
                signal: controller.signal,
            });
        } catch (error) {
            console.warn("[nm-agent] 桌面密码输入失败:", error);
            return undefined;
        } finally {
            this.pending.delete(key);
        }
    }

    private async saveSecrets(connection: ConnectionSettings, _connectionPath: string): Promise<undefined> {
        const uuid = connectionUuid(connection);
        if (!uuid) return undefined;

        for (const [settingName, values] of connection) {
            const known = SECRET_KEYS[settingName];
            if (!known) continue;
            const secrets: Record<string, string> = {};
            for (const [key, variant] of values) {
                if (!known.includes(key)) continue;
                const text = variantText(variant);
                if (text !== undefined) secrets[key] = text;
            }
            const keys = Object.keys(secrets);
            if (keys.length === 0) continue;

            // 与 KDE 保持一致：PSK 单独存字符串，其它设置存 JSON
            const text =
                settingName === "802-11-wireless-security" && keys.length === 1 && keys[0] === "psk"
                    ? secrets.psk
                    : JSON.stringify(secrets);
            try {
                const attributes = keychainAttributes(uuid, settingName);
                // 尽量写回原来那条总线；没有时按宿主 → 内部的顺序写
                const preferred = await this.secret.findStore(attributes);
                await this.secret.store(attributes, keychainLabel(uuid, settingName), text, preferred);
            } catch (error) {
                console.warn("[nm-agent] 保存 keyring 失败:", error);
            }
        }
        return undefined;
    }

    private async deleteSecrets(connection: ConnectionSettings, _connectionPath: string): Promise<undefined> {
        const uuid = connectionUuid(connection);
        if (!uuid) return undefined;

        try {
            await this.secret.removeConnection(uuid);
        } catch (error) {
            console.warn("[nm-agent] 删除 keyring 失败:", error);
        }
        return undefined;
    }

    private cancelGetSecrets(connectionPath: string, settingName: string) {
        this.pending.get(`${connectionPath}\0${settingName}`)?.abort();
    }
}
