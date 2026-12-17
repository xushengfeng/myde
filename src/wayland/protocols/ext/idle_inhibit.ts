import { defineModule, type ModuleCtx, type SurfaceId, type WaylandObjectId2 } from "../../module";

/**
 * idle-inhibit-unstable-v1
 *
 * 应用通过 `zwp_idle_inhibit_manager_v1.create_inhibitor(surface)` 申请禁止空闲行为
 * （息屏、锁屏等）。server 只汇总「当前是否有客户端的 inhibitor 生效」，通过
 * `idle.inhibit` 事件交给桌面；是否锁屏、遮罩和计时策略由桌面决定。
 *
 * inhibitor 只有在关联 surface 存在且已映射（当前提交带 buffer）时生效；
 * surface 销毁、unmap 后自动失效，后续重新 map 时恢复。
 */
declare module "../../module" {
    interface WaylandDataRegistry {
        zwp_idle_inhibitor_v1: {
            surface: SurfaceId;
        };
    }
    interface WaylandDomainRegistry {
        idleInhibit: IdleInhibitData;
    }
}

type IdleInhibitorId = WaylandObjectId2<"zwp_idle_inhibitor_v1">;

type SurfaceDataLike = {
    current?: {
        buffer?: { id?: unknown } | null;
    };
};

function isSurfaceMapped(ctx: ModuleCtx, surface: SurfaceId): boolean {
    const data = ctx.objects.getOption(surface)?.data as SurfaceDataLike | undefined;
    const buffer = data?.current?.buffer;
    return buffer !== null && buffer !== undefined;
}

export class IdleInhibitData {
    /** inhibitor 对象 → 绑定的 surface */
    readonly byObject = new Map<IdleInhibitorId, SurfaceId>();
    /** surface → 该 surface 上的 inhibitor 对象集合 */
    readonly bySurface = new Map<SurfaceId, Set<IdleInhibitorId>>();
    /** 最近一次 commit 时处于映射状态的 surface */
    readonly mapped = new Set<SurfaceId>();
    /** 上一次通知给桌面的整体抑制状态；只在 0↔>0 翻转时发事件 */
    active = false;

    computeActive(): boolean {
        for (const surface of this.bySurface.keys()) {
            if (this.mapped.has(surface)) return true;
        }
        return false;
    }
}

function syncActive(ctx: ModuleCtx, data: IdleInhibitData): void {
    const active = data.computeActive();
    if (active === data.active) return;
    data.active = active;
    ctx.client.emit("idleInhibit", active);
}

function removeInhibitor(ctx: ModuleCtx, objectId: IdleInhibitorId): void {
    const data = ctx.domain.idleInhibit;
    const surface = data.byObject.get(objectId);
    if (surface === undefined) return;
    data.byObject.delete(objectId);
    const objects = data.bySurface.get(surface);
    if (objects !== undefined) {
        objects.delete(objectId);
        if (objects.size === 0) {
            data.bySurface.delete(surface);
            data.mapped.delete(surface);
        }
    }
    syncActive(ctx, data);
}

export const idleInhibitModule = defineModule({
    name: "idle-inhibit-unstable-v1",
    globals: [{ name: "zwp_idle_inhibit_manager_v1" }],
    domain: {
        idleInhibit: () => new IdleInhibitData(),
    },
    hooks: {
        onCommit: (surfaceId, _sizeChanged, ctx) => {
            const data = ctx.domain.idleInhibit;
            if (!data.bySurface.has(surfaceId)) return;
            if (isSurfaceMapped(ctx, surfaceId)) data.mapped.add(surfaceId);
            else data.mapped.delete(surfaceId);
            syncActive(ctx, data);
        },
        onDestroy: (surfaceId, ctx) => {
            const data = ctx.domain.idleInhibit;
            const objects = data.bySurface.get(surfaceId);
            if (objects === undefined) return;
            data.bySurface.delete(surfaceId);
            data.mapped.delete(surfaceId);
            for (const objectId of objects) data.byObject.delete(objectId);
            syncActive(ctx, data);
        },
    },
    requests: {
        "zwp_idle_inhibit_manager_v1.create_inhibitor": (x, ctx) => {
            const surface = x.args.surface;
            ctx.objects.get(surface);
            const objectId = x.args.id;
            ctx.objects.get(objectId).data = { surface };
            const data = ctx.domain.idleInhibit;
            data.byObject.set(objectId, surface);
            let objects = data.bySurface.get(surface);
            if (objects === undefined) {
                objects = new Set();
                data.bySurface.set(surface, objects);
            }
            objects.add(objectId);
            if (isSurfaceMapped(ctx, surface)) data.mapped.add(surface);
            else data.mapped.delete(surface);
            syncActive(ctx, data);
        },
        "zwp_idle_inhibitor_v1.destroy": (x, ctx) => {
            removeInhibitor(ctx, x.id);
        },
        "zwp_idle_inhibit_manager_v1.destroy": () => {},
    },
});
