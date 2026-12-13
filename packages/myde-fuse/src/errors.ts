/**
 * Linux errno 常量。与 libc 的值一致，用于 FUSE 回调返回错误。
 */
export const FuseErrno = {
    EPERM: 1,
    ENOENT: 2,
    ESRCH: 3,
    EINTR: 4,
    EIO: 5,
    ENXIO: 6,
    E2BIG: 7,
    ENOEXEC: 8,
    EBADF: 9,
    ECHILD: 10,
    EAGAIN: 11,
    ENOMEM: 12,
    EACCES: 13,
    EFAULT: 14,
    EBUSY: 16,
    EEXIST: 17,
    EXDEV: 18,
    ENODEV: 19,
    ENOTDIR: 20,
    EISDIR: 21,
    EINVAL: 22,
    ENFILE: 23,
    EMFILE: 24,
    EFBIG: 27,
    ENOSPC: 28,
    ESPIPE: 29,
    EROFS: 30,
    EMLINK: 31,
    EPIPE: 32,
    ERANGE: 34,
    ENAMETOOLONG: 36,
    ENOSYS: 38,
    ENOTEMPTY: 39,
    ELOOP: 40,
    EOVERFLOW: 75,
    ENODATA: 61,
    ENOTSUP: 95,
    EOPNOTSUPP: 95,
    ESTALE: 116,
    EDQUOT: 122,
} as const;

export type FuseErrnoName = keyof typeof FuseErrno;

const names = new Map<number, string>();
for (const [name, value] of Object.entries(FuseErrno)) {
    if (!names.has(value)) names.set(value, name);
}

export class FuseError extends Error {
    readonly errno: number;

    constructor(errno: number, message?: string) {
        super(message ?? `${names.get(errno) ?? "errno"} (${errno})`);
        this.name = "FuseError";
        this.errno = errno;
    }
}

export function fuseError(errno: FuseErrnoName | number, message?: string): FuseError {
    return new FuseError(typeof errno === "string" ? FuseErrno[errno] : errno, message);
}

export function errnoName(errno: number): string | undefined {
    return names.get(errno);
}

export function errnoOfError(error: unknown): number {
    if (error instanceof FuseError) return error.errno;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (typeof code === "string" && code in FuseErrno) {
        return FuseErrno[code as FuseErrnoName];
    }
    return FuseErrno.EIO;
}
