import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";

const fs = require("node:fs") as typeof import("node:fs");
const fsp = require("node:fs/promises") as typeof import("node:fs/promises");
const os = require("node:os") as typeof import("node:os");
const path = require("node:path") as typeof import("node:path");

import { mimeOfPath } from "../utils/mime";

export type NativeFsFileKind = "file" | "directory" | "symlink" | "other";

export interface NativeFsEntry {
    name: string;
    /** 绝对路径 */
    path: string;
    kind: NativeFsFileKind;
    /** 符号链接指向的对象类型；普通文件不填 */
    targetKind?: NativeFsFileKind;
    size: number;
    /** 毫秒时间戳 */
    mtime: number;
    hidden: boolean;
    mime: string;
}

export interface NativeFsListOptions {
    showHidden?: boolean;
}

export interface NativeFsReadImageOptions {
    /** 图片文件大小上限，默认 32MB */
    maxBytes?: number;
}

export interface NativeFsListResult {
    /** 解析 `~` 后的绝对路径 */
    path: string;
    entries: NativeFsEntry[];
}

export interface NativeFsStat {
    kind: NativeFsFileKind;
    /** 完整 POSIX mode，含文件类型位 */
    mode: number;
    size: number;
    /** 毫秒时间戳 */
    mtimeMs: number;
    atimeMs: number;
    ctimeMs: number;
    nlink: number;
    ino: number;
    blocks: number;
    blksize: number;
    rdev: number;
}

export interface NativeFsRootEntry {
    name: string;
    stat: NativeFsStat;
}

export interface NativeFsStatfs {
    blocks: number;
    bfree: number;
    bavail: number;
    files: number;
    ffree: number;
    bsize: number;
    namelen: number;
    frsize: number;
}

/**
 * 一个受限到固定根目录的文件句柄。
 *
 * 所有路径都是相对根目录的路径，`""` 表示根目录。符号链接会被跟随；
 * 解析后落在根目录外的链接按不存在处理，避免共享出去的目录通过链接泄漏。
 * 读写走 `open` 返回的句柄，避免每次 IO 都重新打开文件。
 */
export interface NativeFsRoot {
    /** `realpath` 之后的根目录 */
    readonly root: string;
    /** 查询属性；不存在返回 null */
    stat(rel?: string): Promise<NativeFsStat | null>;
    list(rel?: string, opts?: NativeFsListOptions): Promise<NativeFsRootEntry[]>;
    /** 打开文件；返回句柄，`flags` 是 Linux open(2) 的数字 flags */
    open(rel: string, flags: number, mode?: number): Promise<number>;
    read(fh: number, offset: number, length: number): Promise<Uint8Array>;
    write(fh: number, offset: number, data: Uint8Array): Promise<number>;
    fsync(fh: number, datasync?: boolean): Promise<void>;
    close(fh: number): Promise<void>;
    create(rel: string, mode: number, flags: number): Promise<{ fh: number; stat: NativeFsStat }>;
    truncate(rel: string, size: number): Promise<void>;
    mkdir(rel: string, mode?: number): Promise<NativeFsStat>;
    unlink(rel: string): Promise<void>;
    rmdir(rel: string): Promise<void>;
    rename(from: string, to: string): Promise<void>;
    chmod(rel: string, mode: number): Promise<void>;
    utimes(rel: string, atimeMs: number | null, mtimeMs: number | null): Promise<void>;
    access(rel: string, mode?: number): Promise<boolean>;
    statfs(): Promise<NativeFsStatfs>;
    /** 关闭所有还打开着的句柄 */
    dispose(): Promise<void>;
}

/**
 * 桌面自己的可写命名空间。
 *
 * 路径固定在各桌面自己的状态目录下，不能读写命名空间以外的文件。
 * 文件路径必须是相对路径，`writeText` 用临时文件 + rename 原子替换。
 */
export interface NativeFsNamespace {
    /** 命名空间名，如 `official` */
    readonly name: string;
    /** 命名空间根目录，绝对路径 */
    readonly root: string;

    /** 读文本；文件不存在返回 null */
    readText(file: string): Promise<string | null>;
    /** 覆盖写文本；自动创建父目录，原子替换 */
    writeText(file: string, text: string): Promise<void>;
    /** 追加文本；自动创建父目录 */
    appendText(file: string, text: string): Promise<void>;
    /** 列目录，`dir` 相对命名空间根 */
    list(dir?: string, opts?: NativeFsListOptions): Promise<NativeFsListResult>;
    /** 删除文件；不存在时忽略 */
    remove(file: string): Promise<void>;
}

function homeDir(): string {
    return os.homedir() || process.env.HOME || "/";
}

function stateHome(env: Record<string, string | undefined>): string {
    return env.XDG_STATE_HOME || path.join(homeDir(), ".local", "state");
}

function resolvePath(input: string | undefined, fallback: string): string {
    let p = input?.trim() || fallback;
    if (p === "~") p = homeDir();
    else if (p.startsWith("~/")) p = path.join(homeDir(), p.slice(2));
    if (p.includes("\0")) throw new Error("路径包含 NUL");
    if (!path.isAbsolute(p)) throw new Error(`需要绝对路径: ${p}`);
    return path.normalize(p);
}

function resolveDir(input: string | undefined): string {
    return resolvePath(input, "~");
}

const NAMESPACE_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function namespaceDir(name: string, env: Record<string, string | undefined>): string {
    if (!NAMESPACE_NAME.test(name)) throw new Error(`无效的命名空间: ${name}`);
    return path.join(stateHome(env), "myde", name);
}

function resolveNamespacePath(root: string, input: string | undefined, allowEmpty: boolean): string {
    const raw = input?.trim() ?? "";
    if (raw.includes("\0")) throw new Error("路径包含 NUL");
    if (path.isAbsolute(raw)) throw new Error(`命名空间路径必须相对: ${raw}`);
    const full = path.resolve(root, raw);
    if (full !== root && !full.startsWith(root + path.sep)) {
        throw new Error(`路径越界: ${raw}`);
    }
    if (!allowEmpty && full === root) throw new Error("需要文件路径");
    return full;
}

function kindOf(stats: { isSymbolicLink(): boolean; isDirectory(): boolean; isFile(): boolean }): NativeFsFileKind {
    if (stats.isSymbolicLink()) return "symlink";
    if (stats.isDirectory()) return "directory";
    if (stats.isFile()) return "file";
    return "other";
}

function effectiveKind(entry: NativeFsEntry): NativeFsFileKind {
    return entry.targetKind ?? entry.kind;
}

function sortEntries(entries: NativeFsEntry[]): void {
    entries.sort((a, b) => {
        const aDir = effectiveKind(a) === "directory";
        const bDir = effectiveKind(b) === "directory";
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });
}

async function listDir(dir: string, showHidden: boolean): Promise<NativeFsListResult> {
    const dirents = await fsp.readdir(dir, { withFileTypes: true });
    const entries: NativeFsEntry[] = [];

    for (const dirent of dirents) {
        if (!showHidden && dirent.name.startsWith(".")) continue;
        const fullPath = path.join(dir, dirent.name);
        const kind = kindOf(dirent);
        let targetKind: NativeFsFileKind | undefined;
        if (kind === "symlink") {
            try {
                targetKind = kindOf(await fsp.stat(fullPath));
            } catch {
                // 断开的符号链接：保留链接本身，targetKind 留空
            }
        }
        let lstat: Stats | undefined;
        try {
            lstat = await fsp.lstat(fullPath);
        } catch {
            // 读取过程中被删除：仍返回名称，元数据给 0
        }
        entries.push({
            name: dirent.name,
            path: fullPath,
            kind,
            targetKind,
            size: lstat?.size ?? 0,
            mtime: lstat?.mtimeMs ?? 0,
            hidden: dirent.name.startsWith("."),
            mime: mimeOfPath(fullPath, targetKind ?? kind),
        });
    }

    sortEntries(entries);
    return { path: dir, entries };
}

function errorWithCode(code: string, message?: string): NodeJS.ErrnoException {
    return Object.assign(new Error(message ?? code), { code });
}

function insideRoot(root: string, full: string): boolean {
    if (full === root) return true;
    return full.startsWith(root === path.sep ? path.sep : root + path.sep);
}

function statOf(stats: Stats): NativeFsStat {
    return {
        kind: kindOf(stats),
        mode: stats.mode,
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        atimeMs: stats.atimeMs,
        ctimeMs: stats.ctimeMs,
        nlink: stats.nlink,
        ino: stats.ino,
        blocks: stats.blocks,
        blksize: stats.blksize,
        rdev: stats.rdev,
    };
}

class nativefsRoot implements NativeFsRoot {
    readonly root: string;
    private readonly handles = new Map<number, FileHandle>();
    private nextHandle = 1;

    constructor(root: string) {
        this.root = root;
    }

    private full(rel: string | undefined): string {
        const raw = rel?.trim() ?? "";
        if (raw.includes("\0")) throw errorWithCode("EINVAL", "路径包含 NUL");
        if (path.isAbsolute(raw)) throw errorWithCode("EACCES", `需要相对路径: ${raw}`);
        const full = path.resolve(this.root, raw);
        if (!insideRoot(this.root, full)) throw errorWithCode("EACCES", `路径越界: ${raw}`);
        return full;
    }

    /** 解析到根目录内的真实路径；链接逃逸按不存在处理。 */
    private async real(rel: string | undefined): Promise<string> {
        const real = await fsp.realpath(this.full(rel));
        if (!insideRoot(this.root, real)) throw errorWithCode("ENOENT", `路径越界: ${rel ?? ""}`);
        return real;
    }

    /** 解析父目录到根目录内，返回真实父目录和最后一段名字。 */
    private async parent(rel: string | undefined): Promise<{ dir: string; name: string; full: string }> {
        const full = this.full(rel);
        const name = path.basename(full);
        if (!name || full === this.root) throw errorWithCode("EBUSY", "不能操作共享根目录");
        const dir = await fsp.realpath(path.dirname(full));
        if (!insideRoot(this.root, dir)) throw errorWithCode("EACCES", `路径越界: ${rel ?? ""}`);
        return { dir, name, full: path.join(dir, name) };
    }

    private addHandle(handle: FileHandle): number {
        const fh = this.nextHandle++;
        this.handles.set(fh, handle);
        return fh;
    }

    private handleOf(fh: number): FileHandle {
        const handle = this.handles.get(fh);
        if (!handle) throw errorWithCode("EBADF", `无效句柄: ${fh}`);
        return handle;
    }

    async stat(rel?: string): Promise<NativeFsStat | null> {
        try {
            return statOf(await fsp.stat(await this.real(rel)));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
        }
    }

    async list(rel?: string, opts?: NativeFsListOptions): Promise<NativeFsRootEntry[]> {
        const showHidden = opts?.showHidden ?? true;
        const dir = await this.real(rel);
        const stats = await fsp.stat(dir);
        if (!stats.isDirectory()) throw errorWithCode("ENOTDIR", `不是目录: ${rel ?? "/"}`);
        const dirents = await fsp.readdir(dir, { withFileTypes: true });
        const entries: NativeFsRootEntry[] = [];
        for (const dirent of dirents) {
            if (!showHidden && dirent.name.startsWith(".")) continue;
            const fullPath = path.join(dir, dirent.name);
            let target: string;
            try {
                target = await fsp.realpath(fullPath);
            } catch {
                continue; // 断开的链接
            }
            if (!insideRoot(this.root, target)) continue; // 逃逸的链接
            try {
                entries.push({ name: dirent.name, stat: statOf(await fsp.stat(target)) });
            } catch {
                // 读取过程中被删除
            }
        }
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
        return entries;
    }

    async open(rel: string, flags: number, mode?: number): Promise<number> {
        const handle = await fsp.open(await this.real(rel), flags, mode);
        return this.addHandle(handle);
    }

    async read(fh: number, offset: number, length: number): Promise<Uint8Array> {
        if (length <= 0) return new Uint8Array(0);
        const buffer = Buffer.allocUnsafe(length);
        const { bytesRead } = await this.handleOf(fh).read(buffer, 0, length, offset);
        return new Uint8Array(buffer.subarray(0, bytesRead));
    }

    async write(fh: number, offset: number, data: Uint8Array): Promise<number> {
        const { bytesWritten } = await this.handleOf(fh).write(data, 0, data.length, offset);
        return bytesWritten;
    }

    async fsync(fh: number, datasync = false): Promise<void> {
        const handle = this.handleOf(fh);
        if (datasync) await handle.datasync();
        else await handle.sync();
    }

    async close(fh: number): Promise<void> {
        const handle = this.handles.get(fh);
        if (!handle) return;
        this.handles.delete(fh);
        await handle.close();
    }

    async create(rel: string, mode: number, flags: number): Promise<{ fh: number; stat: NativeFsStat }> {
        const { full } = await this.parent(rel);
        // O_NOFOLLOW：已存在同名符号链接时直接失败，不能顺着链接写到根目录外
        const handle = await fsp.open(full, flags | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, mode);
        try {
            return { fh: this.addHandle(handle), stat: statOf(await handle.stat()) };
        } catch (error) {
            await handle.close();
            throw error;
        }
    }

    async truncate(rel: string, size: number): Promise<void> {
        await fsp.truncate(await this.real(rel), size);
    }

    async mkdir(rel: string, mode = 0o755): Promise<NativeFsStat> {
        const { full } = await this.parent(rel);
        await fsp.mkdir(full, mode);
        return statOf(await fsp.stat(full));
    }

    async unlink(rel: string): Promise<void> {
        const { full } = await this.parent(rel);
        await fsp.unlink(full);
    }

    async rmdir(rel: string): Promise<void> {
        const { full } = await this.parent(rel);
        await fsp.rmdir(full);
    }

    async rename(from: string, to: string): Promise<void> {
        const source = await this.parent(from);
        const target = await this.parent(to);
        await fsp.rename(source.full, target.full);
    }

    async chmod(rel: string, mode: number): Promise<void> {
        await fsp.chmod(await this.real(rel), mode);
    }

    async utimes(rel: string, atimeMs: number | null, mtimeMs: number | null): Promise<void> {
        const real = await this.real(rel);
        const stats = await fsp.stat(real);
        await fsp.utimes(
            real,
            atimeMs == null ? stats.atime : new Date(atimeMs),
            mtimeMs == null ? stats.mtime : new Date(mtimeMs),
        );
    }

    async access(rel: string, mode = fs.constants.F_OK): Promise<boolean> {
        try {
            await fsp.access(await this.real(rel), mode);
            return true;
        } catch {
            return false;
        }
    }

    async statfs(): Promise<NativeFsStatfs> {
        const stats = await fsp.statfs(this.root);
        return {
            blocks: stats.blocks,
            bfree: stats.bfree,
            bavail: stats.bavail,
            files: stats.files,
            ffree: stats.ffree,
            bsize: stats.bsize,
            namelen: 255,
            frsize: stats.bsize,
        };
    }

    async dispose(): Promise<void> {
        const handles = [...this.handles.values()];
        this.handles.clear();
        await Promise.allSettled(handles.map((handle) => handle.close()));
    }
}

class nativefsNamespace implements NativeFsNamespace {
    readonly root: string;

    constructor(
        readonly name: string,
        env: Record<string, string | undefined>,
    ) {
        this.root = namespaceDir(name, env);
    }

    async readText(file: string): Promise<string | null> {
        const fullPath = resolveNamespacePath(this.root, file, false);
        try {
            return await fsp.readFile(fullPath, "utf8");
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
        }
    }

    async writeText(file: string, text: string): Promise<void> {
        const fullPath = resolveNamespacePath(this.root, file, false);
        const dir = path.dirname(fullPath);
        await fsp.mkdir(dir, { recursive: true });
        const temp = path.join(dir, `.${path.basename(fullPath)}.${process.pid}.${Date.now()}.tmp`);
        try {
            await fsp.writeFile(temp, text, "utf8");
            await fsp.rename(temp, fullPath);
        } catch (error) {
            await fsp.unlink(temp).catch(() => undefined);
            throw error;
        }
    }

    async appendText(file: string, text: string): Promise<void> {
        const fullPath = resolveNamespacePath(this.root, file, false);
        await fsp.mkdir(path.dirname(fullPath), { recursive: true });
        await fsp.appendFile(fullPath, text, "utf8");
    }

    async list(dirPath?: string, opts?: NativeFsListOptions): Promise<NativeFsListResult> {
        const dir = resolveNamespacePath(this.root, dirPath, true);
        return await listDir(dir, opts?.showHidden ?? false);
    }

    async remove(file: string): Promise<void> {
        const fullPath = resolveNamespacePath(this.root, file, false);
        try {
            await fsp.unlink(fullPath);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            throw error;
        }
    }
}

/**
 * 桌面可用的原生文件系统接口。
 *
 * `list` 列出目录项和元数据；`readImage` 只读取图片文件并转成 data URL。
 * 路径支持绝对路径和 `~`。
 *
 * `root(path)` 返回一个只能访问该目录（含子目录）的受限句柄，用于共享目录等
 * 需要读写文件内容的场景；符号链接解析到目录外时按不存在处理。
 *
 * `namespace(name)` 返回该桌面自己的可写目录，用于保存日志等私有数据。
 */
export class nativefs {
    private namespaces = new Map<string, NativeFsNamespace>();

    constructor(private readonly env: Record<string, string | undefined> = process.env) {}

    async list(dirPath?: string, opts?: NativeFsListOptions): Promise<NativeFsListResult> {
        return await listDir(resolveDir(dirPath), opts?.showHidden ?? false);
    }

    /** 打开一个受限到 `dirPath` 的目录句柄；目录必须存在。 */
    async root(dirPath: string): Promise<NativeFsRoot> {
        const real = await fsp.realpath(resolveDir(dirPath));
        const stats = await fsp.stat(real);
        if (!stats.isDirectory()) throw new Error(`不是目录: ${real}`);
        return new nativefsRoot(real);
    }

    /**
     * 读取图片文件并返回 data URL，供桌面壁纸等只需要图片内容的场景使用。
     * 只接受 `image/*`，且大小不超过 `maxBytes`（默认 32MB）。
     */
    async readImage(filePath: string, opts?: NativeFsReadImageOptions): Promise<string> {
        const file = resolvePath(filePath, "");
        const stats = await fsp.stat(file);
        if (!stats.isFile()) throw new Error(`不是文件: ${file}`);
        const maxBytes = opts?.maxBytes ?? 32 * 1024 * 1024;
        if (stats.size > maxBytes) {
            throw new Error(`图片超过 ${Math.round(maxBytes / 1024 / 1024)} MB`);
        }
        const mime = mimeOfPath(file, "file");
        if (!mime.startsWith("image/")) throw new Error(`不是图片文件: ${file}`);
        const data = await fsp.readFile(file);
        return `data:${mime};base64,${data.toString("base64")}`;
    }

    /** 取一个命名空间；同名重复调用返回同一个对象 */
    namespace(name: string): NativeFsNamespace {
        let space = this.namespaces.get(name);
        if (!space) {
            space = new nativefsNamespace(name, this.env);
            this.namespaces.set(name, space);
        }
        return space;
    }
}
