import { PortalRequestBase } from "./portal_request";
import type {
    PortalScreenCastSession,
    ScreenCastAcceptResult,
    ScreenCastCapture,
    ScreenCastCaptureSession,
    ScreenCastCursorMode,
    ScreenCastRequest,
    ScreenCastRestoreData,
    ScreenCastSource,
    ScreenCastSourceType,
    ScreenCastStreamInfo,
} from "./types";
import { optionValue, variant, type WireDict } from "./wire";

/** portal target 位。 */
export const SCREEN_CAST_SOURCE_BITS: Record<ScreenCastSourceType, number> = {
    monitor: 1,
    window: 2,
};

const SOURCE_BY_BIT = new Map<number, ScreenCastSourceType>([
    [1, "monitor"],
    [2, "window"],
]);

const CURSOR_BY_BIT = new Map<number, ScreenCastCursorMode>([
    [1, "hidden"],
    [2, "embedded"],
    [4, "metadata"],
]);

export interface ParsedScreenCastOptions {
    types: ScreenCastSourceType[];
    multiple: boolean;
    cursorMode: ScreenCastCursorMode;
    /** v4 起才有；当前后端只广告 v3，保留字段给以后恢复会话 */
    restoreData?: ScreenCastRestoreData;
    persistMode: number;
}

/** 解析 SelectSources 的 a{sv}。 */
export function parseScreenCastOptions(options: WireDict | undefined): ParsedScreenCastOptions {
    const dict = Array.isArray(options) ? options : [];
    const typeBits = optionValue(dict, "types", "u") ?? 1;
    const types: ScreenCastSourceType[] = [];
    for (const [bit, type] of SOURCE_BY_BIT) {
        if (typeBits & bit) types.push(type);
    }
    const multiple = optionValue(dict, "multiple", "b") ?? false;
    const cursorBits = optionValue(dict, "cursor_mode", "u") ?? 1;
    const cursorMode = CURSOR_BY_BIT.get(cursorBits) ?? "hidden";
    const persistMode = optionValue(dict, "persist_mode", "u") ?? 0;
    return { types, multiple, cursorMode, persistMode };
}

/** Start 的 streams 结果：a(ua{sv})。 */
export function screenCastStreamsResults(streams: ScreenCastStreamInfo[]): WireDict {
    const wire = streams.map((stream): [number, WireDict] => {
        const props: WireDict = [];
        // position 按协议只对 monitor 有意义。
        if (stream.sourceType === 1) {
            props.push([
                "position",
                variant("(ii)", [[Math.round(stream.position?.x ?? 0), Math.round(stream.position?.y ?? 0)]]),
            ]);
        }
        props.push(["size", variant("(ii)", [[Math.round(stream.size.width), Math.round(stream.size.height)]])]);
        props.push(["source_type", variant("u", [stream.sourceType])]);
        return [stream.nodeId, props];
    });
    return [["streams", variant("a(ua{sv})", [wire])]];
}

function mapStream(stream: ScreenCastCaptureSession["streams"][number]): ScreenCastStreamInfo {
    return {
        nodeId: stream.nodeId,
        serial: stream.serial,
        sourceType: stream.sourceType,
        position: stream.position,
        size: stream.size,
    };
}

export interface ScreenCastSessionCallbacks {
    /** 桌面请求停止；由 portal 后端停掉抓帧并向应用发 Closed */
    onStopRequest(reason: "desktop" | "error"): void;
}

/** 交给桌面的录制会话，同时实现 portal 的 Session 生命周期。 */
export class PortalScreenCastSessionImpl implements PortalScreenCastSession {
    readonly id: string;
    readonly appId: string;
    readonly streams: ScreenCastStreamInfo[];

    private readonly callbacks: ScreenCastSessionCallbacks;
    private readonly handlers = new Set<(reason: "app" | "desktop" | "error") => void>();
    private stoppedReason?: "app" | "desktop" | "error";
    private stopping = false;

    constructor(op: {
        id: string;
        appId: string;
        capture: ScreenCastCaptureSession;
        callbacks: ScreenCastSessionCallbacks;
    }) {
        this.id = op.id;
        this.appId = op.appId;
        this.streams = op.capture.streams.map(mapStream);
        this.callbacks = op.callbacks;
    }

    async stop(): Promise<void> {
        if (this.stoppedReason || this.stopping) return;
        this.stopping = true;
        this.callbacks.onStopRequest("desktop");
    }

    onStop(handler: (reason: "app" | "desktop" | "error") => void): () => void {
        if (this.stoppedReason) {
            handler(this.stoppedReason);
            return () => {};
        }
        this.handlers.add(handler);
        return () => {
            this.handlers.delete(handler);
        };
    }

    /** 后端停止抓帧后调用；只触发一次。 */
    notifyStopped(reason: "app" | "desktop" | "error"): void {
        if (this.stoppedReason) return;
        this.stoppedReason = reason;
        const handlers = [...this.handlers];
        this.handlers.clear();
        for (const handler of handlers) {
            try {
                handler(reason);
            } catch (e) {
                console.warn("[portal] screencast onStop handler error:", e);
            }
        }
    }
}

/**
 * 一次 Start 请求。桌面 `accept` 选好源后由后端调用 `MSysApi.screencast.start`，
 * 再把节点 id 编成 portal 的 streams 结果。
 */
export class ScreenCastRequestImpl extends PortalRequestBase implements ScreenCastRequest {
    readonly sessionId: string;
    readonly types: ScreenCastSourceType[];
    readonly multiple: boolean;
    readonly cursorMode: ScreenCastCursorMode;
    readonly restoreData?: ScreenCastRestoreData;

    private readonly capture?: ScreenCastCapture;
    private readonly createSession: (capture: ScreenCastCaptureSession) => PortalScreenCastSession;
    private accepted = false;

    constructor(op: {
        id: string;
        appId: string;
        parentWindow: string;
        sessionId: string;
        options: ParsedScreenCastOptions;
        capture?: ScreenCastCapture;
        createSession: (capture: ScreenCastCaptureSession) => PortalScreenCastSession;
    }) {
        super({
            id: op.id,
            appId: op.appId,
            parentWindow: op.parentWindow,
            modal: true,
        });
        this.sessionId = op.sessionId;
        this.types = op.options.types;
        this.multiple = op.options.multiple;
        this.cursorMode = op.options.cursorMode;
        this.restoreData = op.options.restoreData;
        this.capture = op.capture;
        this.createSession = op.createSession;
    }

    /** 没有桌面 UI 时用整屏；请求了普通源才允许这样兜底。 */
    async acceptDefault(): Promise<ScreenCastAcceptResult> {
        if (this.types.length > 0 && !this.types.includes("monitor")) {
            await this.fail("desktop 没有注册 screencast.request 监听，无法选择窗口源");
            return { ok: false, error: "desktop 没有注册 screencast.request 监听" };
        }
        return this.accept([{ type: "monitor" }]);
    }

    async accept(
        sources: ScreenCastSource[],
        options?: { frameRate?: number; allowAnyType?: boolean },
    ): Promise<ScreenCastAcceptResult> {
        if (this.isClosed) return { ok: false, error: "请求已结束" };
        if (this.accepted) return { ok: false, error: "请求已经接受" };
        if (!this.capture) {
            const error = "录屏抓帧 API 不可用";
            await this.fail(error);
            return { ok: false, error };
        }

        const selected = normalizeScreenCastSources(sources, this.types, this.multiple, options?.allowAnyType === true);
        if (selected.length === 0) {
            const error = "没有可用的录制源";
            await this.fail(error);
            return { ok: false, error };
        }

        let capture: ScreenCastCaptureSession;
        try {
            capture = await this.capture.start(selected, { frameRate: options?.frameRate });
        } catch (e) {
            const error = e instanceof Error ? e.message : String(e);
            console.warn(`[portal] screencast start failed: ${error}`);
            await this.fail(error);
            return { ok: false, error };
        }
        if (this.isClosed) {
            await capture.stop().catch(() => {});
            return { ok: false, error: "请求已结束" };
        }
        try {
            this.accepted = true;
            const session = this.createSession(capture);
            this.finish(0, screenCastStreamsResults(session.streams));
            return { ok: true, session };
        } catch (e) {
            await capture.stop().catch(() => {});
            const error = e instanceof Error ? e.message : String(e);
            await this.fail(error);
            return { ok: false, error };
        }
    }
}

export function normalizeScreenCastSources(
    sources: ScreenCastSource[],
    allowed: ScreenCastSourceType[],
    multiple: boolean,
    allowAnyType = false,
): ScreenCastSource[] {
    const list = Array.isArray(sources) ? sources : [];
    const out: ScreenCastSource[] = [];
    for (const source of list) {
        if (source.type !== "monitor" && source.type !== "window") continue;
        if (!allowAnyType && allowed.length > 0 && !allowed.includes(source.type)) continue;
        if (source.type === "window" && !source.id) continue;
        out.push(source);
        if (!multiple) break;
    }
    return out;
}
