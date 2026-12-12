import type { WriteStream } from "node:fs";
import type { Socket } from "node:net";

const fs = require("node:fs") as typeof import("node:fs");
const net = require("node:net") as typeof import("node:net");

/** 转发给客户端的 fd 在多久没有进展后放弃；目标一直不读时不能永远占着 fd 和内存 */
const FD_WRITE_IDLE_MS = 10_000;
/** 每次交给流写的块大小，避免把整份剪贴板一次性堆进写缓冲 */
const FD_WRITE_CHUNK = 256 * 1024;

export function newFd(data: string | Uint8Array): { fd: number; size: number } {
    const tmpPath = `/dev/shm/wl-fd-${crypto.randomUUID()}`;
    const fd = fs.openSync(tmpPath, "w+");
    if (typeof data === "string") {
        fs.writeFileSync(fd, data);
    } else {
        fs.writeFileSync(fd, data);
    }
    fs.unlinkSync(tmpPath); // unlink but keep fd open
    return {
        fd,
        size: typeof data === "string" ? Buffer.byteLength(data) : data.length,
    };
}

/** fd 是不是会因缓冲写满而阻塞的流（pipe / socket）；普通文件不会 */
function isStreamFd(fd: number): boolean {
    try {
        const stat = fs.fstatSync(fd);
        return stat.isFIFO() || stat.isSocket();
    } catch {
        return false;
    }
}

/** 流式 fd 用 `net.Socket` 非阻塞写（可被 destroy 打断），其余退回复制到文件的写流 */
function createSink(fd: number): Socket | WriteStream {
    if (isStreamFd(fd)) {
        try {
            return new net.Socket({ fd, readable: false, writable: true });
        } catch {
            // 少数 socket 类型 libuv 不接受；不走丢数据，退回普通写
        }
    }
    return fs.createWriteStream("", { fd, autoClose: true });
}

/**
 * 把字节写进客户端给的 fd（`wl_data_offer.receive` 的写端，通常是 pipe）。
 *
 * 不能用 `fs.writeFileSync`：目标应用读得慢、或者拿到 fd 后干脆不读时，pipe 写满会把
 * 调用线程卡住。wayland server 和桌面 UI 在同一个渲染进程里，一卡就是整个桌面。
 * 所以按块异步写（pipe/socket 走非阻塞的 `net.Socket`），并且只在写端有进展时续期，
 * 目标长时间不读就关掉写端让客户端读到 EOF。
 *
 * fd 的所有权交给本函数：写完、出错或超时都会关闭。
 */
export function writeFd(fd: number, data: Uint8Array, idleMs = FD_WRITE_IDLE_MS): Promise<void> {
    if (data.length === 0) {
        closeFd(fd);
        return Promise.resolve();
    }
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);

    return new Promise<void>((resolve) => {
        let finished = false;
        let sink: Socket | WriteStream;
        try {
            sink = createSink(fd);
        } catch (err) {
            console.warn("writeFd: cannot wrap fd:", err);
            closeFd(fd);
            resolve();
            return;
        }

        let timer: NodeJS.Timeout | undefined;
        const finish = (err?: Error) => {
            if (finished) return;
            finished = true;
            if (timer !== undefined) clearTimeout(timer);
            // 客户端读完就关/取消粘贴是正常路径，只有真正的写失败才值得记
            if (err && !["EPIPE", "ECONNRESET"].includes((err as NodeJS.ErrnoException).code ?? "")) {
                console.warn("writeFd:", err.message);
            }
            resolve();
        };
        const arm = () => {
            if (finished) return;
            if (timer !== undefined) clearTimeout(timer);
            timer = setTimeout(() => {
                console.warn(`writeFd: client stopped reading for ${idleMs}ms, dropping data`);
                // 关掉写端：客户端读到 EOF，挂起的写也随之结束
                sink.destroy();
                finish();
            }, idleMs);
            (timer as { unref?: () => void }).unref?.();
        };

        sink.on("error", (err: Error) => finish(err));
        sink.on("close", () => finish());

        arm();
        let offset = 0;
        const pump = () => {
            if (finished) return;
            try {
                while (offset < buf.length) {
                    const end = Math.min(offset + FD_WRITE_CHUNK, buf.length);
                    const ok = sink.write(buf.subarray(offset, end), () => arm());
                    offset = end;
                    if (!ok) {
                        sink.once("drain", pump);
                        return;
                    }
                }
                sink.end();
            } catch (err) {
                finish(err instanceof Error ? err : new Error(String(err)));
            }
        };
        pump();
    });
}

function closeFd(fd: number): void {
    try {
        fs.closeSync(fd);
    } catch {
        // ignore
    }
}

/** `ls -l /proc/self/fd` 里判断一个 fd 是否已经关掉（用于测试和诊断） */
export function isFdOpen(fd: number): boolean {
    try {
        fs.fstatSync(fd);
        return true;
    } catch {
        return false;
    }
}

/**
 * 一个连接持有的 fd 引用计数。
 *
 * 客户端的 fd 经 SCM_RIGHTS 到达后，同一个 fd 会被多个协议对象共用：`wl_shm_pool`
 * 和它创建的 `wl_buffer` 就是同一份映射。所以不能每个对象各自 close —— 必须等最后
 * 一个使用者销毁、或连接断开时才真正 close，否则会把还在读的 fd 关掉。
 * 不 close 的后果是 buffer 被 dma-buf 引用钉住：客户端早就销毁了，显存却一直不释放。
 */
export class FdRegistry {
    private refs = new Map<number, number>();

    /** 登记一个 fd，引用 +1 */
    retain(fd: number): void {
        this.refs.set(fd, (this.refs.get(fd) ?? 0) + 1);
    }

    /**
     * 引用 -1，归零时 close。
     * 未登记的 fd 直接忽略：服务端自己创建、生命周期单独管理的 fd 不走这里。
     */
    release(fd: number): void {
        const count = this.refs.get(fd);
        if (count === undefined) return;
        if (count > 1) {
            this.refs.set(fd, count - 1);
            return;
        }
        this.refs.delete(fd);
        try {
            fs.closeSync(fd);
        } catch {
            // 已经被关掉（异常路径重复释放）时不再报错
        }
    }

    /** 连接断开：关掉还登记着的全部 fd */
    closeAll(): void {
        for (const fd of this.refs.keys()) {
            try {
                fs.closeSync(fd);
            } catch {
                // ignore
            }
        }
        this.refs.clear();
    }
}
