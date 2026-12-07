import { ComputeError } from "./errors";
import type { ComputeBackend, ComputeDevice } from "./types";

/**
 * 选择目标设备。
 *
 * - `auto` / `local`：优先本机，找不到本机时才在 auto 下考虑远程；
 * - `local:<id>`：本机具体设备；
 * - `peer:<peerId>`：该 peer 下第一个支持该后端的设备；
 * - `peer:<peerId>/<device>`：该 peer 的具体设备。
 */
export function selectDevice(devices: ComputeDevice[], kind: ComputeBackend, requested: string): string {
    const candidates = devices.filter((device) => device.backends.includes(kind) && device.state === "available");

    if (requested.startsWith("peer:")) {
        const rest = requested.slice("peer:".length);
        const slash = rest.indexOf("/");
        const peerId = slash >= 0 ? rest.slice(0, slash) : rest;
        const deviceId = slash >= 0 ? rest.slice(slash + 1) : "";
        const peerDevices = candidates.filter((device) => device.peerId === peerId);
        if (peerDevices.length === 0) {
            throw new ComputeError("PeerOffline", `peer ${peerId} 没有可用的 ${kind} 设备`);
        }
        if (!deviceId) return peerDevices[0].id;
        const exact = peerDevices.find(
            (device) =>
                device.id === requested ||
                device.id === `peer:${peerId}/${deviceId}` ||
                device.id.endsWith(`/${deviceId}`) ||
                device.id === `local:${deviceId}`,
        );
        if (!exact) throw new ComputeError("NotFound", `peer ${peerId} 上不存在设备 ${deviceId}`);
        return exact.id;
    }

    if (requested === "auto" || requested === "local" || requested === "") {
        const preferred = candidates.find(
            (device) => !device.peerId && device.kind === (kind === "webgpu" ? "gpu" : "cpu"),
        );
        const local = preferred ?? candidates.find((device) => !device.peerId);
        if (local) return local.id;
        if (requested !== "auto") throw new ComputeError("Unsupported", `没有可用的本机 ${kind} 设备`);
        const remote = candidates.find((device) => device.peerId);
        if (remote) return remote.id;
        throw new ComputeError("Unsupported", `没有可用的 ${kind} 设备`);
    }

    const exact = devices.find((device) => device.id === requested || device.id === `local:${requested}`);
    if (!exact) throw new ComputeError("NotFound", `设备不存在：${requested}`);
    if (!exact.backends.includes(kind)) {
        throw new ComputeError("Unsupported", `设备 ${exact.id} 不支持 ${kind}`);
    }
    if (exact.state !== "available") throw new ComputeError("Busy", `设备 ${exact.id} 当前不可用`);
    return exact.id;
}
