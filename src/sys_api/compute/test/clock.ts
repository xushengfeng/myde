import type { ResourceClock } from "../resource";

export class ManualClock implements ResourceClock {
    private current = 0;
    private nextId = 1;
    private timers = new Map<number, { at: number; fn: () => void }>();

    now() {
        return this.current;
    }

    setTimeout(fn: () => void, ms: number) {
        const id = this.nextId++;
        this.timers.set(id, { at: this.current + ms, fn });
        return id;
    }

    clearTimeout(handle: unknown) {
        this.timers.delete(handle as number);
    }

    advance(ms: number) {
        this.current += ms;
        for (;;) {
            const due = [...this.timers.entries()].filter(([, timer]) => timer.at <= this.current);
            if (due.length === 0) return;
            for (const [id, timer] of due) {
                this.timers.delete(id);
                timer.fn();
            }
        }
    }

    get pendingTimers(): number {
        return this.timers.size;
    }
}
