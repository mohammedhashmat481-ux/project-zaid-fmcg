import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import { serverCache } from '../utils/cache';
import { resolveRequestBranchHost, enforceHostBranchAccess } from '../utils/branchHost';
import { getBranchContext } from './branchScope';

interface DecodedToken {
  id: string;
  email: string;
  roleId: string;
  organizationId: string;
}

export const authenticate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    let token = '';

    // Check auth header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    // Check cookies if not in header
    if (!token && req.headers.cookie) {
      const cookies = Object.fromEntries(
        req.headers.cookie.split('; ').map((c) => {
          const parts = c.split('=');
          return [parts[0], parts.slice(1).join('=')];
        })
      );
      token = cookies.token;
    }

    if (!token) {
      res.status(401).json({ error: 'Authentication required. No token provided.' });
      return;
    }

    const JWT_SECRET = process.env.JWT_SECRET;
    if (!JWT_SECRET) {
      res.status(500).json({ error: 'Server authentication configuration error.' });
      return;
    }
    const decoded = jwt.verify(token, JWT_SECRET) as DecodedToken & {
      faceAuth?: boolean;
      onboarding?: boolean;
      mfa?: boolean;
    };

    // Reject incomplete or step-up temporary tokens (face MFA, onboarding, 2FA) on normal authenticated routes
    if (!decoded || !decoded.id || !decoded.organizationId || decoded.faceAuth || decoded.onboarding || decoded.mfa) {
      res.status(401).json({ error: 'Invalid or incomplete authentication token.' });
      return;
    }

    // Also enforce that the user's tenant matches the request tenant context if specified
    if (req.organizationId && req.organizationId.toString() !== decoded.organizationId) {
      res.status(403).json({ error: 'Cross-tenant access forbidden. Access denied.' });
      return;
    }

    // Verify user account still exists and is active (short-cached, immediately evicted on user deactivation/deletion)
    const activeCacheKey = `auth:active:${decoded.organizationId}:${decoded.id}`;
    let activeFlag = serverCache.get<boolean>(activeCacheKey);
    if (typeof activeFlag !== 'boolean') {
      const dbUser = await User.findOne({ _id: decoded.id, organizationId: decoded.organizationId })
        .select('_id isActive')
        .lean();
      activeFlag = Boolean(dbUser && dbUser.isActive !== false);
      serverCache.set(activeCacheKey, activeFlag, 30);
    }
    if (!activeFlag) {
      res.status(401).json({ error: 'Account is deactivated or no longer exists.' });
      return;
    }

    req.user = decoded;

    // Automatically bind organizationId from user if not resolved yet
    if (!req.organizationId) {
      req.organizationId = decoded.organizationId;
    }

    // Enforce trusted hostname-to-branch authorization on EVERY protected API request
    const hostRes = await resolveRequestBranchHost(req);
    if (hostRes.status === 'invalid_host') {
      res.status(400).json({ error: 'Invalid or untrusted request hostname.', code: 'INVALID_HOSTNAME' });
      return;
    }
    if (hostRes.status === 'unknown_subdomain') {
      res.status(404).json({ error: 'This branch portal does not exist or is not configured.', code: 'UNKNOWN_BRANCH_SUBDOMAIN' });
      return;
    }
    if (hostRes.status === 'disabled_branch') {
      res.status(403).json({ error: 'This branch portal is currently disabled. Contact your Organization Main Admin.', code: 'BRANCH_PORTAL_DISABLED' });
      return;
    }
    if (hostRes.status === 'active_branch' || (hostRes.status === 'main_domain' && !hostRes.isLoopback)) {
      const branchCtx = await getBranchContext(req);
      if (!branchCtx) {
        res.status(401).json({ error: 'Authentication required.' });
        return;
      }
      const hostAccess = await enforceHostBranchAccess(hostRes, {
        organizationId: branchCtx.organizationId,
        branchId: branchCtx.branchId,
        isMainAdmin: branchCtx.isMainAdmin,
        canAccessAllBranches: branchCtx.canAccessAllBranches
      });
      if (!hostAccess.allowed) {
        res.status(hostAccess.status).json({
          error: hostAccess.error,
          code: hostAccess.code,
          ...(hostAccess.expectedUrl ? { expectedUrl: hostAccess.expectedUrl } : {})
        });
        return;
      }
    }

    next();
  } catch (error) {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
};
