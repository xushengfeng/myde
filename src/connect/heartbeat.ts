/**
 * 应用层心跳。
 *
 * PeerJS/WebRTC 自带的断线检测要等 ICE/DTLS 超时，通常几十秒；
 * 这里在加密通道上自己发心跳：空闲时定时 ping，任何入站数据都算存活，
 * 超过 `timeoutMs` 没有任何入站数据就判定连接已死。
 */

export type HeartbeatOptions = {
    /** 空闲多久后发一次心跳，默认 2000ms */
    intervalMs?: number;
    /** 多久收不到任何数据就判定断开，默认 8000ms */
    timeoutMs?: number;
};

const DEFAULT_INTERVAL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 8000;

export class HeartbeatMonitor {
    private timer: ReturnType<typeof setInterval> | undefined;
    private lastSeen = 0;
    private lastPingAt = 0;
    private fired = false;
    private readonly intervalMs: number;
    private readonly timeoutMs: number;
    private readonly tickMs: number;
    private readonly send: () => void;
    private readonly onTimeout: () => void;

    constructor(op: { send: () => void; onTimeout: () => void } & HeartbeatOptions) {
        this.send = op.send;
        this.onTimeout = op.onTimeout;
        this.intervalMs = Math.max(20, op.intervalMs ?? DEFAULT_INTERVAL_MS);
        this.timeoutMs = Math.max(this.intervalMs * 2, op.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        // 检查频率取间隔的一半，最多 1 秒一次，避免大量连接时定时器太密
        this.tickMs = Math.max(10, Math.min(1000, Math.floor(this.intervalMs / 2)));
    }

    /** 开始监听；重复调用不会重置已开始的计时 */
    start(now = Date.now()): void {
        if (this.timer) return;
        this.lastSeen = now;
        this.lastPingAt = 0;
        this.fired = false;
        this.timer = setInterval(() => this.tick(), this.tickMs);
        // Node 环境下不要因为心跳定时器阻止进程退出（测试/CLI）
        if (typeof this.timer === "object" && "unref" in this.timer) this.timer.unref();
    }

    /** 收到对端任何数据时调用 */
    touch(now = Date.now()): void {
        this.lastSeen = now;
    }

    stop(): void {
        if (this.timer !== undefined) clearInterval(this.timer);
        this.timer = undefined;
    }

    private tick(): void {
        if (this.fired) return;
        const now = Date.now();
        if (now - this.lastSeen >= this.timeoutMs) {
            this.fired = true;
            this.stop();
            this.onTimeout();
            return;
        }
        // 只在空闲时发心跳；持续有数据时没必要再占带宽
        if (now - this.lastSeen >= this.intervalMs && now - this.lastPingAt >= this.intervalMs) {
            this.lastPingAt = now;
            this.send();
        }
    }
}
