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
import { CacheInvalidators } from '../utils/cache';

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

router.use(authenticate);
router.use(requireTenant);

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

    const [ownBranch, activeBranchCount, totalBranchCount] = await Promise.all([
      ctx.branchId
        ? Branch.findOne({ _id: ctx.branchId, organizationId: ctx.organizationId }).lean()
        : Promise.resolve(null),
      Branch.countDocuments({ organizationId: ctx.organizationId, isActive: true }),
      Branch.countDocuments({ organizationId: ctx.organizationId })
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
      branch: ownBranch || null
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
    const branchQuery: Record<string, any> = { organizationId: orgId };
    if (!ctx.canAccessAllBranches) {
      if (!ctx.branchId) {
        res.status(200).json({
          branches: [],
          maxBranches: ctx.maxBranches,
          totalBranches: 0,
          canManageBranches: false
        });
        return;
      }
      branchQuery._id = ctx.branchId;
    }

    const [branches, userCountsRows, recordCountsRows] = await Promise.all([
      Branch.find(branchQuery)
        .populate('branchAdminId', 'firstName lastName email branchRole')
        .sort({ isMainBranch: -1, createdAt: 1 }),
      queryPg(
        `SELECT branch_id, COUNT(*)::int AS user_count
         FROM users
         WHERE organization_id = $1 AND branch_id IS NOT NULL
         GROUP BY branch_id`,
        [orgId]
      ),
      queryPg(
        `SELECT branch_id, COUNT(*)::int AS record_count
         FROM custom_records
         WHERE organization_id = $1 AND branch_id IS NOT NULL
         GROUP BY branch_id`,
        [orgId]
      )
    ]);

    const userCountMap = new Map<string, number>();
    userCountsRows.forEach((r: any) => userCountMap.set(String(r.branch_id), Number(r.user_count || 0)));
    const recordCountMap = new Map<string, number>();
    recordCountsRows.forEach((r: any) => recordCountMap.set(String(r.branch_id), Number(r.record_count || 0)));

    const enriched = branches.map((b: any) => {
      const bid = String(b._id || b.id);
      return {
        ...b,
        userCount: userCountMap.get(bid) || 0,
        recordCount: recordCountMap.get(bid) || 0
      };
    });

    res.status(200).json({
      branches: enriched,
      maxBranches: ctx.maxBranches,
      totalBranches: ctx.canAccessAllBranches ? enriched.length : undefined,
      mainAdminUserId: ctx.mainAdminUserId,
      canManageBranches: ctx.isMainAdmin
    });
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
      userCount,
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
           id, organization_id, name, code, is_main_branch, is_active,
           address, city, state, country, postal_code, phone, email,
           created_by, updated_by, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, TRUE,
           $6, $7, $8, $9, $10, $11, $12,
           $13, $13, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
         )`,
        [
          newBranchId,
          orgId,
          cleanName,
          cleanCode,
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
      newValue: { name: cleanName, code: cleanCode, isMainBranch: shouldBeMain },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    res.status(201).json(branch);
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
      isMainBranch: branch.isMainBranch,
      isActive: branch.isActive
    };

    const {
      name,
      code,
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
    let nextIsMain = Boolean(branch.isMainBranch);
    let nextIsActive = branch.isActive !== false;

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
      if (!nextIsActive) {
        if (currentlyMain) {
          throw new HttpRouteError(400, { error: 'Cannot deactivate the Main Branch.' });
        }
        const [uRows, rRows] = await Promise.all([
          tx.query(
            `SELECT COUNT(*)::int AS cnt FROM users WHERE organization_id = $1 AND branch_id = $2 AND is_active = TRUE`,
            [orgId, branchId]
          ),
          tx.query(
            `SELECT COUNT(*)::int AS cnt FROM custom_records WHERE organization_id = $1 AND branch_id = $2`,
            [orgId, branchId]
          )
        ]);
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
             is_main_branch = $3,
             is_active = $4,
             address = $5,
             city = $6,
             state = $7,
             country = $8,
             postal_code = $9,
             phone = $10,
             email = $11,
             updated_by = $12,
             updated_at = CURRENT_TIMESTAMP
         WHERE organization_id = $13 AND id = $14`,
        [
          nextName,
          nextCode,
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
        isMainBranch: updatedBranch?.isMainBranch,
        isActive: updatedBranch?.isActive
      },
      ipAddress,
      userAgent
    });

    invalidateBranchContextCache(orgId);
    res.status(200).json(updatedBranch);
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
