import type { ComputeBackend, ComputePermission, PermissionRecord } from "./types";

const ALLOW: PermissionRecord = { wasm: "allow", webgpu: "allow" };

/**
 * 按应用记录 wasm / webgpu 权限。
 *
 * v1 默认全部 allow；"ask" 先按 allow 处理，等授权弹窗接入后再改成等待用户选择。
 */
export class PermissionStore {
    private readonly records = new Map<string, PermissionRecord>();

    get(appKey: string): PermissionRecord {
        return this.records.get(appKey) ?? ALLOW;
    }

    set(appKey: string, permission: Partial<PermissionRecord>) {
        const current = this.get(appKey);
        this.records.set(appKey, {
            wasm: permission.wasm ?? current.wasm,
            webgpu: permission.webgpu ?? current.webgpu,
        });
    }

    granted(appKey: string, requested: ComputeBackend[]): ComputeBackend[] {
        const record = this.get(appKey);
        return requested.filter((backend) => record[backend] !== "deny");
    }

    static parse(value: unknown): ComputePermission | undefined {
        return value === "allow" || value === "ask" || value === "deny" ? value : undefined;
    }
}
