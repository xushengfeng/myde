import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { errnoName, errnoOfError, fuseError } from "./errors";
import {
    loadNative,
    type NativeCallbacks,
    type NativeDirEntry,
    type NativeModule,
    type NativeMountOptions,
    type NativeRequest,
    type NativeStat,
} from "./native";
import {
    type FuseContext,
    type FuseDirEntry,
    type FuseFileSystem,
    type FuseFileType,
    FuseMode,
    type FuseMountOptions,
    type FuseOpenResult,
    type FuseSetAttr,
    type FuseStat,
    type FuseStatfs,
    type FuseTime,
} from "./types";

export type { FuseErrnoName } from "./errors";
export { FuseErrno, FuseError, fuseError } from "./errors";
export { nativePath } from "./native";
export * from "./types";

const FOPEN_DIRECT_IO = 1;
const FOPEN_KEEP_CACHE = 2;
const FOPEN_NONSEEKABLE = 4;

const S_IFMT = 0o170000;
const CURRENT_UID = process.getuid?.() ?? 0;
const CURRENT_GID = process.getgid?.() ?? 0;

export interface FuseEnvironment {
    available: boolean;
    reason?: string;
    /** `fusermount3 --version` 的首行。 */
    fusermount3?: string;
}

/** 检查当前主机能否挂载 FUSE 文件系统。 */
export function checkEnvironment(): FuseEnvironment {
    if (process.platform !== "linux") {
        return { available: false, reason: "myde-fuse 只支持 Linux" };
    }
    if (!existsSync("/dev/fuse")) {
        return { available: false, reason: "缺少 /dev/fuse" };
    }
    try {
        const output = execFileSync("fusermount3", ["--version"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        return { available: true, fusermount3: output.split("\n")[0] };
    } catch {
        return { available: false, reason: "缺少可执行的 fusermount3" };
    }
}

export interface FuseVolume {
    readonly mountpoint: string;
    readonly id: number;
    /** 会话结束时 resolve；正常卸载为 undefined，异常退出为错误。 */
    readonly exited: Promise<Error | undefined>;
    /** 卸载并等待会话退出；可重复调用。 */
    unmount(force?: boolean): Promise<void>;
}

type Reply =
    | { type: "empty" }
    | { type: "attr"; attr: NativeStat }
    | { type: "data"; data: Buffer }
    | { type: "write"; written: number }
    | { type: "open"; fh: number; flags: number }
    | { type: "create"; attr: NativeStat; fh: number; flags: number }
    | { type: "statfs"; statfs: FuseStatfs }
    | { type: "dir"; entries: NativeDirEntry[] }
    | { type: "offset"; offset: number };

/**
 * 挂载一个由 JS 回调提供内容的虚拟文件系统。
 *
 * `mountpoint` 必须是已存在且为空的目录；调用方负责创建和清理。
 */
export function mount(mountpoint: string, fs: FuseFileSystem, options: FuseMountOptions = {}): Promise<FuseVolume> {
    if (!mountpoint?.startsWith("/")) {
        return Promise.reject(new TypeError(`mountpoint 必须是绝对路径: ${mountpoint}`));
    }
    if (typeof fs.getattr !== "function") {
        return Promise.reject(new TypeError("FuseFileSystem.getattr 必须实现"));
    }

    const native = loadNative();

    return new Promise<FuseVolume>((resolve, reject) => {
        let settled = false;
        let mountId = 0;
        let destroyed = false;
        let unmounting = false;
        let volume!: FuseVolume;
        let resolveExit!: (error: Error | undefined) => void;
        const exited = new Promise<Error | undefined>((r) => {
            resolveExit = r;
        });

        const fail = (error: Error) => {
            if (settled) return;
            settled = true;
            reject(error);
        };

        const cleanup = async () => {
            if (destroyed) return;
            destroyed = true;
            try {
                await fs.destroy?.();
            } catch (error) {
                console.warn("[myde-fuse] destroy 回调失败:", error);
            }
        };

        const callbacks: NativeCallbacks = {
            onRequest(request) {
                if (!mountId) return;
                dispatch(native, mountId, fs, request);
            },
            onReady(error) {
                if (error) {
                    fail(new Error(`挂载 ${mountpoint} 失败: ${error}`));
                    return;
                }
                if (!settled) {
                    settled = true;
                    resolve(volume);
                }
            },
            onExit(error) {
                const exitError = error ? new Error(error) : undefined;
                resolveExit(exitError);
                if (!settled) {
                    fail(new Error(error ? `挂载 ${mountpoint} 失败: ${error}` : `挂载 ${mountpoint} 已结束`));
                }
                void cleanup();
            },
        };

        try {
            mountId = native.mount(mountpoint, toNativeOptions(options), callbacks);
        } catch (error) {
            settled = true;
            reject(error);
            return;
        }

        volume = {
            mountpoint,
            id: mountId,
            exited,
            async unmount(force = false) {
                if (unmounting) {
                    const error = await exited;
                    if (error) throw error;
                    return;
                }
                unmounting = true;
                native.unmount(mountId, force);

                const timeoutMs = options.unmountTimeoutMs ?? 10_000;
                let timer: ReturnType<typeof setTimeout> | undefined;
                const timeout = new Promise<"timeout">((r) => {
                    timer = setTimeout(() => r("timeout"), timeoutMs);
                });
                const result = await Promise.race([exited, timeout]);
                if (timer) clearTimeout(timer);

                if (result === "timeout") {
                    native.unmount(mountId, true);
                    let forceTimer: ReturnType<typeof setTimeout> | undefined;
                    const forced = await Promise.race([
                        exited.then(() => "exited" as const),
                        new Promise<"timeout">((r) => {
                            forceTimer = setTimeout(() => r("timeout"), 2_000);
                        }),
                    ]);
                    if (forceTimer) clearTimeout(forceTimer);
                    if (forced === "timeout") {
                        throw new Error(`卸载 ${mountpoint} 超时`);
                    }
                    throw new Error(`卸载 ${mountpoint} 超时，已强制解除挂载`);
                }
                if (result) throw result;
            },
        };
    });
}

function toNativeOptions(options: FuseMountOptions): NativeMountOptions {
    const { unmountTimeoutMs: _unmountTimeoutMs, ...rest } = options;
    return rest;
}

function dispatch(native: NativeModule, mountId: number, fs: FuseFileSystem, request: NativeRequest) {
    let pending: Promise<Reply>;
    try {
        pending = handleRequest(fs, request);
    } catch (error) {
        native.respondError(mountId, request.id, errnoOfError(error));
        return;
    }
    pending.then(
        (reply) => sendReply(native, mountId, request.id, reply),
        (error: unknown) => native.respondError(mountId, request.id, errnoOfError(error)),
    );
}

function sendReply(native: NativeModule, mountId: number, id: number, reply: Reply): void {
    switch (reply.type) {
        case "empty":
            native.respondEmpty(mountId, id);
            break;
        case "attr":
            native.respondAttr(mountId, id, reply.attr);
            break;
        case "data":
            native.respondData(mountId, id, reply.data);
            break;
        case "write":
            native.respondWrite(mountId, id, reply.written);
            break;
        case "open":
            native.respondOpen(mountId, id, reply.fh, reply.flags);
            break;
        case "create":
            native.respondCreate(mountId, id, reply.attr, reply.fh, reply.flags);
            break;
        case "statfs":
            native.respondStatfs(mountId, id, reply.statfs);
            break;
        case "dir":
            native.respondDir(mountId, id, reply.entries);
            break;
        case "offset":
            native.respondOffset(mountId, id, reply.offset);
            break;
    }
}

async function handleRequest(fs: FuseFileSystem, request: NativeRequest): Promise<Reply> {
    const ctx = request.ctx;
    switch (request.op) {
        case "lookup": {
            const path = requirePath(request);
            const stat = fs.lookup ? await fs.lookup(ctx, path) : await fs.getattr(ctx, path);
            if (!stat) throw fuseError("ENOENT");
            return attrReply(stat);
        }
        case "getattr": {
            const path = request.path;
            if (!path) throw fuseError("ENOENT");
            const stat = await fs.getattr(ctx, path);
            if (!stat) throw fuseError("ENOENT");
            return attrReply(stat);
        }
        case "setattr": {
            if (!fs.setattr) throw fuseError("ENOSYS");
            const attrs = normalizeSetAttr(request.setattr ?? {});
            let stat = await fs.setattr(ctx, request.path, request.fh, attrs);
            if (!stat) {
                if (!request.path) throw fuseError("EIO");
                stat = await fs.getattr(ctx, request.path);
            }
            if (!stat) throw fuseError("ENOENT");
            return attrReply(stat);
        }
        case "readlink": {
            if (!fs.readlink) throw fuseError("ENOSYS");
            const target = await fs.readlink(ctx, requirePath(request));
            return { type: "data", data: Buffer.from(target) };
        }
        case "readdir":
        case "readdirplus": {
            if (!fs.readdir) throw fuseError("ENOSYS");
            const path = requirePath(request);
            const list = await fs.readdir(ctx, path);
            const entries = await resolveEntries(fs, ctx, path, list, request.op === "readdirplus");
            return { type: "dir", entries };
        }
        case "open":
        case "opendir": {
            const path = requirePath(request);
            const handler = request.op === "open" ? fs.open : fs.opendir;
            const result = handler ? await handler.call(fs, ctx, path, request.flags ?? 0) : undefined;
            return { type: "open", ...openResult(result) };
        }
        case "read": {
            if (!fs.read) throw fuseError("ENOSYS");
            const data = await fs.read(ctx, request.path, request.fh ?? 0, request.offset ?? 0, request.size ?? 0);
            return { type: "data", data: toBuffer(data) };
        }
        case "write": {
            if (!fs.write) throw fuseError("ENOSYS");
            const data = request.data ?? Buffer.alloc(0);
            const written = await fs.write(ctx, request.path, request.fh ?? 0, request.offset ?? 0, data);
            return { type: "write", written: clampWritten(written, data.length) };
        }
        case "create": {
            if (!fs.create) throw fuseError("ENOSYS");
            const path = requirePath(request);
            const result = await fs.create(ctx, path, request.mode ?? 0o644, request.flags ?? 0);
            if (!result) throw fuseError("EIO");
            return {
                type: "create",
                attr: normalizeStat(result.stat),
                ...openResult(result),
            };
        }
        case "release": {
            const path = request.path;
            await fs.release?.(
                ctx,
                path,
                request.fh ?? 0,
                request.flags ?? 0,
                request.offset ?? 0,
                request.writeFlags === 1,
            );
            return { type: "empty" };
        }
        case "flush": {
            await fs.flush?.(ctx, request.path, request.fh ?? 0, request.offset ?? 0);
            return { type: "empty" };
        }
        case "fsync": {
            await fs.fsync?.(ctx, request.path, request.fh ?? 0, request.writeFlags === 1);
            return { type: "empty" };
        }
        case "releasedir": {
            await fs.releasedir?.(ctx, requirePath(request), request.fh ?? 0, request.flags ?? 0);
            return { type: "empty" };
        }
        case "fsyncdir": {
            await fs.fsyncdir?.(ctx, requirePath(request), request.fh ?? 0, request.writeFlags === 1);
            return { type: "empty" };
        }
        case "unlink": {
            if (!fs.unlink) throw fuseError("ENOSYS");
            await fs.unlink(ctx, requirePath(request));
            return { type: "empty" };
        }
        case "rmdir": {
            if (!fs.rmdir) throw fuseError("ENOSYS");
            await fs.rmdir(ctx, requirePath(request));
            return { type: "empty" };
        }
        case "mkdir": {
            if (!fs.mkdir) throw fuseError("ENOSYS");
            const path = requirePath(request);
            const stat = await fs.mkdir(ctx, path, request.mode ?? 0o755, request.umask ?? 0);
            return attrReply(await statOrFallback(stat, fs, ctx, path, "directory", request.mode));
        }
        case "rename": {
            if (!fs.rename) throw fuseError("ENOSYS");
            const newPath = request.newPath;
            if (!newPath) throw fuseError("EINVAL");
            await fs.rename(ctx, requirePath(request), newPath, request.flags ?? 0);
            return { type: "empty" };
        }
        case "link": {
            if (!fs.link) throw fuseError("ENOSYS");
            const newPath = request.newPath;
            if (!newPath) throw fuseError("EINVAL");
            const path = requirePath(request);
            const stat = await fs.link(ctx, path, newPath);
            return attrReply(await statOrFallback(stat, fs, ctx, newPath, "file"));
        }
        case "symlink": {
            if (!fs.symlink) throw fuseError("ENOSYS");
            const target = request.target;
            if (!target) throw fuseError("EINVAL");
            const path = requirePath(request);
            const stat = await fs.symlink(ctx, path, target);
            return attrReply(await statOrFallback(stat, fs, ctx, path, "symlink"));
        }
        case "mknod": {
            if (!fs.mknod) throw fuseError("ENOSYS");
            const path = requirePath(request);
            const stat = await fs.mknod(ctx, path, request.mode ?? 0, request.rdev ?? 0);
            return attrReply(await statOrFallback(stat, fs, ctx, path, kindFromMode(request.mode ?? 0), request.mode));
        }
        case "statfs": {
            const path = requirePath(request);
            const statfs = fs.statfs ? await fs.statfs(ctx, path) : {};
            return {
                type: "statfs",
                statfs: {
                    bsize: 4096,
                    frsize: 4096,
                    namelen: 255,
                    blocks: 0,
                    bfree: 0,
                    bavail: 0,
                    files: 0,
                    ffree: 0,
                    ...statfs,
                },
            };
        }
        case "access": {
            if (fs.access) {
                const allowed = await fs.access(ctx, requirePath(request), request.mask ?? 0);
                if (allowed === false) throw fuseError("EACCES");
            }
            return { type: "empty" };
        }
        case "fallocate": {
            if (!fs.fallocate) throw fuseError("ENOSYS");
            await fs.fallocate(
                ctx,
                request.path,
                request.fh ?? 0,
                request.mode ?? 0,
                request.offset ?? 0,
                request.length ?? request.size ?? 0,
            );
            return { type: "empty" };
        }
        case "lseek": {
            if (!fs.lseek) throw fuseError("ENOSYS");
            const offset = await fs.lseek(ctx, request.path, request.fh ?? 0, request.offset ?? 0, request.mode ?? 0);
            return { type: "offset", offset: offset ?? request.offset ?? 0 };
        }
        default:
            throw fuseError("ENOSYS");
    }
}

function requirePath(request: NativeRequest): string {
    if (!request.path) throw fuseError("EINVAL");
    return request.path;
}

function attrReply(stat: FuseStat): Reply {
    return { type: "attr", attr: normalizeStat(stat) };
}

function toBuffer(data: Uint8Array | ArrayBuffer | string | null | undefined): Buffer {
    if (data === null || data === undefined) return Buffer.alloc(0);
    if (typeof data === "string") return Buffer.from(data);
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
}

function clampWritten(written: number | undefined, length: number): number {
    if (written === undefined) return length;
    if (!Number.isFinite(written) || written < 0) return 0;
    return Math.min(Math.floor(written), length);
}

function timeMs(time: FuseTime | undefined): number | undefined {
    if (time === undefined) return undefined;
    if (time instanceof Date) return time.getTime();
    if (typeof time === "number") return time;
    return time.seconds * 1000 + time.nanoseconds / 1_000_000;
}

export function normalizeStat(stat: FuseStat): NativeStat {
    const mode = stat.mode;
    const size = stat.size ?? 0;
    const now = Date.now();
    return {
        mode,
        size,
        uid: stat.uid ?? CURRENT_UID,
        gid: stat.gid ?? CURRENT_GID,
        nlink: stat.nlink ?? (kindFromMode(mode) === "directory" ? 2 : 1),
        rdev: stat.rdev ?? 0,
        blksize: stat.blksize ?? 4096,
        blocks: stat.blocks ?? Math.ceil(size / 512),
        atime: timeMs(stat.atime) ?? now,
        mtime: timeMs(stat.mtime) ?? now,
        ctime: timeMs(stat.ctime) ?? now,
    };
}

function normalizeSetAttr(attrs: FuseSetAttr): FuseSetAttr {
    return {
        mode: attrs.mode,
        uid: attrs.uid,
        gid: attrs.gid,
        size: attrs.size,
        lockOwner: attrs.lockOwner,
        atime: timeMs(attrs.atime),
        mtime: timeMs(attrs.mtime),
        ctime: timeMs(attrs.ctime),
    };
}

function openResult(result: FuseOpenResult | null | undefined): { fh: number; flags: number } {
    let flags = 0;
    if (result?.directIO) flags |= FOPEN_DIRECT_IO;
    if (result?.keepCache) flags |= FOPEN_KEEP_CACHE;
    if (result?.nonseekable) flags |= FOPEN_NONSEEKABLE;
    return { fh: toHandle(result?.fh), flags };
}

function toHandle(value: number | undefined): number {
    if (value === undefined) return 0;
    if (!Number.isSafeInteger(value) || value < 0) {
        throw fuseError("EOVERFLOW", `文件句柄必须是安全非负整数: ${value}`);
    }
    return value;
}

export function kindFromMode(mode: number): FuseFileType {
    switch (mode & S_IFMT) {
        case FuseMode.Directory:
            return "directory";
        case FuseMode.Symlink:
            return "symlink";
        case FuseMode.Fifo:
            return "fifo";
        case FuseMode.Socket:
            return "socket";
        case FuseMode.Char:
            return "char";
        case FuseMode.Block:
            return "block";
        default:
            return "file";
    }
}

function modeForKind(kind: FuseFileType): number {
    switch (kind) {
        case "directory":
            return FuseMode.Directory | 0o755;
        case "symlink":
            return FuseMode.Symlink | 0o777;
        case "fifo":
            return FuseMode.Fifo | 0o644;
        case "socket":
            return FuseMode.Socket | 0o644;
        case "char":
            return FuseMode.Char | 0o644;
        case "block":
            return FuseMode.Block | 0o644;
        default:
            return FuseMode.File | 0o644;
    }
}

async function safeGetattr(fs: FuseFileSystem, ctx: FuseContext, path: string): Promise<FuseStat | null> {
    try {
        return await fs.getattr(ctx, path);
    } catch {
        return null;
    }
}

async function statOrFallback(
    stat: FuseStat | null | undefined,
    fs: FuseFileSystem,
    ctx: FuseContext,
    path: string,
    kind: FuseFileType,
    mode?: number,
): Promise<FuseStat> {
    if (stat) {
        if ((stat.mode & S_IFMT) !== 0) return stat;
        return { ...stat, mode: (modeForKind(kind) & S_IFMT) | (stat.mode & 0o7777) };
    }
    const queried = await safeGetattr(fs, ctx, path);
    if (queried) return queried;
    if (mode !== undefined && (mode & S_IFMT) !== 0) {
        return { mode };
    }
    if (mode !== undefined) {
        return { mode: (modeForKind(kind) & S_IFMT) | (mode & 0o7777) };
    }
    return { mode: modeForKind(kind) };
}

async function resolveEntries(
    fs: FuseFileSystem,
    ctx: FuseContext,
    path: string,
    list: Array<string | FuseDirEntry>,
    plus: boolean,
): Promise<NativeDirEntry[]> {
    const parent = parentPath(path);
    const selfStat = (await safeGetattr(fs, ctx, path)) ?? { mode: FuseMode.Directory | 0o755 };
    const parentStat = (await safeGetattr(fs, ctx, parent)) ?? { mode: FuseMode.Directory | 0o755 };
    const entries: NativeDirEntry[] = [
        { name: ".", kind: "directory", attr: normalizeStat(selfStat) },
        { name: "..", kind: "directory", attr: normalizeStat(parentStat) },
    ];

    for (const item of list) {
        const entry: FuseDirEntry = typeof item === "string" ? { name: item } : item;
        if (!entry.name || entry.name === "." || entry.name === ".." || entry.name.includes("/")) {
            continue;
        }
        let stat = entry.stat;
        let kind = entry.kind;
        if (!stat && (plus || !kind)) {
            stat = (await safeGetattr(fs, ctx, joinPath(path, entry.name))) ?? undefined;
        }
        kind ??= stat ? kindFromMode(stat.mode) : "file";
        entries.push({
            name: entry.name,
            kind,
            attr: stat ? normalizeStat(stat) : plus ? normalizeStat({ mode: modeForKind(kind) }) : undefined,
        });
    }

    return entries;
}

function joinPath(parent: string, name: string): string {
    return parent === "/" ? `/${name}` : `${parent}/${name}`;
}

function parentPath(path: string): string {
    if (path === "/") return "/";
    const index = path.lastIndexOf("/");
    return index <= 0 ? "/" : path.slice(0, index);
}

/** 供调试输出使用：把 errno 数字转成名字。 */
export function describeErrno(errno: number): string {
    return errnoName(errno) ?? String(errno);
}
