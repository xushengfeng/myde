import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(typeof __filename === "string" ? __filename : import.meta.url);

const packageRoot =
    typeof __dirname === "string" ? join(__dirname, "..") : dirname(dirname(fileURLToPath(import.meta.url)));

export interface NativeStat {
    mode?: number;
    size?: number;
    uid?: number;
    gid?: number;
    nlink?: number;
    rdev?: number;
    blksize?: number;
    blocks?: number;
    atime?: number;
    mtime?: number;
    ctime?: number;
}

export interface NativeSetAttr {
    mode?: number;
    uid?: number;
    gid?: number;
    size?: number;
    lockOwner?: number;
    atime?: number;
    mtime?: number;
    ctime?: number;
}

export interface NativeDirEntry {
    name: string;
    kind?: string;
    attr?: NativeStat;
}

export interface NativeStatfs {
    blocks?: number;
    bfree?: number;
    bavail?: number;
    files?: number;
    ffree?: number;
    bsize?: number;
    namelen?: number;
    frsize?: number;
}

export interface NativeMountOptions {
    fsName?: string;
    allowOther?: boolean;
    allowRoot?: boolean;
    defaultPermissions?: boolean;
    readOnly?: boolean;
    uid?: number;
    gid?: number;
    customOptions?: string;
    autoUnmount?: boolean;
    maxWrite?: number;
    attrTimeoutMs?: number;
    entryTimeoutMs?: number;
}

export interface NativeRequest {
    id: number;
    op: string;
    ctx: { uid: number; gid: number; pid: number };
    path?: string;
    newPath?: string;
    target?: string;
    fh?: number;
    offset?: number;
    size?: number;
    length?: number;
    flags?: number;
    writeFlags?: number;
    mode?: number;
    umask?: number;
    rdev?: number;
    mask?: number;
    data?: Buffer;
    setattr?: NativeSetAttr;
}

export interface NativeCallbacks {
    onRequest(request: NativeRequest): void;
    onReady(error: string | null): void;
    onExit(error: string | null): void;
}

export interface NativeModule {
    mount(mountpoint: string, options: NativeMountOptions, callbacks: NativeCallbacks): number;
    unmount(mountId: number, force?: boolean): void;
    respondEmpty(mountId: number, id: number): void;
    respondError(mountId: number, id: number, errno: number): void;
    respondAttr(mountId: number, id: number, attr: NativeStat): void;
    respondData(mountId: number, id: number, data: Buffer): void;
    respondWrite(mountId: number, id: number, bytes: number): void;
    respondOpen(mountId: number, id: number, fh: number, flags: number): void;
    respondCreate(mountId: number, id: number, attr: NativeStat, fh: number, flags: number): void;
    respondStatfs(mountId: number, id: number, statfs: NativeStatfs): void;
    respondDir(mountId: number, id: number, entries: NativeDirEntry[]): void;
    respondOffset(mountId: number, id: number, offset: number): void;
}

export function nativePath(): string | undefined {
    const prebuilt = join(packageRoot, "prebuilds", `${process.platform}-${process.arch}`, "index.node");
    if (existsSync(prebuilt)) return prebuilt;
    const legacy = join(packageRoot, "index.node");
    if (existsSync(legacy)) return legacy;
    return undefined;
}

let cached: NativeModule | undefined;

export function loadNative(): NativeModule {
    if (cached) return cached;
    const path = nativePath();
    if (!path) {
        throw new Error(`myde-fuse: 没有 ${process.platform}-${process.arch} 的原生模块，请先运行 pnpm build:native`);
    }
    cached = require(path) as NativeModule;
    return cached;
}
