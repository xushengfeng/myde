import { describe, expect, it } from "vitest";
import type { ModuleCtx, SurfaceId, WaylandObjectId2 } from "../../module";
import { idleInhibitModule } from "./idle_inhibit";

type SurfaceObject = {
    protocol: { name: string };
    data: { current: { buffer?: { id: number } | null }; pending: Record<string, unknown> };
};

function setup() {
    const objects = new Map<number, { protocol?: { name: string }; data: unknown }>();
    const events: boolean[] = [];
    objects.set(1, { protocol: { name: "wl_surface" }, data: { current: { buffer: { id: 1 } }, pending: {} } });
    objects.set(2, { data: undefined });
    objects.set(3, { data: undefined });
    const domain = idleInhibitModule.domain.idleInhibit?.(undefined as never) as NonNullable<
        ReturnType<NonNullable<typeof idleInhibitModule.domain.idleInhibit>>
    >;
    const ctx = {
        objects: {
            get: (id: number) => {
                const obj = objects.get(id);
                if (!obj) throw new Error(`missing object ${id}`);
                return obj;
            },
            getOption: (id: number | undefined) => (id === undefined ? undefined : objects.get(id)),
            has: (id: number) => objects.has(id),
        },
        domain: { idleInhibit: domain },
        client: {
            emit: (event: string, active: boolean) => {
                if (event === "idleInhibit") events.push(active);
            },
        },
    } as unknown as ModuleCtx;
    const req = (key: string) => {
        const handler = idleInhibitModule.requests.get(key as never);
        if (!handler) throw new Error(`missing ${key}`);
        return handler;
    };
    return { objects, events, ctx, domain, req };
}

const msg = (id: number, args: Record<string, unknown> = {}) => ({ id, proto: {}, op: {}, args }) as never;
const objectId = (id: number) => id as WaylandObjectId2<"zwp_idle_inhibitor_v1">;

describe("idle-inhibit-unstable-v1", () => {
    it("同一 surface 多个 inhibitor 只在整体有无变化时通知", () => {
        const { req, ctx, domain, events, objects } = setup();
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 2, surface: 1 }), ctx);
        expect(events).toEqual([true]);
        expect(objects.get(2)?.data).toEqual({ surface: 1 });
        expect(domain.byObject.size).toBe(1);

        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 3, surface: 1 }), ctx);
        expect(events).toEqual([true]);
        expect(domain.byObject.size).toBe(2);

        req("zwp_idle_inhibitor_v1.destroy")(msg(2), ctx);
        expect(events).toEqual([true]);
        req("zwp_idle_inhibitor_v1.destroy")(msg(3), ctx);
        expect(events).toEqual([true, false]);
        expect(domain.byObject.size).toBe(0);
        expect(domain.bySurface.size).toBe(0);
    });

    it("surface 未映射时不生效，map/unmap 随 commit 切换", () => {
        const { req, ctx, domain, events, objects } = setup();
        const surface = objects.get(1) as SurfaceObject;
        surface.data.current.buffer = null;
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 2, surface: 1 }), ctx);
        expect(events).toEqual([]);

        surface.data.current.buffer = { id: 9 };
        idleInhibitModule.hooks.onCommit?.(1 as SurfaceId, false, ctx);
        expect(events).toEqual([true]);

        surface.data.current.buffer = null;
        idleInhibitModule.hooks.onCommit?.(1 as SurfaceId, false, ctx);
        expect(events).toEqual([true, false]);

        surface.data.current.buffer = { id: 10 };
        idleInhibitModule.hooks.onCommit?.(1 as SurfaceId, false, ctx);
        expect(events).toEqual([true, false, true]);
        expect(domain.byObject.size).toBe(1);
    });

    it("surface 销毁会清掉全部 inhibitor 并恢复不抑制", () => {
        const { req, ctx, domain, events } = setup();
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 2, surface: 1 }), ctx);
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 3, surface: 1 }), ctx);
        expect(domain.computeActive()).toBe(true);

        idleInhibitModule.hooks.onDestroy?.(1 as SurfaceId, ctx);
        expect(domain.byObject.size).toBe(0);
        expect(domain.bySurface.size).toBe(0);
        expect(events).toEqual([true, false]);
        // 后续 inhibitor.destroy 是 inert
        req("zwp_idle_inhibitor_v1.destroy")(msg(objectId(2) as never), ctx);
        expect(events).toEqual([true, false]);
    });

    it("多个 surface 各自持有 inhibitor，只按整体状态变化通知", () => {
        const { req, ctx, events, objects } = setup();
        objects.set(4, { protocol: { name: "wl_surface" }, data: { current: { buffer: { id: 2 } }, pending: {} } });
        objects.set(5, { data: undefined });
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 2, surface: 1 }), ctx);
        req("zwp_idle_inhibit_manager_v1.create_inhibitor")(msg(10, { id: 5, surface: 4 }), ctx);
        expect(events).toEqual([true]);

        idleInhibitModule.hooks.onDestroy?.(1 as SurfaceId, ctx);
        expect(events).toEqual([true]);
        idleInhibitModule.hooks.onDestroy?.(4 as SurfaceId, ctx);
        expect(events).toEqual([true, false]);
    });
});
