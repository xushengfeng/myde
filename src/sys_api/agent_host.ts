/**
 * 桌面 AI agent 的 Unix socket 宿主。
 *
 * 桌面脚本运行在删除 window.require 之后的 renderer 模块里，不能直接用 node 内置模块；
 * 这里和 fuse/screenshot 一样在模块载入时抓住 require，通过 myde.MUtils 提供给桌面实现。
 * 只负责目录/endpoint/鉴权 token、单连接 socket 和 NDJSON 分帧，不包含协议语义。
 */

import { getEnv } from "./env";

const fs = require("node:fs") as typeof import("node:fs");
const net = require("node:net") as typeof import("node:net");
const path = require("node:path") as typeof import("node:path");
const os = require("node:os") as typeof import("node:os");
const crypto = require("node:crypto") as typeof import("node:crypto");

const MAX_LINE_BYTES = 2 * 1024 * 1024;
const DEFAULT_BUSY_LINE = JSON.stringify({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32001, message: "busy", data: { code: "busy" } },
});

export interface AgentHostEndpoint {
    protocolVersion: number;
    socketPath: string;
    token: string;
    pid: number;
    deviceId: string;
    createdAt: number;
}

export interface AgentHostOptions {
    deviceId: string;
    protocolVersion?: number;
    /** 覆盖 socket 目录，默认 MYDE_AGENT_DIR / $XDG_RUNTIME_DIR/myde/agent */
    dir?: string;
    busyLine?: string;
    now?: () => number;
}

export interface AgentHost {
    start(): Promise<AgentHostEndpoint>;
    close(): Promise<void>;
    endpoint(): AgentHostEndpoint | undefined;
    connected(): boolean;
    /** 发送一行（自动补 \n）；没有连接时返回 false */
    sendLine(line: string): boolean;
    onLine(callback: (line: string) => void): () => void;
    onConnect(callback: () => void): () => void;
    onDisconnect(callback: () => void): () => void;
}

function defaultDir(): string {
    // 桌面渲染进程的 process.env 会被替换成空对象；会话环境由主进程经 URL query 传给 getEnv()
    const env = getEnv();
    if (env.MYDE_AGENT_DIR) return env.MYDE_AGENT_DIR;
    const runtime = env.XDG_RUNTIME_DIR || os.tmpdir();
    return path.join(runtime, "myde", "agent");
}

function pid(): number {
    return (globalThis as { process?: { pid?: number } }).process?.pid ?? 0;
}

export function createAgentHost(options: AgentHostOptions): AgentHost {
    const deviceId = options.deviceId;
    const protocolVersion = options.protocolVersion ?? 1;
    const now = options.now ?? Date.now;
    const busyLine = options.busyLine ?? DEFAULT_BUSY_LINE;
    const dir = options.dir ?? defaultDir();
    const token = crypto.randomBytes(24).toString("hex");
    const socketPath = path.join(dir, `agent-${pid()}-${crypto.randomUUID().slice(0, 8)}.sock`);
    const endpointPath = path.join(dir, "endpoint.json");

    let server: import("node:net").Server | undefined;
    let endpoint: AgentHostEndpoint | undefined;
    let activeSocket: import("node:net").Socket | undefined;
    let activeBuffer = "";
    let closed = false;
    const sockets = new Set<import("node:net").Socket>();
    const lineListeners = new Set<(line: string) => void>();
    const connectListeners = new Set<() => void>();
    const disconnectListeners = new Set<() => void>();

    function emit(set: Set<() => void>) {
        for (const callback of [...set]) {
            try {
                callback();
            } catch (error) {
                console.error("agent host: listener failed", error);
            }
        }
    }

    function writeRaw(socket: import("node:net").Socket, line: string): boolean {
        if (socket.destroyed || !socket.writable) return false;
        try {
            socket.write(`${line}\n`);
            return true;
        } catch {
            return false;
        }
    }

    function handleData(socket: import("node:net").Socket, chunk: string) {
        if (activeSocket !== socket) return;
        activeBuffer += chunk;
        if (activeBuffer.length > MAX_LINE_BYTES && !activeBuffer.includes("\n")) {
            socket.destroy();
            return;
        }
        let index = activeBuffer.indexOf("\n");
        while (index >= 0) {
            const line = activeBuffer.slice(0, index);
            activeBuffer = activeBuffer.slice(index + 1);
            for (const listener of [...lineListeners]) {
                try {
                    listener(line.endsWith("\r") ? line.slice(0, -1) : line);
                } catch (error) {
                    console.error("agent host: line listener failed", error);
                }
            }
            if (activeSocket !== socket) return;
            index = activeBuffer.indexOf("\n");
        }
    }

    function dropSocket(socket: import("node:net").Socket) {
        if (activeSocket !== socket) return;
        activeSocket = undefined;
        activeBuffer = "";
        emit(disconnectListeners);
    }

    async function start(): Promise<AgentHostEndpoint> {
        if (closed) throw new Error("agent host closed");
        if (endpoint) return endpoint;
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try {
            fs.chmodSync(dir, 0o700);
        } catch {}
        const netServer = net.createServer((socket) => {
            sockets.add(socket);
            socket.on("close", () => {
                sockets.delete(socket);
                dropSocket(socket);
            });
            socket.on("error", () => {
                sockets.delete(socket);
                dropSocket(socket);
            });
            if (activeSocket) {
                writeRaw(socket, busyLine);
                socket.end();
                return;
            }
            activeSocket = socket;
            activeBuffer = "";
            socket.setEncoding("utf8");
            socket.on("data", (chunk: string) => handleData(socket, chunk));
            emit(connectListeners);
        });
        server = netServer;
        await new Promise<void>((resolve, reject) => {
            const onError = (error: unknown) => reject(error);
            netServer.once("error", onError);
            netServer.listen(socketPath, () => {
                netServer.off("error", onError);
                resolve();
            });
        });
        try {
            fs.chmodSync(socketPath, 0o600);
        } catch {}
        const current: AgentHostEndpoint = {
            protocolVersion,
            socketPath,
            token,
            pid: pid(),
            deviceId,
            createdAt: now(),
        };
        endpoint = current;
        const tempEndpoint = `${endpointPath}.${pid()}.${crypto.randomUUID().slice(0, 8)}.tmp`;
        fs.writeFileSync(tempEndpoint, JSON.stringify(current, null, 2), { mode: 0o600 });
        fs.renameSync(tempEndpoint, endpointPath);
        try {
            fs.chmodSync(endpointPath, 0o600);
        } catch {}
        return current;
    }

    async function close(): Promise<void> {
        if (closed) return;
        closed = true;
        activeSocket = undefined;
        activeBuffer = "";
        for (const socket of [...sockets]) {
            try {
                socket.destroy();
            } catch {}
        }
        sockets.clear();
        const netServer = server;
        server = undefined;
        if (netServer) {
            await new Promise<void>((resolve) => netServer.close(() => resolve()));
        }
        try {
            fs.rmSync(socketPath, { force: true });
        } catch {}
        try {
            if (fs.existsSync(endpointPath)) {
                const data = JSON.parse(fs.readFileSync(endpointPath, "utf8")) as Partial<AgentHostEndpoint>;
                if (data.token === token) fs.rmSync(endpointPath, { force: true });
            }
        } catch {}
    }

    return {
        start,
        close,
        endpoint: () => endpoint,
        connected: () => activeSocket !== undefined,
        sendLine(line: string) {
            if (!activeSocket) return false;
            return writeRaw(activeSocket, line);
        },
        onLine(callback) {
            lineListeners.add(callback);
            return () => lineListeners.delete(callback);
        },
        onConnect(callback) {
            connectListeners.add(callback);
            return () => connectListeners.delete(callback);
        },
        onDisconnect(callback) {
            disconnectListeners.add(callback);
            return () => disconnectListeners.delete(callback);
        },
    };
}
