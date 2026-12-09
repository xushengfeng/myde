const fs = require("node:fs") as typeof import("node:fs");

import { dbusClient, type dbusIO, type dbusMetaInterface, dbusServer, MessageType } from "myde-dbus";
import { EventEmitter } from "../../event-emitter/event-emitter";
import { ComputeError } from "./errors";
import { PermissionStore } from "./permission";
import { type Resource, type ResourceClock, systemClock } from "./resource";
import { selectDevice } from "./scheduler";
import {
    type CreateResourceRequest,
    type Job,
    type Session,
    Session as SessionImpl,
    type SubmitRequest,
} from "./session";
import {
    type ComputeBackend,
    type ComputeDevice,
    type ComputeExecutor,
    type ComputeInfo,
    type ComputeLimits,
    DEFAULT_LIMITS,
    type JobInfo,
    type JobInput,
    type JobOptions,
    type JobOutput,
    type PermissionRecord,
    type ResourceKind,
} from "./types";
import {
    asWireDict,
    bodyBytes,
    bodyT,
    dictVar,
    getBigInt,
    getBool,
    getDict,
    getDictArray,
    getObjectPath,
    getString,
    getStringArray,
    getUint,
    getUintArray,
    optionValue,
    variant,
    type WireDict,
} from "./wire";

const DEFAULT_BUS_NAME = "org.myde.Compute";
const DEFAULT_OBJECT_PATH = "/org/myde/Compute";

const MANAGER_IFACE = "org.myde.Compute.Manager";
const SESSION_IFACE = "org.myde.Compute.Session";
const RESOURCE_IFACE = "org.myde.Compute.Resource";
const JOB_IFACE = "org.myde.Compute.Job";

export type ComputeEvents = {
    changed: [];
    error: [Error];
};

export interface ComputeServiceOptions {
    executor?: ComputeExecutor;
    limits?: Partial<ComputeLimits>;
    busName?: string;
    objectPath?: string;
    idleTtlMs?: number;
    clock?: ResourceClock;
    permission?: PermissionStore;
}

interface ResourceEntry {
    resource: Resource;
    session: Session;
}

interface JobEntry {
    job: Job;
    session: Session;
}

const UNSUPPORTED_EXECUTOR: ComputeExecutor = {
    devices: () => [],
    execute: async () => {
        throw new ComputeError("Unsupported", "没有可用的计算执行器");
    },
    close: async () => {},
};

function ret(signature: string, ...value: unknown[]) {
    return { signature, value };
}

function normalizeBackend(value: string): ComputeBackend {
    if (value === "wasm" || value === "webgpu") return value;
    throw new ComputeError("InvalidArgument", `未知后端 ${value}`);
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

/**
 * 算力共享服务。
 *
 * D-Bus 只负责控制面；资源数据在 v1 直接走 ay。执行器由桌面注入，
 * 纯 Node 测试可以注入假执行器。
 */
export class compute extends EventEmitter<ComputeEvents> {
    private readonly server: dbusServer;
    private readonly client: dbusClient;
    private readonly executor: ComputeExecutor;
    private readonly limits: ComputeLimits;
    private readonly objectPath: string;
    private readonly clock: ResourceClock;
    private readonly idleTtlMs: number;
    private readonly permission: PermissionStore;
    private readonly sessions = new Map<string, Session>();
    private readonly resources = new Map<string, ResourceEntry>();
    private readonly jobs = new Map<string, JobEntry>();
    private readonly appKeys = new Map<string, string>();
    private meta?: dbusMetaInterface;
    private offOwner?: () => void;
    private currentSender: string | undefined;
    private nextSession = 1;
    private initialized = false;

    constructor(dbus: dbusIO, options?: ComputeServiceOptions) {
        super();
        this.objectPath = options?.objectPath ?? DEFAULT_OBJECT_PATH;
        this.server = new dbusServer(dbus, options?.busName ?? DEFAULT_BUS_NAME);
        this.client = new dbusClient({ io: dbus });
        this.executor = options?.executor ?? UNSUPPORTED_EXECUTOR;
        this.clock = options?.clock ?? systemClock;
        this.idleTtlMs = options?.idleTtlMs ?? 60_000;
        this.limits = { ...DEFAULT_LIMITS, ...options?.limits };
        this.permission = options?.permission ?? new PermissionStore();

        // dbusServer 的 handler 只拿方法参数，不传 sender；在它之前记录当前 MethodCall 的 sender。
        // myde-dbus 0.5.4 仍是这个行为。
        this.currentSender = undefined;
        dbus.addMessageHandler((message) => {
            if (message.getType() === MessageType.MethodCall) this.currentSender = message.getSender();
        });
    }

    async init() {
        if (this.initialized) return;
        this.initialized = true;
        await this.server.init();
        this.server.addObject(this.objectPath, MANAGER_IFACE, {
            GetInfo: () => ret("a{sv}", this.managerInfoDict()),
            ListDevices: () =>
                ret(
                    "aa{sv}",
                    this.devices().map((device) => this.deviceDict(device)),
                ),
            CreateSession: (options: unknown) => this.createSession(options).then((path) => ret("o", path)),
        });
        this.meta = await this.client.getMetaInterface();
        this.offOwner = await this.meta.onNameOwnerChanged((name, _oldOwner, newOwner) => {
            if (newOwner) return;
            for (const session of [...this.sessions.values()]) {
                if (session.sender === name) session.close("owner-gone");
            }
        });
    }

    async dispose() {
        for (const session of [...this.sessions.values()]) session.close("service-closed");
        this.offOwner?.();
        this.offOwner = undefined;
        this.server.removeObject(this.objectPath);
        await this.executor.close();
        this.initialized = false;
    }

    getInfo(): ComputeInfo {
        return {
            version: 1,
            enabled: true,
            capabilities: ["wasm", "webgpu"],
            devices: this.devices().length,
            jobs: this.getJobs().length,
            limits: { ...this.limits },
        };
    }

    listDevices(): ComputeDevice[] {
        return this.devices();
    }

    getJobs(): JobInfo[] {
        return [...this.sessions.values()].flatMap((session) => session.getJobs().map((job) => job.info()));
    }

    getPermissions(appKey: string): PermissionRecord {
        return this.permission.get(appKey);
    }

    setPermission(appKey: string, permission: Partial<PermissionRecord>) {
        this.permission.set(appKey, permission);
        this.emitManagerChanged();
        this.emit("changed");
    }

    /** 授权弹窗后续接入；v1 没有等待中的请求。 */
    async approveRequest(_requestId: string, _decision: "once" | "session" | "always" | "deny"): Promise<void> {}

    private devices(): ComputeDevice[] {
        return this.executor.devices();
    }

    private async createSession(options: unknown): Promise<string> {
        const sender = this.currentSender;
        if (!sender) throw new ComputeError("Unauthorized", "无法识别调用者");
        const dict = asWireDict(options);
        const requested = [...new Set(getStringArrayRequired(dict, "backends").map(normalizeBackend))];
        if (requested.length === 0) throw new ComputeError("InvalidArgument", "backends 不能为空");
        const appKey = await this.resolveAppKey(sender);
        const granted = this.permission.granted(appKey, requested);
        if (granted.length === 0) throw new ComputeError("Unauthorized", "没有请求的算力权限");

        const device = getString(dict, "device", "auto");
        const allowRemote = getBool(dict, "allowRemote", false);
        const remotePeers = getStringArray(dict, "remotePeers", []);
        const idleTtlMs = clamp(getUint(dict, "idleTtlMs", this.idleTtlMs), 1000, 2_147_483_647);
        const sessionPath = `${this.objectPath}/session/${this.nextSession++}`;
        const session = new SessionImpl({
            id: sessionPath,
            path: sessionPath,
            sender,
            grantedBackends: granted,
            executor: this.executor,
            limits: this.limits,
            clock: this.clock,
            idleTtlMs,
            device,
            allowRemote,
            remotePeers,
            selectDevice: (kind, requestedDevice) => selectDevice(this.devices(), kind, requestedDevice),
        });
        this.sessions.set(sessionPath, session);
        this.addSessionObject(session);
        this.bindSessionEvents(session);
        this.emitManagerChanged();
        this.emit("changed");
        return sessionPath;
    }

    private bindSessionEvents(session: Session) {
        session.on("resource", (resource) => this.addResourceObject(session, resource));
        session.on("resourceChanged", (resource) => this.emitResourceChanged(resource));
        session.on("resourceRemoved", (resource, reason) => this.removeResourceObject(resource, reason));
        session.on("job", (job) => this.addJobObject(session, job));
        session.on("jobChanged", (job) => this.emitJobChanged(session, job));
        session.on("jobRemoved", (job) => this.removeJobObject(job));
        session.on("closed", (reason) => this.handleSessionClosed(session, reason));
    }

    private addSessionObject(session: Session) {
        this.server.addObject(session.path, SESSION_IFACE, {
            GetInfo: () => {
                this.requireSender(session);
                return ret("a{sv}", this.sessionInfoDict(session));
            },
            CreateResource: (info: unknown, data: unknown) => {
                this.requireSender(session);
                const resource = this.createResource(session, asWireDict(info), bodyBytes(data, "data"));
                return ret("o", resource.id);
            },
            Submit: (request: unknown) => {
                this.requireSender(session);
                const job = this.submit(session, asWireDict(request));
                return ret("o", job.id);
            },
            CancelJob: (jobId: string) => {
                this.requireSender(session);
                session.cancelJob(jobId, "cancelled");
            },
            GetJobs: () => {
                this.requireSender(session);
                return ret(
                    "aa{sv}",
                    session.getJobs().map((job) => this.jobDict(job)),
                );
            },
            ResourceAlive: (resourceId: string) => {
                this.requireSender(session);
                return ret("b", session.resourceAlive(resourceId));
            },
            Renew: () => {
                this.requireSender(session);
                return ret("a{sv}", [["expiresInMs", variant("u", session.renew())]]);
            },
            Close: () => {
                this.requireSender(session);
                session.close("closed");
            },
        });
    }

    private addResourceObject(session: Session, resource: Resource) {
        this.resources.set(resource.id, { resource, session });
        this.server.addObject(resource.id, RESOURCE_IFACE, {
            GetInfo: () => {
                this.requireSender(session);
                return ret("a{sv}", this.resourceDict(resource));
            },
            Append: (offset: bigint, data: unknown) => {
                this.requireSender(session);
                resource.append(bodyT(offset, "offset"), bodyBytes(data, "data"));
            },
            Finish: () => {
                this.requireSender(session);
                resource.finish();
            },
            CancelTransfer: () => {
                this.requireSender(session);
                resource.cancelTransfer();
            },
            Read: (offset: bigint, length: bigint) => {
                this.requireSender(session);
                const size = Math.min(bodyT(length, "length"), this.limits.maxReadBytes);
                return ret("ay", resource.read(bodyT(offset, "offset"), size));
            },
            Renew: (ttlMs: number) => {
                this.requireSender(session);
                resource.renew(clamp(ttlMs, 1, this.limits.maxResourceTtlMs));
                return ret("a{sv}", [["expiresInMs", variant("u", resource.remainingMs)]]);
            },
            Release: (force: boolean) => {
                this.requireSender(session);
                if (force) session.cancelJobsUsing(resource.id);
                resource.release(force);
            },
            Ping: () => {
                this.requireSender(session);
                return ret("b", true);
            },
        });
    }

    private addJobObject(session: Session, job: Job) {
        this.jobs.set(job.id, { job, session });
        this.server.addObject(job.id, JOB_IFACE, {
            GetState: () => {
                this.requireSender(session);
                return ret("a{sv}", this.jobDict(job));
            },
            GetOutputs: () => {
                this.requireSender(session);
                return ret(
                    "ao",
                    job.outputs.map(({ resource }) => resource.id),
                );
            },
            Cancel: () => {
                this.requireSender(session);
                session.cancelJob(job.id, "cancelled");
            },
            Release: () => {
                this.requireSender(session);
                job.release();
            },
        });
    }

    private createResource(session: Session, info: WireDict, data: Uint8Array): Resource {
        const kind = getString(info, "kind") as ResourceKind;
        const name = getString(info, "name", "");
        const ttlMs = getUint(info, "ttlMs");
        const declared = optionValue(info, "size") ? getBigInt(info, "size") : -1;
        let size = declared;
        if (data.byteLength > 0) {
            if (size >= 0 && size !== data.byteLength) {
                throw new ComputeError("InvalidArgument", "size 与 data 长度不一致");
            }
            size = data.byteLength;
        }
        if (size < 0) throw new ComputeError("InvalidArgument", "缺少 size 或 data");
        const request: CreateResourceRequest = {
            kind,
            name,
            size,
            ttlMs,
            data: data.byteLength > 0 ? data : undefined,
        };
        return session.createResource(request);
    }

    private submit(session: Session, request: WireDict): Job {
        const kind = normalizeBackend(getString(request, "kind"));
        const code = getObjectPath(request, "code");
        const inputs = getDictArray(request, "inputs", []).map((input) => this.parseInput(input));
        const outputs = getDictArray(request, "outputs", []).map((output) => this.parseOutput(output));
        const options = getDict(request, "options") ?? [];
        const jobOptions = this.parseOptions(options, kind);
        const submit: SubmitRequest = { kind, code, inputs, outputs, options: jobOptions };
        return session.submit(submit).job;
    }

    private parseInput(input: WireDict): JobInput {
        const result: JobInput = {
            resource: getObjectPath(input, "resource"),
            name: getString(input, "name", ""),
        };
        if (optionValue(input, "wasmOffset")) result.wasmOffset = getUint(input, "wasmOffset");
        if (optionValue(input, "binding")) result.binding = getUint(input, "binding");
        if (optionValue(input, "access")) result.access = getString(input, "access") as JobInput["access"];
        return result;
    }

    private parseOutput(output: WireDict): JobOutput {
        const result: JobOutput = {
            name: getString(output, "name"),
            byteLength: getBigInt(output, "byteLength"),
            ttlMs: getUint(output, "ttlMs"),
        };
        if (optionValue(output, "wasmOffset")) result.wasmOffset = getUint(output, "wasmOffset");
        if (optionValue(output, "binding")) result.binding = getUint(output, "binding");
        return result;
    }

    private parseOptions(options: WireDict, kind: ComputeBackend): JobOptions {
        const deadlineMs = clamp(getUint(options, "deadlineMs", this.limits.maxJobMs), 1, this.limits.maxJobMs);
        const queueTimeoutMs = clamp(
            getUint(options, "queueTimeoutMs", this.limits.maxQueueMs),
            1,
            this.limits.maxQueueMs,
        );
        const retry = getString(options, "retry", "none");
        if (retry !== "none" && retry !== "another-device") {
            throw new ComputeError("InvalidArgument", "retry 只能是 none / another-device");
        }
        const workgroups = getUintArray(options, "workgroups");
        if (workgroups && (workgroups.length !== 3 || workgroups.some((value) => value <= 0))) {
            throw new ComputeError("InvalidArgument", "workgroups 必须是 3 个正整数");
        }
        return {
            deadlineMs,
            queueTimeoutMs,
            device: getString(options, "device", ""),
            retry,
            entrypoint: getString(options, "entrypoint", kind === "wasm" ? "run" : "main"),
            workgroups: workgroups
                ? ([workgroups[0], workgroups[1], workgroups[2]] as [number, number, number])
                : undefined,
        };
    }

    private emitResourceChanged(resource: Resource) {
        void this.server
            .emitSignal(resource.id, RESOURCE_IFACE, "Changed", "a{sv}", [this.resourceDict(resource)])
            .catch((error) => this.emit("error", error));
    }

    private removeResourceObject(resource: Resource, reason: string) {
        void this.server
            .emitSignal(resource.id, RESOURCE_IFACE, "Released", "s", [reason])
            .catch((error) => this.emit("error", error));
        this.server.removeObject(resource.id, RESOURCE_IFACE);
        this.resources.delete(resource.id);
    }

    private emitJobChanged(session: Session, job: Job) {
        const state = this.jobDict(job);
        void this.server
            .emitSignal(session.path, SESSION_IFACE, "JobChanged", "sa{sv}", [job.id, state])
            .catch((error) => this.emit("error", error));
        void this.server
            .emitSignal(job.id, JOB_IFACE, "Changed", "a{sv}", [state])
            .catch((error) => this.emit("error", error));
        this.emit("changed");
    }

    private removeJobObject(job: Job) {
        this.server.removeObject(job.id, JOB_IFACE);
        this.jobs.delete(job.id);
        this.emit("changed");
    }

    private handleSessionClosed(session: Session, reason: string) {
        if (!this.sessions.has(session.path)) return;
        void this.server
            .emitSignal(session.path, SESSION_IFACE, "Closed", "s", [reason])
            .catch((error) => this.emit("error", error));
        this.server.removeObject(session.path, SESSION_IFACE);
        this.sessions.delete(session.path);
        this.emitManagerChanged();
        this.emit("changed");
    }

    private emitManagerChanged() {
        if (!this.initialized) return;
        void this.server
            .emitSignal(this.objectPath, MANAGER_IFACE, "Changed", "a{sv}", [this.managerInfoDict()])
            .catch((error) => this.emit("error", error));
    }

    private requireSender(session: Session) {
        if (!this.currentSender || this.currentSender !== session.sender) {
            throw new ComputeError("Unauthorized", "调用者不是会话所有者");
        }
    }

    private async resolveAppKey(sender: string): Promise<string> {
        const cached = this.appKeys.get(sender);
        if (cached) return cached;
        let key = sender;
        try {
            if (this.meta) {
                const [uid] = await this.meta.GetConnectionUnixUser(sender);
                const [pid] = await this.meta.GetConnectionUnixProcessID(sender);
                const exe = fs.readlinkSync(`/proc/${pid}/exe`);
                key = `${uid}:${exe}`;
            }
        } catch {
            // 取不到凭据时退回唯一名；默认权限仍然是 allow。
        }
        this.appKeys.set(sender, key);
        return key;
    }

    private sessionInfoDict(session: Session): WireDict {
        const info = session.info();
        return [
            ["grantedBackends", variant("as", info.grantedBackends)],
            ["expiresInMs", variant("u", Math.floor(info.expiresInMs))],
            ["jobs", variant("u", info.jobs)],
            ["resources", variant("u", info.resources)],
        ];
    }

    private managerInfoDict(): WireDict {
        const info = this.getInfo();
        return [
            ["version", variant("u", info.version)],
            ["enabled", variant("b", info.enabled)],
            ["capabilities", variant("as", info.capabilities)],
            ["devices", variant("u", info.devices)],
            ["jobs", variant("u", info.jobs)],
            ["limits", dictVar(this.limitsDict())],
        ];
    }

    private limitsDict(): WireDict {
        return [
            ["maxResourceBytes", variant("t", BigInt(this.limits.maxResourceBytes))],
            ["maxJobBytes", variant("t", BigInt(this.limits.maxJobBytes))],
            ["maxReadBytes", variant("u", this.limits.maxReadBytes)],
            ["maxResourceTtlMs", variant("u", this.limits.maxResourceTtlMs)],
            ["maxJobMs", variant("u", this.limits.maxJobMs)],
            ["maxQueueMs", variant("u", this.limits.maxQueueMs)],
        ];
    }

    private deviceDict(device: ComputeDevice): WireDict {
        return [
            ["id", variant("s", device.id)],
            ["peerId", variant("s", device.peerId)],
            ["kind", variant("s", device.kind)],
            ["name", variant("s", device.name)],
            ["backends", variant("as", device.backends)],
            ["memoryBytes", variant("t", BigInt(device.memoryBytes))],
            ["maxJobBytes", variant("t", BigInt(device.maxJobBytes))],
            ["state", variant("s", device.state)],
            ["queueDepth", variant("u", device.queueDepth)],
            ["etaMs", variant("u", device.etaMs)],
            ["thermalC", variant("d", device.thermalC)],
            ["power", variant("s", device.power)],
            ["batteryPercent", variant("u", device.batteryPercent)],
            ["cachedCode", variant("as", device.cachedCode)],
            ["freshnessMs", variant("u", device.freshnessMs)],
        ];
    }

    private resourceDict(resource: Resource): WireDict {
        const info = resource.info();
        const dict: WireDict = [
            ["id", variant("s", info.id)],
            ["kind", variant("s", info.kind)],
            ["name", variant("s", info.name)],
            ["state", variant("s", info.state)],
            ["size", variant("t", BigInt(info.size))],
            ["transferred", variant("t", BigInt(info.transferred))],
            ["progress", variant("d", info.progress)],
            ["hash", variant("s", info.hash)],
            ["expiresInMs", variant("u", Math.floor(info.expiresInMs))],
            ["refs", variant("u", info.refs)],
            ["errorCode", variant("s", info.errorCode)],
            ["error", variant("s", info.error)],
        ];
        if (info.transfer) {
            dict.push([
                "transfer",
                dictVar([
                    ["target", variant("s", info.transfer.target)],
                    ["jobId", variant("s", info.transfer.jobId)],
                    ["direction", variant("s", info.transfer.direction)],
                    ["state", variant("s", info.transfer.state)],
                    ["progress", variant("d", info.transfer.progress)],
                    ["bytes", variant("t", BigInt(info.transfer.bytes))],
                ]),
            ]);
        }
        return dict;
    }

    private jobDict(job: Job): WireDict {
        const info = job.info();
        return [
            ["state", variant("s", info.state)],
            ["device", variant("s", info.device)],
            ["queuePosition", variant("u", info.queuePosition)],
            ["etaMs", variant("u", info.etaMs)],
            ["startedAtMs", variant("t", BigInt(info.startedAtMs))],
            ["errorCode", variant("s", info.errorCode)],
            ["error", variant("s", info.error)],
            ["outputs", variant("ao", info.outputs)],
        ];
    }
}

function getStringArrayRequired(dict: WireDict, key: string): string[] {
    const entry = optionValue(dict, key);
    if (!entry) throw new ComputeError("InvalidArgument", `缺少 ${key}`);
    if (entry.signature !== "as") throw new ComputeError("InvalidArgument", `${key} 需要 as`);
    return (entry.value as unknown[])[0] as string[];
}
