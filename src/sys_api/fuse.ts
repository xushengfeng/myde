const fs = require("node:fs") as typeof import("node:fs");
const os = require("node:os") as typeof import("node:os");
const path = require("node:path") as typeof import("node:path");

import type { FuseEnvironment, FuseErrnoName, FuseFileSystem, FuseMountOptions, FuseVolume } from "myde-fuse";

export interface FuseMountRequest extends FuseMountOptions {
    fs: FuseFileSystem;
    /** 指定挂载点；省略时在 XDG_RUNTIME_DIR/myde/fuse 下创建。 */
    mountpoint?: string;
    /** 挂载点名，默认自动生成；同时用作 fsName。 */
    name?: string;
}

export interface FuseMountInfo {
    mountpoint: string;
    name?: string;
    id: number;
    /** 挂载点是否由本 API 创建（卸载时一并删除）。 */
    created: boolean;
}

interface MountedEntry {
    volume: FuseVolume;
    name?: string;
    created: boolean;
}

interface FuseEnv {
    XDG_RUNTIME_DIR?: string;
}

let counter = 0;

function sanitizeName(name: string | undefined): string | undefined {
    const value = name
        ?.trim()
        .replace(/[^A-Za-z0-9._-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    if (!value || value === "." || value === "..") return undefined;
    return value;
}

/**
 * 通用 FUSE 宿主：桌面或插件注册虚拟文件系统回调，由这里负责挂载和卸载。
 *
 * 回调里不能同步访问同一个挂载点（会阻塞事件循环导致 FUSE 死锁），必须使用异步 API。
 */
export class fuse {
    private readonly env: FuseEnv;
    private readonly mounts = new Map<string, MountedEntry>();
    private pkg?: typeof import("myde-fuse");

    constructor(env: FuseEnv) {
        this.env = env;
    }

    private load() {
        if (this.pkg) return this.pkg;
        try {
            this.pkg = require("myde-fuse") as typeof import("myde-fuse");
            return this.pkg;
        } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            throw new Error(`myde-fuse 不可用：${reason}`);
        }
    }

    /** errno 名字到数值的映射，用于抛出带错误的回调。 */
    get errno(): Record<FuseErrnoName, number> {
        return this.load().FuseErrno;
    }

    /** 创建带 errno 的错误；也可以用带 `code` 的普通错误。 */
    error(errno: FuseErrnoName | number, message?: string) {
        return this.load().fuseError(errno, message);
    }

    /** 检查 /dev/fuse、fusermount3 和原生模块是否可用。 */
    checkEnvironment(): FuseEnvironment {
        try {
            return this.load().checkEnvironment();
        } catch (error) {
            return {
                available: false,
                reason: error instanceof Error ? error.message : String(error),
            };
        }
    }

    async mount(request: FuseMountRequest): Promise<FuseVolume> {
        const pkg = this.load();
        const name = sanitizeName(request.name) ?? `fuse-${process.pid}-${counter++}`;
        const created = !request.mountpoint;
        const mountpoint = request.mountpoint ?? this.createMountpoint(name);
        const { fs, mountpoint: _mountpoint, name: _name, ...options } = request;
        if (this.mounts.has(mountpoint)) throw new Error(`已经挂载: ${mountpoint}`);

        try {
            const volume = await pkg.mount(mountpoint, fs, {
                fsName: name,
                ...options,
            });
            this.mounts.set(mountpoint, { volume, name, created });
            const forget = () => this.forget(mountpoint);
            volume.exited.then(forget, forget);
            return volume;
        } catch (error) {
            if (created) this.removeMountpoint(mountpoint);
            throw error;
        }
    }

    /** 卸载一个由 `mount()` 创建的挂载点。 */
    async unmount(mountpoint: string, force = false): Promise<void> {
        const entry = this.mounts.get(mountpoint);
        if (!entry) throw new Error(`没有挂载: ${mountpoint}`);
        await entry.volume.unmount(force);
    }

    list(): FuseMountInfo[] {
        return [...this.mounts.entries()].map(([mountpoint, entry]) => ({
            mountpoint,
            name: entry.name,
            id: entry.volume.id,
            created: entry.created,
        }));
    }

    /** 卸载本实例创建的所有挂载点。 */
    async destroy(): Promise<void> {
        const entries = [...this.mounts.values()];
        await Promise.allSettled(entries.map((entry) => entry.volume.unmount(true)));
    }

    private createMountpoint(name: string): string {
        const base = this.env.XDG_RUNTIME_DIR
            ? path.join(this.env.XDG_RUNTIME_DIR, "myde", "fuse")
            : path.join(os.tmpdir(), `myde-fuse-${process.getuid?.() ?? 0}`);
        fs.mkdirSync(base, { recursive: true, mode: 0o700 });

        let candidate = path.join(base, name);
        let index = 1;
        while (fs.existsSync(candidate)) {
            candidate = path.join(base, `${name}-${index++}`);
        }
        fs.mkdirSync(candidate, { mode: 0o700 });
        return candidate;
    }

    private removeMountpoint(mountpoint: string) {
        try {
            fs.rmdirSync(mountpoint);
        } catch {
            // 目录已被使用或删除时忽略
        }
    }

    private forget(mountpoint: string) {
        const entry = this.mounts.get(mountpoint);
        if (!entry) return;
        this.mounts.delete(mountpoint);
        if (entry.created) this.removeMountpoint(mountpoint);
    }
}

export type {
    FuseEnvironment,
    FuseFileSystem,
    FuseMountOptions,
    FuseStat,
    FuseVolume,
} from "myde-fuse";
