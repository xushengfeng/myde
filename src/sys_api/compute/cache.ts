const { createHash } = require("node:crypto") as typeof import("node:crypto");

export function hashBytes(data: Uint8Array): string {
    return createHash("sha256").update(data).digest("hex");
}

export interface CachedCode {
    hash: string;
    format: "wasm" | "wgsl";
    data: Uint8Array;
    size: number;
    lastUsed: number;
}

/** 内容寻址的代码缓存。v1 本地只用于去重和 ListDevices 展示。 */
export class CodeCache {
    private readonly entries = new Map<string, CachedCode>();
    private total = 0;

    constructor(
        private readonly maxBytes: number,
        private readonly now: () => number = Date.now,
    ) {}

    put(format: "wasm" | "wgsl", data: Uint8Array, hash = hashBytes(data)): CachedCode {
        const existing = this.entries.get(hash);
        if (existing) {
            existing.lastUsed = this.now();
            return existing;
        }
        const entry: CachedCode = { hash, format, data, size: data.byteLength, lastUsed: this.now() };
        this.entries.set(hash, entry);
        this.total += entry.size;
        this.evict();
        return entry;
    }

    get(hash: string): CachedCode | undefined {
        const entry = this.entries.get(hash);
        if (entry) entry.lastUsed = this.now();
        return entry;
    }

    has(hash: string): boolean {
        return this.entries.has(hash);
    }

    list(limit = 32): string[] {
        return [...this.entries.values()]
            .sort((a, b) => b.lastUsed - a.lastUsed)
            .slice(0, limit)
            .map((entry) => entry.hash);
    }

    private evict() {
        while (this.total > this.maxBytes && this.entries.size > 0) {
            let oldest: CachedCode | undefined;
            for (const entry of this.entries.values()) {
                if (!oldest || entry.lastUsed < oldest.lastUsed) oldest = entry;
            }
            if (!oldest) return;
            this.entries.delete(oldest.hash);
            this.total -= oldest.size;
        }
    }
}
