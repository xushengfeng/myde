/**
 * 把一组“本地目录 → 远端路径”的导出合成一个虚拟文件系统。
 *
 * 路径按最长前缀匹配，和 mount 一样叠加：`/` 可以整体导出，`/photos` 再叠在
 * 它上面时优先走 `/photos`。中间的合成目录只能浏览，不能创建/删除。
 */

import type { FsEntry, FsProvider, FsSetAttr, FsStat, FsStatfs } from "../../../src/connect/app";
import { FsError, normalizeFsPath } from "../../../src/connect/app";
import type { NativeFsRoot, NativeFsStat } from "../../../src/sys_api/nativefs";

const O_WRITE = 0o3;
const W_OK = 2;

export interface ShareExport {
    /** 本机目录，绝对路径 */
    localPath: string;
    /** 对端看到的虚拟路径，`/` 表示设备根 */
    remotePath: string;
    writable: boolean;
}

interface Mount {
    at: string;
    source: NativeFsRoot;
    writable: boolean;
}

interface Mounted {
    mount: Mount;
    rel: string;
}

function fail(code: string, message?: string): never {
    throw new FsError(code, message);
}

function syntheticDir(): FsStat {
    return {
        kind: "directory",
        mode: 0o040555,
        size: 0,
        mtimeMs: 0,
        atimeMs: 0,
        ctimeMs: 0,
        nlink: 2,
        ino: 0,
        blocks: 0,
        blksize: 4096,
        rdev: 0,
    };
}

function toFsStat(stat: NativeFsStat, writable: boolean): FsStat {
    return {
        kind: stat.kind === "directory" ? "directory" : stat.kind === "file" ? "file" : "other",
        mode: writable ? stat.mode : stat.mode & ~0o222,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        atimeMs: stat.atimeMs,
        ctimeMs: stat.ctimeMs,
        nlink: stat.nlink,
        ino: stat.ino,
        blocks: stat.blocks,
        blksize: stat.blksize,
        rdev: stat.rdev,
    };
}

function writeRequested(flags: number): boolean {
    return (flags & O_WRITE) !== 0;
}

export class OverlayShareFs implements FsProvider {
    private mounts?: Promise<Mount[]>;
    private readonly handles = new Map<number, { mount: Mount; sourceFh: number; path: string }>();
    private nextHandle = 1;
    private disposed = false;

    constructor(
        private readonly op: {
            nativefs: { root(path: string): Promise<NativeFsRoot> };
            exports: () => ShareExport[];
            onError?: (item: ShareExport, error: unknown) => void;
        },
    ) {}

    async stat(path: string): Promise<FsStat | null> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (matched) {
            const stat = await matched.mount.source.stat(matched.rel);
            return stat ? toFsStat(stat, matched.mount.writable) : null;
        }
        return this.existsSynthetic(mounts, path) ? syntheticDir() : null;
    }

    async list(path: string): Promise<FsEntry[]> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        const entries = new Map<string, FsEntry>();
        if (matched) {
            const stat = await matched.mount.source.stat(matched.rel);
            if (!stat) return fail("ENOENT");
            if (stat.kind !== "directory") return fail("ENOTDIR");
            for (const entry of await matched.mount.source.list(matched.rel)) {
                entries.set(entry.name, {
                    name: entry.name,
                    stat: toFsStat(entry.stat, matched.mount.writable),
                });
            }
        }
        for (const [name, mount] of this.childMounts(mounts, path)) {
            const stat = await mount.source.stat("").catch(() => null);
            entries.set(name, {
                name,
                stat: stat ? toFsStat(stat, mount.writable) : syntheticDir(),
            });
        }
        if (!matched && entries.size === 0 && !this.existsSynthetic(mounts, path)) return fail("ENOENT");
        return [...entries.values()];
    }

    async open(path: string, flags: number, mode?: number): Promise<{ fh: number; stat?: FsStat }> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (!matched) {
            return this.existsSynthetic(mounts, path) ? fail("EISDIR") : fail("ENOENT");
        }
        if (writeRequested(flags) && !matched.mount.writable) return fail("EROFS");
        const stat = await matched.mount.source.stat(matched.rel);
        if (!stat) return fail("ENOENT");
        if (stat.kind === "directory") return fail("EISDIR");
        const sourceFh = await matched.mount.source.open(matched.rel, flags, mode);
        return { fh: this.track(matched.mount, sourceFh, path), stat: toFsStat(stat, matched.mount.writable) };
    }

    async read(fh: number, offset: number, size: number): Promise<Uint8Array> {
        const handle = this.handles.get(fh);
        if (!handle) return fail("EBADF");
        return await handle.mount.source.read(handle.sourceFh, offset, size);
    }

    async write(fh: number, offset: number, data: Uint8Array): Promise<number> {
        const handle = this.handles.get(fh);
        if (!handle) return fail("EBADF");
        if (!handle.mount.writable) return fail("EROFS");
        return await handle.mount.source.write(handle.sourceFh, offset, data);
    }

    async fsync(fh: number, datasync: boolean): Promise<void> {
        const handle = this.handles.get(fh);
        if (!handle) return fail("EBADF");
        await handle.mount.source.fsync(handle.sourceFh, datasync);
    }

    async release(fh: number): Promise<void> {
        const handle = this.handles.get(fh);
        if (!handle) return;
        this.handles.delete(fh);
        await handle.mount.source.close(handle.sourceFh);
    }

    async create(path: string, mode: number, flags: number): Promise<{ fh: number; stat: FsStat }> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (!matched) return fail(this.existsSynthetic(mounts, path) ? "EEXIST" : "EROFS");
        if (!matched.mount.writable) return fail("EROFS");
        const created = await matched.mount.source.create(matched.rel, mode, flags);
        return {
            fh: this.track(matched.mount, created.fh, path),
            stat: toFsStat(created.stat, matched.mount.writable),
        };
    }

    async mkdir(path: string, mode: number): Promise<FsStat> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (!matched) return fail(this.existsSynthetic(mounts, path) ? "EEXIST" : "EROFS");
        if (path === matched.mount.at) return fail("EEXIST");
        if (!matched.mount.writable) return fail("EROFS");
        return toFsStat(await matched.mount.source.mkdir(matched.rel, mode), matched.mount.writable);
    }

    async unlink(path: string): Promise<void> {
        return await this.remove(path, false);
    }

    async rmdir(path: string): Promise<void> {
        return await this.remove(path, true);
    }

    async rename(from: string, to: string): Promise<void> {
        from = normalizeFsPath(from);
        to = normalizeFsPath(to);
        const mounts = await this.load();
        const source = this.match(mounts, from);
        const target = this.match(mounts, to);
        if ((source && from === source.mount.at) || (target && to === target.mount.at)) return fail("EBUSY");
        if (!source) return fail(this.existsSynthetic(mounts, from) ? "EBUSY" : "ENOENT");
        if (!target || target.mount !== source.mount) return fail("EXDEV");
        if (!source.mount.writable) return fail("EROFS");
        await source.mount.source.rename(source.rel, target.rel);
    }

    async setattr(path: string, attrs: FsSetAttr): Promise<FsStat | null> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (!matched) {
            if (!this.existsSynthetic(mounts, path)) return null;
            if (attrs.mode !== undefined || attrs.size !== undefined) return fail("EROFS");
            return syntheticDir();
        }
        if (!matched.mount.writable) {
            const touches =
                attrs.mode !== undefined ||
                attrs.size !== undefined ||
                attrs.atimeMs !== undefined ||
                attrs.mtimeMs !== undefined;
            if (touches) return fail("EROFS");
            const stat = await matched.mount.source.stat(matched.rel);
            return stat ? toFsStat(stat, false) : null;
        }
        if (attrs.size !== undefined) await matched.mount.source.truncate(matched.rel, attrs.size);
        if (attrs.mode !== undefined) await matched.mount.source.chmod(matched.rel, attrs.mode);
        if (attrs.atimeMs !== undefined || attrs.mtimeMs !== undefined) {
            await matched.mount.source.utimes(matched.rel, attrs.atimeMs ?? null, attrs.mtimeMs ?? null);
        }
        const stat = await matched.mount.source.stat(matched.rel);
        return stat ? toFsStat(stat, matched.mount.writable) : null;
    }

    async access(path: string, mask: number): Promise<boolean> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (matched) {
            if ((mask & W_OK) !== 0 && !matched.mount.writable) return false;
            return await matched.mount.source.access(matched.rel, mask);
        }
        if (!this.existsSynthetic(mounts, path)) return false;
        return (mask & W_OK) === 0;
    }

    async statfs(): Promise<FsStatfs> {
        return {
            blocks: 1 << 30,
            bfree: 1 << 29,
            bavail: 1 << 29,
            files: 1 << 20,
            ffree: 1 << 19,
            bsize: 4096,
            namelen: 255,
            frsize: 4096,
        };
    }

    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        const handles = [...this.handles.values()];
        this.handles.clear();
        await Promise.allSettled(handles.map((handle) => handle.mount.source.close(handle.sourceFh)));
        const mounts = await (this.mounts ?? Promise.resolve([]));
        await Promise.allSettled(mounts.map((mount) => mount.source.dispose()));
    }

    private track(mount: Mount, sourceFh: number, path: string): number {
        const fh = this.nextHandle++;
        this.handles.set(fh, { mount, sourceFh, path });
        return fh;
    }

    private async remove(path: string, directory: boolean): Promise<void> {
        path = normalizeFsPath(path);
        const mounts = await this.load();
        const matched = this.match(mounts, path);
        if (!matched) return fail(this.existsSynthetic(mounts, path) ? "EBUSY" : "ENOENT");
        if (path === matched.mount.at) return fail("EBUSY");
        if (!matched.mount.writable) return fail("EROFS");
        if (directory) await matched.mount.source.rmdir(matched.rel);
        else await matched.mount.source.unlink(matched.rel);
    }

    private load(): Promise<Mount[]> {
        this.mounts ??= this.build();
        return this.mounts;
    }

    private async build(): Promise<Mount[]> {
        const exports = this.op.exports();
        const byPath = new Map<string, Mount>();
        for (const item of exports) {
            try {
                const at = normalizeFsPath(item.remotePath || "/");
                if (byPath.has(at)) continue;
                const source = await this.op.nativefs.root(item.localPath);
                byPath.set(at, { at, source, writable: item.writable });
            } catch (error) {
                this.op.onError?.(item, error);
            }
        }
        return [...byPath.values()].sort((a, b) => b.at.length - a.at.length);
    }

    private match(mounts: Mount[], path: string): Mounted | undefined {
        for (const mount of mounts) {
            if (mount.at === "/") {
                return { mount, rel: path === "/" ? "" : path.slice(1) };
            }
            if (path === mount.at) return { mount, rel: "" };
            if (path.startsWith(`${mount.at}/`)) return { mount, rel: path.slice(mount.at.length + 1) };
        }
        return undefined;
    }

    private existsSynthetic(mounts: Mount[], path: string): boolean {
        if (path === "/") return true;
        const prefix = `${path}/`;
        return mounts.some((mount) => mount.at.startsWith(prefix));
    }

    private childMounts(mounts: Mount[], path: string): Map<string, Mount> {
        const prefix = path === "/" ? "/" : `${path}/`;
        const children = new Map<string, Mount>();
        for (const mount of mounts) {
            if (!mount.at.startsWith(prefix)) continue;
            const name = mount.at.slice(prefix.length).split("/")[0];
            if (!name) continue;
            const existing = children.get(name);
            if (!existing || mount.at.length < existing.at.length) children.set(name, mount);
        }
        return children;
    }
}
