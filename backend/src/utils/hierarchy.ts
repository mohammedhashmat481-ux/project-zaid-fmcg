import User from '../models/User';
import Role from '../models/Role';
import ModuleDefinition from '../models/ModuleDefinition';
import { serverCache } from './cache';

export interface VisibilityScope {
  isSuper: boolean;
  allowedUserIds: string[];
  tokenArray: string[];
}

export class HierarchyService {
  public static async isSuperAdmin(roleId: any): Promise<boolean> {
    if (!roleId) return false;
    const roleIdStr = String(roleId);
    const cacheKey = `meta:role:super:${roleIdStr}`;
    const cached = serverCache.get<boolean>(cacheKey);
    if (cached !== null) return cached;

    try {
      const role = await Role.findById(roleIdStr);
      if (!role) {
        serverCache.set(cacheKey, false, 60);
        return false;
      }
      const lower = (role.name || '').toLowerCase();
      const isSuper =
        lower === 'main admin' ||
        lower === 'super admin' ||
        lower === 'admin' ||
        lower === 'administrator' ||
        lower === 'org admin' ||
        lower === 'organization admin';
      serverCache.set(cacheKey, isSuper, 60);
      return isSuper;
    } catch (e) {
      return false;
    }
  }

  public static async getSubordinateUserIds(
    userId: string,
    orgId: string
  ): Promise<string[]> {
    const cacheKey = `meta:hierarchy:${orgId}:subs:${userId}`;
    const cached = serverCache.get<string[]>(cacheKey);
    if (cached) return cached;

    const allUsers = await User.find({ organizationId: orgId }).select('_id reportingManager');
    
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
    reqUser: { id: string; roleId: string } | undefined,
    orgId: string
  ): Promise<VisibilityScope> {
    if (!reqUser || !reqUser.id) {
      return { isSuper: true, allowedUserIds: [], tokenArray: [] };
    }
    const scopeCacheKey = `meta:hierarchy:${orgId}:scope:${reqUser.id}:${reqUser.roleId || 'none'}`;
    const cachedScope = serverCache.get<VisibilityScope>(scopeCacheKey);
    if (cachedScope) {
      return cachedScope;
    }

    const isSuper = await this.isSuperAdmin(reqUser.roleId);
    if (isSuper) {
      const res: VisibilityScope = { isSuper: true, allowedUserIds: [], tokenArray: [] };
      serverCache.set(scopeCacheKey, res, 45);
      return res;
    }

    const descendants = await this.getSubordinateUserIds(reqUser.id, orgId);
    const allowedUserIds = [String(reqUser.id), ...descendants];

    const allowedUsers = await User.find({ _id: { $in: allowedUserIds } }).select('_id firstName lastName email userCode');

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

    const res: VisibilityScope = { isSuper: false, allowedUserIds, tokenArray: Array.from(allowedTokens) };
    serverCache.set(scopeCacheKey, res, 45);
    return res;
  }

  /**
   * Builds an index-friendly SQL predicate for custom_records visibility scoping.
   * Every OR branch maps directly to a composite/partial index on custom_records.
   */
  public static buildSqlFilter(
    visibility: VisibilityScope,
    params: any[],
    tableAlias: string = ''
  ): string | null {
    if (visibility.isSuper) return null;
    const prefix = tableAlias ? `${tableAlias}.` : '';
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
    return `(${branches.join(' OR ')})`;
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
    reqUser: { id: string; roleId: string },
    orgId: string
  ): Promise<void> {
    // Skip hierarchy filtering for settings/metadata modules
    if (query.moduleId && (await this.isSettingsModule(query.moduleId))) {
      return;
    }

    const { isSuper, allowedUserIds, tokenArray } = await this.getVisibilityScope(reqUser, orgId);
    if (isSuper) return;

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
    reqUser: { id: string; roleId: string },
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id) return;
    const isSuper = await this.isSuperAdmin(reqUser.roleId);
    if (isSuper) return;

    const descendants = await this.getSubordinateUserIds(reqUser.id, orgId);
    const allowedUserIds = [String(reqUser.id), ...descendants];

    query._id = { $in: allowedUserIds };
  }

  public static async modifyAuditLogQuery(
    query: Record<string, any>,
    reqUser: { id: string; roleId: string },
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id) return;
    const isSuper = await this.isSuperAdmin(reqUser.roleId);
    if (isSuper) return;

    const descendants = await this.getSubordinateUserIds(reqUser.id, orgId);
    const allowedUserIds = [String(reqUser.id), ...descendants];

    query.userId = { $in: allowedUserIds };
  }

  public static async modifyDocumentQuery(
    query: Record<string, any>,
    reqUser: { id: string; roleId: string },
    orgId: string
  ): Promise<void> {
    if (!reqUser || !reqUser.id) return;
    const isSuper = await this.isSuperAdmin(reqUser.roleId);
    if (isSuper) return;

    const descendants = await this.getSubordinateUserIds(reqUser.id, orgId);
    const allowedUserIds = [String(reqUser.id), ...descendants];

    query.uploadedBy = { $in: allowedUserIds };
  }

  public static async checkRecordAccess(
    record: any,
    reqUser: { id: string; roleId: string },
    orgId: string
  ): Promise<boolean> {
    // Skip hierarchy check for settings/metadata modules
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

    const isSuper = await this.isSuperAdmin(reqUser.roleId);
    if (isSuper) return true;

    const descendants = await this.getSubordinateUserIds(reqUser.id, orgId);
    const allowedUserIds = [reqUser.id.toString(), ...descendants.map(id => id.toString())];

    const creatorId = record.createdBy ? record.createdBy.toString() : '';
    if (allowedUserIds.includes(creatorId)) return true;

    const assignedTo = record.data?.get ? record.data.get('assignedTo') : record.data?.assignedTo;
    if (!assignedTo) return false;

    const allowedUsers = await User.find({ _id: { $in: allowedUserIds } }).select('_id firstName lastName email userCode');

    for (const u of allowedUsers) {
      if (assignedTo === u._id.toString()) return true;
      const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim();
      if (fullName && assignedTo.trim().toLowerCase() === fullName.toLowerCase()) return true;
      if (u.email && assignedTo.trim().toLowerCase() === u.email.toLowerCase()) return true;
      if (u.userCode && assignedTo.trim().toLowerCase() === u.userCode.toLowerCase()) return true;
    }

    return false;
  }
}
