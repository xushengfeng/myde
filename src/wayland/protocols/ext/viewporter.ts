import { defineModule, type ModuleCtx, type SurfaceId, type WaylandObjectId2 } from "../../module";

/**
 * viewporter
 *
 * 由 server.ts 的 newOp() 迁出；handler 只认 ctx，不接触 WaylandClient。
 */
// 状态类型归本模块声明（P3）
declare module "../../module" {
    interface WaylandDataRegistry {
        wp_viewport: {
            surface: SurfaceId;
        };
    }
    interface WaylandDomainRegistry {
        viewporter: {
            /** surface → 该 surface 的 viewport 对象 */
            bySurface: Map<SurfaceId, WaylandObjectId2<"wp_viewport">>;
            /** viewport → surface；surface 销毁后 viewport 仍可 destroy，需要反查 */
            byObject: Map<WaylandObjectId2<"wp_viewport">, SurfaceId>;
        };
    }
}

function forgetSurface(ctx: ModuleCtx, surfaceId: SurfaceId): void {
    const domain = ctx.domain.viewporter;
    const viewportId = domain.bySurface.get(surfaceId);
    if (viewportId === undefined) return;
    domain.bySurface.delete(surfaceId);
    domain.byObject.delete(viewportId);
}

/**
 * 取 viewport 关联的 surface。
 *
 * 协议允许 surface 先销毁、之后才 destroy viewport；此时 viewport 已无关联
 * surface（其余请求要报 no_surface）。不能直接按 id 查对象表：id 可能已经
 * 被客户端复用给别的对象。
 */
function associatedSurface(ctx: ModuleCtx, viewportId: WaylandObjectId2<"wp_viewport">) {
    const surfaceId = ctx.domain.viewporter.byObject.get(viewportId);
    if (surfaceId === undefined) return undefined;
    return ctx.objects.getOption(surfaceId);
}

export const viewporterModule = defineModule({
    name: "viewporter",
    domain: {
        viewporter: () => ({ bySurface: new Map(), byObject: new Map() }),
    },
    hooks: {
        /** surface 销毁后 viewport 不再有状态可改；对象本身留给客户端 destroy。 */
        onDestroy: (surfaceId, ctx) => {
            forgetSurface(ctx, surfaceId);
        },
        /**
         * 由 wl_surface.commit 触发（像素已合成、渲染之前）。
         *
         * viewport 的 source/destination 是持续生效的双缓冲状态：commit 后要一直用到下一次
         * set_source/set_destination，不能只在设置它的那次 commit 生效。Chrome 的 popup
         * 收缩就是靠 set_source 裁掉旧内容，读 pending 会让第二次之后的裁剪丢失。
         */
        onFrame: (surfaceId, canvas, _pending, ctx) => {
            const surface = ctx.objects.get(surfaceId);
            const data = surface.data.current;
            const viewport = data.viewport;
            const source = viewport?.source;
            if (!source) return;
            // source 是 surface-local 坐标（已过 buffer_scale），落到 buffer 像素要乘回去。
            // destination 只决定显示尺寸，由 core 记录为 surface 逻辑尺寸；不能在这里
            // 把画布缩到 destination，否则分数缩放会丢掉客户端的 1.5x/2x 像素。
            const bufferScale = data.bufferScale ?? 1;
            const sx = source.x * bufferScale;
            const sy = source.y * bufferScale;
            const sw = source.width * bufferScale;
            const sh = source.height * bufferScale;
            if (sx < 0 || sy < 0 || sx + sw > canvas.width || sy + sh > canvas.height) {
                // set_source 可能发生在对应 buffer attach 之前；当前 canvas 还是旧尺寸。
                // 等新 buffer commit 后再裁剪，避免 drawImage 越界抛异常。
                return canvas;
            }
            const width = Math.max(1, Math.round(sw));
            const height = Math.max(1, Math.round(sh));
            // 每个 commit 都提交视频帧时，如果每帧 new 一个裁剪画布，GC 跟不上时
            // 会在 GPU 进程里堆住大量 4K 画布。同一个 surface 复用一块，尺寸变了再换。
            let ncanvas = surface.data.viewportCanvas as OffscreenCanvas | undefined;
            if (!ncanvas || ncanvas.width !== width || ncanvas.height !== height) {
                ncanvas = new OffscreenCanvas(width, height);
                surface.data.viewportCanvas = ncanvas;
            }
            const sctx = ncanvas.getContext("2d");
            if (sctx) {
                // 复用画布必须先清空：窗口是透明的时候，新的裁剪帧里的透明像素
                // 按 source-over 盖不掉上一帧的裁剪内容，resize 过渡（Chrome 用
                // set_source 缩放旧帧）会留下逐帧叠加的残影。
                sctx.clearRect(0, 0, width, height);
                sctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, width, height);
            }
            return ncanvas;
        },
    },
    requests: {
        "wp_viewporter.get_viewport": (x, ctx) => {
            const viewportId = x.args.id;
            const surfaceId = x.args.surface;
            const surface = ctx.objects.get(surfaceId);
            if (!surface) {
                console.error(`Surface ${surfaceId} not found for get_viewport`);
                return;
            }
            const domain = ctx.domain.viewporter;
            if (domain.bySurface.has(surfaceId)) {
                ctx.postError("wp_viewporter", x.id, "viewport_exists", "Surface already has a viewport");
                return;
            }
            // viewport 是连接在 surface 上的持续状态（双缓冲由 set_* 的 pending 副本完成）
            surface.data.current.viewport = {};
            ctx.objects.get(viewportId).data = { surface: surfaceId };
            domain.bySurface.set(surfaceId, viewportId);
            domain.byObject.set(viewportId, surfaceId);
        },
        "wp_viewport.set_source": (x, ctx) => {
            const surface = associatedSurface(ctx, x.id);
            if (!surface) {
                ctx.postError("wp_viewport", x.id, "no_surface", "The associated wl_surface was destroyed");
                return;
            }
            // 双缓冲：pending 是提交前的累积状态；同步子 surface 还没生效的提交在 cache 里，
            // 新的 set_source/set_destination 要接着缓存里最后一次 viewport 改，不能退回 current。
            const cachedViewport = [...(surface.data.cache ?? [])]
                .reverse()
                .find((state) => Object.hasOwn(state, "viewport"))?.viewport;
            const current = cachedViewport ?? surface.data.current.viewport;
            if (current === undefined) return;
            // 同一 commit 前的多次 set_source/set_destination 要作用在同一个 pending 上。
            surface.data.pending.viewport ??= { ...current };
            const viewportData = surface.data.pending.viewport;
            if (x.args.width === -1 && x.args.height === -1 && x.args.x === -1 && x.args.y === -1) {
                viewportData.source = undefined;
                return;
            } else if (x.args.width <= 0 || x.args.height <= 0 || x.args.x < 0 || x.args.y < 0) {
                ctx.postError("wp_viewport", x.id, "bad_value", "Invalid source rectangle");
                return;
            }
            // 不在请求时校验 source 是否超出当前 canvas：客户端通常先 set_source 再 attach
            // 新 buffer，此时拿到的还是旧 buffer 尺寸。越界只在渲染时安全跳过，避免误报
            // out_of_buffer 把客户端连接打死。
            viewportData.source = {
                x: x.args.x,
                y: x.args.y,
                width: x.args.width,
                height: x.args.height,
            };
        },
        "wp_viewport.set_destination": (x, ctx) => {
            const surface = associatedSurface(ctx, x.id);
            if (!surface) {
                ctx.postError("wp_viewport", x.id, "no_surface", "The associated wl_surface was destroyed");
                return;
            }
            const cachedViewport = [...(surface.data.cache ?? [])]
                .reverse()
                .find((state) => Object.hasOwn(state, "viewport"))?.viewport;
            const current = cachedViewport ?? surface.data.current.viewport;
            if (current === undefined) return;
            surface.data.pending.viewport ??= { ...current };
            const viewportData = surface.data.pending.viewport;
            if (x.args.width === -1 && x.args.height === -1) {
                viewportData.destination = undefined;
                return;
            } else if (x.args.width <= 0 || x.args.height <= 0) {
                ctx.postError("wp_viewport", x.id, "bad_value", "Invalid destination rectangle");
                return;
            } else if (Number.isSafeInteger(x.args.width) === false || Number.isSafeInteger(x.args.height) === false) {
                ctx.postError("wp_viewport", x.id, "bad_size", "Width or height is not a safe integer");
                return;
            }
            viewportData.destination = {
                width: x.args.width,
                height: x.args.height,
            };
        },
        "wp_viewport.destroy": (x, ctx) => {
            const domain = ctx.domain.viewporter;
            const surfaceId = domain.byObject.get(x.id);
            domain.byObject.delete(x.id);
            if (surfaceId === undefined) return;
            if (domain.bySurface.get(surfaceId) === x.id) domain.bySurface.delete(surfaceId);
            // 协议允许 surface 先销毁、之后再 destroy viewport；此时只需要清掉关联记录。
            const surface = ctx.objects.getOption(surfaceId);
            if (!surface) return;
            delete surface.data.pending.viewport;
            delete surface.data.current.viewport;
            for (const state of surface.data.cache ?? []) delete state.viewport;
        },
    },
});
