/**
 * 一对 loopback Connect：`local` 给本机桌面，`remote` 给对端桌面。
 *
 * 传输换成 loopback，Connection / App 协议仍是真实实现；本机和对端各自是
 * 完整桌面时，窗口共享、拉取、输入转发都走真实链路，不需要第二台机器或 WebRTC。
 */
import { LoopbackAdapterManager } from "myde-remote-connect/loopback_adapter_manager";
import { Connect } from "../../../../src/connect/connect";

export const LOCAL_DEVICE_ID = "local";
export const REMOTE_DEVICE_ID = "remote";

export type LoopbackLink = {
    readonly local: Connect;
    readonly remote: Connect;
    /** 本机看到的对端 targetId */
    readonly targetId: string;
    /** 远端桌面准备好后建立连接 */
    start(): Promise<void>;
    /** 断开两端并释放运行时；页面关闭或远端桌面移除时调用 */
    dispose(): void;
};

/**
 * 桌面 main 会按自己的节奏 `connect.init()`；这里把 init 变幂等，
 * 让 start() 和 main 共用同一次初始化。
 */
function idempotentInit(connect: Connect): void {
    let inited: Promise<void> | undefined;
    const rawInit = connect.init.bind(connect);
    connect.init = () => (inited ??= rawInit().then(() => {}));
}

export function createLoopbackLink(
    op: {
        localName?: string;
        remoteName?: string;
        /** 连接等待超时使用的定时器；默认 setTimeout，mock 页面接虚拟时钟 */
        delay?: (ms: number, cb: () => void) => () => void;
    } = {},
): LoopbackLink {
    const localName = op.localName ?? "本机";
    const remoteName = op.remoteName ?? "模拟远程桌面";
    const manager = new LoopbackAdapterManager();
    const local = new Connect({ id: LOCAL_DEVICE_ID, adapter: () => manager.newAdapter() });
    const remote = new Connect({ id: REMOTE_DEVICE_ID, adapter: () => manager.newAdapter() });

    local.setConnectionConfig({
        targetId: Connect.pointDeviceId(REMOTE_DEVICE_ID),
        from: Connect.pointId(`${LOCAL_DEVICE_ID}-${REMOTE_DEVICE_ID}`),
        to: Connect.pointId(`${REMOTE_DEVICE_ID}-${LOCAL_DEVICE_ID}`),
        remoteDeviceName: remoteName,
        cert: "",
        // 不参与“自动连接已保存设备”，连接时机由 mock 显式控制
        remember: false,
    });
    remote.setConnectionConfig({
        targetId: Connect.pointDeviceId(LOCAL_DEVICE_ID),
        from: Connect.pointId(`${REMOTE_DEVICE_ID}-${LOCAL_DEVICE_ID}`),
        to: Connect.pointId(`${LOCAL_DEVICE_ID}-${REMOTE_DEVICE_ID}`),
        remoteDeviceName: localName,
        cert: "",
        remember: false,
    });

    idempotentInit(local);
    idempotentInit(remote);

    let started = false;
    let cancelConnectTimeout: (() => void) | undefined;
    const start = async () => {
        if (started) return;
        started = true;
        // 桌面 main 可能已经自动连上（或正在连）；已就绪时直接结束
        if (local.isConnected(REMOTE_DEVICE_ID)) return;
        const connected = new Promise<void>((resolve) => {
            const off = local.on("connected", (targetId: string) => {
                if (targetId !== REMOTE_DEVICE_ID) return;
                off();
                cancelConnectTimeout?.();
                cancelConnectTimeout = undefined;
                resolve();
            });
            const timeout = () => {
                off();
                resolve();
            };
            if (op.delay) {
                cancelConnectTimeout = op.delay(3000, timeout);
            } else {
                const timer = setTimeout(timeout, 3000);
                cancelConnectTimeout = () => clearTimeout(timer);
            }
        });
        try {
            await remote.init();
            await local.init();
            await local.connect({ targetId: REMOTE_DEVICE_ID });
            await connected;
        } catch (error) {
            console.warn("[mock-loopback] 连接失败", error);
        }
    };

    const dispose = () => {
        cancelConnectTimeout?.();
        cancelConnectTimeout = undefined;
        // setEnabled(false) 会销毁两端的 SConnect、心跳和 Peer，事件监听一并释放
        void local.setEnabled(false).catch(() => {});
        void remote.setEnabled(false).catch(() => {});
    };

    return { local, remote, targetId: REMOTE_DEVICE_ID, start, dispose };
}
