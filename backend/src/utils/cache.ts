// inkCRM In-Memory High-Performance TTL Cache Engine
// Zero-dependency, lightweight, LRU-bounded, thread-safe for Node.js event loop

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class MemoryCache {
  private store = new Map<string, CacheEntry<any>>();
  private inFlight = new Map<string, Promise<any>>();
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

  /**
   * Single-flight cache helper: coalesces concurrent cache misses for the same key into
   * a single backend execution so traffic spikes / cache invalidations never stampede PostgreSQL.
   */
  async getOrSet<T>(
    key: string,
    ttlSeconds: number,
    factory: () => Promise<T>,
    options?: { forceRefresh?: boolean }
  ): Promise<{ value: T; hit: boolean }> {
    const forceRefresh = Boolean(options?.forceRefresh);
    if (!forceRefresh) {
      const existing = this.get<T>(key);
      if (existing !== null) {
        return { value: existing, hit: true };
      }
      const pending = this.inFlight.get(key);
      if (pending) {
        const value = (await pending) as T;
        return { value, hit: true };
      }
    }

    const promise = (async () => {
      const result = await factory();
      if (result !== undefined && result !== null) {
        this.set(key, result, ttlSeconds);
      }
      return result;
    })();

    this.inFlight.set(key, promise);
    try {
      const value = await promise;
      return { value, hit: false };
    } finally {
      if (this.inFlight.get(key) === promise) {
        this.inFlight.delete(key);
      }
    }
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
      inFlight: this.inFlight.size,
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
  branchList: (orgId: string, scopeKey: string) => `branch:list:${orgId}:${scopeKey}`,
  branchComparison: (orgId: string, scopeKey: string) => `reports:branch-comp:${orgId}:${scopeKey}`,
  leadsList: (orgId: string, scopeKey: string, queryStr: string) => `leads:list:${orgId}:${scopeKey}:${queryStr}`,
  tenantById: (id: string) => `tenant:id:${id}`,
  tenantBySubdomain: (subdomain: string) => `tenant:subdomain:${subdomain.toLowerCase().trim()}`
};

// Throttle heavy report-cache purges during rapid telecaller dialing (min 15s window)
const lastReportInvalidationByOrg = new Map<string, number>();
const REPORT_INVALIDATION_COOLDOWN_MS = 15000;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const CacheInvalidators = {
  invalidateTenant: (orgId?: string, subdomain?: string) => {
    if (orgId) serverCache.delete(`tenant:id:${orgId}`);
    if (subdomain) serverCache.delete(`tenant:subdomain:${subdomain.toLowerCase().trim()}`);
  },
  invalidateBranches: (orgId: string) => {
    let deleted = serverCache.invalidatePattern(new RegExp(`^branch:list:${escapeRegex(orgId)}(:|$)`));
    deleted += serverCache.invalidatePattern(new RegExp(`^reports:branch-comp:${escapeRegex(orgId)}(:|$)`));
    return deleted;
  },
  invalidateDashboard: (orgId: string, userId?: string) => {
    // Always invalidate branch list & branch comparison caches immediately on lead mutations
    // so Branch Management record counts & comparison metrics are never stale.
    serverCache.invalidatePattern(new RegExp(`^branch:list:${escapeRegex(orgId)}(:|$)`));
    serverCache.invalidatePattern(new RegExp(`^reports:branch-comp:${escapeRegex(orgId)}(:|$)`));

    // Throttle heavy org-wide report invalidation so frequent single-lead edits don't thrash 2-vCPU PostgreSQL
    const now = Date.now();
    const lastPurge = lastReportInvalidationByOrg.get(orgId) || 0;
    if (!userId || now - lastPurge >= REPORT_INVALIDATION_COOLDOWN_MS) {
      lastReportInvalidationByOrg.set(orgId, now);
      serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|matrix-totals|regcamps|lead|branch-comp)|funnel|teleperf|gsearch):${escapeRegex(orgId)}(:|$)`));
    }

    // Invalidate all dashboard metric & leads list caches strictly within this organization so actor,
    // reporting managers, previous assignee, new assignee, and Super Admins all receive fresh counts immediately
    serverCache.invalidatePattern(new RegExp(`^leads:list:${escapeRegex(orgId)}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^dash:metrics:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateCampaigns: (orgId: string, campaignName?: string, userId?: string) => {
    const now = Date.now();
    const lastPurge = lastReportInvalidationByOrg.get(orgId) || 0;
    if (!userId || now - lastPurge >= REPORT_INVALIDATION_COOLDOWN_MS) {
      lastReportInvalidationByOrg.set(orgId, now);
      serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|matrix-totals|regcamps|lead|branch-comp)|funnel|teleperf|gsearch):${escapeRegex(orgId)}(:|$)`));
    }

    if (campaignName) {
      serverCache.invalidatePattern(new RegExp(`^campaigns:details:${escapeRegex(orgId)}:.*${escapeRegex(campaignName.toLowerCase().trim())}`));
    }
    if (userId) {
      let deleted = serverCache.invalidatePattern(new RegExp(`^campaigns:my:${escapeRegex(orgId)}:${escapeRegex(userId)}(:|$)`));
      deleted += serverCache.invalidatePattern(new RegExp(`^campaigns:details:${escapeRegex(orgId)}:${escapeRegex(userId)}(:|$)`));
      return deleted;
    }
    return serverCache.invalidatePattern(new RegExp(`^campaigns:.*:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateReports: (orgId: string) => {
    lastReportInvalidationByOrg.set(orgId, Date.now());
    return serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|matrix-totals|regcamps|lead|branch-comp)|funnel|teleperf):${escapeRegex(orgId)}(:|$)`));
  },
  invalidateMaster: (orgId: string, apiPath?: string) => {
    if (apiPath) {
      if (apiPath.toLowerCase() === 'leads') {
        serverCache.invalidatePattern(new RegExp(`^leads:list:${escapeRegex(orgId)}:`));
      }
      return serverCache.invalidatePattern(new RegExp(`^master:records:${escapeRegex(orgId)}:${escapeRegex(apiPath)}(:|$)`));
    }
    return serverCache.invalidatePattern(new RegExp(`^master:.*:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateStatuses: (orgId: string) => {
    serverCache.invalidatePattern(new RegExp(`^meta:realstatuses:${escapeRegex(orgId)}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^master:statuses:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateModules: (orgId: string) => {
    serverCache.invalidatePattern(new RegExp(`^meta:module:${escapeRegex(orgId)}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^master:modules:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateUsers: (orgId: string) => {
    serverCache.invalidatePattern(new RegExp(`^meta:hierarchy:${escapeRegex(orgId)}(:|$)`));
    serverCache.invalidatePattern(new RegExp(`^auth:user-meta:${escapeRegex(orgId)}(:|$)`));
    serverCache.invalidatePattern(new RegExp(`^branch:ctx:${escapeRegex(orgId)}(:|$)`));
    serverCache.invalidatePattern(new RegExp(`^branch:list:${escapeRegex(orgId)}(:|$)`));
    serverCache.invalidatePattern(new RegExp(`^reports:branch-comp:${escapeRegex(orgId)}(:|$)`));
    return serverCache.invalidatePattern(new RegExp(`^users:dropdown:${escapeRegex(orgId)}(:|$)`));
  },
  invalidateAllForOrg: (orgId: string) => {
    return serverCache.invalidatePattern(new RegExp(`:${escapeRegex(orgId)}(:|$)`));
  }
};
