import { Request, Response, NextFunction } from 'express';
import User from '../models/User';
import Organization from '../models/Organization';
import Branch from '../models/Branch';
import { serverCache } from '../utils/cache';
import { isRequesterAdmin } from './authorization';
import { invalidateBranchHostCache } from '../utils/branchHost';

export type BranchRoleTier = 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE';

export interface BranchContext {
  userId: string;
  organizationId: string;
  branchId: string | null;
  branchRole: BranchRoleTier;
  /** True ONLY when explicitly designated as the organization's single Main Admin */
  isMainAdmin: boolean;
  /** True when user holds BRANCH_ADMIN tier with an assigned branchId */
  isBranchAdmin: boolean;
  /** True for Main Admin OR legacy org admin when organization has not yet enabled branches / designated Main Admin */
  canAccessAllBranches: boolean;
  organizationHasBranches: boolean;
  mainAdminUserId: string | null;
  maxBranches: number;
}

export const invalidateBranchContextCache = (orgId: string, userId?: string): void => {
  serverCache.invalidatePattern(`branch:ctx:${orgId}:`);
  serverCache.invalidatePattern(`branch:list:${orgId}:`);
  serverCache.invalidatePattern(`meta:hierarchy:${orgId}:`);
  invalidateBranchHostCache();
  if (userId) {
    serverCache.delete(`auth:user-meta:${orgId}:${userId}`);
    serverCache.delete(`auth:active:${orgId}:${userId}`);
  } else {
    serverCache.invalidatePattern(`auth:user-meta:${orgId}:`);
    serverCache.invalidatePattern(`auth:active:${orgId}:`);
  }
};

/**
 * Authoritatively resolves the authenticated user's multi-branch context strictly within req.organizationId.
 * - Never trusts frontend-supplied branchId or branchRole headers/params.
 * - Never auto-selects Main Admin via role-name matching; checks explicit organization.main_admin_user_id & user.branch_role.
 * - Preserves backward compatibility for existing single-branch organizations (0 branches and no main_admin_user_id yet).
 * - Fails closed (returns null) if identity, org, or active user is missing.
 */
export const getBranchContext = async (req: Request): Promise<BranchContext | null> => {
  const userId = req.user?.id ? String(req.user.id) : '';
  const orgId = req.organizationId || req.user?.organizationId;
  if (!userId || !orgId) return null;

  const cacheKey = `branch:ctx:${orgId}:${userId}`;
  const cached = serverCache.get<BranchContext>(cacheKey);
  if (cached) return cached;

  const [dbUser, org, branchCount] = await Promise.all([
    User.findOne({ _id: userId, organizationId: orgId })
      .select('_id roleId branchId branchRole isActive')
      .lean(),
    Organization.findById(orgId)
      .select('_id maxBranches mainAdminUserId')
      .lean(),
    Branch.countDocuments({ organizationId: orgId })
  ]);

  if (!dbUser || dbUser.isActive === false || !org) {
    return null;
  }

  const mainAdminUserId = org.mainAdminUserId ? String(org.mainAdminUserId) : null;
  const maxBranches = typeof org.maxBranches === 'number' && org.maxBranches >= 1 ? org.maxBranches : 10;
  const rawRole = String(dbUser.branchRole || 'EMPLOYEE').toUpperCase();
  const branchRole: BranchRoleTier =
    rawRole === 'MAIN_ADMIN' || rawRole === 'BRANCH_ADMIN' ? (rawRole as BranchRoleTier) : 'EMPLOYEE';
  const branchId = dbUser.branchId ? String(dbUser.branchId) : null;

  // Explicit Main Admin: must match BOTH organization.main_admin_user_id AND user.branch_role === 'MAIN_ADMIN'
  const isMainAdmin = Boolean(mainAdminUserId && mainAdminUserId === userId && branchRole === 'MAIN_ADMIN');
  const isBranchAdmin = !isMainAdmin && branchRole === 'BRANCH_ADMIN' && Boolean(branchId);
  const organizationHasBranches = branchCount > 0;

  // Preserve single-branch legacy org admins ONLY when org has NOT designated a Main Admin and has 0 branches
  let canAccessAllBranches = isMainAdmin;
  if (!canAccessAllBranches && !mainAdminUserId && !organizationHasBranches && !branchId) {
    canAccessAllBranches = await isRequesterAdmin(req);
  }

  const ctx: BranchContext = {
    userId,
    organizationId: String(orgId),
    branchId,
    branchRole,
    isMainAdmin,
    isBranchAdmin,
    canAccessAllBranches,
    organizationHasBranches,
    mainAdminUserId,
    maxBranches
  };

  serverCache.set(cacheKey, ctx, 30);
  return ctx;
};

/**
 * Middleware: requires explicitly designated Main Admin (or org Admin ONLY during initial single-branch bootstrap if allowBootstrap=true).
 */
export const requireMainAdmin = (options?: { allowBootstrapIfUnset?: boolean }) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const ctx = await getBranchContext(req);
    if (!ctx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    if (ctx.isMainAdmin) {
      return next();
    }

    if (options?.allowBootstrapIfUnset && !ctx.mainAdminUserId && (await isRequesterAdmin(req))) {
      return next();
    }

    res.status(403).json({
      error: 'Access denied: Designated Organization Main Admin privileges are required.'
    });
  };
};

/**
 * Validates an optional client-supplied branchId parameter against the caller's branch context.
 * Never trusts client-supplied branchId for non-Main-Admin users.
 */
export const resolveAuthorizedBranchFilter = async (
  req: Request,
  requestedBranchId?: string | null
): Promise<{ allowed: boolean; branchId: string | null; status?: number; error?: string }> => {
  const ctx = await getBranchContext(req);
  if (!ctx) {
    return { allowed: false, branchId: null, status: 401, error: 'Authentication required.' };
  }

  const reqVal = requestedBranchId ? String(requestedBranchId).trim() : '';
  const isSpecificRequest = Boolean(reqVal && reqVal.toUpperCase() !== 'ALL');

  if (ctx.canAccessAllBranches) {
    if (!isSpecificRequest) {
      return { allowed: true, branchId: null };
    }
    const targetBranch = await Branch.findOne({ _id: reqVal, organizationId: ctx.organizationId })
      .select('_id')
      .lean();
    if (!targetBranch) {
      return { allowed: false, branchId: null, status: 404, error: 'Branch not found in your organization.' };
    }
    return { allowed: true, branchId: reqVal };
  }

  // Non-Main-Admin user (Branch Admin or Employee)
  if (ctx.branchId) {
    if (isSpecificRequest && reqVal !== ctx.branchId) {
      return {
        allowed: false,
        branchId: null,
        status: 403,
        error: 'Access denied: You cannot access data belonging to another branch.'
      };
    }
    return { allowed: true, branchId: ctx.branchId };
  }

  // User has no assigned branchId yet
  // Default-deny when the organization already operates in multi-branch mode
  if (ctx.organizationHasBranches) {
    return {
      allowed: false,
      branchId: null,
      status: 403,
      error: 'Access denied: Your account is not assigned to any branch. Contact your Organization Main Admin.'
    };
  }

  if (isSpecificRequest) {
    return {
      allowed: false,
      branchId: null,
      status: 403,
      error: 'Access denied: You are not assigned to the requested branch.'
    };
  }

  return { allowed: true, branchId: null };
};
