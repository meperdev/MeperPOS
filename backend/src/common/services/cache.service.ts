import { Injectable } from '@nestjs/common';

interface CacheEntry {
  data: any;
  timestamp: number;
  ttl: number;
}

export function reportCachePrefix(
  kind: 'dashboard' | 'financial',
  organizationId: string,
) {
  return `${kind}:${organizationId}:`;
}

@Injectable()
export class CacheService {
  private cache: Map<string, CacheEntry> = new Map();
  private readonly pendingFills = new Set<{ key: string }>();
  private defaultTTL: number = 5 * 60 * 1000; // 5 minutes in milliseconds

  get<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) {
      return null;
    }

    const now = Date.now();
    if (now - entry.timestamp > entry.ttl) {
      this.cache.delete(key);
      return null;
    }

    return entry.data as T;
  }

  set<T>(key: string, data: T, ttl?: number): void {
    this.cache.set(key, {
      data,
      timestamp: Date.now(),
      ttl: ttl || this.defaultTTL,
    });
  }

  async getOrLoad<T>(key: string, load: () => Promise<T>): Promise<T> {
    const cached = this.get<T>(key);
    if (cached !== null) return cached;

    const fill = { key };
    this.pendingFills.add(fill);
    try {
      const data = await load();
      // A pre-invalidation read may finish for its current caller but cannot
      // replace the report read by the next caller after the write commits.
      if (this.pendingFills.has(fill)) this.set(key, data);
      return data;
    } finally {
      this.pendingFills.delete(fill);
    }
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  clear(prefix?: string): void {
    if (prefix) {
      for (const key of this.cache.keys()) {
        if (key.startsWith(prefix)) {
          this.cache.delete(key);
        }
      }
      for (const fill of this.pendingFills) {
        if (fill.key.startsWith(prefix)) this.pendingFills.delete(fill);
      }
    } else {
      this.cache.clear();
      this.pendingFills.clear();
    }
  }

  invalidateStaleEntries(): void {
    const now = Date.now();
    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
      }
    }
  }

  getStats() {
    return {
      size: this.cache.size,
      keys: Array.from(this.cache.keys()),
    };
  }
}
