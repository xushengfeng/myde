import type { ComputeDevice, ComputeExecutor, RunJob } from "../../sys_api/compute/types";
import type { RemoteCompute } from "./remote";

/** 本地 Worker 和远程 peer 共用一个执行器接口；按 device 前缀路由。 */
export class HybridExecutor implements ComputeExecutor {
    constructor(
        private readonly local: ComputeExecutor,
        private readonly remote: RemoteCompute,
    ) {}

    devices(): ComputeDevice[] {
        return [...this.local.devices(), ...this.remote.devices()];
    }

    execute(job: RunJob, signal: AbortSignal): Promise<Map<string, Uint8Array>> {
        return job.device.startsWith("peer:") ? this.remote.execute(job, signal) : this.local.execute(job, signal);
    }

    async close() {
        await this.remote.close();
        await this.local.close();
    }
}
