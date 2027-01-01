import { Request, Response, NextFunction } from 'express';
import Role from '../models/Role';
import User from '../models/User';
import Organization from '../models/Organization';
import Branch from '../models/Branch';
import { serverCache } from '../utils/cache';

/**
 * Canonical list of organization-level administrative role names (lowercase).
 * Never uses email substrings or job titles like 'TELI CALLER' or 'SALES MANAGER'.
 */
export const ADMIN_ROLE_NAMES = new Set([
  'main admin',
  'super admin',
  'admin',
  'administrator',
  'org admin',
  'organization admin'
]);

export const isAdminRoleName = (roleName?: string | null): boolean => {
  if (!roleName || typeof roleName !== 'string') return false;
  return ADMIN_ROLE_NAMES.has(roleName.trim().toLowerCase());
};

/**
 * Loads the authenticated user's authoritative Role document strictly within req.organizationId.
 * Fails closed (returns null) if user identity, roleId, or organizationId is missing,
 * or if the role does not belong to the caller's organization.
 */
export const getRequesterRole = async (req: Request): Promise<any | null> => {
  const userId = req.user?.id;
  const orgId = req.organizationId || req.user?.organizationId;
  if (!userId || !orgId) return null;

  // Prefer live DB user's current roleId (cached briefly) so role demotions take effect promptly
  const userMetaKey = `auth:user-meta:${orgId}:${userId}`;
  let userMeta = serverCache.get<{ roleId: string | null; isActive: boolean }>(userMetaKey);

  if (!userMeta) {
    const dbUser = await User.findOne({ _id: userId, organizationId: orgId })
      .select('_id roleId isActive')
      .lean();
    if (!dbUser) return null;
    userMeta = {
      roleId: dbUser.roleId ? String(dbUser.roleId) : null,
      isActive: dbUser.isActive !== false
    };
    serverCache.set(userMetaKey, userMeta, 30);
  }

  if (!userMeta.isActive || !userMeta.roleId) return null;

  const roleCacheKey = `meta:role:doc:${orgId}:${userMeta.roleId}`;
  const { value: role } = await serverCache.getOrSet(roleCacheKey, 60, async () => {
    return Role.findOne({ _id: userMeta!.roleId, organizationId: orgId }).lean();
  });

  if (!role || role.isActive === false) return null;
  return role;
};

/**
 * Returns true strictly if the authenticated caller holds an active administrative role
 * belonging to their own organization. Fails closed on any missing identity or error.
 */
export const isRequesterAdmin = async (req: Request): Promise<boolean> => {
  try {
    const role = await getRequesterRole(req);
    if (!role) return false;
    return isAdminRoleName(role.name);
  } catch {
    return false;
  }
};

/**
 * Returns true if the caller is an organization Admin OR explicitly possesses at least one
 * of the required menu keys in their role's permissions.menus array.
 */
export const hasMenuPermissionOrAdmin = async (req: Request, menuKeys: string[]): Promise<boolean> => {
  try {
    const role = await getRequesterRole(req);
    if (!role) return false;
    if (isAdminRoleName(role.name)) return true;

    const allowedMenus: string[] = Array.isArray(role.permissions?.menus)
      ? role.permissions.menus.map((m: string) => String(m || '').toLowerCase().replace(/[-_\s]/g, ''))
      : [];

    if (allowedMenus.length === 0) return false;

    return menuKeys.some((k) => {
      const norm = String(k || '').toLowerCase().replace(/[-_\s]/g, '');
      return allowedMenus.includes(norm);
    });
  } catch {
    return false;
  }
};

/**
 * Express middleware: enforces authenticated organization administrator access (401/403).
 * In multi-branch mode (organization has branches or an explicitly designated Main Admin),
 * organization-wide administrative routes are strictly restricted to the designated Main Admin,
 * preventing Branch Admins (even with a legacy Admin role name) from modifying org-wide settings/roles.
 */
export const requireAdmin = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const userId = req.user?.id ? String(req.user.id) : '';
  const orgId = String(req.organizationId || req.user?.organizationId || '');
  if (!userId || !orgId) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const [dbUser, org, branchCount] = await Promise.all([
    User.findOne({ _id: userId, organizationId: orgId }).select('_id branchRole isActive').lean(),
    Organization.findById(orgId).select('_id mainAdminUserId').lean(),
    Branch.countDocuments({ organizationId: orgId })
  ]);

  if (!dbUser || dbUser.isActive === false || !org) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  const mainAdminUserId = org.mainAdminUserId ? String(org.mainAdminUserId) : null;
  const userBranchRole = String(dbUser.branchRole || 'EMPLOYEE').toUpperCase();
  const isExplicitMainAdmin = Boolean(mainAdminUserId && mainAdminUserId === userId && userBranchRole === 'MAIN_ADMIN');
  const multiBranchActive = Boolean(mainAdminUserId || branchCount > 0);

  if (multiBranchActive) {
    if (!isExplicitMainAdmin) {
      res.status(403).json({
        error: 'Access denied: Organization-wide administrative privileges require the designated Organization Main Admin.'
      });
      return;
    }
    next();
    return;
  }

  const admin = await isRequesterAdmin(req);
  if (!admin) {
    res.status(403).json({ error: 'Access denied: Administrator privileges are required.' });
    return;
  }
  next();
};

/**
 * Express middleware factory: requires Admin OR an explicit menu permission configured in role.permissions.menus.
 */
export const requireMenuAccess = (menuKeys: string[]) => {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user?.id || !(req.organizationId || req.user?.organizationId)) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const allowed = await hasMenuPermissionOrAdmin(req, menuKeys);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied: You do not have permission to perform this action.' });
      return;
    }
    next();
  };
};

/**
 * Strips all credential/secret fields from any user object before sending over HTTP.
 */
export const sanitizeUserOutput = (user: any): any => {
  if (!user) return user;
  const obj = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete obj.passwordHash;
  delete obj.password_hash;
  delete obj.plainPassword;
  delete obj.plain_password;
  delete obj.refreshTokens;
  delete obj.refresh_tokens;
  if (obj.twoFactor && typeof obj.twoFactor === 'object') {
    const tf = { ...obj.twoFactor };
    delete tf.secret;
    obj.twoFactor = tf;
  }
  if (obj.faceRecognition && typeof obj.faceRecognition === 'object') {
    const fr = { ...obj.faceRecognition };
    delete fr.encryptedEmbedding;
    obj.faceRecognition = fr;
  }
  return obj;
};

/**
 * Invalidates cached auth/role metadata for an organization after role or user mutations.
 */
export const invalidateAuthRoleCache = (orgId: string, userId?: string): void => {
  serverCache.invalidatePattern(`meta:role:`);
  serverCache.delete(`roles:${orgId}`);
  if (userId) {
    serverCache.delete(`auth:user-meta:${orgId}:${userId}`);
    serverCache.delete(`auth:active:${orgId}:${userId}`);
  } else {
    serverCache.invalidatePattern(`auth:user-meta:${orgId}:`);
    serverCache.invalidatePattern(`auth:active:${orgId}:`);
  }
};
