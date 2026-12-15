/**
 * 指纹识别的 registry 适配层。
 *
 * 会话、租约、claim/verify 和超时都在 `MSysApi.fingerprint.verifySession()` 里；
 * 这里只负责：
 * - 把 registry 的 request/stop 动作转成 acquire/release；
 * - 把会话状态和提示发布到 `fingerprint.verify`；
 * - 发布设备列表。
 *
 * 锁屏只是使用 `lock` 命名空间的一个普通客户端。
 */

import type { FingerprintVerifyState, fingerprint } from "../../../src/sys_api/fingerprint";
import type { Registry } from "./registry";
import type { id, RegistrySchema, UserRegistrySchema } from "./registry_schema";

export type FingerprintRegistryOptions = {
    api: fingerprint | undefined;
    raw: Registry<RegistrySchema>;
    user: Registry<UserRegistrySchema>;
    deviceId: string;
    /** 测试环境不连接真实 fprintd */
    testMode: boolean;
};

export type FingerprintTestHooks = {
    match(): void;
    status(result: string, done: boolean): void;
    info(): { ready: boolean; running: boolean; hint: string; visible: boolean };
    /** 测试用：改后续 acquire 的租约时长 */
    lease(timeoutMs: number): void;
};

const STATUS_TEXT: Record<string, string> = {
    "verify-retry-scan": "请再试一次",
    "verify-swipe-too-short": "滑动距离太短，请重试",
    "verify-finger-not-centered": "手指未放正，请重试",
    "verify-remove-and-retry": "请移开手指后重试",
    "verify-too-fast": "扫描太快，请重试",
    "verify-no-match": "指纹不匹配，请重试",
    "verify-disconnected": "指纹设备已断开",
    "verify-unknown-error": "指纹识别失败",
};

const DEFAULT_LEASE_TIMEOUT = 30_000;

function hintFor(state: FingerprintVerifyState): string {
    if (state.state === "matched") return "指纹验证成功";
    if (state.retrying) return "触摸指纹传感器解锁";
    // 不可用时不在锁屏显示提示
    if (state.state === "unavailable") return "";
    if (!state.active) return "";
    if (state.rawResult) return STATUS_TEXT[state.rawResult] ?? "";
    if (state.state === "verifying" || state.state === "idle") return "触摸指纹传感器解锁";
    return "";
}

export function installFingerprintRegistry(op: FingerprintRegistryOptions): FingerprintTestHooks {
    const session = op.api?.verifySession({ testMode: op.testMode });
    const knownPaths = new Set<string>();
    let hintText = "";
    let hintVisible = false;
    let leaseTimeout = DEFAULT_LEASE_TIMEOUT;
    let lastDevice: string | undefined;

    const verifyKey = op.raw.buildVarId("fingerprint[].verify", [op.deviceId]);
    const devicesKey = op.raw.buildVarId("fingerprint[].devices", [op.deviceId]);

    function publish(state: FingerprintVerifyState) {
        op.raw.setData(verifyKey, {
            state: state.state,
            device: state.device,
            result: state.rawResult,
            match: state.match,
            done: state.done,
            hint: hintText,
            error: state.error,
            active: state.active,
            owners: state.owners,
            reason: state.reason,
            endedOwner: state.endedOwner,
        });
        if (state.device !== lastDevice) {
            lastDevice = state.device;
            void publishDevices();
        }
    }

    function applyState(state: FingerprintVerifyState) {
        hintText = hintFor(state);
        hintVisible = hintText !== "";
        publish(state);
    }

    async function publishDevices() {
        if (op.testMode) return;
        const api = op.api;
        if (!api) return;
        let defaultPath: string | undefined;
        try {
            defaultPath = (await api.getDefaultDevice())?.getPath();
        } catch {
            // 没有默认设备
        }
        const ids: id<"fingerprint[].devices[]">[] = [];
        const alive = new Set<string>();
        for (const device of api.getDevices()) {
            const path = device.getPath();
            alive.add(path);
            const [name, scanType, numEnrollStages, enrolledFingers, fingerPresent, fingerNeeded] = await Promise.all([
                device.getName().catch(() => ""),
                device.getScanType().catch(() => ""),
                device.getNumEnrollStages().catch(() => -1),
                device.listEnrolledFingers("").catch(() => [] as string[]),
                device.isFingerPresent().catch(() => false),
                device.isFingerNeeded().catch(() => false),
            ]);
            op.raw.setData(op.raw.buildVarId("fingerprint[].devices[]", [op.deviceId, path]), {
                id: path,
                path,
                name,
                scanType,
                numEnrollStages,
                enrolledFingers,
                fingerPresent,
                fingerNeeded,
                claimed: device.isClaimed(),
                default: path === defaultPath,
            });
            ids.push(path as id<"fingerprint[].devices[]">);
        }
        for (const path of knownPaths) {
            if (!alive.has(path)) op.raw.deleteData(op.raw.buildVarId("fingerprint[].devices[]", [op.deviceId, path]));
        }
        knownPaths.clear();
        for (const path of alive) knownPaths.add(path);
        op.raw.setData(devicesKey, ids);
    }

    const requestKey = op.user.buildVarId("fingerprint[].verify.request", [op.deviceId]);
    const stopKey = op.user.buildVarId("fingerprint[].verify.stop", [op.deviceId]);
    const refreshKey = op.user.buildVarId("fingerprint[].refresh", [op.deviceId]);
    op.user.setSetCallback(requestKey, async (value) => {
        if (typeof value === "string" && value !== "") {
            session?.acquire(value, { ttlMs: leaseTimeout });
        }
    });
    op.user.setSetCallback(stopKey, async (value) => {
        if (typeof value === "string" && value !== "") await session?.release(value);
    });
    op.user.setSetCallback(refreshKey, async (value) => {
        if (!value) return;
        if (op.testMode) {
            op.raw.setData(devicesKey, []);
            return;
        }
        await session?.refresh();
        await publishDevices();
    });

    op.raw.setData(devicesKey, []);
    if (session) {
        session.on("state", applyState);
        applyState(session.getState());
        void publishDevices();
    } else {
        applyState({
            state: "idle",
            match: false,
            done: false,
            retrying: false,
            active: false,
            owners: [],
        });
    }

    return {
        match: () => session?.injectStatus("verify-match", true),
        status: (result, done) => session?.injectStatus(result, done),
        info: () => {
            const state = session?.getState();
            return {
                ready: state !== undefined && state.state !== "unavailable",
                running: state?.state === "verifying",
                hint: hintText,
                visible: hintVisible,
            };
        },
        lease: (timeoutMs) => {
            leaseTimeout = timeoutMs;
        },
    };
}
