import { Request, Response, NextFunction } from 'express';
import Organization from '../models/Organization';
import { PgObjectId } from '../models/PgModel';
import { serverCache, CacheKeys } from '../utils/cache';
import { resolveRequestBranchHost } from '../utils/branchHost';

const TENANT_CACHE_TTL = 600; // 10 minutes in-memory cache

export const resolveTenant = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let tenantIdentifier = req.headers['x-tenant-id'] as string;
    let organizationId: string | null = null;

    // 1. Try to resolve by tenant ID header
    if (tenantIdentifier && PgObjectId.isValid(tenantIdentifier)) {
      const cacheKey = CacheKeys.tenantById(tenantIdentifier);
      const cachedId = serverCache.get<string>(cacheKey);
      if (cachedId) {
        organizationId = cachedId;
      } else {
        const org = await Organization.findById(tenantIdentifier).select('_id subdomain').lean();
        if (org) {
          organizationId = String(org._id || org.id);
          serverCache.set(cacheKey, organizationId, TENANT_CACHE_TTL);
          if (org.subdomain) {
            serverCache.set(CacheKeys.tenantBySubdomain(org.subdomain), organizationId, TENANT_CACHE_TTL);
          }
        }
      }
    }

    // 2. Try to resolve by validated branch subdomain or organization subdomain from trusted Host header
    if (!organizationId) {
      const hostRes = await resolveRequestBranchHost(req);
      if (hostRes.status === 'active_branch' && hostRes.branch?.organizationId) {
        organizationId = hostRes.branch.organizationId;
      } else if (hostRes.status === 'main_domain' && hostRes.hostname) {
        const parts = hostRes.hostname.split('.');
        if (parts.length > 1 && parts[0] !== 'www' && parts[0] !== 'localhost') {
          const subdomain = parts[0].toLowerCase();
          const cacheKey = CacheKeys.tenantBySubdomain(subdomain);
          const cachedId = serverCache.get<string>(cacheKey);
          if (cachedId) {
            organizationId = cachedId;
          } else {
            const org = await Organization.findOne({ subdomain }).select('_id subdomain').lean();
            if (org) {
              organizationId = String(org._id || org.id);
              serverCache.set(cacheKey, organizationId, TENANT_CACHE_TTL);
              serverCache.set(CacheKeys.tenantById(organizationId), organizationId, TENANT_CACHE_TTL);
            }
          }
        }
      }
    }

    // 3. Fallback: try checking a query param or request body
    if (!organizationId && req.query.tenantId && typeof req.query.tenantId === 'string' && PgObjectId.isValid(req.query.tenantId)) {
      const paramTenantId = req.query.tenantId;
      const cacheKey = CacheKeys.tenantById(paramTenantId);
      const cachedId = serverCache.get<string>(cacheKey);
      if (cachedId) {
        organizationId = cachedId;
      } else {
        const org = await Organization.findById(paramTenantId).select('_id subdomain').lean();
        if (org) {
          organizationId = String(org._id || org.id);
          serverCache.set(cacheKey, organizationId, TENANT_CACHE_TTL);
        }
      }
    }

    if (!organizationId) {
      // If we are hit from a public route (e.g., auth login/register) we might not have tenant yet
      // but if the route requires a tenant context, we throw.
      // We will allow continuing, but route handlers will check if req.organizationId is set.
      return next();
    }

    req.organizationId = organizationId;
    next();
  } catch (error) {
    console.error('Error resolving tenant:', error);
    res.status(500).json({ error: 'Internal server error resolving tenant.' });
  }
};

// Middleware to force a tenant to be loaded for protected tenant routes
export const requireTenant = (req: Request, res: Response, next: NextFunction): void => {
  if (!req.organizationId) {
    res.status(400).json({ error: 'Tenant context (x-tenant-id header or subdomain) is required for this operation.' });
    return;
  }
  next();
};
