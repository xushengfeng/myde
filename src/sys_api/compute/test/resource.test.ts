import { describe, expect, it } from "vitest";
import { ComputeError } from "../errors";
import { Resource } from "../resource";
import { ManualClock } from "./clock";

function createResource(clock: ManualClock, overrides?: Partial<ConstructorParameters<typeof Resource>[0]>) {
    const events: string[] = [];
    const resource = new Resource({
        id: "/resource/1",
        kind: "buffer",
        name: "input",
        size: 4,
        ttlMs: 1000,
        clock,
        onChange: () => events.push("changed"),
        onReleased: (_resource, reason) => events.push(`released:${reason}`),
        ...overrides,
    });
    return { resource, events };
}

describe("compute resource", () => {
    it("builds, reads and expires by ttl", () => {
        const clock = new ManualClock();
        const { resource, events } = createResource(clock);
        expect(resource.state).toBe("building");

        resource.append(0, new Uint8Array([1, 2]));
        expect(() => resource.append(0, new Uint8Array([3]))).toThrow(ComputeError);
        resource.append(2, new Uint8Array([3, 4]));
        resource.finish();
        expect(resource.state).toBe("ready");
        expect([...resource.read(0, 4)]).toEqual([1, 2, 3, 4]);
        expect(resource.read(2, 100)).toHaveLength(2);

        clock.advance(1000);
        expect(resource.state).toBe("expired");
        expect(events).toContain("released:expired");
    });

    it("pins while a job holds it", () => {
        const clock = new ManualClock();
        const { resource } = createResource(clock, { data: new Uint8Array([1, 2, 3, 4]) });
        resource.pin();
        clock.advance(5000);
        expect(resource.state).toBe("ready");
        resource.unpin();
        expect(resource.state).toBe("expired");
    });

    it("refuses release while referenced unless forced", () => {
        const clock = new ManualClock();
        const { resource } = createResource(clock, { data: new Uint8Array([1, 2, 3, 4]) });
        resource.pin();
        expect(() => resource.release(false)).toThrow(ComputeError);
        resource.release(true);
        expect(resource.state).toBe("released");
    });

    it("starts output ttl only after setReady", () => {
        const clock = new ManualClock();
        const { resource } = createResource(clock, { pending: true, size: 3 });
        expect(resource.state).toBe("pending");
        clock.advance(10_000);
        expect(resource.state).toBe("pending");
        resource.setReady(new Uint8Array([9, 8, 7]));
        expect(resource.state).toBe("ready");
        clock.advance(999);
        expect(resource.state).toBe("ready");
        clock.advance(1);
        expect(resource.state).toBe("expired");
    });

    it("renews ttl", () => {
        const clock = new ManualClock();
        const { resource } = createResource(clock, { size: 1, data: new Uint8Array([1]) });
        clock.advance(900);
        resource.renew(2000);
        clock.advance(1500);
        expect(resource.state).toBe("ready");
        clock.advance(600);
        expect(resource.state).toBe("expired");
    });
});
