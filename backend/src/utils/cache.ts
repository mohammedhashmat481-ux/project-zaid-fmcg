// inkCRM In-Memory High-Performance TTL Cache Engine
// Zero-dependency, lightweight, LRU-bounded, thread-safe for Node.js event loop

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryCache {
  private store = new Map<string, CacheEntry<any>>();
  private cleanupInterval: NodeJS.Timeout | null = null;
  private maxSize: number;

  constructor(maxSize = 2500) {
    this.maxSize = process.env.CACHE_MAX_ENTRIES ? Math.max(10, parseInt(process.env.CACHE_MAX_ENTRIES, 10)) : maxSize;

    // Run cleanup every 60 seconds
    this.cleanupInterval = setInterval(() => {
      this.purgeExpired();
    }, 60000);

    // Don't keep the process alive just for the cleanup timer
    if (this.cleanupInterval.unref) {
      this.cleanupInterval.unref();
    }
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return null;
    }

    // LRU promotion: re-insert so key becomes most-recently used
    this.store.delete(key);
    this.store.set(key, entry);

    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlSeconds: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxSize) {
      // Evict least-recently used entry (first entry in Map)
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }

    this.store.set(key, {
      value,
      expiresAt: Date.now() + ttlSeconds * 1000
    });
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  /**
   * Invalidate all keys matching a prefix or regex pattern
   */
  invalidatePattern(prefixOrPattern: string | RegExp): number {
    let deleted = 0;
    const isRegex = prefixOrPattern instanceof RegExp;

    for (const key of this.store.keys()) {
      const match = isRegex
        ? (prefixOrPattern as RegExp).test(key)
        : key.startsWith(prefixOrPattern as string);

      if (match) {
        this.store.delete(key);
        deleted++;
      }
    }
    return deleted;
  }

  /**
   * Clear all entries
   */
  clear(): void {
    this.store.clear();
  }

  /**
   * Purge expired items
   */
  private purgeExpired(): void {
    const now = Date.now();
    for (const [key, entry] of this.store.entries()) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
      }
    }
  }

  /**
   * Get cache diagnostics / statistics
   */
  stats() {
    return {
      size: this.store.size,
      maxSize: this.maxSize,
      uptime: process.uptime()
    };
  }
}

export const serverCache = new MemoryCache();

// Helpers for specific cache domains
export const CacheKeys = {
  dashboardMetrics: (orgId: string, userKey: string) => `dash:metrics:${orgId}:${userKey}`,
  statuses: (orgId: string) => `master:statuses:${orgId}`,
  modules: (orgId: string) => `master:modules:${orgId}`,
  masterRecords: (orgId: string, apiPath: string) => `master:records:${orgId}:${apiPath}`,
  userDropdown: (orgId: string) => `users:dropdown:${orgId}`,
  campaigns: (orgId: string, userKey: string) => `campaigns:my:${orgId}:${userKey}`,
  campaignDetails: (orgId: string, campaignName: string) => `campaigns:details:${orgId}:${campaignName.toLowerCase().trim()}`,
  campaignMatrix: (orgId: string, queryStr: string) => `reports:matrix:${orgId}:${queryStr}`,
  leadReports: (orgId: string, queryStr: string) => `reports:lead:${orgId}:${queryStr}`,
  tenantById: (id: string) => `tenant:id:${id}`,
  tenantBySubdomain: (subdomain: string) => `tenant:subdomain:${subdomain.toLowerCase().trim()}`
};

export const CacheInvalidators = {
  invalidateTenant: (orgId?: string, subdomain?: string) => {
    if (orgId) serverCache.delete(`tenant:id:${orgId}`);
    if (subdomain) serverCache.delete(`tenant:subdomain:${subdomain.toLowerCase().trim()}`);
  },
  invalidateDashboard: (orgId: string) => {
    serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${orgId}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^dash:metrics:${orgId}(:|$)`));
  },
  invalidateCampaigns: (orgId: string, campaignName?: string) => {
    if (campaignName) {
      serverCache.invalidatePattern(new RegExp(`^campaigns:details:${orgId}:${campaignName.toLowerCase().trim()}`));
    }
    serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${orgId}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^campaigns:.*:${orgId}(:|$)`));
  },
  invalidateReports: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${orgId}(:|$)`));
  },
  invalidateMaster: (orgId: string, apiPath?: string) => {
    if (apiPath) {
      return serverCache.invalidatePattern(new RegExp(`^master:records:${orgId}:${apiPath}(:|$)`));
    }
    return serverCache.invalidatePattern(new RegExp(`^master:.*:${orgId}(:|$)`));
  },
  invalidateStatuses: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`^master:statuses:${orgId}(:|$)`));
  },
  invalidateModules: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`^master:modules:${orgId}(:|$)`));
  },
  invalidateUsers: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`^users:dropdown:${orgId}(:|$)`));
  },
  invalidateAllForOrg: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`:${orgId}(:|$)`));
  }
};
