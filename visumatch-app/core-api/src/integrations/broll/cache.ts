interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Small in-memory TTL cache used to avoid hammering the upstream APIs.
 * Entries are evicted lazily on read and when the store exceeds maxEntries.
 */
export class TtlCache<T> {
  private store = new Map<string, CacheEntry<T>>();

  constructor(
    private ttlMs: number,
    private maxEntries = 500,
  ) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.maxEntries > 0 && this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export function buildCacheKey(...parts: Array<string | number>): string {
  return parts
    .map((part) => String(part ?? '').trim().toLowerCase())
    .join('|');
}
