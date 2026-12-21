"use strict";
// inkCRM In-Memory High-Performance TTL Cache Engine
// Zero-dependency, lightweight, LRU-bounded, thread-safe for Node.js event loop
Object.defineProperty(exports, "__esModule", { value: true });
exports.CacheInvalidators = exports.CacheKeys = exports.serverCache = void 0;
class MemoryCache {
    store = new Map();
    inFlight = new Map();
    cleanupInterval = null;
    maxSize;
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
    get(key) {
        const entry = this.store.get(key);
        if (!entry)
            return null;
        if (Date.now() > entry.expiresAt) {
            this.store.delete(key);
            return null;
        }
        // LRU promotion: re-insert so key becomes most-recently used
        this.store.delete(key);
        this.store.set(key, entry);
        return entry.value;
    }
    set(key, value, ttlSeconds) {
        if (this.store.has(key)) {
            this.store.delete(key);
        }
        else if (this.store.size >= this.maxSize) {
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
    async getOrSet(key, ttlSeconds, factory, options) {
        const forceRefresh = Boolean(options?.forceRefresh);
        if (!forceRefresh) {
            const existing = this.get(key);
            if (existing !== null) {
                return { value: existing, hit: true };
            }
            const pending = this.inFlight.get(key);
            if (pending) {
                const value = (await pending);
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
        }
        finally {
            if (this.inFlight.get(key) === promise) {
                this.inFlight.delete(key);
            }
        }
    }
    delete(key) {
        return this.store.delete(key);
    }
    /**
     * Invalidate all keys matching a prefix or regex pattern
     */
    invalidatePattern(prefixOrPattern) {
        let deleted = 0;
        const isRegex = prefixOrPattern instanceof RegExp;
        for (const key of this.store.keys()) {
            const match = isRegex
                ? prefixOrPattern.test(key)
                : key.startsWith(prefixOrPattern);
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
    clear() {
        this.store.clear();
    }
    /**
     * Purge expired items
     */
    purgeExpired() {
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
exports.serverCache = new MemoryCache();
// Helpers for specific cache domains
exports.CacheKeys = {
    dashboardMetrics: (orgId, userKey) => `dash:metrics:${orgId}:${userKey}`,
    statuses: (orgId) => `master:statuses:${orgId}`,
    modules: (orgId) => `master:modules:${orgId}`,
    masterRecords: (orgId, apiPath) => `master:records:${orgId}:${apiPath}`,
    userDropdown: (orgId) => `users:dropdown:${orgId}`,
    campaigns: (orgId, userKey) => `campaigns:my:${orgId}:${userKey}`,
    campaignDetails: (orgId, campaignName) => `campaigns:details:${orgId}:${campaignName.toLowerCase().trim()}`,
    campaignMatrix: (orgId, queryStr) => `reports:matrix:${orgId}:${queryStr}`,
    leadReports: (orgId, queryStr) => `reports:lead:${orgId}:${queryStr}`,
    leadsList: (orgId, scopeKey, queryStr) => `leads:list:${orgId}:${scopeKey}:${queryStr}`,
    tenantById: (id) => `tenant:id:${id}`,
    tenantBySubdomain: (subdomain) => `tenant:subdomain:${subdomain.toLowerCase().trim()}`
};
// Throttle heavy report-cache purges during rapid telecaller dialing (min 15s window)
const lastReportInvalidationByOrg = new Map();
const REPORT_INVALIDATION_COOLDOWN_MS = 15000;
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
exports.CacheInvalidators = {
    invalidateTenant: (orgId, subdomain) => {
        if (orgId)
            exports.serverCache.delete(`tenant:id:${orgId}`);
        if (subdomain)
            exports.serverCache.delete(`tenant:subdomain:${subdomain.toLowerCase().trim()}`);
    },
    invalidateDashboard: (orgId, userId) => {
        // Throttle heavy org-wide report invalidation so frequent single-lead edits don't thrash 2-vCPU PostgreSQL
        const now = Date.now();
        const lastPurge = lastReportInvalidationByOrg.get(orgId) || 0;
        if (!userId || now - lastPurge >= REPORT_INVALIDATION_COOLDOWN_MS) {
            lastReportInvalidationByOrg.set(orgId, now);
            exports.serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${escapeRegex(orgId)}(:|$)`));
        }
        // Invalidate all dashboard metric & leads list caches strictly within this organization so actor,
        // reporting managers, previous assignee, new assignee, and Super Admins all receive fresh counts immediately
        exports.serverCache.invalidatePattern(new RegExp(`^leads:list:${escapeRegex(orgId)}(:|$)`));
        return exports.serverCache.invalidatePattern(new RegExp(`^dash:metrics:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateCampaigns: (orgId, campaignName, userId) => {
        const now = Date.now();
        const lastPurge = lastReportInvalidationByOrg.get(orgId) || 0;
        if (!userId || now - lastPurge >= REPORT_INVALIDATION_COOLDOWN_MS) {
            lastReportInvalidationByOrg.set(orgId, now);
            exports.serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${escapeRegex(orgId)}(:|$)`));
        }
        if (campaignName) {
            exports.serverCache.invalidatePattern(new RegExp(`^campaigns:details:${escapeRegex(orgId)}:.*${escapeRegex(campaignName.toLowerCase().trim())}`));
        }
        if (userId) {
            let deleted = exports.serverCache.invalidatePattern(new RegExp(`^campaigns:my:${escapeRegex(orgId)}:${escapeRegex(userId)}(:|$)`));
            deleted += exports.serverCache.invalidatePattern(new RegExp(`^campaigns:details:${escapeRegex(orgId)}:${escapeRegex(userId)}(:|$)`));
            return deleted;
        }
        return exports.serverCache.invalidatePattern(new RegExp(`^campaigns:.*:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateReports: (orgId) => {
        lastReportInvalidationByOrg.set(orgId, Date.now());
        return exports.serverCache.invalidatePattern(new RegExp(`^(reports:(matrix|lead)|funnel|teleperf):${escapeRegex(orgId)}(:|$)`));
    },
    invalidateMaster: (orgId, apiPath) => {
        if (apiPath) {
            if (apiPath.toLowerCase() === 'leads') {
                exports.serverCache.invalidatePattern(new RegExp(`^leads:list:${escapeRegex(orgId)}:`));
            }
            return exports.serverCache.invalidatePattern(new RegExp(`^master:records:${escapeRegex(orgId)}:${escapeRegex(apiPath)}(:|$)`));
        }
        return exports.serverCache.invalidatePattern(new RegExp(`^master:.*:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateStatuses: (orgId) => {
        exports.serverCache.invalidatePattern(new RegExp(`^meta:realstatuses:${escapeRegex(orgId)}(:|$)`));
        return exports.serverCache.invalidatePattern(new RegExp(`^master:statuses:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateModules: (orgId) => {
        exports.serverCache.invalidatePattern(new RegExp(`^meta:module:${escapeRegex(orgId)}(:|$)`));
        return exports.serverCache.invalidatePattern(new RegExp(`^master:modules:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateUsers: (orgId) => {
        exports.serverCache.invalidatePattern(new RegExp(`^meta:hierarchy:${escapeRegex(orgId)}(:|$)`));
        return exports.serverCache.invalidatePattern(new RegExp(`^users:dropdown:${escapeRegex(orgId)}(:|$)`));
    },
    invalidateAllForOrg: (orgId) => {
        return exports.serverCache.invalidatePattern(new RegExp(`:${escapeRegex(orgId)}(:|$)`));
    }
};
