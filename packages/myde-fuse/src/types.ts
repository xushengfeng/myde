export type Awaitable<T> = T | Promise<T>;

/** 发起 FUSE 请求的进程身份。 */
export interface FuseContext {
    uid: number;
    gid: number;
    pid: number;
}

/** POSIX mode 中的文件类型位，与 `st_mode & S_IFMT` 对应。 */
export const FuseMode = {
    File: 0o100000,
    Directory: 0o040000,
    Symlink: 0o120000,
    Fifo: 0o010000,
    Socket: 0o140000,
    Char: 0o020000,
    Block: 0o060000,
} as const;

export type FuseFileType = "file" | "directory" | "symlink" | "fifo" | "socket" | "char" | "block";

export interface FuseTimespec {
    seconds: number;
    nanoseconds: number;
}

export type FuseTime = Date | number | FuseTimespec;

/**
 * 文件属性。`mode` 是完整的 POSIX mode，例如 `FuseMode.File | 0o644`；
 * 省略类型位时按普通文件处理。
 */
export interface FuseStat {
    mode: number;
    size?: number;
    uid?: number;
    gid?: number;
    nlink?: number;
    rdev?: number;
    blksize?: number;
    blocks?: number;
    atime?: FuseTime;
    mtime?: FuseTime;
    ctime?: FuseTime;
}

export interface FuseDirEntry {
    name: string;
    kind?: FuseFileType;
    /** 提供时 readdirplus 不再调用 getattr。 */
    stat?: FuseStat;
}

export interface FuseOpenResult {
    /** 文件句柄；默认 0（无状态 IO）。 */
    fh?: number;
    directIO?: boolean;
    keepCache?: boolean;
    nonseekable?: boolean;
}

export interface FuseCreateResult extends FuseOpenResult {
    stat: FuseStat;
}

export interface FuseSetAttr {
    mode?: number;
    uid?: number;
    gid?: number;
    size?: number;
    lockOwner?: number;
    atime?: FuseTime;
    mtime?: FuseTime;
    ctime?: FuseTime;
}

export interface FuseStatfs {
    blocks?: number;
    bfree?: number;
    bavail?: number;
    files?: number;
    ffree?: number;
    bsize?: number;
    namelen?: number;
    frsize?: number;
}

/**
 * 虚拟文件系统回调。除 `getattr` 外都是可选的；未实现的写操作返回 ENOSYS。
 *
 * 读、写、readdir 在 FUSE 的请求上下文里执行，不能同步访问同一个挂载点
 * （会阻塞事件循环导致死锁），必须使用异步 API。
 */
export interface FuseFileSystem {
    /** 查询属性；不存在返回 null（映射为 ENOENT）。 */
    getattr(ctx: FuseContext, path: string): Awaitable<FuseStat | null>;
    /** 目录项查找；不实现时使用 getattr。 */
    lookup?(ctx: FuseContext, path: string): Awaitable<FuseStat | null>;
    /** 列目录；返回名称数组或带类型/属性的条目。 */
    readdir?(ctx: FuseContext, path: string): Awaitable<Array<string | FuseDirEntry>>;
    open?(ctx: FuseContext, path: string, flags: number): Awaitable<FuseOpenResult | null | undefined>;
    read?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number,
        offset: number,
        size: number,
    ): Awaitable<Uint8Array | ArrayBuffer | string | null>;
    write?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number,
        offset: number,
        data: Uint8Array,
    ): Awaitable<number | undefined>;
    create?(ctx: FuseContext, path: string, mode: number, flags: number): Awaitable<FuseCreateResult | null>;
    release?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number,
        flags: number,
        lockOwner: number,
        flush: boolean,
    ): Awaitable<void>;
    flush?(ctx: FuseContext, path: string | undefined, fh: number, lockOwner: number): Awaitable<void>;
    fsync?(ctx: FuseContext, path: string | undefined, fh: number, datasync: boolean): Awaitable<void>;
    opendir?(ctx: FuseContext, path: string, flags: number): Awaitable<FuseOpenResult | null | undefined>;
    releasedir?(ctx: FuseContext, path: string, fh: number, flags: number): Awaitable<void>;
    fsyncdir?(ctx: FuseContext, path: string, fh: number, datasync: boolean): Awaitable<void>;
    unlink?(ctx: FuseContext, path: string): Awaitable<void>;
    rmdir?(ctx: FuseContext, path: string): Awaitable<void>;
    mkdir?(ctx: FuseContext, path: string, mode: number, umask: number): Awaitable<FuseStat | null>;
    rename?(ctx: FuseContext, path: string, newPath: string, flags: number): Awaitable<void>;
    link?(ctx: FuseContext, path: string, newPath: string): Awaitable<FuseStat | null>;
    symlink?(ctx: FuseContext, path: string, target: string): Awaitable<FuseStat | null>;
    readlink?(ctx: FuseContext, path: string): Awaitable<string>;
    mknod?(ctx: FuseContext, path: string, mode: number, rdev: number): Awaitable<FuseStat | null>;
    /** FUSE 的 setattr 是统一的 chmod/chown/truncate/utimens。 */
    setattr?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number | undefined,
        attrs: FuseSetAttr,
    ): Awaitable<FuseStat | null | undefined>;
    statfs?(ctx: FuseContext, path: string): Awaitable<FuseStatfs>;
    /** 返回 false 表示 EACCES；不实现时允许。 */
    access?(ctx: FuseContext, path: string, mask: number): Awaitable<boolean | undefined>;
    fallocate?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number,
        mode: number,
        offset: number,
        length: number,
    ): Awaitable<void>;
    lseek?(
        ctx: FuseContext,
        path: string | undefined,
        fh: number,
        offset: number,
        whence: number,
    ): Awaitable<number | undefined>;
    /** 卸载完成、会话结束后调用。 */
    destroy?(): Awaitable<void>;
}

export interface FuseMountOptions {
    fsName?: string;
    allowOther?: boolean;
    allowRoot?: boolean;
    defaultPermissions?: boolean;
    readOnly?: boolean;
    uid?: number;
    gid?: number;
    /** 直接追加给 fusermount3 的挂载选项，例如 `noexec,nodev`。 */
    customOptions?: string;
    /**
     * 进程异常退出时由 fusermount3 自动卸载。
     *
     * 风险：挂载点会突然变成空目录，备份/镜像工具可能误以为文件被删除。默认关闭。
     */
    autoUnmount?: boolean;
    /** FUSE 单次写上限，默认 128 KiB。 */
    maxWrite?: number;
    attrTimeoutMs?: number;
    entryTimeoutMs?: number;
    /** 等待会话退出的上限，默认 10 秒。 */
    unmountTimeoutMs?: number;
}
