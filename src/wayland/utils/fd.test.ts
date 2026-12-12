import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { isFdOpen, writeFd } from "./fd";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fifos: string[] = [];

function makeFifo(): string {
    const path = `/tmp/myde-writefd-${process.pid}-${Math.random().toString(36).slice(2)}`;
    execFileSync("mkfifo", [path]);
    fifos.push(path);
    return path;
}

/** 从非阻塞读端把数据读完（写端关闭后 read 返回 0） */
async function readAll(fd: number): Promise<Buffer> {
    const chunks: Buffer[] = [];
    const buf = Buffer.alloc(64 * 1024);
    for (let i = 0; i < 500; i++) {
        try {
            const n = fs.readSync(fd, buf, 0, buf.length, null);
            if (n === 0) break;
            chunks.push(Buffer.from(buf.subarray(0, n)));
            continue;
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "EAGAIN") throw err;
        }
        await sleep(2);
    }
    return Buffer.concat(chunks);
}

afterEach(() => {
    for (const path of fifos.splice(0)) fs.rmSync(path, { force: true });
});

describe("writeFd", () => {
    it("把数据写进 pipe 并关闭写端", { timeout: 5000 }, async () => {
        const fifo = makeFifo();
        const rfd = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        const wfd = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
        const data = new Uint8Array(32 * 1024).fill(7);

        try {
            await writeFd(wfd, data);
            expect(isFdOpen(wfd)).toBe(false);
            expect(await readAll(rfd)).toEqual(Buffer.from(data));
        } finally {
            fs.closeSync(rfd);
        }
    });

    it("目标不读时不阻塞调用线程，超时后关闭写端", { timeout: 5000 }, async () => {
        const fifo = makeFifo();
        // 同一 fd 两端都能用：写满 64K 后没人读，后面的块会一直等可写
        const fd = fs.openSync(fifo, fs.constants.O_RDWR);
        const data = new Uint8Array(4 * 1024 * 1024).fill(1);

        let ticked = false;
        setTimeout(() => {
            ticked = true;
        }, 20);

        const start = Date.now();
        const done = writeFd(fd, data, 200);
        // 同步写会在 pipe 写满后卡住，这里必须立刻返回
        expect(Date.now() - start).toBeLessThan(100);
        await done;

        expect(ticked).toBe(true);
        expect(isFdOpen(fd)).toBe(false);
    });

    it("普通文件 fd 也走异步写", { timeout: 5000 }, async () => {
        const path = `/dev/shm/myde-writefd-file-${process.pid}-${Math.random().toString(36).slice(2)}`;
        const fd = fs.openSync(path, "w+");
        const data = new Uint8Array([1, 2, 3, 4, 5]);
        try {
            await writeFd(fd, data);
            expect(isFdOpen(fd)).toBe(false);
            expect(fs.readFileSync(path)).toEqual(Buffer.from(data));
        } finally {
            fs.rmSync(path, { force: true });
        }
    });
});
