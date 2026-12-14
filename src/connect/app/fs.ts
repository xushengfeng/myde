/**
 * 远程文件系统协议。
 *
 * 一端把一张虚拟文件系统暴露成路径操作，另一端把它挂成普通目录。
 * 路径是由提供端自己解释的虚拟绝对路径，挂载端不关心它背后是本地目录还是
 * 别的虚拟内容。
 */

import type { AppClient, RequestReply } from "./client";
import type { AppResult } from "./protocol";
import { fail, ok } from "./protocol";

export type FsKind = "file" | "directory" | "symlink" | "other";

export interface FsStat {
    kind: FsKind;
    /** 完整 POSIX mode，含文件类型位 */
    mode: number;
    size: number;
    mtimeMs: number;
    atimeMs: number;
    ctimeMs: number;
    nlink: number;
    ino: number;
    blocks: number;
    blksize: number;
    rdev: number;
}

export interface FsEntry {
    name: string;
    stat: FsStat;
}

export interface FsStatfs {
    blocks: number;
    bfree: number;
    bavail: number;
    files: number;
    ffree: number;
    bsize: number;
    namelen: number;
    frsize: number;
}

export interface FsSetAttr {
    mode?: number;
    size?: number;
    atimeMs?: number | null;
    mtimeMs?: number | null;
}

/** 提供端实现：所有路径都是虚拟绝对路径。 */
export interface FsProvider {
    stat(path: string): Promise<FsStat | null>;
    list(path: string): Promise<FsEntry[]>;
    open(path: string, flags: number, mode?: number): Promise<{ fh: number; stat?: FsStat }>;
    read(fh: number, offset: number, size: number): Promise<Uint8Array>;
    write(fh: number, offset: number, data: Uint8Array): Promise<number>;
    fsync?(fh: number, datasync: boolean): Promise<void>;
    release(fh: number): Promise<void>;
    create(path: string, mode: number, flags: number): Promise<{ fh: number; stat: FsStat }>;
    mkdir(path: string, mode: number): Promise<FsStat>;
    unlink(path: string): Promise<void>;
    rmdir(path: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    setattr(path: string, attrs: FsSetAttr): Promise<FsStat | null>;
    statfs?(): Promise<FsStatfs>;
    access?(path: string, mask: number): Promise<boolean>;
}

const FS_CODES = new Set([
    "EPERM",
    "ENOENT",
    "EINTR",
    "EIO",
    "EBADF",
    "EACCES",
    "EBUSY",
    "EEXIST",
    "EXDEV",
    "ENODEV",
    "ENOTDIR",
    "EISDIR",
    "EINVAL",
    "ENFILE",
    "EMFILE",
    "ENOSPC",
    "EROFS",
    "ENAMETOOLONG",
    "ENOSYS",
    "ENOTEMPTY",
    "ELOOP",
    "ENOTSUP",
    "EOPNOTSUPP",
    "ESTALE",
]);

export class FsError extends Error {
    readonly code: string;

    constructor(code: string, message?: string) {
        super(message ?? code);
        this.name = "FsError";
        this.code = code;
    }
}

/** 把任意异常折算成协议里的 errno 名。 */
export function fsCodeOf(error: unknown): string {
    if (error instanceof FsError) return error.code;
    const code = (error as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && FS_CODES.has(code)) return code;
    return "EIO";
}

export function fsMessageOf(error: unknown): string | undefined {
    return error instanceof Error ? error.message : undefined;
}

/** 校验并规范化对端传来的路径。 */
export function normalizeFsPath(input: unknown): string {
    if (typeof input !== "string" || input.length === 0 || input[0] !== "/") {
        throw new FsError("EINVAL", "path must be absolute");
    }
    if (input.includes("\0")) throw new FsError("EINVAL", "path contains NUL");
    const parts: string[] = [];
    for (const part of input.split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") throw new FsError("EACCES", "path escapes root");
        parts.push(part);
    }
    return `/${parts.join("/")}`;
}

function pathOf(data: { path?: unknown } | undefined): string {
    return normalizeFsPath(data?.path);
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
    return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function okData<T>(data: T): AppResult<T> {
    return { ok: true, data };
}

/**
 * 提供端：把请求转给 `resolveProvider(from)` 返回的实现。
 *
 * 同一个 peer 打开的句柄会记录在这里，peer 断开时统一 release。
 */
export class FsServer {
    private readonly cleanups: Array<() => void> = [];
    private readonly handles = new Map<string, Map<number, FsProvider>>();

    constructor(
        private readonly app: AppClient,
        private readonly resolveProvider: (from: string) => FsProvider | undefined,
    ) {
        const on = (
            type: string,
            handler: (from: string, data: any, bins: ArrayBuffer[]) => RequestReply | Promise<RequestReply>,
        ) => {
            this.cleanups.push(
                this.app.onRequest("fs", type, async (request) => {
                    try {
                        return await handler(request.from, request.data, request.bins);
                    } catch (error) {
                        return fail(fsCodeOf(error), fsMessageOf(error));
                    }
                }),
            );
        };

        on("stat", (from, data) => this.withProvider(from, async (fs) => okData(await fs.stat(pathOf(data)))));

        on("list", (from, data) => this.withProvider(from, async (fs) => okData(await fs.list(pathOf(data)))));

        on("open", (from, data) =>
            this.withProvider(from, async (fs) => {
                const opened = await fs.open(pathOf(data), Number(data?.flags) || 0, numberOrUndefined(data?.mode));
                this.track(from, opened.fh, fs);
                return okData(opened);
            }),
        );

        on("read", (from, data) =>
            this.withProvider(from, async (fs) => {
                const fh = Number(data?.fh);
                const bytes = await fs.read(fh, Number(data?.offset) || 0, Number(data?.size) || 0);
                return { result: ok(), bins: [toArrayBuffer(bytes)] };
            }),
        );

        on("write", (from, data, bins) =>
            this.withProvider(from, async (fs) => {
                const fh = Number(data?.fh);
                const chunk = bins[0] ? new Uint8Array(bins[0]) : new Uint8Array(0);
                return okData(await fs.write(fh, Number(data?.offset) || 0, chunk));
            }),
        );

        on("fsync", (from, data) =>
            this.withProvider(from, async (fs) => {
                await fs.fsync?.(Number(data?.fh), Boolean(data?.datasync));
                return ok();
            }),
        );

        on("release", (from, data) =>
            this.withProvider(from, async (fs) => {
                const fh = Number(data?.fh);
                this.untrack(from, fh);
                await fs.release(fh);
                return ok();
            }),
        );

        on("create", (from, data) =>
            this.withProvider(from, async (fs) => {
                const created = await fs.create(pathOf(data), Number(data?.mode) || 0o644, Number(data?.flags) || 0);
                this.track(from, created.fh, fs);
                return okData(created);
            }),
        );

        on("mkdir", (from, data) =>
            this.withProvider(from, async (fs) => okData(await fs.mkdir(pathOf(data), Number(data?.mode) || 0o755))),
        );

        on("unlink", (from, data) =>
            this.withProvider(from, async (fs) => {
                await fs.unlink(pathOf(data));
                return ok();
            }),
        );

        on("rmdir", (from, data) =>
            this.withProvider(from, async (fs) => {
                await fs.rmdir(pathOf(data));
                return ok();
            }),
        );

        on("rename", (from, data) =>
            this.withProvider(from, async (fs) => {
                await fs.rename(pathOf({ path: data?.from }), pathOf({ path: data?.to }));
                return ok();
            }),
        );

        on("setattr", (from, data) =>
            this.withProvider(from, async (fs) =>
                okData(await fs.setattr(pathOf(data), (data?.attrs ?? {}) as FsSetAttr)),
            ),
        );

        on("statfs", (from) =>
            this.withProvider(from, async (fs) =>
                okData(
                    (await fs.statfs?.()) ?? {
                        blocks: 0,
                        bfree: 0,
                        bavail: 0,
                        files: 0,
                        ffree: 0,
                        bsize: 4096,
                        namelen: 255,
                        frsize: 4096,
                    },
                ),
            ),
        );

        on("access", (from, data) =>
            this.withProvider(from, async (fs) =>
                okData((await fs.access?.(pathOf(data), Number(data?.mask) || 0)) ?? true),
            ),
        );
    }

    /** peer 断开时关掉它还开着的文件。 */
    dropPeer(from: string): void {
        const opened = this.handles.get(from);
        if (!opened) return;
        this.handles.delete(from);
        for (const [fh, fs] of opened) {
            void fs.release(fh).catch(() => {});
        }
    }

    dispose(): void {
        for (const cleanup of this.cleanups.splice(0)) cleanup();
        for (const from of [...this.handles.keys()]) this.dropPeer(from);
    }

    private async withProvider(from: string, fn: (fs: FsProvider) => Promise<RequestReply>): Promise<RequestReply> {
        const fs = this.resolveProvider(from);
        if (!fs) return fail("ENOENT", "not shared");
        return await fn(fs);
    }

    private track(from: string, fh: number, fs: FsProvider): void {
        let opened = this.handles.get(from);
        if (!opened) {
            opened = new Map();
            this.handles.set(from, opened);
        }
        opened.set(fh, fs);
    }

    private untrack(from: string, fh: number): void {
        this.handles.get(from)?.delete(fh);
    }
}

function numberOrUndefined(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 挂载端：把路径操作发给提供端。失败时抛出带 `code` 的 `FsError`。 */
export class FsClient {
    constructor(private readonly app: AppClient) {}

    supports(targetId: string): boolean {
        return this.app.supports(targetId, "fs");
    }

    async stat(targetId: string, path: string): Promise<FsStat | null> {
        return await this.call<FsStat | null>(targetId, "stat", { path });
    }

    async list(targetId: string, path: string): Promise<FsEntry[]> {
        return (await this.call<FsEntry[]>(targetId, "list", { path })) ?? [];
    }

    async open(targetId: string, path: string, flags: number, mode?: number): Promise<{ fh: number; stat?: FsStat }> {
        return await this.call(targetId, "open", { path, flags, mode });
    }

    async read(targetId: string, fh: number, offset: number, size: number): Promise<Uint8Array> {
        const { result, bins } = await this.app.requestWithBins<null>(
            targetId,
            "fs",
            "read",
            { fh, offset, size },
            { timeout: 60_000 },
        );
        if (!result.ok) throw new FsError(result.error?.code ?? "EIO", result.error?.message);
        return bins[0] ? new Uint8Array(bins[0]) : new Uint8Array(0);
    }

    async write(targetId: string, fh: number, offset: number, data: Uint8Array): Promise<number> {
        const { result } = await this.app.requestWithBins<number>(
            targetId,
            "fs",
            "write",
            { fh, offset },
            { timeout: 60_000, bins: [toArrayBuffer(data)] },
        );
        if (!result.ok) throw new FsError(result.error?.code ?? "EIO", result.error?.message);
        return result.data ?? data.length;
    }

    async fsync(targetId: string, fh: number, datasync: boolean): Promise<void> {
        await this.call(targetId, "fsync", { fh, datasync });
    }

    async release(targetId: string, fh: number): Promise<void> {
        await this.call(targetId, "release", { fh });
    }

    async create(targetId: string, path: string, mode: number, flags: number): Promise<{ fh: number; stat: FsStat }> {
        return await this.call(targetId, "create", { path, mode, flags });
    }

    async mkdir(targetId: string, path: string, mode: number): Promise<FsStat> {
        return await this.call(targetId, "mkdir", { path, mode });
    }

    async unlink(targetId: string, path: string): Promise<void> {
        await this.call(targetId, "unlink", { path });
    }

    async rmdir(targetId: string, path: string): Promise<void> {
        await this.call(targetId, "rmdir", { path });
    }

    async rename(targetId: string, from: string, to: string): Promise<void> {
        await this.call(targetId, "rename", { from, to });
    }

    async setattr(targetId: string, path: string, attrs: FsSetAttr): Promise<FsStat | null> {
        return await this.call(targetId, "setattr", { path, attrs });
    }

    async statfs(targetId: string): Promise<FsStatfs> {
        return await this.call(targetId, "statfs", {});
    }

    async access(targetId: string, path: string, mask: number): Promise<boolean> {
        return await this.call(targetId, "access", { path, mask });
    }

    private async call<T>(targetId: string, type: string, data: unknown): Promise<T> {
        const { result } = await this.app.requestWithBins<T>(targetId, "fs", type, data, { timeout: 30_000 });
        if (!result.ok) throw new FsError(result.error?.code ?? "EIO", result.error?.message);
        return result.data as T;
    }
}

/** 挂到 `AppClient` 上的协议入口。 */
export class FsProtocol {
    readonly client: FsClient;
    private server?: FsServer;

    constructor(private readonly app: AppClient) {
        this.client = new FsClient(app);
    }

    /** 注册本端提供给 peer 的文件系统；重复调用会替换。 */
    serve(resolveProvider: (from: string) => FsProvider | undefined): void {
        this.server?.dispose();
        this.server = new FsServer(this.app, resolveProvider);
    }

    dropPeer(targetId: string): void {
        this.server?.dropPeer(targetId);
    }

    dispose(): void {
        this.server?.dispose();
        this.server = undefined;
    }
}
