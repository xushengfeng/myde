import { describe, expect, it } from "vitest";
import type { ModuleCtx, SurfaceId } from "../../module";
import { viewporterModule } from "./viewporter";

type SurfaceState = {
    current: { viewport?: { source?: unknown; destination?: unknown } };
    pending: { viewport?: { source?: unknown; destination?: unknown } };
    cache?: { viewport?: { source?: unknown; destination?: unknown } }[];
};

function setup() {
    const surfaces = new Map<number, SurfaceState>();
    const objects = new Map<number, { data: unknown }>();
    const errors: { iface: string; code: unknown; message?: string }[] = [];
    const domain = viewporterModule.domain.viewporter?.(null as never) as unknown as {
        bySurface: Map<number, number>;
        byObject: Map<number, number>;
    };
    const ctx = {
        objects: {
            get: (id: number) => {
                const surface = surfaces.get(id);
                if (surface) return { data: surface };
                const object = objects.get(id);
                if (!object) throw new Error(`missing object ${id}`);
                return object;
            },
            getOption: (id: number | undefined) => {
                if (id === undefined) return undefined;
                const surface = surfaces.get(id);
                if (surface) return { data: surface };
                return objects.get(id);
            },
        },
        domain: { viewporter: domain },
        postError: (iface: string, _id: number, code: unknown, message?: string) =>
            errors.push({ iface, code, message }),
    } as unknown as ModuleCtx;
    const handler = (key: string) => {
        const h = viewporterModule.requests.get(key as never);
        if (!h) throw new Error(`missing ${key}`);
        return h;
    };
    const msg = (id: number, args: Record<string, unknown>) => ({ id, proto: {}, op: {}, args }) as never;
    return { ctx, domain, surfaces, objects, errors, handler, msg };
}

function addViewport(env: ReturnType<typeof setup>, surfaceId: number, surface: SurfaceState, viewportId = 2): void {
    env.surfaces.set(surfaceId, surface);
    env.objects.set(viewportId, { data: undefined });
    env.handler("wp_viewporter.get_viewport")(env.msg(1, { id: viewportId, surface: surfaceId }), env.ctx);
}

describe("viewporter", () => {
    it("同一 surface 只能有一个 viewport", () => {
        const env = setup();
        addViewport(env, 1, { current: {}, pending: {} });
        env.objects.set(3, { data: undefined });
        env.handler("wp_viewporter.get_viewport")(env.msg(1, { id: 3, surface: 1 }), env.ctx);
        expect(env.errors.map((e) => e.code)).toEqual(["viewport_exists"]);
    });

    it("destroy 清除 surface 上的 viewport 状态和关联", () => {
        const env = setup();
        const state: SurfaceState = {
            current: { viewport: { source: { x: 0, y: 0, width: 10, height: 10 } } },
            pending: { viewport: { destination: { width: 5, height: 5 } } },
            cache: [{ viewport: {} }],
        };
        addViewport(env, 1, state);
        expect(env.domain.bySurface.get(1)).toBe(2);
        expect(env.domain.byObject.get(2)).toBe(1);

        env.handler("wp_viewport.destroy")(env.msg(2, {}), env.ctx);

        expect(state.current.viewport).toBeUndefined();
        expect(state.pending.viewport).toBeUndefined();
        expect(state.cache?.[0].viewport).toBeUndefined();
        expect(env.domain.bySurface.size).toBe(0);
        expect(env.domain.byObject.size).toBe(0);
        expect(env.errors).toEqual([]);
    });

    it("surface 已销毁后再 destroy viewport 不报协议错误，也不碰复用 id 的新对象", () => {
        const env = setup();
        addViewport(env, 1, { current: {}, pending: {} });
        viewporterModule.hooks.onDestroy?.(1 as SurfaceId, env.ctx);
        expect(env.domain.byObject.size).toBe(0);

        // 客户端可以复用被释放的对象 id
        const reused = { data: { note: "new object" } };
        env.objects.set(1, reused);

        expect(() => env.handler("wp_viewport.destroy")(env.msg(2, {}), env.ctx)).not.toThrow();
        expect(reused.data).toEqual({ note: "new object" });
        expect(env.errors).toEqual([]);
    });

    it("surface 销毁后的 set_source / set_destination 报 no_surface", () => {
        const env = setup();
        addViewport(env, 1, { current: {}, pending: {} });
        viewporterModule.hooks.onDestroy?.(1 as SurfaceId, env.ctx);

        env.handler("wp_viewport.set_source")(env.msg(2, { x: 0, y: 0, width: 10, height: 10 }), env.ctx);
        env.handler("wp_viewport.set_destination")(env.msg(2, { width: 10, height: 10 }), env.ctx);
        expect(env.errors.map((e) => e.code)).toEqual(["no_surface", "no_surface"]);
    });
});
