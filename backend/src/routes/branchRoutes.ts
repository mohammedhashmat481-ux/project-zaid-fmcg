import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import Branch from '../models/Branch';
import Organization from '../models/Organization';
import User from '../models/User';
import CustomRecord from '../models/CustomRecord';
import AuditLog from '../models/AuditLog';
import { queryPg, withTransaction } from '../config/postgres';
import { authenticate } from '../middleware/authMiddleware';
import { requireTenant } from '../middleware/tenantMiddleware';
import { invalidateAuthRoleCache, isRequesterAdmin } from '../middleware/authorization';
import {
  getBranchContext,
  requireMainAdmin,
  invalidateBranchContextCache
} from '../middleware/branchScope';
import { serverCache, CacheKeys, CacheInvalidators } from '../utils/cache';
import {
  PRIMARY_APP_DOMAIN,
  normalizeAndValidateBranchSubdomain,
  buildBranchPortalUrl,
  resolveRequestBranchHost,
  invalidateBranchHostCache
} from '../utils/branchHost';

class HttpRouteError extends Error {
  status: number;
  payload: Record<string, any>;
  constructor(status: number, payload: Record<string, any>) {
    super(payload.error || 'Request failed');
    this.status = status;
    this.payload = payload;
  }
}

const router = Router();

// 0. PUBLIC safe hostname-to-branch resolver (called on Login page — exposes ONLY safe public metadata, never internal IDs/PII)
router.get('/resolve-host', async (req: Request, res: Response): Promise<void> => {
  try {
    const hostRes = await resolveRequestBranchHost(req);
    if (hostRes.status === 'invalid_host') {
      res.status(400).json({
        resolved: false,
        mode: 'invalid_host',
        status: 'invalid_host',
        primaryDomain: PRIMARY_APP_DOMAIN,
        error: 'Invalid or untrusted request hostname.'
      });
      return;
    }
    if (hostRes.status === 'unknown_subdomain') {
      res.status(404).json({
        resolved: false,
        mode: 'branch_subdomain',
        status: 'unknown_subdomain',
        subdomain: hostRes.subdomain,
        primaryDomain: PRIMARY_APP_DOMAIN,
        error: 'This branch portal does not exist or is not configured.'
      });
      return;
    }
    if (hostRes.status === 'disabled_branch') {
      res.status(403).json({
        resolved: false,
        mode: 'branch_subdomain',
        status: 'disabled_branch',
        subdomain: hostRes.subdomain,
        primaryDomain: PRIMARY_APP_DOMAIN,
        error: 'This branch portal is currently disabled. Contact your Organization Main Admin.'
      });
      return;
    }
    if (hostRes.status === 'active_branch' && hostRes.branch) {
      res.status(200).json({
        resolved: true,
        mode: 'branch_subdomain',
        status: 'active_branch',
        subdomain: hostRes.branch.subdomain,
        branchName: hostRes.branch.name,
        isMainBranch: hostRes.branch.isMainBranch,
        organizationName: hostRes.branch.organizationName || null,
        branchUrl: buildBranchPortalUrl(hostRes.branch.subdomain, hostRes.branch.isMainBranch),
        primaryDomain: PRIMARY_APP_DOMAIN
      });
      return;
    }
    res.status(200).json({
      resolved: true,
      mode: 'main_domain',
      status: 'main_domain',
      subdomain: null,
      branchName: null,
      primaryDomain: PRIMARY_APP_DOMAIN
    });
  } catch {
    res.status(500).json({ error: 'Failed to resolve portal hostname.' });
  }
});

router.use(authenticate);
router.use(requireTenant);

// 0b. Authenticated subdomain format & availability check for Main Admin Branch Management UI
router.get('/check-subdomain', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const raw = req.query.subdomain;
    const excludeBranchId = req.query.excludeBranchId ? String(req.query.excludeBranchId).trim() : '';
    const check = normalizeAndValidateBranchSubdomain(raw);
    if (!check.valid) {
      res.status(200).json({
        valid: false,
        available: false,
        subdomain: null,
        primaryDomain: PRIMARY_APP_DOMAIN,
        error: check.error
      });
      return;
    }
    if (!check.value) {
      res.status(200).json({
        valid: true,
        available: true,
        subdomain: null,
        branchUrl: `https://${PRIMARY_APP_DOMAIN}`,
        primaryDomain: PRIMARY_APP_DOMAIN
      });
      return;
    }

    const dup = await queryPg(
      excludeBranchId
        ? `SELECT id FROM branches WHERE LOWER(TRIM(subdomain)) = LOWER($1) AND id <> $2 LIMIT 1`
        : `SELECT id FROM branches WHERE LOWER(TRIM(subdomain)) = LOWER($1) LIMIT 1`,
      excludeBranchId ? [check.value, excludeBranchId] : [check.value]
    );
    const available = dup.length === 0;
    res.status(200).json({
      valid: true,
      available,
      subdomain: check.value,
      branchUrl: buildBranchPortalUrl(check.value, false),
      primaryDomain: PRIMARY_APP_DOMAIN,
      ...(available ? {} : { error: `Subdomain '${check.value}.${PRIMARY_APP_DOMAIN}' is already in use.` })
    });
  } catch {
    res.status(500).json({ error: 'Failed to check subdomain availability.' });
  }
});

const getAuditMeta = (req: Request) => ({
  ipAddress: (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1',
  userAgent: req.headers['user-agent'] || ''
});

// 1. GET caller's multi-branch context (authenticated user)
router.get('/context', async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await getBranchContext(req);
    if (!ctx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const [ownBranch, activeBranchCount, totalBranchCount, hostRes] = await Promise.all([
      ctx.branchId
        ? Branch.findOne({ _id: ctx.branchId, organizationId: ctx.organizationId }).lean()
        : Promise.resolve(null),
      Branch.countDocuments({ organizationId: ctx.organizationId, isActive: true }),
      Branch.countDocuments({ organizationId: ctx.organizationId }),
      resolveRequestBranchHost(req)
    ]);

    res.status(200).json({
      userId: ctx.userId,
      organizationId: ctx.organizationId,
      branchId: ctx.branchId,
      branchRole: ctx.branchRole,
      isMainAdmin: ctx.isMainAdmin,
      isBranchAdmin: ctx.isBranchAdmin,
      canAccessAllBranches: ctx.canAccessAllBranches,
      mainAdminUserId: ctx.mainAdminUserId,
      maxBranches: ctx.maxBranches,
      activeBranchCount,
      totalBranchCount,
      primaryDomain: PRIMARY_APP_DOMAIN,
      hostMode: hostRes.status,
      hostBranchId: hostRes.status === 'active_branch' && hostRes.branch ? hostRes.branch.id : null,
      hostBranchSubdomain: hostRes.status === 'active_branch' && hostRes.branch ? hostRes.branch.subdomain : null,
      hostBranchName: hostRes.status === 'active_branch' && hostRes.branch ? hostRes.branch.name : null,
      branch: ownBranch
        ? {
            ...ownBranch,
            branchUrl: buildBranchPortalUrl(ownBranch.subdomain, ownBranch.isMainBranch)
          }
        : null
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to resolve branch context.' });
  }
});

// 2. Explicitly designate (or atomically transfer) the single Organization Main Admin
//    - Never auto-selected by role name.
//    - Bootstrap: when org.main_admin_user_id is NULL, an active org Admin can designate one active org user.
//    - Thereafter: ONLY the current Main Admin can transfer Main Admin designation atomically.
router.post(
  '/designate-main-admin',
  requireMainAdmin({ allowBootstrapIfUnset: true }),
  async (req: Request, res: Response): Promise<void> => {
    try {
      const orgId = req.organizationId!;
      const targetUserId = String(req.body.userId || req.user?.id || '').trim();
      if (!targetUserId) {
        res.status(400).json({ error: 'Target userId is required.' });
        return;
      }

      const targetUser = await User.findOne({ _id: targetUserId, organizationId: orgId })
        .select('_id firstName lastName email isActive branchId branchRole')
        .lean();
      if (!targetUser) {
        res.status(404).json({ error: 'Target user not found in your organization.' });
        return;
      }
      if (targetUser.isActive === false) {
        res.status(400).json({ error: 'Cannot designate an inactive user as Main Admin.' });
        return;
      }

      const callerId = String(req.user?.id || '');
      const callerIsOrgAdmin = await isRequesterAdmin(req);
      let previousMainAdminId: string | null = null;

      await withTransaction(async (tx) => {
        // Lock organization row to serialize concurrent Main Admin designations / transfers atomically
        const orgRows = await tx.query(
          `SELECT id, main_admin_user_id FROM organizations WHERE id = $1 FOR UPDATE`,
          [orgId]
        );
        if (!orgRows || orgRows.length === 0) {
          throw new HttpRouteError(404, { error: 'Organization not found.' });
        }
        const currentMain = orgRows[0].main_admin_user_id ? String(orgRows[0].main_admin_user_id) : null;
        previousMainAdminId = currentMain;

        // Re-verify caller authority INSIDE the transaction lock so a stale concurrent transfer cannot overwrite a new Main Admin
        if (currentMain) {
          if (currentMain !== callerId) {
            throw new HttpRouteError(403, {
              error: 'Access denied: Designated Organization Main Admin privileges are required.'
            });
          }
        } else if (!callerIsOrgAdmin) {
          throw new HttpRouteError(403, {
            error: 'Access denied: Organization Administrator privileges are required for initial Main Admin bootstrap.'
          });
        }

        // Demote any previous MAIN_ADMIN inside this organization FIRST so uq_users_one_main_admin_per_org is never violated
        await tx.query(
          `UPDATE users
           SET branch_role = 'EMPLOYEE', updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1 AND branch_role = 'MAIN_ADMIN' AND id <> $2`,
          [orgId, targetUserId]
        );

        // Clear any branch_admin_id reference if the designated Main Admin was previously a Branch Admin
        await tx.query(
          `UPDATE branches
           SET branch_admin_id = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1 AND branch_admin_id = $2`,
          [orgId, targetUserId]
        );

        // Promote target user to explicit MAIN_ADMIN
        await tx.query(
          `UPDATE users
           SET branch_role = 'MAIN_ADMIN', updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1 AND id = $2`,
          [orgId, targetUserId]
        );

        // Record explicit main_admin_user_id on organization
        await tx.query(
          `UPDATE organizations
           SET main_admin_user_id = $1, updated_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [targetUserId, orgId]
        );
      });

      const { ipAddress, userAgent } = getAuditMeta(req);
      await AuditLog.create({
        organizationId: orgId,
        userId: callerId,
        action: 'organization.designate_main_admin',
        resource: 'Organization',
        resourceId: orgId,
        oldValue: { mainAdminUserId: previousMainAdminId },
        newValue: {
          mainAdminUserId: targetUserId,
          email: targetUser.email,
          name: `${targetUser.firstName || ''} ${targetUser.lastName || ''}`.trim()
        },
        ipAddress,
        userAgent
      });

      invalidateBranchContextCache(orgId);
      invalidateAuthRoleCache(orgId);
      CacheInvalidators.invalidateUsers(orgId);
      CacheInvalidators.invalidateDashboard(orgId);

      res.status(200).json({
        message: 'Organization Main Admin designated successfully.',
        mainAdminUserId: targetUserId,
        previousMainAdminId
      });
    } catch (error: any) {
      if (error instanceof HttpRouteError) {
        res.status(error.status).json(error.payload);
        return;
      }
      res.status(500).json({ error: error.message || 'Failed to designate Main Admin.' });
    }
  }
);

// 3. Configure organization branch limit (Main Admin ONLY — never hardcoded, serialized with FOR UPDATE)
router.put('/settings/limit', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const rawLimit = Number(req.body.maxBranches);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 500) {
      res.status(400).json({ error: 'maxBranches must be a whole number between 1 and 500.' });
      return;
    }

    let oldLimit = 10;
    await withTransaction(async (tx) => {
      const orgRows = await tx.query(
        `SELECT id, max_branches FROM organizations WHERE id = $1 FOR UPDATE`,
        [orgId]
      );
      if (!orgRows || orgRows.length === 0) {
        throw new HttpRouteError(404, { error: 'Organization not found.' });
      }
      oldLimit = typeof orgRows[0].max_branches === 'number' ? orgRows[0].max_branches : 10;

      const cntRows = await tx.query(
        `SELECT COUNT(*)::int AS cnt FROM branches WHERE organization_id = $1 AND is_active = TRUE`,
        [orgId]
      );
      const activeCount = Number(cntRows?.[0]?.cnt || 0);
      if (rawLimit < activeCount) {
        throw new HttpRouteError(400, {
          error: `Cannot reduce branch limit to ${rawLimit} while ${activeCount} active branch(es) exist.`
        });
      }

      await tx.query(
        `UPDATE organizations SET max_branches = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
        [rawLimit, orgId]
      );
    });

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      userId: String(req.user?.id),
      action: 'branch.limit_update',
      resource: 'Organization',
      resourceId: orgId,
      oldValue: { maxBranches: oldLimit },
      newValue: { maxBranches: rawLimit },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    res.status(200).json({ message: 'Branch limit updated successfully.', maxBranches: rawLimit });
  } catch (error: any) {
    if (error instanceof HttpRouteError) {
      res.status(error.status).json(error.payload);
      return;
    }
    res.status(500).json({ error: error.message || 'Failed to update branch limit.' });
  }
});

// 4. List branches
//    - Main Admin: sees all branches in their organization + counts + quota metadata.
//    - Branch Admin / Employee: sees ONLY their own assigned branch (zero cross-branch visibility).
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await getBranchContext(req);
    if (!ctx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const orgId = ctx.organizationId;
    if (!ctx.canAccessAllBranches && !ctx.branchId) {
      res.status(200).json({
        branches: [],
        maxBranches: ctx.maxBranches,
        totalBranches: 0,
        canManageBranches: false
      });
      return;
    }

    const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
    const scopeKey = `${ctx.canAccessAllBranches ? 'all' : `b:${ctx.branchId}`}:mgr:${ctx.isMainAdmin ? '1' : '0'}:max:${ctx.maxBranches}`;
    const cacheKey = CacheKeys.branchList(orgId, scopeKey);

    const { value: payload, hit } = await serverCache.getOrSet(
      cacheKey,
      45,
      async () => {
        const branchQuery: Record<string, any> = { organizationId: orgId };
        if (!ctx.canAccessAllBranches && ctx.branchId) {
          branchQuery._id = ctx.branchId;
        }

        const countFilterSql = !ctx.canAccessAllBranches && ctx.branchId
          ? `AND branch_id = $2`
          : `AND branch_id IS NOT NULL`;
        const countParams = !ctx.canAccessAllBranches && ctx.branchId
          ? [orgId, ctx.branchId]
          : [orgId];

        const [branches, userCountsRows, recordCountsRows] = await Promise.all([
          Branch.find(branchQuery)
            .populate('branchAdminId', 'firstName lastName email branchRole')
            .sort({ isMainBranch: -1, createdAt: 1 }),
          queryPg(
            `SELECT branch_id, COUNT(*)::int AS user_count
             FROM users
             WHERE organization_id = $1 ${countFilterSql}
             GROUP BY branch_id`,
            countParams
          ),
          queryPg(
            `SELECT branch_id, COUNT(*)::int AS record_count
             FROM custom_records
             WHERE organization_id = $1 ${countFilterSql}
             GROUP BY branch_id`,
            countParams
          )
        ]);

        const userCountMap = new Map<string, number>();
        userCountsRows.forEach((r: any) => userCountMap.set(String(r.branch_id), Number(r.user_count || 0)));
        const recordCountMap = new Map<string, number>();
        recordCountsRows.forEach((r: any) => recordCountMap.set(String(r.branch_id), Number(r.record_count || 0)));

        const enriched = branches.map((b: any) => {
          const bid = String(b._id || b.id);
          const count = userCountMap.get(bid) || 0;
          const baPop = b.branchAdminId && typeof b.branchAdminId === 'object' ? b.branchAdminId : null;
          const branchAdmin = baPop
            ? {
                id: String(baPop._id || baPop.id),
                name: `${baPop.firstName || ''} ${baPop.lastName || ''}`.trim() || baPop.email || 'Branch Admin',
                email: baPop.email || ''
              }
            : null;
          return {
            ...b,
            subdomain: b.subdomain || null,
            branchUrl: buildBranchPortalUrl(b.subdomain, b.isMainBranch),
            userCount: count,
            employeeCount: count,
            branchAdmin,
            recordCount: recordCountMap.get(bid) || 0
          };
        });

        return {
          branches: enriched,
          primaryDomain: PRIMARY_APP_DOMAIN,
          maxBranches: ctx.maxBranches,
          totalBranches: ctx.canAccessAllBranches ? enriched.length : undefined,
          mainAdminUserId: ctx.mainAdminUserId,
          canManageBranches: ctx.isMainAdmin
        };
      },
      { forceRefresh }
    );

    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
    res.status(200).json(payload);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve branches.' });
  }
});

// 5. Get single branch details (Main Admin: any org branch; Branch Admin/Employee: ONLY own branch)
router.get('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const ctx = await getBranchContext(req);
    if (!ctx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const targetBranchId = String(req.params.id);
    if (!ctx.canAccessAllBranches && String(ctx.branchId || '') !== targetBranchId) {
      res.status(403).json({ error: 'Access denied: You can only view your assigned branch.' });
      return;
    }

    const branch = await Branch.findOne({ _id: targetBranchId, organizationId: ctx.organizationId })
      .populate('branchAdminId', 'firstName lastName email branchRole');

    if (!branch) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }

    const [userCount, recordCount] = await Promise.all([
      User.countDocuments({ organizationId: ctx.organizationId, branchId: targetBranchId }),
      CustomRecord.countDocuments({ organizationId: ctx.organizationId, branchId: targetBranchId })
    ]);

    res.status(200).json({
      ...branch,
      subdomain: branch.subdomain || null,
      branchUrl: buildBranchPortalUrl(branch.subdomain, branch.isMainBranch),
      userCount,
      employeeCount: userCount,
      recordCount
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve branch details.' });
  }
});

// 6. Create a new branch (Designated Main Admin ONLY — enforces configurable org.max_branches limit atomically)
router.post('/', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const {
      name,
      code,
      subdomain,
      isMainBranch,
      address,
      city,
      state,
      country,
      postalCode,
      phone,
      email
    } = req.body;

    const cleanName = String(name || '').trim();
    const cleanCode = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');

    if (!cleanName || !cleanCode) {
      res.status(400).json({ error: 'Branch name and code are required.' });
      return;
    }

    const subCheck = normalizeAndValidateBranchSubdomain(subdomain);
    if (!subCheck.valid) {
      res.status(400).json({ error: subCheck.error });
      return;
    }
    const cleanSubdomain = subCheck.value;

    const shouldBeMain = Boolean(isMainBranch);
    const newBranchId = crypto.randomBytes(12).toString('hex');
    const actorId = String(req.user?.id || '');

    // Atomically lock organization row (FOR UPDATE) so concurrent branch creations/reactivations can NEVER exceed maxBranches
    await withTransaction(async (tx) => {
      const orgRows = await tx.query(
        `SELECT id, max_branches FROM organizations WHERE id = $1 FOR UPDATE`,
        [orgId]
      );
      if (!orgRows || orgRows.length === 0) {
        throw new HttpRouteError(404, { error: 'Organization not found.' });
      }
      const maxBranches =
        typeof orgRows[0].max_branches === 'number' && orgRows[0].max_branches >= 1
          ? orgRows[0].max_branches
          : 10;

      const cntRows = await tx.query(
        `SELECT COUNT(*)::int AS cnt FROM branches WHERE organization_id = $1 AND is_active = TRUE`,
        [orgId]
      );
      const activeCount = Number(cntRows?.[0]?.cnt || 0);
      if (activeCount >= maxBranches) {
        throw new HttpRouteError(409, {
          error: `Branch limit reached: Your organization is configured for a maximum of ${maxBranches} active branch(es) (including the Main Branch).`,
          code: 'BRANCH_LIMIT_REACHED',
          maxBranches,
          currentBranches: activeCount
        });
      }

      const dupCheck = await tx.query(
        `SELECT id FROM branches
         WHERE organization_id = $1 AND (LOWER(TRIM(name)) = LOWER($2) OR LOWER(TRIM(code)) = LOWER($3))
         LIMIT 1`,
        [orgId, cleanName, cleanCode]
      );
      if (dupCheck.length > 0) {
        throw new HttpRouteError(409, {
          error: 'A branch with this name or code already exists in your organization.'
        });
      }

      if (cleanSubdomain) {
        const subDup = await tx.query(
          `SELECT id FROM branches WHERE LOWER(TRIM(subdomain)) = LOWER($1) LIMIT 1`,
          [cleanSubdomain]
        );
        if (subDup.length > 0) {
          throw new HttpRouteError(409, {
            error: `Subdomain '${cleanSubdomain}.${PRIMARY_APP_DOMAIN}' is already assigned to another branch.`
          });
        }
      }

      if (shouldBeMain) {
        const mainCheck = await tx.query(
          `SELECT id FROM branches WHERE organization_id = $1 AND is_main_branch = TRUE LIMIT 1`,
          [orgId]
        );
        if (mainCheck.length > 0) {
          throw new HttpRouteError(409, {
            error: 'A Main Branch already exists for this organization.'
          });
        }
      }

      await tx.query(
        `INSERT INTO branches (
           id, organization_id, name, code, subdomain, is_main_branch, is_active,
           address, city, state, country, postal_code, phone, email,
           created_by, updated_by, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, TRUE,
           $7, $8, $9, $10, $11, $12, $13,
           $14, $14, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
         )`,
        [
          newBranchId,
          orgId,
          cleanName,
          cleanCode,
          cleanSubdomain,
          shouldBeMain,
          address || '',
          city || '',
          state || '',
          country || '',
          postalCode || '',
          phone || '',
          email || '',
          actorId
        ]
      );
    });

    const branch = await Branch.findOne({ _id: newBranchId, organizationId: orgId }).lean();

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      branchId: newBranchId,
      userId: actorId,
      action: 'branch.create',
      resource: 'Branch',
      resourceId: newBranchId,
      newValue: { name: cleanName, code: cleanCode, subdomain: cleanSubdomain, isMainBranch: shouldBeMain },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    invalidateBranchHostCache(cleanSubdomain);
    res.status(201).json({
      ...branch,
      subdomain: branch?.subdomain || null,
      branchUrl: buildBranchPortalUrl(branch?.subdomain, branch?.isMainBranch)
    });
  } catch (error: any) {
    if (error instanceof HttpRouteError) {
      res.status(error.status).json(error.payload);
      return;
    }
    if (error?.code === '23505') {
      res.status(409).json({ error: 'Branch name, code, or Main Branch constraint violated.' });
      return;
    }
    res.status(500).json({ error: error.message || 'Failed to create branch.' });
  }
});

// 7. Update branch details / Main Branch flag / safe activation-deactivation (Main Admin ONLY)
router.put('/:id', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const branchId = String(req.params.id);

    const branch = await Branch.findOne({ _id: branchId, organizationId: orgId });
    if (!branch) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }

    const oldSnapshot = {
      name: branch.name,
      code: branch.code,
      subdomain: branch.subdomain || null,
      isMainBranch: branch.isMainBranch,
      isActive: branch.isActive
    };

    const {
      name,
      code,
      subdomain,
      isMainBranch,
      isActive,
      address,
      city,
      state,
      country,
      postalCode,
      phone,
      email
    } = req.body;

    const actorId = String(req.user?.id || '');
    let nextName = branch.name;
    let nextCode = branch.code;
    let nextSubdomain: string | null = branch.subdomain ? String(branch.subdomain).trim().toLowerCase() : null;
    let nextIsMain = Boolean(branch.isMainBranch);
    let nextIsActive = branch.isActive !== false;

    if (subdomain !== undefined) {
      const subCheck = normalizeAndValidateBranchSubdomain(subdomain);
      if (!subCheck.valid) {
        res.status(400).json({ error: subCheck.error });
        return;
      }
      nextSubdomain = subCheck.value;
    }

    if (isMainBranch === false && branch.isMainBranch) {
      res.status(400).json({ error: 'Cannot unset Main Branch directly. Designate another branch as Main Branch instead.' });
      return;
    }

    if (name !== undefined && String(name).trim()) {
      nextName = String(name).trim();
    }
    if (code !== undefined && String(code).trim()) {
      nextCode = String(code).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    }
    if (typeof isActive === 'boolean') {
      nextIsActive = isActive;
    }
    if (isMainBranch === true) {
      nextIsMain = true;
      nextIsActive = true;
    }

    // Serialize branch activation/reactivation/Main-Branch changes under organization row lock (FOR UPDATE)
    await withTransaction(async (tx) => {
      const orgRows = await tx.query(
        `SELECT id, max_branches FROM organizations WHERE id = $1 FOR UPDATE`,
        [orgId]
      );
      if (!orgRows || orgRows.length === 0) {
        throw new HttpRouteError(404, { error: 'Organization not found.' });
      }
      const maxBranches =
        typeof orgRows[0].max_branches === 'number' && orgRows[0].max_branches >= 1
          ? orgRows[0].max_branches
          : 10;

      const curRows = await tx.query(
        `SELECT id, name, code, is_main_branch, is_active FROM branches WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [branchId, orgId]
      );
      if (!curRows || curRows.length === 0) {
        throw new HttpRouteError(404, { error: 'Branch not found.' });
      }
      const currentlyActive = curRows[0].is_active !== false;
      const currentlyMain = Boolean(curRows[0].is_main_branch);

      // Safe reactivation guard: reactivating an inactive branch must respect configurable maxBranches atomically
      if (nextIsActive && !currentlyActive) {
        const cntRows = await tx.query(
          `SELECT COUNT(*)::int AS cnt FROM branches WHERE organization_id = $1 AND is_active = TRUE`,
          [orgId]
        );
        const activeCount = Number(cntRows?.[0]?.cnt || 0);
        if (activeCount >= maxBranches) {
          throw new HttpRouteError(409, {
            error: `Branch limit reached: Cannot reactivate '${curRows[0].name}' while ${activeCount} of ${maxBranches} active branch(es) are in use.`,
            code: 'BRANCH_LIMIT_REACHED',
            maxBranches,
            currentBranches: activeCount
          });
        }
      }

      // Safe deactivation guard: cannot deactivate Main Branch OR a branch with active users/records
      // Run transaction queries sequentially on the single PoolClient (eliminates pg@9 concurrent client.query deprecation warning)
      if (!nextIsActive) {
        if (currentlyMain) {
          throw new HttpRouteError(400, { error: 'Cannot deactivate the Main Branch.' });
        }
        const uRows = await tx.query(
          `SELECT COUNT(*)::int AS cnt FROM users WHERE organization_id = $1 AND branch_id = $2 AND is_active = TRUE`,
          [orgId, branchId]
        );
        const rRows = await tx.query(
          `SELECT COUNT(*)::int AS cnt FROM custom_records WHERE organization_id = $1 AND branch_id = $2`,
          [orgId, branchId]
        );
        const activeUsers = Number(uRows?.[0]?.cnt || 0);
        const activeRecords = Number(rRows?.[0]?.cnt || 0);
        if (activeUsers > 0 || activeRecords > 0) {
          throw new HttpRouteError(400, {
            error: `Cannot deactivate branch '${curRows[0].name}': it still has ${activeUsers} active user(s) and ${activeRecords} record(s). Reassign them first.`,
            activeUsers,
            activeRecords
          });
        }
      }

      if (nextName !== curRows[0].name) {
        const dup = await tx.query(
          `SELECT id FROM branches WHERE organization_id = $1 AND LOWER(TRIM(name)) = LOWER($2) AND id <> $3 LIMIT 1`,
          [orgId, nextName, branchId]
        );
        if (dup.length > 0) {
          throw new HttpRouteError(409, { error: 'Another branch already uses this name.' });
        }
      }

      if (nextCode !== curRows[0].code) {
        const dup = await tx.query(
          `SELECT id FROM branches WHERE organization_id = $1 AND LOWER(TRIM(code)) = LOWER($2) AND id <> $3 LIMIT 1`,
          [orgId, nextCode, branchId]
        );
        if (dup.length > 0) {
          throw new HttpRouteError(409, { error: 'Another branch already uses this code.' });
        }
      }

      if (nextSubdomain) {
        const subDup = await tx.query(
          `SELECT id FROM branches WHERE LOWER(TRIM(subdomain)) = LOWER($1) AND id <> $2 LIMIT 1`,
          [nextSubdomain, branchId]
        );
        if (subDup.length > 0) {
          throw new HttpRouteError(409, {
            error: `Subdomain '${nextSubdomain}.${PRIMARY_APP_DOMAIN}' is already assigned to another branch.`
          });
        }
      }

      if (nextIsMain && !currentlyMain) {
        await tx.query(
          `UPDATE branches SET is_main_branch = FALSE, updated_at = CURRENT_TIMESTAMP WHERE organization_id = $1 AND is_main_branch = TRUE`,
          [orgId]
        );
      }

      await tx.query(
        `UPDATE branches
         SET name = $1,
             code = $2,
             subdomain = $3,
             is_main_branch = $4,
             is_active = $5,
             address = $6,
             city = $7,
             state = $8,
             country = $9,
             postal_code = $10,
             phone = $11,
             email = $12,
             updated_by = $13,
             updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $14 AND id = $15`,
        [
          nextName,
          nextCode,
          nextSubdomain,
          nextIsMain,
          nextIsActive,
          address !== undefined ? address : (branch.address || ''),
          city !== undefined ? city : (branch.city || ''),
          state !== undefined ? state : (branch.state || ''),
          country !== undefined ? country : (branch.country || ''),
          postalCode !== undefined ? postalCode : (branch.postalCode || ''),
          phone !== undefined ? phone : (branch.phone || ''),
          email !== undefined ? email : (branch.email || ''),
          actorId,
          orgId,
          branchId
        ]
      );
    });

    const updatedBranch = await Branch.findOne({ _id: branchId, organizationId: orgId }).lean();

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      branchId,
      userId: actorId,
      action: 'branch.update',
      resource: 'Branch',
      resourceId: branchId,
      oldValue: oldSnapshot,
      newValue: {
        name: updatedBranch?.name,
        code: updatedBranch?.code,
        subdomain: updatedBranch?.subdomain || null,
        isMainBranch: updatedBranch?.isMainBranch,
        isActive: updatedBranch?.isActive
      },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    invalidateBranchHostCache(oldSnapshot.subdomain);
    invalidateBranchHostCache(nextSubdomain);
    res.status(200).json({
      ...updatedBranch,
      subdomain: updatedBranch?.subdomain || null,
      branchUrl: buildBranchPortalUrl(updatedBranch?.subdomain, updatedBranch?.isMainBranch)
    });
  } catch (error: any) {
    if (error instanceof HttpRouteError) {
      res.status(error.status).json(error.payload);
      return;
    }
    res.status(500).json({ error: error.message || 'Failed to update branch.' });
  }
});

// 8. Assign or unassign Branch Admin for a branch (Main Admin ONLY)
router.put('/:id/admin', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const branchId = String(req.params.id);
    const targetUserId = req.body.userId ? String(req.body.userId).trim() : null;

    const branch = await Branch.findOne({ _id: branchId, organizationId: orgId }).lean();
    if (!branch) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }
    if (branch.isActive === false) {
      res.status(400).json({ error: 'Cannot assign a Branch Admin to an inactive branch.' });
      return;
    }

    const org = await Organization.findById(orgId).select('_id mainAdminUserId').lean();
    const previousAdminId = branch.branchAdminId ? String(branch.branchAdminId) : null;

    if (targetUserId) {
      if (org?.mainAdminUserId && String(org.mainAdminUserId) === targetUserId) {
        res.status(400).json({ error: 'The designated Organization Main Admin cannot be demoted to a Branch Admin.' });
        return;
      }

      const targetUser = await User.findOne({ _id: targetUserId, organizationId: orgId })
        .select('_id firstName lastName email isActive branchId branchRole')
        .lean();
      if (!targetUser) {
        res.status(404).json({ error: 'Target user not found in your organization.' });
        return;
      }
      if (targetUser.isActive === false) {
        res.status(400).json({ error: 'Cannot assign an inactive user as Branch Admin.' });
        return;
      }

      // Prevent duplicate Branch Admin ownership across two branches simultaneously
      const otherBranchManaged = await Branch.findOne({
        organizationId: orgId,
        branchAdminId: targetUserId,
        _id: { $ne: branchId }
      }).lean();
      if (otherBranchManaged) {
        res.status(409).json({
          error: `This user is already the Branch Admin of '${otherBranchManaged.name}'. Unassign them there first.`
        });
        return;
      }
    }

    await withTransaction(async (tx) => {
      if (previousAdminId && previousAdminId !== targetUserId) {
        await tx.query(
          `UPDATE users SET branch_role = 'EMPLOYEE', updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $1 AND id = $2 AND branch_role = 'BRANCH_ADMIN'`,
          [orgId, previousAdminId]
        );
      }

      if (targetUserId) {
        await tx.query(
          `UPDATE users SET branch_id = $1, branch_role = 'BRANCH_ADMIN', updated_at = CURRENT_TIMESTAMP
           WHERE organization_id = $2 AND id = $3`,
          [branchId, orgId, targetUserId]
        );
      }

      await tx.query(
        `UPDATE branches SET branch_admin_id = $1, updated_by = $2, updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $3 AND id = $4`,
        [targetUserId, String(req.user?.id), orgId, branchId]
      );
    });

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      branchId,
      userId: String(req.user?.id),
      action: 'branch.assign_admin',
      resource: 'Branch',
      resourceId: branchId,
      oldValue: { branchAdminId: previousAdminId },
      newValue: { branchAdminId: targetUserId },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    invalidateAuthRoleCache(orgId);
    CacheInvalidators.invalidateUsers(orgId);
    CacheInvalidators.invalidateDashboard(orgId);

    res.status(200).json({
      message: targetUserId ? 'Branch Admin assigned successfully.' : 'Branch Admin unassigned successfully.',
      branchId,
      branchAdminId: targetUserId
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to update Branch Admin assignment.' });
  }
});

// 9. Assign employees to a branch (Main Admin ONLY)
router.put('/:id/employees', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const branchId = String(req.params.id);
    const { userIds } = req.body;

    if (!Array.isArray(userIds) || userIds.length === 0) {
      res.status(400).json({ error: 'userIds array is required and cannot be empty.' });
      return;
    }

    const branch = await Branch.findOne({ _id: branchId, organizationId: orgId }).lean();
    if (!branch) {
      res.status(404).json({ error: 'Branch not found.' });
      return;
    }
    if (branch.isActive === false) {
      res.status(400).json({ error: 'Cannot assign employees to an inactive branch.' });
      return;
    }

    const cleanIds = Array.from(new Set(userIds.map((u: any) => String(u || '').trim()).filter(Boolean)));
    const foundUsers = await User.find({ organizationId: orgId, _id: { $in: cleanIds } })
      .select('_id firstName lastName email isActive branchId branchRole')
      .lean();

    if (foundUsers.length !== cleanIds.length) {
      res.status(403).json({ error: 'One or more target users do not belong to your organization.' });
      return;
    }

    for (const u of foundUsers) {
      if (u.branchRole === 'BRANCH_ADMIN' && u.branchId && String(u.branchId) !== branchId) {
        res.status(409).json({
          error: `User '${u.firstName} ${u.lastName}' is currently Branch Admin of another branch. Unassign their Branch Admin role before moving branches.`
        });
        return;
      }
    }

    await withTransaction(async (tx) => {
      await tx.query(
        `UPDATE users
         SET branch_id = $1, updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $2 AND id = ANY($3::text[])`,
        [branchId, orgId, cleanIds]
      );
    });

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      branchId,
      userId: String(req.user?.id),
      action: 'branch.assign_employees',
      resource: 'Branch',
      resourceId: branchId,
      newValue: { assignedUserIds: cleanIds, count: cleanIds.length },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    invalidateAuthRoleCache(orgId);
    CacheInvalidators.invalidateUsers(orgId);
    CacheInvalidators.invalidateDashboard(orgId);

    res.status(200).json({
      message: `Assigned ${cleanIds.length} employee(s) to branch '${branch.name}'.`,
      branchId,
      assignedCount: cleanIds.length
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to assign employees to branch.' });
  }
});

// 10. Explicit assignment of unassigned legacy records (branch_id IS NULL) to a chosen branch (Main Admin ONLY)
//     Never runs automatically or guesses ownership.
router.post('/assign-existing-records', requireMainAdmin(), async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const targetBranchId = String(req.body.branchId || '').trim();
    if (!targetBranchId) {
      res.status(400).json({ error: 'Target branchId is required.' });
      return;
    }

    const branch = await Branch.findOne({ _id: targetBranchId, organizationId: orgId, isActive: true }).lean();
    if (!branch) {
      res.status(404).json({ error: 'Active target branch not found in your organization.' });
      return;
    }

    let updatedRecords = 0;
    let updatedActivities = 0;
    let updatedDocuments = 0;

    await withTransaction(async (tx) => {
      const r1 = await tx.query(
        `UPDATE custom_records SET branch_id = $1, updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $2 AND branch_id IS NULL RETURNING id`,
        [targetBranchId, orgId]
      );
      updatedRecords = r1.length;

      const r2 = await tx.query(
        `UPDATE activities SET branch_id = $1
         WHERE organization_id = $2 AND branch_id IS NULL RETURNING id`,
        [targetBranchId, orgId]
      );
      updatedActivities = r2.length;

      const r3 = await tx.query(
        `UPDATE documents SET branch_id = $1, updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $2 AND branch_id IS NULL RETURNING id`,
        [targetBranchId, orgId]
      );
      updatedDocuments = r3.length;
    });

    const { ipAddress, userAgent } = getAuditMeta(req);
    await AuditLog.create({
      organizationId: orgId,
      branchId: targetBranchId,
      userId: String(req.user?.id),
      action: 'branch.assign_unassigned_records',
      resource: 'Branch',
      resourceId: targetBranchId,
      newValue: { updatedRecords, updatedActivities, updatedDocuments },
      ipAddress,
      userAgent
    });

    CacheInvalidators.invalidateAllForOrg(orgId);
    res.status(200).json({
      message: `Assigned unassigned legacy records to branch '${branch.name}'.`,
      branchId: targetBranchId,
      updatedRecords,
      updatedActivities,
      updatedDocuments
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Failed to assign existing records to branch.' });
  }
});

// 11. Explicitly block destructive branch deletion
router.delete('/:id', requireMainAdmin(), async (_req: Request, res: Response): Promise<void> => {
  res.status(405).json({
    error: 'Destructive branch deletion is disabled to protect historical business records. Deactivate an empty non-Main branch via PUT /api/v1/branches/:id instead.'
  });
});

export default router;
