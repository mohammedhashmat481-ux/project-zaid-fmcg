import User from '../models/User';
import Role from '../models/Role';
import Organization from '../models/Organization';
import Branch from '../models/Branch';
import ModuleDefinition from '../models/ModuleDefinition';
import { serverCache } from './cache';
import { isAdminRoleName } from '../middleware/authorization';

export interface VisibilityScope {
  /** True for Main Admin (org-wide), Branch Admin (branch-wide), or legacy single-branch Admin */
  isSuper: boolean;
  /** True ONLY for designated Main Admin or legacy single-branch Admin with 0 branches */
  isOrgWide: boolean;
  /** Non-null whenever caller is strictly isolated to a single branch */
  branchId: string | null;
  branchRole: 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE';
  /** True when org has branches enabled, caller is not org-wide Main Admin, and caller has no assigned branch (default-deny) */
  branchScopeMissing?: boolean;
  allowedUserIds: string[];
  tokenArray: string[];
}

export class HierarchyService {
  public static async isSuperAdmin(roleId: any, orgId?: string): Promise<boolean> {
    if (!roleId) return false;
    const roleIdStr = String(roleId);
    const cacheKey = `meta:role:super:${orgId || 'any'}:${roleIdStr}`;
    const cached = serverCache.get<boolean>(cacheKey);
    if (cached !== null) return cached;

    try {
      const role = orgId
        ? await Role.findOne({ _id: roleIdStr, organizationId: orgId })
        : await Role.findById(roleIdStr);
      if (!role || role.isActive === false) {
        serverCache.set(cacheKey, false, 60);
        return false;
      }
      const isSuper = isAdminRoleName(role.name);
      serverCache.set(cacheKey, isSuper, 60);
      return isSuper;
    } catch (e) {
      return false;
    }
  }

  public static async getSubordinateUserIds(
    userId: string,
    orgId: string,
    branchId?: string | null
  ): Promise<string[]> {
    const cacheKey = `meta:hierarchy:${orgId}:subs:${branchId || 'all'}:${userId}`;
    const cached = serverCache.get<string[]>(cacheKey);
    if (cached) return cached;

    const userFilter: Record<string, any> = { organizationId: orgId };
    if (branchId) {
      userFilter.branchId = branchId;
    }
    const allUsers = await User.find(userFilter).select('_id reportingManager');

    const userMap = new Map<string, string[]>();
    allUsers.forEach((u: any) => {
      if (u.reportingManager) {
        const managerIdStr = u.reportingManager.toString();
        if (!userMap.has(managerIdStr)) {
          userMap.set(managerIdStr, []);
        }
        userMap.get(managerIdStr)!.push(u._id.toString());
      }
    });

    const descendants: string[] = [];
    const queue: string[] = [userId.toString()];

    while (queue.length > 0) {
      const current = queue.shift()!;
      const subs = userMap.get(current) || [];
      subs.forEach(s => {
        if (!descendants.includes(s)) {
          descendants.push(s);
          queue.push(s);
        }
      });
    }

    serverCache.set(cacheKey, descendants, 45);
    return descendants;
  }

  public static async getVisibilityScope(
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<VisibilityScope> {
    // FAIL CLOSED: never elevate missing/anonymous user identity to Super Admin
    if (!reqUser || !reqUser.id || !orgId) {
      return {
        isSuper: false,
        isOrgWide: false,
        branchId: null,
        branchRole: 'EMPLOYEE',
        allowedUserIds: [],
        tokenArray: []
      };
    }
    const scopeCacheKey = `meta:hierarchy:${orgId}:scope:${reqUser.id}:${reqUser.roleId || 'none'}`;
    const cachedScope = serverCache.get<VisibilityScope>(scopeCacheKey);
    if (cachedScope) {
      return cachedScope;
    }

    // Verify user belongs to orgId and read authoritative roleId, branchId, branchRole
    const [dbUser, org, branchCount] = await Promise.all([
      User.findOne({ _id: reqUser.id, organizationId: orgId })
        .select('_id roleId isActive branchId branchRole')
        .lean(),
      Organization.findById(orgId)
        .select('_id mainAdminUserId')
        .lean(),
      Branch.countDocuments({ organizationId: orgId })
    ]);

    if (!dbUser || dbUser.isActive === false) {
      return {
        isSuper: false,
        isOrgWide: false,
        branchId: null,
        branchRole: 'EMPLOYEE',
        allowedUserIds: [],
        tokenArray: []
      };
    }

    const userIdStr = String(reqUser.id);
    const rawBranchRole = String(dbUser.branchRole || 'EMPLOYEE').toUpperCase();
    const branchRole: 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE' =
      rawBranchRole === 'MAIN_ADMIN' || rawBranchRole === 'BRANCH_ADMIN'
        ? (rawBranchRole as 'MAIN_ADMIN' | 'BRANCH_ADMIN')
        : 'EMPLOYEE';
    const userBranchId = dbUser.branchId ? String(dbUser.branchId) : null;
    const mainAdminUserId = org?.mainAdminUserId ? String(org.mainAdminUserId) : null;

    // 1. Explicitly designated Main Admin -> organization-wide access across all branches
    if (mainAdminUserId && mainAdminUserId === userIdStr && branchRole === 'MAIN_ADMIN') {
      const res: VisibilityScope = {
        isSuper: true,
        isOrgWide: true,
        branchId: null,
        branchRole: 'MAIN_ADMIN',
        allowedUserIds: [],
        tokenArray: []
      };
      serverCache.set(scopeCacheKey, res, 45);
      return res;
    }

    // 2. Branch Admin -> full access strictly inside their own assigned branch
    if (branchRole === 'BRANCH_ADMIN' && userBranchId) {
      const branchUsers = await User.find({ organizationId: orgId, branchId: userBranchId })
        .select('_id firstName lastName email userCode')
        .lean();
      const allowedUserIds: string[] = branchUsers.map((u: any) => String(u._id || u.id));
      if (!allowedUserIds.includes(userIdStr)) allowedUserIds.push(userIdStr);
      const allowedTokens = new Set<string>();
      allowedUserIds.forEach((id: string) => allowedTokens.add(id.toLowerCase().trim()));
      branchUsers.forEach((u: any) => {
        const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim().toLowerCase();
        if (fullName) allowedTokens.add(fullName);
        if (u.email) allowedTokens.add(String(u.email).trim().toLowerCase());
        if (u.userCode) allowedTokens.add(String(u.userCode).trim().toLowerCase());
      });

      const res: VisibilityScope = {
        isSuper: true,
        isOrgWide: false,
        branchId: userBranchId,
        branchRole: 'BRANCH_ADMIN',
        allowedUserIds,
        tokenArray: Array.from(allowedTokens)
      };
      serverCache.set(scopeCacheKey, res, 45);
      return res;
    }

    // 3. Legacy single-branch org admin (0 branches created, no Main Admin designated, no branchId assigned)
    const effectiveRoleId = dbUser.roleId || reqUser.roleId;
    const isLegacyRoleAdmin = await this.isSuperAdmin(effectiveRoleId, orgId);
    if (isLegacyRoleAdmin && !mainAdminUserId && branchCount === 0 && !userBranchId) {
      const res: VisibilityScope = {
        isSuper: true,
        isOrgWide: true,
        branchId: null,
        branchRole: 'EMPLOYEE',
        allowedUserIds: [],
        tokenArray: []
      };
      serverCache.set(scopeCacheKey, res, 45);
      return res;
    }

    // 4. Default-deny when org has branches enabled and non-Main-Admin caller has no assigned branch
    if (branchCount > 0 && !userBranchId) {
      const res: VisibilityScope = {
        isSuper: false,
        isOrgWide: false,
        branchId: null,
        branchRole,
        branchScopeMissing: true,
        allowedUserIds: [],
        tokenArray: []
      };
      serverCache.set(scopeCacheKey, res, 45);
      return res;
    }

    // 5. Standard Employee / Team Lead (strictly scoped to own branchId if assigned + reporting hierarchy)
    const descendants = await this.getSubordinateUserIds(userIdStr, orgId, userBranchId);
    const allowedUserIds = [userIdStr, ...descendants];

    const userLookupFilter: Record<string, any> = {
      _id: { $in: allowedUserIds },
      organizationId: orgId
    };
    if (userBranchId) {
      userLookupFilter.branchId = userBranchId;
    }
    const allowedUsers = await User.find(userLookupFilter).select('_id firstName lastName email userCode');

    // Collect all valid identity tokens for all allowed users (normalized lowercase trimmed)
    const allowedTokens = new Set<string>();
    allowedUserIds.forEach(id => {
      if (id) allowedTokens.add(String(id).toLowerCase().trim());
    });

    allowedUsers.forEach((u: any) => {
      if (u._id) allowedTokens.add(String(u._id).toLowerCase().trim());
      if (u.id) allowedTokens.add(String(u.id).toLowerCase().trim());
      const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim().toLowerCase();
      if (fullName) allowedTokens.add(fullName);
      if (u.email) allowedTokens.add(u.email.trim().toLowerCase());
      if (u.userCode) allowedTokens.add(u.userCode.trim().toLowerCase());
    });

    const res: VisibilityScope = {
      isSuper: false,
      isOrgWide: false,
      branchId: userBranchId,
      branchRole: 'EMPLOYEE',
      allowedUserIds,
      tokenArray: Array.from(allowedTokens)
    };
    serverCache.set(scopeCacheKey, res, 45);
    return res;
  }

  /**
   * Builds an index-friendly SQL predicate for custom_records visibility scoping.
   * Enforces strict branch_id isolation whenever visibility.branchId is present.
   */
  public static buildSqlFilter(
    visibility: VisibilityScope,
    params: any[],
    tableAlias: string = ''
  ): string | null {
    if (visibility.branchScopeMissing) {
      return '1=0';
    }
    const prefix = tableAlias ? `${tableAlias}.` : '';
    const andParts: string[] = [];

    // Strict branch isolation (applies to BOTH Branch Admins AND branch-assigned Employees)
    if (visibility.branchId) {
      params.push(visibility.branchId);
      andParts.push(`${prefix}branch_id = $${params.length}`);
    }

    if (visibility.isSuper) {
      return andParts.length > 0 ? andParts.join(' AND ') : null;
    }

    const branches: string[] = [];

    if (visibility.allowedUserIds.length > 0) {
      params.push(visibility.allowedUserIds);
      branches.push(`${prefix}created_by = ANY($${params.length}::text[])`);
    }

    if (visibility.tokenArray.length > 0) {
      params.push(visibility.tokenArray);
      const tokIdx = params.length;
      branches.push(`LOWER(TRIM(${prefix}data->>'assignedTo')) = ANY($${tokIdx}::text[])`);
      branches.push(`LOWER(TRIM(${prefix}data->>'telecaller')) = ANY($${tokIdx}::text[])`);
      branches.push(`LOWER(TRIM(${prefix}data->>'source')) = ANY($${tokIdx}::text[])`);
      branches.push(`LOWER(TRIM(${prefix}data->>'creatorName')) = ANY($${tokIdx}::text[])`);
      branches.push(`LOWER(TRIM(${prefix}data->>'createdByName')) = ANY($${tokIdx}::text[])`);
      branches.push(`LOWER(TRIM(${prefix}data->>'dialedBy')) = ANY($${tokIdx}::text[])`);

      const escapedTokens = visibility.tokenArray
        .filter(Boolean)
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      if (escapedTokens.length > 0) {
        params.push(`(^|,)\\s*(${escapedTokens.join('|')})\\s*(,|$)`);
        const rxIdx = params.length;
        branches.push(`(position(',' in COALESCE(${prefix}data->>'assignedTo', '')) > 0 AND (${prefix}data->>'assignedTo') ~* $${rxIdx})`);
      }
    }

    if (branches.length === 0) return '1=0';
    andParts.push(`(${branches.join(' OR ')})`);
    return andParts.join(' AND ');
  }

  private static async isSettingsModule(moduleId: any): Promise<boolean> {
    if (!moduleId) return false;
    const idStr = String(moduleId);
    const cacheKey = `meta:mod:issettings:${idStr}`;
    const cached = serverCache.get<boolean>(cacheKey);
    if (cached !== null) return cached;
    try {
      const moduleDef = await ModuleDefinition.findById(idStr);
      const settingsPaths = ['bankmasters', 'bankingpartners', 'products', 'departments'];
      const isSettings = Boolean(moduleDef?.apiPath && settingsPaths.includes(moduleDef.apiPath.toLowerCase()));
      serverCache.set(cacheKey, isSettings, 300);
      return isSettings;
    } catch (e) {
      return false;
    }
  }

  public static async modifyRecordQuery(
    query: Record<string, any>,
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<void> {
    // Fail closed if identity is missing (even before module shortcuts)
    if (!reqUser || !reqUser.id || !orgId) {
      query._id = '__deny_missing_identity__';
      return;
    }

    // Skip hierarchy & branch filtering for organization-wide settings/metadata modules
    if (query.moduleId && (await this.isSettingsModule(query.moduleId))) {
      return;
    }

    const { isSuper, branchId, branchScopeMissing, allowedUserIds, tokenArray } = await this.getVisibilityScope(reqUser, orgId);

    // Default-deny when branch scope cannot be established in a multi-branch organization
    if (branchScopeMissing) {
      query._id = '__deny_unassigned_branch__';
      return;
    }

    // Enforce strict branch isolation for Branch Admins and branch-assigned Employees
    if (branchId) {
      query.branchId = branchId;
    }

    if (isSuper) return;

    if (allowedUserIds.length === 0 && tokenArray.length === 0) {
      query._id = '__deny_empty_scope__';
      return;
    }

    // High-performance index-compatible search criteria using functional LOWER(TRIM(...))
    // Include creator/source/dialer fields so reporting managers always see leads created or worked by subordinates
    const searchCriteria: any[] = [
      { createdBy: { $in: allowedUserIds } },
      { 'lower(trim(data.assignedTo))': { $in: tokenArray } },
      { 'lower(trim(data.telecaller))': { $in: tokenArray } },
      { 'lower(trim(data.source))': { $in: tokenArray } },
      { 'lower(trim(data.creatorName))': { $in: tokenArray } },
      { 'lower(trim(data.createdByName))': { $in: tokenArray } },
      { 'lower(trim(data.dialedBy))': { $in: tokenArray } }
    ];

    // Support comma-separated multi-assigned agents in data.assignedTo (e.g. "Swati S, Nisha K")
    // Uses $commaRegex which predicates on position(',' in COALESCE(...)) > 0 to hit partial index idx_cr_org_mod_assigned_multi
    const escapedTokens = tokenArray
      .filter(Boolean)
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (escapedTokens.length > 0) {
      searchCriteria.push({
        'data.assignedTo': { $commaRegex: `(^|,)\\s*(${escapedTokens.join('|')})\\s*(,|$)` }
      });
    }

    const hierarchyFilter = { $or: searchCriteria };

    if (query.$or) {
      const existingOr = query.$or;
      delete query.$or;
      const existingAnd = Array.isArray(query.$and) ? query.$and : [];
      query.$and = [
        ...existingAnd,
        { $or: existingOr },
        hierarchyFilter
      ];
    } else if (query.$and) {
      query.$and.push(hierarchyFilter);
    } else {
      Object.assign(query, hierarchyFilter);
    }
  }

  public static async modifyUserQuery(
    query: Record<string, any>,
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id || !orgId) {
      query._id = '__deny_missing_identity__';
      return;
    }
    const { isSuper, branchId, branchScopeMissing, allowedUserIds } = await this.getVisibilityScope(reqUser, orgId);
    if (branchScopeMissing) {
      query._id = '__deny_unassigned_branch__';
      return;
    }
    if (branchId) {
      query.branchId = branchId;
    }
    if (isSuper) return;

    query._id = allowedUserIds.length > 0 ? { $in: allowedUserIds } : '__deny_empty_scope__';
  }

  public static async modifyAuditLogQuery(
    query: Record<string, any>,
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id || !orgId) {
      query.userId = '__deny_missing_identity__';
      return;
    }
    const { isSuper, branchId, branchScopeMissing, allowedUserIds } = await this.getVisibilityScope(reqUser, orgId);
    if (branchScopeMissing) {
      query.userId = '__deny_unassigned_branch__';
      return;
    }
    if (branchId) {
      query.branchId = branchId;
    }
    if (isSuper) return;

    query.userId = allowedUserIds.length > 0 ? { $in: allowedUserIds } : '__deny_empty_scope__';
  }

  public static async modifyDocumentQuery(
    query: Record<string, any>,
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id || !orgId) {
      query.uploadedBy = '__deny_missing_identity__';
      return;
    }
    const { isSuper, branchId, branchScopeMissing, allowedUserIds } = await this.getVisibilityScope(reqUser, orgId);
    if (branchScopeMissing) {
      query.uploadedBy = '__deny_unassigned_branch__';
      return;
    }
    if (branchId) {
      query.branchId = branchId;
    }
    if (isSuper) return;

    query.uploadedBy = allowedUserIds.length > 0 ? { $in: allowedUserIds } : '__deny_empty_scope__';
  }

  public static async checkRecordAccess(
    record: any,
    reqUser: { id?: string; roleId?: string } | undefined,
    orgId: string
  ): Promise<boolean> {
    if (!record || !reqUser || !reqUser.id || !orgId) {
      return false;
    }
    // Enforce strict tenant isolation
    if (record.organizationId && String(record.organizationId) !== String(orgId)) {
      return false;
    }

    // Skip hierarchy & branch check for organization-wide settings/metadata modules
    if (record.moduleId) {
      try {
        const moduleDef = await ModuleDefinition.findById(record.moduleId);
        if (moduleDef && moduleDef.apiPath) {
          const settingsPaths = ['bankmasters', 'bankingpartners', 'products', 'departments'];
          if (settingsPaths.includes(moduleDef.apiPath.toLowerCase())) {
            return true;
          }
        }
      } catch (e) {
        // ignore and continue
      }
    }

    const { isSuper, isOrgWide, branchId, branchScopeMissing, allowedUserIds, tokenArray } = await this.getVisibilityScope(reqUser, orgId);

    // Default-deny when branch scope cannot be established in a multi-branch organization
    if (branchScopeMissing) {
      return false;
    }

    // Enforce strict cross-branch isolation: if caller belongs to a branch, record MUST belong to that exact branch
    const recBranchId = record.branchId ? String(record.branchId) : '';
    if (branchId) {
      if (!recBranchId || recBranchId !== branchId) {
        return false;
      }
    } else if (!isOrgWide && recBranchId) {
      // Unassigned non-org-wide caller cannot access a branch-owned record
      return false;
    }

    if (isSuper) return true;
    if (allowedUserIds.length === 0) return false;

    const creatorId = record.createdBy ? record.createdBy.toString() : '';
    if (creatorId && allowedUserIds.includes(creatorId)) return true;

    const tokenSet = new Set(tokenArray);
    const getField = (k: string) => (record.data?.get ? record.data.get(k) : record.data?.[k]);
    const fieldsToCheck = ['assignedTo', 'telecaller', 'source', 'creatorName', 'createdByName', 'dialedBy'];

    for (const f of fieldsToCheck) {
      const val = getField(f);
      if (!val || typeof val !== 'string') continue;
      const clean = val.trim().toLowerCase();
      if (clean && tokenSet.has(clean)) return true;
      if (f === 'assignedTo' && clean.includes(',')) {
        const parts = clean.split(',').map((p) => p.trim()).filter(Boolean);
        if (parts.some((p) => tokenSet.has(p))) return true;
      }
    }

    return false;
  }
}
