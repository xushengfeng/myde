import { dbusClient, type dbusInterface, type dbusIO } from "myde-dbus";
import { EventEmitter } from "../event-emitter/event-emitter";

const FPRINT_BUS = "net.reactivated.Fprint";
const MANAGER_PATH = "/net/reactivated/Fprint/Manager";
const MANAGER_IFACE = "net.reactivated.Fprint.Manager";
const DEVICE_IFACE = "net.reactivated.Fprint.Device";

/** fprintd 支持的手指名；"any" 只用于 VerifyStart */
export type FingerprintFingerName =
    | "any"
    | "left-thumb"
    | "left-index-finger"
    | "left-middle-finger"
    | "left-ring-finger"
    | "left-little-finger"
    | "right-thumb"
    | "right-index-finger"
    | "right-middle-finger"
    | "right-ring-finger"
    | "right-little-finger";

/** 验证状态，result 是 fprintd 的 verify-* 字符串，done 表示本次验证已结束 */
export type FingerprintVerifyStatus = {
    result: string;
    done: boolean;
};

/** 录入状态，result 是 fprintd 的 enroll-* 字符串，done 表示本次录入已结束 */
export type FingerprintEnrollStatus = {
    result: string;
    done: boolean;
};

export type FingerprintDeviceEvents = {
    changed: [changedProperties: Record<string, unknown>];
    "verify-status": [status: FingerprintVerifyStatus];
    "enroll-status": [status: FingerprintEnrollStatus];
    /** VerifyStart("any") 时 fprintd 选中的手指 */
    "finger-selected": [finger: string];
    /** 手指是否放在传感器上 */
    "finger-present": [present: boolean];
};

export type FingerprintEvents = {
    "device-added": [device: fingerprintDevice];
    "device-removed": [path: string];
};

/** 验证结果；原始 fprintd 字符串在 `rawResult` 里 */
export type FingerprintVerifyResult = "match" | "no-match" | "retry" | "disconnected" | "unknown";

/** 共享验证会话的状态 */
export type FingerprintVerifyState = {
    state: "idle" | "starting" | "verifying" | "matched" | "failed" | "done" | "unavailable";
    /** 归一化结果 */
    result?: FingerprintVerifyResult;
    /** fprintd 原始 verify-* 字符串，桌面用它对提示文案 */
    rawResult?: string;
    match: boolean;
    done: boolean;
    /** 失败后已安排重试 */
    retrying: boolean;
    active: boolean;
    owners: string[];
    /** 本次会话结束/暂停的原因 */
    reason?: "timeout" | "stopped" | "matched" | "unavailable";
    /** 触发 reason 的命名空间 */
    endedOwner?: string;
    error?: string;
    device?: string;
};

export type FingerprintVerifySessionEvents = {
    state: [state: FingerprintVerifyState];
    /** 某个命名空间租约超时；需要继续的一方重新 acquire */
    timeout: [owner: string];
};

export type FingerprintVerifySessionOptions = {
    /** 测试环境不连接 fprintd，只接受 injectStatus */
    testMode?: boolean;
    /** 默认命名空间租约，默认 30 秒 */
    ttlMs?: number;
};

export type FingerprintVerifyLease = {
    readonly owner: string;
    release(): Promise<void>;
};

const ERROR_PREFIX = "net.reactivated.Fprint.Error.";

/** 从 myde-dbus 抛出的 `[net.reactivated.Fprint.Error.Xxx] 消息` 中取出 Xxx */
export function fingerprintErrorName(error: unknown): string | undefined {
    const message = error instanceof Error ? error.message : String(error);
    const match = /^\[([^\]]+)\]/.exec(message);
    if (!match) return undefined;
    const name = match[1];
    return name.startsWith(ERROR_PREFIX) ? name.slice(ERROR_PREFIX.length) : name;
}

function isError(error: unknown, name: string) {
    return fingerprintErrorName(error) === name;
}

function firstValue(value: unknown) {
    // myde-dbus 的 PropertiesChanged 值可能已被拆成标量，也可能仍是变体内容数组
    return Array.isArray(value) ? value[0] : value;
}

/**
 * fprintd 指纹设备。
 *
 * `org.freedesktop.DBus.Properties` 的键名在不同 fprintd 版本里有 `name` / `Name`
 * 两种写法，读取时逐个尝试。
 */
export class fingerprintDevice extends EventEmitter<FingerprintDeviceEvents> {
    private client: dbusClient;
    private path: string;
    // @ts-expect-error
    private infc: dbusInterface;
    private ready = false;
    private claimed = false;
    private unsubs: (() => void)[] = [];

    constructor(client: dbusClient, path: string) {
        super();
        this.client = client;
        this.path = path;
    }

    getPath() {
        return this.path;
    }

    async init() {
        if (this.ready) return;
        const object = await (await this.client.getService(FPRINT_BUS)).getObject(this.path);
        this.infc = await object.getInterface(DEVICE_IFACE);

        this.unsubs.push(
            await this.infc.propertiesChanged((changedProperties) => {
                this.handlePropertiesChanged(changedProperties);
            }),
        );
        this.unsubs.push(
            await this.infc.on<"sb">("VerifyStatus", (result, done) => {
                this.emit("verify-status", { result, done });
            }),
        );
        this.unsubs.push(
            await this.infc.on<"sb">("EnrollStatus", (result, done) => {
                this.emit("enroll-status", { result, done });
            }),
        );
        this.unsubs.push(
            await this.infc.on<"s">("VerifyFingerSelected", (finger) => {
                this.emit("finger-selected", finger);
            }),
        );
        this.ready = true;
    }

    private handlePropertiesChanged(changedProperties: Record<string, unknown>) {
        this.emit("changed", changedProperties);
        const present = firstValue(changedProperties["finger-present"] ?? changedProperties.FingerPresent);
        if (typeof present === "boolean") this.emit("finger-present", present);
    }

    private async read<T extends string>(...names: string[]) {
        let lastError: unknown;
        for (const name of names) {
            try {
                return await this.infc.get<T>(name);
            } catch (error) {
                lastError = error;
            }
        }
        throw lastError;
    }

    destroy() {
        for (const unsubscribe of this.unsubs) unsubscribe();
        this.unsubs = [];
        this.ready = false;
        this.claimed = false;
        this.removeAllListeners("changed");
        this.removeAllListeners("verify-status");
        this.removeAllListeners("enroll-status");
        this.removeAllListeners("finger-selected");
        this.removeAllListeners("finger-present");
    }

    /** 设备产品名 */
    async getName() {
        const [name] = await this.read<"s">("name", "Name");
        return name;
    }

    /** "press"（按压）或 "swipe"（滑动） */
    async getScanType() {
        const [scanType] = await this.read<"s">("scan-type", "ScanType");
        return scanType;
    }

    /** 录入需要的次数；未 claim 时可能是 -1 */
    async getNumEnrollStages() {
        const [stages] = await this.read<"i">("num-enroll-stages", "NumEnrollStages", "NumEnrolls");
        return stages;
    }

    async isFingerPresent() {
        const [present] = await this.read<"b">("finger-present", "FingerPresent");
        return present;
    }

    async isFingerNeeded() {
        const [needed] = await this.read<"b">("finger-needed", "FingerNeeded");
        return needed;
    }

    isClaimed() {
        return this.claimed;
    }

    /**
     * 认领设备，验证/录入前必须调用。username 传空字符串表示当前进程用户，
     * 其他用户需要 polkit 的 setusername 授权。
     */
    async claim(username = "") {
        if (this.claimed) return;
        await this.infc.call("Claim", "s", username).await();
        this.claimed = true;
    }

    async release() {
        if (!this.claimed) return;
        // 先清本地状态：设备已断开时 Release 会失败，下次不能因为 claimed 仍是 true 而跳过 claim
        this.claimed = false;
        await this.infc.call("Release").await();
    }

    /** 当前用户已录入的手指；没有录入时返回空数组 */
    async listEnrolledFingers(username = "") {
        try {
            const [fingers] = await this.infc.call("ListEnrolledFingers", "s", username).as<"as">();
            return fingers;
        } catch (error) {
            if (isError(error, "NoEnrolledPrints")) return [];
            throw error;
        }
    }

    /** 当前用户是否有已录入的指纹 */
    async hasEnrolledFingers(username = "") {
        return (await this.listEnrolledFingers(username)).length > 0;
    }

    /** 开始验证；device 必须已经 claim，finger 通常传 "any" */
    async verifyStart(finger: FingerprintFingerName | string = "any") {
        await this.infc.call("VerifyStart", "s", finger).await();
    }

    async verifyStop() {
        await this.infc.call("VerifyStop").await();
    }

    /** 开始录入；device 必须已经 claim，finger 不能是 "any" */
    async enrollStart(finger: FingerprintFingerName | string) {
        await this.infc.call("EnrollStart", "s", finger).await();
    }

    async enrollStop() {
        await this.infc.call("EnrollStop").await();
    }

    async deleteEnrolledFinger(finger: FingerprintFingerName | string) {
        await this.infc.call("DeleteEnrolledFinger", "s", finger).await();
    }

    /** 删除当前 claim 用户的全部指纹 */
    async deleteEnrolledFingers() {
        await this.infc.call("DeleteEnrolledFingers2").await();
    }
}

/** fprintd/驱动异常时调用可能一直不返回，所有设备调用都要有超时，否则指纹队列会永久卡死 */
const VERIFY_CALL_TIMEOUT = 4000;
/** 连续失败多少次后释放并重新 claim，避免长时间保留 claim 时驱动进入异常状态 */
const VERIFY_FAST_RETRY_MAX = 3;
/** 初始化失败重试次数 */
const VERIFY_SETUP_RETRY_MAX = 4;
/** 默认命名空间租约 */
const VERIFY_LEASE_TIMEOUT = 30_000;

function normalizeVerifyResult(result: string): FingerprintVerifyResult {
    switch (result) {
        case "verify-match":
            return "match";
        case "verify-no-match":
            return "no-match";
        case "verify-disconnected":
            return "disconnected";
        case "verify-retry-scan":
        case "verify-swipe-too-short":
        case "verify-finger-not-centered":
        case "verify-remove-and-retry":
        case "verify-too-fast":
            return "retry";
        default:
            return "unknown";
    }
}

/**
 * 多个消费者共享的一条指纹验证流。
 *
 * - `acquire(owner)` 申请会话，同名 owner 重复申请只续租；
 * - 最后一个 owner 结束时才 VerifyStop/Release；
 * - 每个 owner 是租约，超时会发出 `timeout` 并移除，需要继续的一方重新 acquire；
 * - 设备一律只使用默认设备，验证失败后自动快速重试。
 */
export class fingerprintVerifySession extends EventEmitter<FingerprintVerifySessionEvents> {
    private manager: fingerprint;
    private testMode: boolean;
    private defaultTtl: number;
    private activeDevice: fingerprintDevice | undefined;
    private ready = false;
    private running = false;
    private starting = false;
    /** fprintd 已经开始了验证、还没收到 VerifyStop；结束后也必须 VerifyStop 才能开始下一次 */
    private verifyActive = false;
    private unlocking = false;
    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private setupPromise: Promise<void> | undefined;
    private setupErrorLogged = false;
    private setupRetries = 0;
    private failureStreak = 0;
    private queue: Promise<void> = Promise.resolve();
    private state: FingerprintVerifyState["state"] = "idle";
    private result: FingerprintVerifyResult | undefined;
    private rawResult: string | undefined;
    private match = false;
    private done = false;
    private retrying = false;
    private error: string | undefined;
    private reason: FingerprintVerifyState["reason"];
    private endedOwner: string | undefined;
    private leases = new Map<string, ReturnType<typeof setTimeout>>();
    private disposed = false;
    /** 已排队停止/释放，新的 acquire 要等它完成后再开始 */
    private stopping = false;

    constructor(manager: fingerprint, op: FingerprintVerifySessionOptions = {}) {
        super();
        this.manager = manager;
        this.testMode = op.testMode === true;
        this.defaultTtl = op.ttlMs ?? VERIFY_LEASE_TIMEOUT;
    }

    getState(): FingerprintVerifyState {
        return {
            state: this.state,
            result: this.result,
            rawResult: this.rawResult,
            match: this.match,
            done: this.done,
            retrying: this.retrying,
            active: this.leases.size > 0,
            owners: [...this.leases.keys()],
            reason: this.reason,
            endedOwner: this.endedOwner,
            error: this.error,
            device: this.activeDevice?.getPath(),
        };
    }

    /** 以命名空间申请验证；重复调用同一个 owner 只续租 */
    acquire(owner: string, op: { ttlMs?: number } = {}): FingerprintVerifyLease {
        if (owner === "") throw new Error("fingerprint acquire 需要 owner");
        if (this.disposed) return { owner, release: () => Promise.resolve() };
        this.renewLease(owner, op.ttlMs ?? this.defaultTtl);
        if (this.unlocking || this.stopping) {
            // 上一次会话正在释放：现在重新申请，重置成新一轮并排队重新开始
            this.match = false;
            this.done = false;
            this.result = undefined;
            this.rawResult = undefined;
            this.error = undefined;
            this.reason = undefined;
            this.endedOwner = undefined;
            this.retrying = false;
            this.state = this.ready ? "verifying" : "starting";
            this.emitState();
            void this.enqueue(async () => {
                await this.prepare();
                await this.startVerify();
            });
        } else if (this.running || this.starting) {
            // 续租/重新申请后已经有活跃租约，不能再保留上一次的结束原因，
            // 否则订阅方会把本次状态继续当成 timeout/stopped 处理
            this.reason = undefined;
            this.endedOwner = undefined;
            this.emitState();
        } else {
            this.clearRetry();
            this.reason = undefined;
            this.endedOwner = undefined;
            this.result = undefined;
            this.rawResult = undefined;
            this.match = false;
            this.done = false;
            this.error = undefined;
            this.retrying = false;
            this.state = this.ready ? "verifying" : "starting";
            this.emitState();
            void this.enqueue(async () => {
                await this.prepare();
                await this.startVerify();
            });
        }
        return { owner, release: () => this.release(owner) };
    }

    /** 结束某个 owner 的申请；最后一个 owner 结束时停止并释放设备 */
    release(owner: string): Promise<void> {
        const timer = this.leases.get(owner);
        if (timer === undefined) return Promise.resolve();
        clearTimeout(timer);
        this.leases.delete(owner);
        this.reason = "stopped";
        this.endedOwner = owner;
        this.emitState();
        if (this.leases.size > 0) return Promise.resolve();
        this.clearRetry();
        this.stopping = true;
        return this.enqueue(async () => {
            try {
                await this.stopVerify();
            } finally {
                this.stopping = false;
            }
        });
    }

    /** 重新枚举设备；调用方刷新自己的设备列表 */
    async refresh() {
        try {
            await this.manager.refreshDevices();
            this.error = undefined;
        } catch (failure) {
            this.error = fingerprintErrorName(failure) ?? String(failure);
        }
        this.emitState();
    }

    /** 测试用：模拟一次 verify 状态，仅在 testMode 下生效 */
    injectStatus(result: string, done: boolean) {
        if (!this.testMode || this.disposed) return;
        this.ready = true;
        this.running = true;
        this.verifyActive = true;
        this.handleVerifyStatus({ result, done });
    }

    async dispose() {
        if (this.disposed) return;
        this.disposed = true;
        for (const timer of this.leases.values()) clearTimeout(timer);
        this.leases.clear();
        this.clearRetry();
        this.removeAllListeners("state");
        this.removeAllListeners("timeout");
        await this.stopVerify();
    }

    private emitState() {
        this.emit("state", this.getState());
    }

    private enqueue(task: () => Promise<void>): Promise<void> {
        const next = this.queue.then(task, task);
        this.queue = next.catch(() => {});
        return next;
    }

    private clearRetry() {
        if (this.retryTimer === undefined) return;
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }

    private renewLease(owner: string, ttlMs: number) {
        const existing = this.leases.get(owner);
        if (existing !== undefined) clearTimeout(existing);
        this.leases.set(
            owner,
            setTimeout(() => this.expireLease(owner), ttlMs),
        );
    }

    private expireLease(owner: string) {
        if (!this.leases.delete(owner)) return;
        this.reason = "timeout";
        this.endedOwner = owner;
        this.emitState();
        this.emit("timeout", owner);
        if (this.leases.size > 0) return;
        this.clearRetry();
        this.stopping = true;
        void this.enqueue(async () => {
            try {
                await this.stopVerify();
            } finally {
                this.stopping = false;
            }
        });
    }

    private clearLeases() {
        for (const timer of this.leases.values()) clearTimeout(timer);
        this.leases.clear();
    }

    private resetDevice(message: string, failure?: unknown) {
        if (failure === undefined) console.warn(message);
        else console.warn(message, failure);
        this.clearRetry();
        this.activeDevice?.off("verify-status", this.handleVerifyStatus);
        this.activeDevice = undefined;
        this.ready = false;
        this.running = false;
        this.starting = false;
        this.verifyActive = false;
        this.unlocking = false;
        this.setupPromise = undefined;
        this.failureStreak = 0;
        this.state = "unavailable";
        this.result = undefined;
        this.rawResult = undefined;
        this.match = false;
        this.done = false;
        this.retrying = false;
        this.error = failure === undefined ? undefined : (fingerprintErrorName(failure) ?? String(failure));
        this.reason = "unavailable";
        this.endedOwner = undefined;
        this.manager.reset();
        this.emitState();
    }

    private scheduleStart(delay: number) {
        if (this.retryTimer !== undefined) return;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            void this.enqueue(() => this.startVerify());
        }, delay);
    }

    private scheduleSetupRetry() {
        if (this.retryTimer !== undefined) return;
        if (this.setupRetries >= VERIFY_SETUP_RETRY_MAX) {
            this.state = "unavailable";
            this.error = "setup-retry-exhausted";
            this.retrying = false;
            this.emitState();
            return;
        }
        this.setupRetries++;
        this.retryTimer = setTimeout(() => {
            this.retryTimer = undefined;
            void this.enqueue(async () => {
                if (!this.sessionWanted()) return;
                await this.prepare();
                if (!this.ready) {
                    this.scheduleSetupRetry();
                    return;
                }
                await this.startVerify();
            });
        }, 3000);
    }

    private sessionWanted() {
        return this.leases.size > 0;
    }

    private async setupFingerprint() {
        if (this.testMode) {
            this.state = "unavailable";
            this.error = "testMode";
            this.retrying = false;
            this.emitState();
            return;
        }
        try {
            await this.call("init", this.manager.init());
            const device = await this.call("getDefaultDevice", this.manager.getDefaultDevice());
            const enrolled = device ? await this.call("listEnrolledFingers", device.listEnrolledFingers("")) : [];
            if (!device || enrolled.length === 0) {
                this.state = "unavailable";
                this.error = undefined;
                this.retrying = false;
                this.emitState();
                return;
            }
            this.activeDevice?.off("verify-status", this.handleVerifyStatus);
            device.on("verify-status", this.handleVerifyStatus);
            this.activeDevice = device;
            this.ready = true;
            this.setupRetries = 0;
            this.failureStreak = 0;
            this.state = this.running ? "verifying" : "idle";
            this.error = undefined;
            this.emitState();
        } catch (failure) {
            this.state = "unavailable";
            this.error = fingerprintErrorName(failure) ?? String(failure);
            this.retrying = false;
            this.emitState();
            if (!this.setupErrorLogged) {
                this.setupErrorLogged = true;
                console.log("[fingerprint] 不可用:", failure);
            }
        }
    }

    private async prepare() {
        if (this.ready) return;
        this.setupPromise ??= this.setupFingerprint();
        await this.setupPromise;
        // 没有设备/没有录入时允许下次 acquire 重新尝试
        if (!this.ready) this.setupPromise = undefined;
    }

    private async startVerify() {
        const device = this.activeDevice;
        if (!device || !this.ready || this.running || this.starting) return;
        if (!this.sessionWanted() || this.unlocking) return;
        this.starting = true;
        this.done = false;
        this.match = false;
        this.result = undefined;
        this.rawResult = undefined;
        this.retrying = false;
        this.state = "starting";
        this.reason = undefined;
        this.endedOwner = undefined;
        this.emitState();
        try {
            if (!device.isClaimed()) await this.call("claim", device.claim(""));
            if (!this.sessionWanted()) {
                if (device.isClaimed()) {
                    await this.call("release", device.release()).catch((failure) =>
                        console.warn("[fingerprint] 释放设备失败:", failure),
                    );
                }
                return;
            }
            // 先标记运行：手指已经放在传感器上时，fprintd 可能在方法返回前就发出状态信号
            this.running = true;
            this.verifyActive = true;
            this.state = "verifying";
            this.emitState();
            await this.call("verifyStart", device.verifyStart("any"));
        } catch (failure) {
            this.running = false;
            this.verifyActive = false;
            this.state = "failed";
            this.result = undefined;
            this.rawResult = undefined;
            this.error = fingerprintErrorName(failure) ?? String(failure);
            this.done = true;
            this.retrying = false;
            this.emitState();
            console.warn("[fingerprint] 启动验证失败:", failure);
            if (device.isClaimed()) {
                await this.call("release", device.release()).catch((releaseError) =>
                    console.warn("[fingerprint] 释放设备失败:", releaseError),
                );
            }
            if (!this.sessionWanted()) return;
            const name = fingerprintErrorName(failure);
            if (name === "AlreadyInUse") {
                // 别的程序（登录管理器、sudo 等）正占着设备，稍后再试
                this.retrying = true;
                this.emitState();
                this.scheduleStart(3000);
                return;
            }
            if (name === "NoEnrolledPrints" || name === "PermissionDenied") {
                this.resetDevice("[fingerprint] 指纹不可用，停止指纹");
                return;
            }
            // 其余错误（fprintd 重启、设备已打开但未 claim、驱动卡住等）重新初始化后再试
            this.resetDevice("[fingerprint] 重新初始化指纹设备", failure);
            this.scheduleSetupRetry();
        } finally {
            this.starting = false;
        }
    }

    /** 停止本次验证；keepClaim=true 时保留设备占用，用于失败后的快速重试 */
    private async stopVerify(keepClaim = false) {
        this.clearRetry();
        const device = this.activeDevice;
        const needsStop = this.verifyActive;
        this.running = false;
        this.verifyActive = false;
        this.unlocking = false;
        this.done = true;
        this.retrying = false;
        this.state = this.match ? "matched" : "done";
        this.emitState();
        if (!device) return;
        if (needsStop) {
            await this.call("verifyStop", device.verifyStop()).catch((failure) =>
                console.warn("[fingerprint] 停止验证失败:", failure),
            );
        }
        if (!keepClaim && device.isClaimed()) {
            await this.call("release", device.release()).catch((failure) =>
                console.warn("[fingerprint] 释放设备失败:", failure),
            );
        }
        this.emitState();
    }

    private readonly handleVerifyStatus = (status: { result: string; done: boolean }) => {
        if (!this.running || this.unlocking || !this.sessionWanted()) return;
        this.rawResult = status.result;
        this.result = normalizeVerifyResult(status.result);
        if (status.result === "verify-match") {
            this.unlocking = true;
            this.failureStreak = 0;
            this.match = true;
            this.done = true;
            this.retrying = false;
            this.state = "matched";
            this.reason = "matched";
            this.endedOwner = undefined;
            this.clearLeases();
            this.emitState();
            // 验证成功就是本次会话的终点：释放租约并停止，观察者看到 matched 后自行重新 acquire
            void this.enqueue(() => this.stopVerify());
            return;
        }
        if (status.result === "verify-disconnected") {
            this.resetDevice("[fingerprint] 指纹设备已断开");
            return;
        }
        if (!status.done) {
            this.state = "verifying";
            this.emitState();
            return;
        }
        // 本次验证已结束（匹配失败或错误）：fprintd 仍需要 VerifyStop 才能开始下一次
        this.running = false;
        this.match = false;
        this.done = true;
        this.retrying = false;
        this.state = "failed";
        this.emitState();
        this.failureStreak++;
        void this.enqueue(async () => {
            if (!this.sessionWanted() || !this.ready) {
                await this.stopVerify();
                return;
            }
            // 失败后保留 claim 快速重试；连续失败多次才释放重开，避免驱动长时间卡在同一会话
            const keepClaim = this.failureStreak < VERIFY_FAST_RETRY_MAX;
            await this.stopVerify(keepClaim);
            if (!this.sessionWanted() || !this.ready) return;
            if (!keepClaim) this.failureStreak = 0;
            this.retrying = true;
            this.emitState();
            this.scheduleStart(keepClaim ? 250 : 400);
        });
    };

    private call<T>(label: string, task: Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error(`[fingerprint] ${label} 超时`)), VERIFY_CALL_TIMEOUT);
            task.then(
                (value) => {
                    clearTimeout(timer);
                    resolve(value);
                },
                (failure) => {
                    clearTimeout(timer);
                    reject(failure);
                },
            );
        });
    }
}

/**
 * fprintd 指纹识别。
 *
 * 每个设备同一时间只能被一个客户端 claim，锁屏等场景用完要 release。
 * fprintd 没有设备热插拔信号，`refreshDevices()` 重新枚举并发出 `device-added` /
 * `device-removed`。
 */
export class fingerprint extends EventEmitter<FingerprintEvents> {
    private dbus: dbusIO;
    private client: dbusClient;
    // @ts-expect-error
    private infc: dbusInterface;
    private devices = new Map<string, fingerprintDevice>();
    private ready = false;
    private verifySessionInstance: fingerprintVerifySession | undefined;

    constructor(dbus: dbusIO) {
        super();
        this.dbus = dbus;
        this.client = new dbusClient({ io: dbus });
    }

    async init() {
        if (this.ready) return;
        await this.dbus.connect();
        const manager = await (await this.client.getService(FPRINT_BUS)).getObject(MANAGER_PATH);
        this.infc = await manager.getInterface(MANAGER_IFACE);
        await this.refreshDevices();
        this.ready = true;
    }

    isReady() {
        return this.ready;
    }

    getDevices() {
        return Array.from(this.devices.values());
    }

    /** 已 init 且至少枚举到一个设备；不代表已录入指纹 */
    isAvailable() {
        return this.ready && this.devices.size > 0;
    }

    /** 默认设备上当前用户是否有已录入的指纹 */
    async hasEnrolledFingers(username = "") {
        const device = await this.getDefaultDevice();
        return device ? device.hasEnrolledFingers(username) : false;
    }

    /** 所有消费者共享的验证会话；同一个 fingerprint 实例只有一个 */
    verifySession(op?: FingerprintVerifySessionOptions): fingerprintVerifySession {
        this.verifySessionInstance ??= new fingerprintVerifySession(this, op);
        return this.verifySessionInstance;
    }

    /** 默认指纹设备；没有设备或 fprintd 不可用时返回 undefined */
    async getDefaultDevice(): Promise<fingerprintDevice | undefined> {
        let path: string;
        try {
            [path] = await this.infc.call("GetDefaultDevice").as<"o">();
        } catch {
            return undefined;
        }
        const existing = this.devices.get(path);
        if (existing) return existing;
        return this.addDevice(path);
    }

    /** 重新枚举设备，处理 USB 指纹仪热插拔 */
    async refreshDevices() {
        const [paths] = await this.infc.call("GetDevices").as<"ao">();
        const alive = new Set(paths);
        for (const [path, device] of this.devices) {
            if (alive.has(path)) continue;
            device.destroy();
            this.devices.delete(path);
            this.emit("device-removed", path);
        }
        for (const path of paths) {
            if (this.devices.has(path)) continue;
            const device = await this.addDevice(path);
            if (device) this.emit("device-added", device);
        }
    }

    private async addDevice(path: string) {
        const device = new fingerprintDevice(this.client, path);
        try {
            await device.init();
        } catch (error) {
            console.warn(`[fingerprint] 初始化设备 ${path} 失败:`, error);
            return undefined;
        }
        this.devices.set(path, device);
        return device;
    }

    /** 丢弃设备缓存，下次 init/getDefaultDevice 重新连接；不清理 manager 事件订阅 */
    reset() {
        for (const device of this.devices.values()) device.destroy();
        this.devices.clear();
        this.ready = false;
    }

    destroy() {
        void this.verifySessionInstance?.dispose();
        this.verifySessionInstance = undefined;
        this.reset();
        this.removeAllListeners("device-added");
        this.removeAllListeners("device-removed");
    }
}
