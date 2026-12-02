import type { Stats } from "node:fs";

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

    entries.sort((a, b) => {
        const aDir = effectiveKind(a) === "directory";
        const bDir = effectiveKind(b) === "directory";
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
    });

    return { path: dir, entries };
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
 * `list` 列出目录项和元数据；`readImage` 只读取图片文件并转成 data URL，
 * 不提供读取其他文件内容的接口。路径支持绝对路径和 `~`。
 *
 * `namespace(name)` 返回该桌面自己的可写目录，用于保存日志等私有数据。
 */
export class nativefs {
    private namespaces = new Map<string, NativeFsNamespace>();

    constructor(private readonly env: Record<string, string | undefined> = process.env) {}

    async list(dirPath?: string, opts?: NativeFsListOptions): Promise<NativeFsListResult> {
        return await listDir(resolveDir(dirPath), opts?.showHidden ?? false);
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
