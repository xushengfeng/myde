/**
 * 官方桌面的设备文件树。
 *
 * 一个固定挂载点下按设备 id 分目录，每个设备目录是对方通过 connect 暴露的
 * 虚拟文件系统；本机自己的导出由 `share_fs.ts` 合成后响应对方的请求。
 */

import type { AppClient, FsSetAttr, FsStat } from "../../../src/connect/app";
import { FsError, fsCodeOf } from "../../../src/connect/app";
import type { Connect } from "../../../src/connect/connect";
import type { DesktopApi } from "../../../src/desktop-api";
import type {
    FuseDirEntry,
    FuseErrnoName,
    FuseFileSystem,
    FuseFileType,
    FuseSetAttr,
    FuseStat,
    FuseStatfs,
    FuseTime,
    FuseVolume,
} from "../../../src/sys_api/fuse";
import { OverlayShareFs, type ShareExport } from "./share_fs";

type FuseApi = DesktopApi["MSysApi"]["fuse"];
type NativeFs = DesktopApi["MSysApi"]["nativefs"];

const DEVICE_ID = /^[A-Za-z0-9._-]+$/;
const W_OK = 2;

function syntheticStat(): FuseStat {
    return { mode: 0o040555, size: 0, nlink: 2, mtime: 0, atime: 0, ctime: 0 };
}

function toFuseStat(stat: FsStat): FuseStat {
    return {
        mode: stat.mode,
        size: stat.size,
        nlink: stat.nlink,
        mtime: stat.mtimeMs,
        atime: stat.atimeMs,
        ctime: stat.ctimeMs,
        blocks: stat.blocks,
        blksize: stat.blksize,
        rdev: stat.rdev,
    };
}

function toFuseKind(stat: FsStat): FuseFileType {
    return stat.kind === "directory" ? "directory" : "file";
}

function timeMs(time: FuseTime | undefined): number | undefined {
    if (time === undefined) return undefined;
    if (time instanceof Date) return time.getTime();
    if (typeof time === "number") return time;
    return time.seconds * 1000 + time.nanoseconds / 1_000_000;
}

function splitDevicePath(path: string): { deviceId?: string; inner: string } {
    if (path === "/") return { inner: "/" };
    const body = path.replace(/^\/+/, "");
    const index = body.indexOf("/");
    const deviceId = index === -1 ? body : body.slice(0, index);
    const inner = index === -1 ? "/" : body.slice(index);
    return { deviceId, inner };
}

export class DeviceTree implements FuseFileSystem {
    private readonly handles = new Map<number, { deviceId: string; remoteFh: number; path: string }>();
    private nextHandle = 1;

    constructor(
        private readonly op: {
            connect: Connect;
            app: AppClient;
            fuse: FuseApi;
        },
    ) {}

    getattr(_ctx: unknown, path: string): Promise<FuseStat | null> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return syntheticStat();
            this.requireDevice(deviceId);
            const stat = await this.op.app.fs.client.stat(deviceId, inner);
            return stat ? toFuseStat(stat) : null;
        });
    }

    readdir(_ctx: unknown, path: string): Promise<FuseDirEntry[]> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) {
                return this.op.connect
                    .getConnections()
                    .filter((connection) => DEVICE_ID.test(connection.targetId))
                    .map((connection) => ({
                        name: connection.targetId,
                        kind: "directory" as const,
                        stat: syntheticStat(),
                    }));
            }
            this.requireDevice(deviceId);
            const entries = await this.op.app.fs.client.list(deviceId, inner);
            return entries.map((entry) => ({
                name: entry.name,
                kind: toFuseKind(entry.stat),
                stat: toFuseStat(entry.stat),
            }));
        });
    }

    open(_ctx: unknown, path: string, flags: number): Promise<{ fh: number }> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return this.fail("EISDIR");
            this.requireDevice(deviceId);
            const opened = await this.op.app.fs.client.open(deviceId, inner, flags);
            const fh = this.nextHandle++;
            this.handles.set(fh, { deviceId, remoteFh: opened.fh, path: inner });
            return { fh };
        });
    }

    read(_ctx: unknown, _path: string | undefined, fh: number, offset: number, size: number): Promise<Uint8Array> {
        return this.guard(async () => {
            const handle = this.handles.get(fh);
            if (!handle) return this.fail("EBADF");
            this.requireDevice(handle.deviceId);
            return await this.op.app.fs.client.read(handle.deviceId, handle.remoteFh, offset, size);
        });
    }

    write(_ctx: unknown, _path: string | undefined, fh: number, offset: number, data: Uint8Array): Promise<number> {
        return this.guard(async () => {
            const handle = this.handles.get(fh);
            if (!handle) return this.fail("EBADF");
            this.requireDevice(handle.deviceId);
            return await this.op.app.fs.client.write(handle.deviceId, handle.remoteFh, offset, data);
        });
    }

    fsync(_ctx: unknown, _path: string | undefined, fh: number, datasync: boolean): Promise<void> {
        return this.guard(async () => {
            const handle = this.handles.get(fh);
            if (!handle) return this.fail("EBADF");
            this.requireDevice(handle.deviceId);
            await this.op.app.fs.client.fsync(handle.deviceId, handle.remoteFh, datasync);
        });
    }

    flush(): Promise<void> {
        return Promise.resolve();
    }

    async release(_ctx: unknown, _path: string | undefined, fh: number): Promise<void> {
        const handle = this.handles.get(fh);
        if (!handle) return;
        this.handles.delete(fh);
        if (!this.op.app.fs.client.supports(handle.deviceId)) return;
        await this.op.app.fs.client.release(handle.deviceId, handle.remoteFh).catch(() => {});
    }

    create(_ctx: unknown, path: string, mode: number, flags: number): Promise<{ fh: number; stat: FuseStat }> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return this.fail("EEXIST");
            this.requireDevice(deviceId);
            const created = await this.op.app.fs.client.create(deviceId, inner, mode, flags);
            const fh = this.nextHandle++;
            this.handles.set(fh, { deviceId, remoteFh: created.fh, path: inner });
            return { fh, stat: toFuseStat(created.stat) };
        });
    }

    mkdir(_ctx: unknown, path: string, mode: number): Promise<FuseStat> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return this.fail("EEXIST");
            this.requireDevice(deviceId);
            return toFuseStat(await this.op.app.fs.client.mkdir(deviceId, inner, mode));
        });
    }

    unlink(_ctx: unknown, path: string): Promise<void> {
        return this.remove(path, false);
    }

    rmdir(_ctx: unknown, path: string): Promise<void> {
        return this.remove(path, true);
    }

    rename(_ctx: unknown, path: string, newPath: string): Promise<void> {
        return this.guard(async () => {
            const source = splitDevicePath(path);
            const target = splitDevicePath(newPath);
            if (!source.deviceId || !target.deviceId) return this.fail("EBUSY");
            if (source.deviceId !== target.deviceId) return this.fail("EXDEV");
            this.requireDevice(source.deviceId);
            await this.op.app.fs.client.rename(source.deviceId, source.inner, target.inner);
        });
    }

    setattr(
        _ctx: unknown,
        path: string | undefined,
        fh: number | undefined,
        attrs: FuseSetAttr,
    ): Promise<FuseStat | null> {
        return this.guard(async () => {
            let deviceId: string | undefined;
            let inner: string | undefined;
            if (path !== undefined) {
                const parsed = splitDevicePath(path);
                deviceId = parsed.deviceId;
                inner = parsed.inner;
            } else if (fh !== undefined) {
                const handle = this.handles.get(fh);
                if (!handle) return this.fail("EBADF");
                deviceId = handle.deviceId;
                inner = handle.path;
            }
            if (!deviceId || inner === undefined) return null;
            const request: FsSetAttr = {};
            if (attrs.mode !== undefined) request.mode = attrs.mode;
            if (attrs.size !== undefined) request.size = attrs.size;
            const atimeMs = timeMs(attrs.atime);
            const mtimeMs = timeMs(attrs.mtime);
            if (atimeMs !== undefined) request.atimeMs = atimeMs;
            if (mtimeMs !== undefined) request.mtimeMs = mtimeMs;
            if (Object.keys(request).length === 0) return await this.getattr(_ctx, path ?? `/${deviceId}${inner}`);
            this.requireDevice(deviceId);
            const stat = await this.op.app.fs.client.setattr(deviceId, inner, request);
            return stat ? toFuseStat(stat) : null;
        });
    }

    statfs(): Promise<FuseStatfs> {
        return Promise.resolve({
            blocks: 1 << 30,
            bfree: 1 << 29,
            bavail: 1 << 29,
            files: 1 << 20,
            ffree: 1 << 19,
            bsize: 4096,
            namelen: 255,
            frsize: 4096,
        });
    }

    access(_ctx: unknown, path: string, mask: number): Promise<boolean> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return (mask & W_OK) === 0;
            this.requireDevice(deviceId);
            return await this.op.app.fs.client.access(deviceId, inner, mask);
        });
    }

    async destroy(): Promise<void> {
        const handles = [...this.handles.values()];
        this.handles.clear();
        await Promise.allSettled(
            handles.map((handle) =>
                this.op.app.fs.client.supports(handle.deviceId)
                    ? this.op.app.fs.client.release(handle.deviceId, handle.remoteFh)
                    : Promise.resolve(),
            ),
        );
    }

    private remove(path: string, directory: boolean): Promise<void> {
        return this.guard(async () => {
            const { deviceId, inner } = splitDevicePath(path);
            if (!deviceId) return this.fail("EBUSY");
            this.requireDevice(deviceId);
            if (directory) await this.op.app.fs.client.rmdir(deviceId, inner);
            else await this.op.app.fs.client.unlink(deviceId, inner);
        });
    }

    private requireDevice(deviceId: string): void {
        if (!DEVICE_ID.test(deviceId)) this.fail("ENOENT");
        if (!this.op.connect.getConnection(deviceId)) this.fail("ENOENT");
    }

    private fail(code: FuseErrnoName, message?: string): never {
        throw new FsError(code, message);
    }

    private async guard<T>(fn: () => Promise<T>): Promise<T> {
        try {
            return await fn();
        } catch (error) {
            if (error instanceof FsError) throw this.op.fuse.error(errnoName(error.code), error.message);
            const code = fsCodeOf(error);
            throw this.op.fuse.error(errnoName(code));
        }
    }
}

const ERRNO_NAMES = new Set<string>([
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

function errnoName(code: string): FuseErrnoName {
    return ERRNO_NAMES.has(code) ? (code as FuseErrnoName) : "EIO";
}

export interface FileShareManagerOptions {
    connect: Connect;
    app: AppClient;
    nativefs: NativeFs;
    fuse: FuseApi;
    /** 固定挂载点，通常是 `$XDG_RUNTIME_DIR/myde/devices` */
    mountpoint: string;
    isEnabled(): boolean;
    /** 全局共享目录表，所有对端使用同一套虚拟路径 */
    getExports(): ShareExport[];
    onError?(message: string): void;
}

export class FileShareManager {
    private readonly providers = new Map<string, OverlayShareFs>();
    private volume?: FuseVolume;
    private starting?: Promise<void>;

    constructor(private readonly op: FileShareManagerOptions) {
        op.app.fs.serve((from) => this.providerFor(from));
    }

    get mountpoint(): string {
        return this.op.mountpoint;
    }

    get mounted(): boolean {
        return !!this.volume;
    }

    /** 启动时挂载；重复调用安全。关闭时调用不会占住后续的启动。 */
    start(): Promise<void> {
        if (this.starting) return this.starting;
        if (!this.op.isEnabled() || !this.op.mountpoint) return Promise.resolve();
        this.starting = this.mount();
        return this.starting;
    }

    async stop(): Promise<void> {
        this.starting = undefined;
        const volume = this.volume;
        this.volume = undefined;
        if (volume) await volume.unmount(true).catch(() => {});
        for (const provider of this.providers.values()) void provider.dispose();
        this.providers.clear();
    }

    /** 导出配置变化后丢掉对应的合成结果，下次请求重新读取。 */
    invalidate(targetId?: string): void {
        if (targetId) {
            const provider = this.providers.get(targetId);
            if (!provider) return;
            this.providers.delete(targetId);
            void provider.dispose();
            return;
        }
        for (const provider of this.providers.values()) void provider.dispose();
        this.providers.clear();
    }

    private async mount(): Promise<void> {
        if (!this.op.isEnabled()) return;
        if (!this.op.mountpoint) {
            this.op.onError?.("文件共享需要 XDG_RUNTIME_DIR");
            return;
        }
        const environment = this.op.fuse.checkEnvironment();
        if (!environment.available) {
            this.op.onError?.(`FUSE 不可用：${environment.reason}`);
            return;
        }
        const tree = new DeviceTree({
            connect: this.op.connect,
            app: this.op.app,
            fuse: this.op.fuse,
        });
        try {
            const volume = await this.op.fuse.mount({
                mountpoint: this.op.mountpoint,
                name: "devices",
                reclaim: true,
                defaultPermissions: false,
                attrTimeoutMs: 1000,
                entryTimeoutMs: 1000,
                fs: tree,
            });
            this.volume = volume;
            void volume.exited.then(() => {
                if (this.volume !== volume) return;
                this.volume = undefined;
                this.starting = undefined;
            });
        } catch (error) {
            this.starting = undefined;
            this.op.onError?.(`挂载设备文件树失败：${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private providerFor(targetId: string): OverlayShareFs | undefined {
        if (!this.op.isEnabled()) return undefined;
        const existing = this.providers.get(targetId);
        if (existing) return existing;
        const provider = new OverlayShareFs({
            nativefs: this.op.nativefs,
            exports: () => this.op.getExports(),
            onError: (item, error) => {
                this.op.onError?.(
                    `共享 ${item.localPath} 失败：${error instanceof Error ? error.message : String(error)}`,
                );
            },
        });
        this.providers.set(targetId, provider);
        return provider;
    }
}
