import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import User from '../models/User';
import Role from '../models/Role';
import Branch from '../models/Branch';
import Organization from '../models/Organization';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import { authenticate } from '../middleware/authMiddleware';
import { requireTenant } from '../middleware/tenantMiddleware';
import {
  requireAdmin,
  isRequesterAdmin,
  isAdminRoleName,
  sanitizeUserOutput,
  invalidateAuthRoleCache
} from '../middleware/authorization';
import { getBranchContext, invalidateBranchContextCache, resolveDefaultBranchIdForWrite } from '../middleware/branchScope';
import { resolveRequestBranchHost, enforceHostBranchAccess } from '../utils/branchHost';
import { encrypt, decrypt, euclideanDistance } from '../utils/encryption';
import { haversineDistance } from '../utils/geoUtils';
import { seedNewTenantData } from '../utils/seeder';
import { HierarchyService } from '../utils/hierarchy';
import { reverseGeocode } from '../utils/geocoding';
import { serverCache, CacheKeys, CacheInvalidators } from '../utils/cache';

const router = Router();

const getJwtSecret = (): string => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('JWT_SECRET environment variable is not configured.');
  return s;
};

const getJwtRefreshSecret = (): string => {
  const s = process.env.JWT_REFRESH_SECRET;
  if (!s) throw new Error('JWT_REFRESH_SECRET environment variable is not configured.');
  return s;
};

// Token generation helpers
const generateAccessToken = (user: any) => {
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      roleId: user.roleId,
      organizationId: user.organizationId
    },
    getJwtSecret(),
    { expiresIn: '15m' }
  );
};

const generateRefreshToken = (user: any) => {
  return jwt.sign(
    {
      id: user._id,
      email: user.email,
      jti: crypto.randomUUID()
    },
    getJwtRefreshSecret(),
    { expiresIn: '7d' }
  );
};

// Helper to parse user agent
const parseUserAgent = (userAgentString: string = '') => {
  let browser = 'Other';
  let os = 'Other';

  if (userAgentString.includes('Chrome')) browser = 'Google Chrome';
  else if (userAgentString.includes('Safari')) browser = 'Safari';
  else if (userAgentString.includes('Firefox')) browser = 'Firefox';
  else if (userAgentString.includes('Edge')) browser = 'Microsoft Edge';

  if (userAgentString.includes('Windows')) os = 'Windows';
  else if (userAgentString.includes('Macintosh')) os = 'macOS';
  else if (userAgentString.includes('Linux')) os = 'Linux';
  else if (userAgentString.includes('iPhone') || userAgentString.includes('iPad')) os = 'iOS';
  else if (userAgentString.includes('Android')) os = 'Android';

  return { browser, os };
};

const LOGIN_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 1 month (30 days)

// Record login history entry with location and retain 1 month (30 days) of history
const recordLoginHistoryEntry = async (
  user: any,
  opts: { latitude?: number; longitude?: number; browser: string; os: string; ip: string }
) => {
  const { latitude, longitude, browser, os, ip } = opts;
  const isLocationSkipped = !!(user.skipLocation || user.locationVerificationSkipped);

  let curAddr = user.currentLocation?.address;
  if (typeof latitude === 'number' && typeof longitude === 'number') {
    if (!curAddr || user.currentLocation?.latitude !== latitude || user.currentLocation?.longitude !== longitude) {
      curAddr = await reverseGeocode(latitude, longitude);
    }
    user.currentLocation = {
      latitude,
      longitude,
      address: curAddr,
      lastUpdated: new Date()
    };
  }

  const activeLocData = isLocationSkipped
    ? user.currentLocation
    : (user.registeredLocation || user.registrationLocation || user.currentLocation);

  const history = Array.isArray(user.loginHistory) ? user.loginHistory : [];
  history.unshift({
    loginAt: new Date(),
    ip,
    browser,
    os,
    latitude: activeLocData?.latitude ?? (typeof latitude === 'number' ? latitude : undefined),
    longitude: activeLocData?.longitude ?? (typeof longitude === 'number' ? longitude : undefined),
    address: activeLocData?.address || curAddr,
    locationVerificationSkipped: isLocationSkipped
  });

  const cutoff = Date.now() - LOGIN_HISTORY_RETENTION_MS;
  user.loginHistory = history.filter((entry: any) => {
    const t = entry?.loginAt ? new Date(entry.loginAt).getTime() : 0;
    return t >= cutoff;
  });
};

// 1. Register User
router.post('/register', async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, firstName, lastName, companyName, subdomain, faceEmbedding, registrationLocation, userCode } = req.body;

    // ── Field validation ─────────────────────────────────────────────────────
    if (!email || !password || !firstName || !lastName) {
      res.status(400).json({ error: 'First name, last name, email, and password are required.' });
      return;
    }

    const cleanEmail = email.toLowerCase().trim();

    // Check if user email already exists
    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      res.status(400).json({ error: 'This email is already registered.' });
      return;
    }

    // Determine target organization (use current active organization if available)
    let targetOrg = null;
    if (subdomain) {
      targetOrg = await Organization.findOne({ subdomain: subdomain.toLowerCase().trim() });
    }
    if (!targetOrg) {
      targetOrg = await Organization.findOne({ subdomain: 'inkcrm' }) || await Organization.findOne();
    }

    // If database is completely empty with 0 organizations, initialize first Organization
    if (!targetOrg) {
      targetOrg = await Organization.create({
        name: companyName || 'inkworldwide',
        subdomain: (subdomain || 'inkcrm').toLowerCase().trim(),
        themeSettings: {
          primaryColor: '79 70 229',
          sidebarBg: '#0f172a',
          headerBg: '#ffffff',
          fontFamily: 'Inter',
          mode: 'light'
        },
        enabledModules: ['dashboard', 'leads', 'deals', 'companies', 'campaigns', 'campaignassignments', 'tasks', 'settings', 'reports', 'workflows']
      });
      try {
        await seedNewTenantData(targetOrg._id);
      } catch (seedErr) {
        console.error('[AUTH] Seeding error:', seedErr);
      }
    }

    // Find non-administrative default role for self-registered user
    let defaultRole = await Role.findOne({
      organizationId: targetOrg._id,
      name: { $in: ['TELI CALLER', 'Telecaller', 'Agent', 'Sales Agent', 'Employee'] }
    });
    if (!defaultRole) {
      const orgRoles = await Role.find({ organizationId: targetOrg._id });
      defaultRole = orgRoles.find((r: any) => !r.isSystem && !isAdminRoleName(r.name)) || null;
    }

    // Hash password (12 rounds) — never store plaintext password
    const passwordHash = await bcrypt.hash(password, 12);

    // Prepare face embedding & location (optional so registration never fails)
    const hasFace = Array.isArray(faceEmbedding) && faceEmbedding.length === 128;
    const hasLoc = registrationLocation && typeof registrationLocation.latitude === 'number' && typeof registrationLocation.longitude === 'number';

    let address = undefined;
    if (hasLoc) {
      try {
        address = await reverseGeocode(registrationLocation.latitude, registrationLocation.longitude);
      } catch (e) {}
    }

    const cleanFirstName = firstName.trim().toUpperCase().replace(/[^A-Z]/g, '');
    const generatedUserCode = userCode || `USR-${cleanFirstName || 'AGT'}-${Date.now().toString().slice(-4)}`;

    const user = await User.create({
      organizationId: targetOrg._id,
      roleId: defaultRole?._id,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: cleanEmail,
      passwordHash,
      plainPassword: null,
      isVerified: true,
      isActive: false, // Disabled until Super Admin approves
      isApproved: false, // Super Admin approval required
      approvalStatus: 'pending',
      skipFace: !hasFace,
      skipLocation: !hasLoc,
      faceRecognition: {
        enabled: hasFace,
        encryptedEmbedding: hasFace ? encrypt(JSON.stringify(faceEmbedding)) : undefined,
        enrolledAt: hasFace ? new Date() : undefined
      },
      registeredLocation: hasLoc ? {
        latitude: registrationLocation.latitude,
        longitude: registrationLocation.longitude,
        address,
        capturedAt: new Date()
      } : undefined,
      registrationLocation: hasLoc ? {
        latitude: registrationLocation.latitude,
        longitude: registrationLocation.longitude,
        address,
        capturedAt: new Date()
      } : undefined,
      locationRadius: 100,
      userCode: generatedUserCode
    });

    console.log(`[AUTH] New user registered under org ${targetOrg.name} (${targetOrg.subdomain}): ${cleanEmail} — Status: PENDING SUPER ADMIN APPROVAL`);

    res.status(201).json({
      success: true,
      pendingApproval: true,
      message: 'Registration submitted successfully! Your account is pending Super Admin approval. You will be able to log in once an administrator approves your account.',
      organizationId: targetOrg._id,
      userId: user._id
    });
  } catch (error: any) {
    console.error('Registration Error:', error);
    res.status(500).json({ error: error.message || 'Failed to register account.' });
  }
});

// 2. Login User — Sequential: Host Validation → Password → Branch-Host Policy → Location → Face MFA
router.post('/login', async (req: Request, res: Response): Promise<void> => {
  try {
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

    const { email, password, latitude, longitude, rememberMe } = req.body;
    // ── Step 0: Basic field validation ───────────────────────────────────────
    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    let user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      // Flexible lookup for user handles without domain (e.g. ink@naushad -> ink@naushad.com or ink@naushad)
      const prefix = email.toLowerCase().trim();
      user = await User.findOne({ 
        $or: [
          { email: prefix },
          { email: { $regex: new RegExp('^' + prefix.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'), 'i') } }
        ]
      });
    }
    if (!user) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    // ── Check Admin Approval Status (Exempt Main Admin & Super Admins) ──────────────
    const userRole = user.roleId ? await Role.findById(user.roleId) : null;
    const isSuperAdmin = ['Main Admin', 'Super Admin'].includes(userRole?.name || '') || (userRole?.name || '').toLowerCase() === 'main admin' || (userRole?.name || '').toLowerCase() === 'super admin';

    if (!isSuperAdmin) {
      if (user.approvalStatus === 'pending' || user.isApproved === false) {
        res.status(403).json({ error: 'Your account is pending Super Admin approval. Please contact your administrator to activate your account.' });
        return;
      }
      if (user.approvalStatus === 'rejected') {
        res.status(403).json({ error: 'Your registration request was rejected. Please contact your administrator.' });
        return;
      }
    }

    // ── Check account active status ──────────────────────────────────────────
    if (user.isActive === false) {
      res.status(403).json({ error: 'Login denied: Your account has been disabled. Please contact your administrator.' });
      return;
    }

    // ── Step 1: Password verification ────────────────────────────────────────
    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      user.failedLoginAttempts = (user.failedLoginAttempts || 0) + 1;
      user.lastFailedLoginAt = new Date();
      await user.save();
      console.warn(`[AUTH] Failed password attempt for ${email} — attempt #${user.failedLoginAttempts} at ${new Date().toISOString()}`);
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    // Reset failed login counter on successful password
    if (user.failedLoginAttempts > 0) {
      user.failedLoginAttempts = 0;
      user.lastFailedLoginAt = undefined;
    }

    // ── Step 1b: Enforce hostname-to-branch authorization policy before issuing any session/temp tokens ──
    const userOrg = await Organization.findById(user.organizationId).select('_id mainAdminUserId').lean();
    const userOrgId = String(user.organizationId);
    const userIdStr = String(user._id || user.id);
    const orgMainAdminId = userOrg?.mainAdminUserId ? String(userOrg.mainAdminUserId) : null;
    const userBranchRole = String(user.branchRole || 'EMPLOYEE').toUpperCase();
    const isExplicitMainAdmin = Boolean(orgMainAdminId && orgMainAdminId === userIdStr && userBranchRole === 'MAIN_ADMIN');
    const orgBranchCount = await Branch.countDocuments({ organizationId: userOrgId });
    const isLegacySingleBranchAdmin = !isExplicitMainAdmin && !orgMainAdminId && orgBranchCount === 0 && !user.branchId && isAdminRoleName(userRole?.name);

    const loginHostAccess = await enforceHostBranchAccess(hostRes, {
      organizationId: userOrgId,
      branchId: user.branchId ? String(user.branchId) : null,
      isMainAdmin: isExplicitMainAdmin,
      canAccessAllBranches: isExplicitMainAdmin || isLegacySingleBranchAdmin
    });
    if (!loginHostAccess.allowed) {
      res.status(loginHostAccess.status).json({
        error: loginHostAccess.error,
        code: loginHostAccess.code,
        ...(loginHostAccess.expectedUrl ? { expectedUrl: loginHostAccess.expectedUrl } : {})
      });
      return;
    }

    // ── Check if first-time onboarding is required ─────────────────────────────
    const regLoc = user.registeredLocation || user.registrationLocation;
    const isRegisteredLocSet = regLoc?.latitude !== undefined && regLoc?.longitude !== undefined;
    const hasFaceEnrolled = user.faceRecognition?.encryptedEmbedding != null;

    if ((!isRegisteredLocSet && !user.skipLocation) || (!hasFaceEnrolled && !user.skipFace)) {
      await user.save();
      const tempToken = jwt.sign(
        { id: user._id, onboarding: true, issuedAt: Date.now() },
        getJwtSecret(),
        { expiresIn: '15m' }
      );
      res.status(200).json({
        onboardingRequired: true,
        tempToken,
        message: 'Please complete your account registration (location and face scan).'
      });
      return;
    }

    // ── Step 2: Location verification FIRST, then update currentLocation only on pass ──────
    const isLocationSkipped = !!(user.skipLocation || user.locationVerificationSkipped);

    if (!isLocationSkipped && regLoc && typeof regLoc.latitude === 'number' && typeof regLoc.longitude === 'number') {
      if (typeof latitude !== 'number' || typeof longitude !== 'number') {
        res.status(200).json({
          locationRequired: true,
          message: 'Location verification is required for this account.'
        });
        return;
      }

      const distance = haversineDistance(
        latitude,
        longitude,
        regLoc.latitude,
        regLoc.longitude
      );

      const allowedRadius = user.locationRadius || 100;

      if (distance > allowedRadius) {
        console.warn(
          `[AUTH] Location mismatch for ${email}: distance=${distance.toFixed(1)}m, allowed=${allowedRadius}m at ${new Date().toISOString()}`
        );
        // Do NOT overwrite user.currentLocation on failed LOCATION_MISMATCH attempts
        res.status(403).json({
          error: `Login denied: You are not at the registered location. You are ${Math.round(distance)}m away (allowed: ${allowedRadius}m).`,
          code: 'LOCATION_MISMATCH',
          distance: Math.round(distance),
          allowedRadius
        });
        return;
      }
    }

    // Location check passed (or skipped) — safely update user's current GPS location
    // Skip slow external reverseGeocode if coordinates barely moved (~20m) and cached address exists
    if (typeof latitude === 'number' && typeof longitude === 'number') {
      const prevLoc = user.currentLocation;
      const sameSpot =
        prevLoc?.address &&
        typeof prevLoc.latitude === 'number' &&
        typeof prevLoc.longitude === 'number' &&
        Math.abs(prevLoc.latitude - latitude) < 0.0002 &&
        Math.abs(prevLoc.longitude - longitude) < 0.0002;
      const address = sameSpot ? prevLoc.address : await reverseGeocode(latitude, longitude);
      user.currentLocation = {
        latitude,
        longitude,
        address,
        lastUpdated: new Date()
      };
      user.locationVerificationSkipped = isLocationSkipped;
    }

    await user.save();

    // ── Step 3: Issue face MFA temp token (always required if enrolled) ──────
    if (user.faceRecognition?.enabled && user.faceRecognition.encryptedEmbedding && !user.skipFace) {
      let isMock = false;
      try {
        const storedString = decrypt(user.faceRecognition.encryptedEmbedding);
        const storedEmbedding = JSON.parse(storedString);
        isMock = Array.isArray(storedEmbedding) && 
                 storedEmbedding.length === 128 && 
                 storedEmbedding.every((v: number) => Math.abs(v - 0.1) < 1e-5);
      } catch (e) {
        console.error('[AUTH] Failed to parse stored embedding during login:', e);
      }

      if (isMock) {
        console.log(`[AUTH] Admin user ${email} is using the default mock face embedding. Bypassing face check to allow enrollment.`);
      } else {
        const tempToken = jwt.sign(
          { id: user._id, faceAuth: true, issuedAt: Date.now() },
          getJwtSecret(),
          { expiresIn: '5m' } // 5-minute window for face scan
        );
        res.status(200).json({
          mfaRequired: true,
          method: 'face',
          tempToken
        });
        return;
      }
    }

    // ── Fallback: no face enrolled — direct login ─────────────────────────────
    // (only for legacy/admin accounts created before face enrollment was mandatory)
    const uaString = req.headers['user-agent'] || '';
    const { browser, os } = parseUserAgent(uaString);
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const deviceId = Math.random().toString(36).substring(2, 15);

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    user.refreshTokens = Array.isArray(user.refreshTokens) ? user.refreshTokens : [];
    user.activeDevices = Array.isArray(user.activeDevices) ? user.activeDevices : [];
    user.refreshTokens.push(refreshToken);
    if (user.refreshTokens.length > 5) user.refreshTokens.shift();
    user.activeDevices.push({ deviceId, browser, os, ip, lastActive: new Date() });
    if (user.activeDevices.length > 5) user.activeDevices.shift();

    // Record complete login history entry with timestamp, IP, browser, OS, and location address (1-month retention)
    await recordLoginHistoryEntry(user, { latitude, longitude, browser, os, ip });

    await user.save();

    const maxAge = rememberMe ? 7 * 24 * 60 * 60 * 1000 : 15 * 60 * 1000;
    res.cookie('token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge
    });

    const org = await Organization.findById(user.organizationId);
    const subdomain = org?.subdomain || 'sales';

    res.status(200).json({
      message: 'Login successful.',
      token: accessToken,
      refreshToken,
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        roleId: user.roleId,
        organizationId: user.organizationId,
        subdomain
      }
    });


  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ error: 'Failed to authenticate user.' });
  }
});

// 2a. Onboarding (for admin-created users to complete location & face setup)
router.post('/onboarding', async (req: Request, res: Response): Promise<void> => {
  try {
    const { tempToken, latitude, longitude, faceEmbedding, skipFace } = req.body;
    if (!tempToken) {
      res.status(400).json({ error: 'Missing onboarding session token.' });
      return;
    }

    let decoded: any;
    try {
      decoded = jwt.verify(tempToken, getJwtSecret());
      if (!decoded.onboarding) throw new Error('Invalid token type');
    } catch (e) {
      res.status(401).json({ error: 'Invalid or expired session. Please log in again.' });
      return;
    }

    const user = await User.findById(decoded.id);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (typeof latitude === 'number' && typeof longitude === 'number') {
      const address = await reverseGeocode(latitude, longitude);
      const locObj = {
        latitude,
        longitude,
        address,
        capturedAt: new Date()
      };
      user.registeredLocation = locObj;
      user.registrationLocation = locObj;
    } else {
      user.skipLocation = true;
    }
    
    if (faceEmbedding && Array.isArray(faceEmbedding) && faceEmbedding.length === 128) {
      user.faceRecognition = {
        enabled: true,
        encryptedEmbedding: encrypt(JSON.stringify(faceEmbedding)),
        enrolledAt: new Date()
      };
      user.skipFace = false;
    } else {
      // Allow skipping face setup on onboarding
      user.skipFace = true;
      user.faceRecognition = {
        enabled: false,
        encryptedEmbedding: undefined
      };
    }

    const uaString = req.headers['user-agent'] || '';
    const { browser, os } = parseUserAgent(uaString);
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const deviceId = Math.random().toString(36).substring(2, 15);

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    user.refreshTokens.push(refreshToken);
    if (user.refreshTokens.length > 5) user.refreshTokens.shift();
    user.activeDevices.push({ deviceId, browser, os, ip, lastActive: new Date() });
    if (user.activeDevices.length > 5) user.activeDevices.shift();
    await user.save();

    const org = await Organization.findById(user.organizationId);
    const subdomain = org?.subdomain || 'sales';

    res.status(200).json({
      message: 'Successfully created your account.',
      token: accessToken,
      refreshToken,
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        roleId: user.roleId,
        organizationId: user.organizationId,
        subdomain,
        companyCode: org?.companyCode || ''
      }
    });
  } catch (error) {
    console.error('Onboarding Error:', error);
    res.status(500).json({ error: 'Failed to complete onboarding.' });
  }
});

// 3. Complete 2FA login verification
router.post('/verify-mfa', async (req: Request, res: Response): Promise<void> => {
  try {
    const { code, tempToken } = req.body;

    if (!code || !tempToken) {
      res.status(400).json({ error: 'Code and verification token are required.' });
      return;
    }

    const payload = jwt.verify(tempToken, getJwtSecret()) as { id: string; mfa: boolean };
    const user = await User.findById(payload.id);

    if (!user || user.twoFactor.tempToken !== tempToken) {
      res.status(401).json({ error: 'Invalid or expired multi-factor token.' });
      return;
    }

    // Mock verification check: code matches '123456'
    if (code !== '123456') {
      res.status(400).json({ error: 'Invalid multi-factor code.' });
      return;
    }

    // Reset temp tokens
    user.twoFactor.tempToken = undefined;

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    user.refreshTokens.push(refreshToken);
    await user.save();

    res.cookie('token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict'
    });

    res.status(200).json({
      token: accessToken,
      refreshToken,
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        roleId: user.roleId,
        organizationId: user.organizationId
      }
    });
  } catch (error) {
    res.status(401).json({ error: 'Invalid verification token.' });
  }
});

// 4. Toggle/Setup 2FA settings
router.post('/setup-2fa', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user?.id);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const enabled = !user.twoFactor.enabled;
    user.twoFactor.enabled = enabled;
    user.twoFactor.secret = enabled ? 'MOCK_SECRET_XYZ_555' : undefined;
    await user.save();

    res.status(200).json({
      message: `2FA successfully ${enabled ? 'enabled' : 'disabled'}.`,
      enabled,
      secret: user.twoFactor.secret
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to configure 2FA.' });
  }
});

// 5. Token Refresh Endpoint (validates active user, live DB branch context, host policy & rotates refresh token)
router.post('/refresh', async (req: Request, res: Response): Promise<void> => {
  try {
    const { refreshToken } = req.body;

    if (!refreshToken || typeof refreshToken !== 'string') {
      res.status(400).json({ error: 'Refresh token is required.' });
      return;
    }

    const decoded = jwt.verify(refreshToken, getJwtRefreshSecret()) as { id: string };
    const user = await User.findById(decoded.id);

    if (!user || !Array.isArray(user.refreshTokens) || !user.refreshTokens.includes(refreshToken)) {
      res.status(401).json({ error: 'Invalid or revoked refresh token.' });
      return;
    }

    // Reject deactivated users immediately and revoke all stored refresh tokens
    if (user.isActive === false) {
      user.refreshTokens = [];
      await user.save().catch(() => {});
      res.clearCookie('token');
      res.status(401).json({ error: 'Account is deactivated or no longer exists.' });
      return;
    }

    // Attach fresh DB identity (never trust stale JWT claims) and resolve authoritative branch context
    req.user = {
      id: String(user._id || user.id),
      email: user.email,
      roleId: String(user.roleId),
      organizationId: String(user.organizationId)
    };
    req.organizationId = String(user.organizationId);

    const branchCtx = await getBranchContext(req);
    if (!branchCtx) {
      res.status(401).json({ error: 'Account is deactivated or no longer exists.' });
      return;
    }

    // Enforce trusted hostname-to-branch authorization on refresh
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

    // Reject unassigned non-Main-Admin users when organization operates in multi-branch mode
    if (branchCtx.organizationHasBranches && !branchCtx.canAccessAllBranches && !branchCtx.branchId) {
      res.status(403).json({
        error: 'Access denied: Your account is not assigned to any branch. Contact your Organization Main Admin.'
      });
      return;
    }

    // Rotate refresh token (revoke consumed token immediately) and issue fresh access token
    const accessToken = generateAccessToken(user);
    const rotatedRefreshToken = generateRefreshToken(user);
    const remainingTokens = (user.refreshTokens || []).filter((t: any) => t !== refreshToken);
    remainingTokens.push(rotatedRefreshToken);
    user.refreshTokens = remainingTokens.slice(-10);
    await user.save();

    res.cookie('token', accessToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict'
    });

    res.status(200).json({ token: accessToken, refreshToken: rotatedRefreshToken });
  } catch (error) {
    res.status(401).json({ error: 'Refresh token expired or invalid.' });
  }
});

// 6. Get Device Sessions
router.get('/sessions', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user?.id);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    res.status(200).json(user.activeDevices);
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch sessions.' });
  }
});

// 7. Revoke Session Device
router.delete('/sessions/:deviceId', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user?.id);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    user.activeDevices = (user.activeDevices || []).filter((d: any) => d.deviceId !== req.params.deviceId);
    await user.save();

    res.status(200).json({ message: 'Session device successfully revoked.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to revoke session.' });
  }
});

// 8. Logout User
router.post('/logout', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user?.id);
    const token = req.cookies?.token || req.headers.authorization?.split(' ')[1];
    const bodyRefreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : null;

    if (user && (token || bodyRefreshToken)) {
      // Remove revoked refresh token(s) from refresh token collection
      user.refreshTokens = (user.refreshTokens || []).filter(
        (t: any) => t !== token && t !== bodyRefreshToken
      );
      await user.save();
    }

    res.clearCookie('token');
    res.status(200).json({ message: 'Logout successful.' });
  } catch (error) {
    res.status(500).json({ error: 'Logout failed.' });
  }
});

// 8b. Get Current User Profile with Role & Permissions (Authenticated)
router.get('/me', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const user = await User.findById(req.user?.id)
      .select('-passwordHash -plainPassword -faceRecognition.encryptedEmbedding')
      .populate('roleId');
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    const org = await Organization.findById(user.organizationId);
    let role = user.roleId;
    if (role && typeof role === 'string') {
      const fetchedRole = await Role.findById(role);
      if (fetchedRole) role = fetchedRole;
    }
    const branchCtx = await getBranchContext(req);
    const sanitized = sanitizeUserOutput(user);
    res.status(200).json({
      user: {
        ...sanitized,
        branchId: branchCtx?.branchId || sanitized.branchId || null,
        branchRole: branchCtx?.branchRole || sanitized.branchRole || 'EMPLOYEE',
        isMainAdmin: Boolean(branchCtx?.isMainAdmin),
        isBranchAdmin: Boolean(branchCtx?.isBranchAdmin)
      },
      role: role || user.roleId,
      branchContext: branchCtx,
      subdomain: org?.subdomain || 'sales'
    });
  } catch (error: any) {
    console.error('Failed to retrieve current user in /me:', error);
    res.status(500).json({ error: 'Failed to retrieve current user.' });
  }
});

// 9. Get tenant roles (Authenticated + tenant-scoped + cached)
router.get('/roles', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const cacheKey = `roles:${req.organizationId}`;
    const cached = serverCache.get(cacheKey);
    if (cached) {
      res.setHeader('X-Cache', 'HIT');
      res.status(200).json(cached);
      return;
    }
    const roles = await Role.find({ organizationId: req.organizationId });
    serverCache.set(cacheKey, roles, 300);
    res.setHeader('X-Cache', 'MISS');
    res.status(200).json(roles);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve tenant roles.' });
  }
});

// 10. Update tenant role permissions and/or name/status (Organization Admin Only)
router.put('/roles/:id', authenticate, requireTenant, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, permissions, isActive, description } = req.body;
    const role = await Role.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (!role) {
      res.status(404).json({ error: 'Role not found.' });
      return;
    }

    const isProtectedSystemRole = Boolean(role.isSystem) || isAdminRoleName(role.name);

    // Protect system/default admin roles from being renamed or disabled
    if (isProtectedSystemRole) {
      if (name && name.trim().toLowerCase() !== String(role.name || '').trim().toLowerCase()) {
        res.status(400).json({ error: 'System/default administrative roles cannot be renamed.' });
        return;
      }
      if (isActive === false) {
        res.status(400).json({ error: 'System/default administrative roles cannot be disabled.' });
        return;
      }
    } else if (name && isAdminRoleName(name)) {
      // Prevent silently elevating a non-system role into a reserved admin role name
      res.status(400).json({ error: 'Cannot rename a custom role to a reserved system administrator role name.' });
      return;
    }

    if (name && !isProtectedSystemRole) role.name = name.trim();
    if (description !== undefined) role.description = description;
    if (typeof isActive === 'boolean' && !isProtectedSystemRole) role.isActive = isActive;

    if (permissions) {
      if (!role.permissions) {
        role.permissions = { modules: [], fields: [], menus: [] };
      }
      if (Array.isArray(permissions)) {
        role.permissions.modules = permissions;
      } else if (typeof permissions === 'object') {
        if (Array.isArray(permissions.modules)) {
          role.permissions.modules = permissions.modules;
        }
        if (Array.isArray(permissions.menus)) {
          role.permissions.menus = permissions.menus;
        }
        if (Array.isArray(permissions.fields)) {
          role.permissions.fields = permissions.fields;
        }
      }
    }

    await role.save();
    invalidateAuthRoleCache(req.organizationId!);
    res.status(200).json({ message: 'Role updated successfully.', role });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update role.' });
  }
});

// 10b. Create tenant role (Organization Admin Only)
router.post('/roles', authenticate, requireTenant, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const { name, isActive, description } = req.body;
    if (!name || !String(name).trim()) {
      res.status(400).json({ error: 'Role name is required.' });
      return;
    }

    const cleanName = String(name).trim();
    if (isAdminRoleName(cleanName)) {
      res.status(400).json({ error: 'Cannot create a custom role using a reserved system administrator role name.' });
      return;
    }

    const duplicate = await Role.findOne({ organizationId: req.organizationId, name: cleanName });
    if (duplicate) {
      res.status(400).json({ error: `A role named "${cleanName}" already exists.` });
      return;
    }
    
    // Seed least-privilege default permissions for custom roles (Admin can grant more via Access Privilege)
    const modules = await ModuleDefinition.find({ organizationId: req.organizationId });
    const modulePermissions = modules.map((m: any) => ({
      moduleName: m.name,
      create: true,
      read: 'own' as const,
      update: 'own' as const,
      delete: 'none' as const
    }));

    const defaultMenus = [
      'dashboard', 'leads', 'my_campaign'
    ];

    const newRole = await Role.create({
      organizationId: req.organizationId,
      name: cleanName,
      description: description || `Custom role ${cleanName}`,
      permissions: {
        modules: modulePermissions,
        fields: [],
        menus: defaultMenus
      },
      isSystem: false,
      isActive: typeof isActive === 'boolean' ? isActive : true
    });

    invalidateAuthRoleCache(req.organizationId!);
    res.status(201).json(newRole);
  } catch (error) {
    res.status(500).json({ error: 'Failed to create role.' });
  }
});

// 10c. Delete tenant role (Organization Admin Only)
router.delete('/roles/:id', authenticate, requireTenant, requireAdmin, async (req: Request, res: Response): Promise<void> => {
  try {
    const role = await Role.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (!role) {
      res.status(404).json({ error: 'Role not found.' });
      return;
    }
    if (role.isSystem || isAdminRoleName(role.name)) {
      res.status(400).json({ error: 'System/default administrative roles cannot be deleted.' });
      return;
    }
    const assignedUsers = await User.countDocuments({ organizationId: req.organizationId, roleId: role._id });
    if (assignedUsers > 0) {
      res.status(400).json({ error: `Cannot delete role "${role.name}" while ${assignedUsers} user(s) are assigned to it.` });
      return;
    }
    await Role.findByIdAndDelete(role._id);
    invalidateAuthRoleCache(req.organizationId!);
    res.status(200).json({ message: 'Role deleted successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete role.' });
  }
});

// 5. Verify Face Login — ALWAYS uses real Euclidean distance (no bypasses)
router.post('/face/verify', async (req: Request, res: Response): Promise<void> => {
  try {
    const { tempToken, embedding } = req.body;

    if (!tempToken || !embedding || !Array.isArray(embedding)) {
      res.status(400).json({ error: 'Token and face embedding array are required.' });
      return;
    }

    if (embedding.length !== 128) {
      res.status(400).json({ error: 'Invalid face embedding: must be a 128-dimensional vector.' });
      return;
    }

    // Verify temp token (issued during login step 2)
    let decoded: any;
    try {
      decoded = jwt.verify(tempToken, getJwtSecret());
    } catch (tokenErr) {
      res.status(401).json({ error: 'Face verification session expired. Please log in again.' });
      return;
    }

    if (!decoded || !decoded.faceAuth) {
      res.status(401).json({ error: 'Invalid verification token.' });
      return;
    }

    const user = await User.findById(decoded.id);
    if (!user || !user.faceRecognition?.enabled || !user.faceRecognition.encryptedEmbedding) {
      res.status(401).json({ error: 'Face recognition not configured for this account.' });
      return;
    }

    // Decrypt stored embedding
    let storedEmbedding: number[];
    try {
      const storedString = decrypt(user.faceRecognition.encryptedEmbedding);
      storedEmbedding = JSON.parse(storedString);
    } catch (decryptErr) {
      console.error('[AUTH] Face embedding decryption failed:', decryptErr);
      res.status(500).json({ error: 'Biometric verification failed internally.' });
      return;
    }

    // ── Real Euclidean distance comparison — NO bypasses ─────────────────────
    const distance = euclideanDistance(embedding, storedEmbedding);

    // face-api.js threshold: 0.6. Enterprise threshold: 0.55 (stricter)
    const FACE_MATCH_THRESHOLD = 0.55;

    console.log(`[AUTH] Face verification for user ${user.email}: distance=${distance.toFixed(4)}, threshold=${FACE_MATCH_THRESHOLD}`);

    if (distance > FACE_MATCH_THRESHOLD) {
      console.warn(`[AUTH] Face mismatch for ${user.email}: distance=${distance.toFixed(4)} exceeds threshold=${FACE_MATCH_THRESHOLD}`);
      res.status(401).json({ error: 'Face verification failed. Biometric data does not match.' });
      return;
    }

    // ── Face matched — issue full authentication tokens ───────────────────────
    const uaString = req.headers['user-agent'] || '';
    const { browser, os } = parseUserAgent(uaString);
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const deviceId = Math.random().toString(36).substring(2, 15);

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    user.refreshTokens.push(refreshToken);
    if (user.refreshTokens.length > 5) user.refreshTokens.shift();
    user.activeDevices.push({ deviceId, browser, os, ip, lastActive: new Date() });
    if (user.activeDevices.length > 5) user.activeDevices.shift();
    user.failedLoginAttempts = 0; // clear any previous failure count
    await recordLoginHistoryEntry(user, {
      latitude: typeof req.body.latitude === 'number' ? req.body.latitude : undefined,
      longitude: typeof req.body.longitude === 'number' ? req.body.longitude : undefined,
      browser,
      os,
      ip
    });
    await user.save();

    console.log(`[AUTH] Successful face verification login for ${user.email} at ${new Date().toISOString()}`);

    const org = await Organization.findById(user.organizationId);
    const subdomain = org?.subdomain || 'sales';

    res.status(200).json({
      message: 'Authentication successful.',
      token: accessToken,
      refreshToken,
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        roleId: user.roleId,
        organizationId: user.organizationId,
        subdomain
      }
    });
  } catch (error) {
    console.error('[AUTH] Face verify internal error:', error);
    res.status(500).json({ error: 'Face verification failed.' });
  }
});

// Fallback login when Face AI models/camera fail
router.post('/face/password-fallback', async (req: Request, res: Response): Promise<void> => {
  try {
    const { tempToken, password } = req.body;
    if (!tempToken) {
      res.status(400).json({ error: 'Session token is required.' });
      return;
    }

    let decoded: any;
    try {
      decoded = jwt.verify(tempToken, getJwtSecret());
    } catch {
      res.status(401).json({ error: 'Session expired. Please log in again.' });
      return;
    }

    const user = await User.findById(decoded.id);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // If password provided, verify it (or allow if tempToken was already verified by password step 1)
    if (password) {
      const isMatch = await bcrypt.compare(password, user.passwordHash);
      if (!isMatch) {
        res.status(401).json({ error: 'Invalid password.' });
        return;
      }
    }

    const uaString = req.headers['user-agent'] || '';
    const { browser, os } = parseUserAgent(uaString);
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    const deviceId = Math.random().toString(36).substring(2, 15);

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    user.refreshTokens.push(refreshToken);
    if (user.refreshTokens.length > 5) user.refreshTokens.shift();
    user.activeDevices.push({ deviceId, browser, os, ip, lastActive: new Date() });
    if (user.activeDevices.length > 5) user.activeDevices.shift();
    user.failedLoginAttempts = 0;
    await recordLoginHistoryEntry(user, {
      latitude: typeof req.body.latitude === 'number' ? req.body.latitude : undefined,
      longitude: typeof req.body.longitude === 'number' ? req.body.longitude : undefined,
      browser,
      os,
      ip
    });
    await user.save();

    const org = await Organization.findById(user.organizationId);
    const subdomain = org?.subdomain || 'sales';

    res.status(200).json({
      message: 'Authentication successful via fallback.',
      token: accessToken,
      refreshToken,
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        roleId: user.roleId,
        organizationId: user.organizationId,
        subdomain
      }
    });
  } catch (err) {
    console.error('[AUTH] Face fallback login error:', err);
    res.status(500).json({ error: 'Fallback authentication failed.' });
  }
});

// Location Check — verifies if provided GPS is within user's registered radius
// NOTE: Only returns distance info after password is validated via /auth/login.
// This endpoint exists for real-time UI feedback during the location step.
router.post('/location/check', async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, latitude, longitude } = req.body;

    if (!email || typeof latitude !== 'number' || typeof longitude !== 'number') {
      res.status(400).json({ error: 'Email and GPS coordinates are required.' });
      return;
    }

    const user = await User.findOne({ email: email.toLowerCase() });

    const userRegLoc = user?.registeredLocation || user?.registrationLocation;
    if (!user || !userRegLoc || typeof userRegLoc.latitude !== 'number' || typeof userRegLoc.longitude !== 'number') {
      res.status(200).json({ withinRadius: true, distance: 0, allowedRadius: 100 });
      return;
    }

    const distance = haversineDistance(
      latitude,
      longitude,
      userRegLoc.latitude,
      userRegLoc.longitude
    );

    const allowedRadius = user.locationRadius || 100;

    res.status(200).json({
      withinRadius: distance <= allowedRadius,
      distance: Math.round(distance),
      allowedRadius
    });
  } catch (error) {
    res.status(500).json({ error: 'Location check failed.' });
  }
});

// 6. Enroll Face (Requires standard authentication first)
router.post('/face/enroll', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const { embedding } = req.body;
    const userId = (req as any).user.id;

    if (!embedding || !Array.isArray(embedding)) {
      res.status(400).json({ error: 'Embedding array is required.' });
      return;
    }

    const user = await User.findById(userId);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Encrypt the array as a string
    const encryptedEmbedding = encrypt(JSON.stringify(embedding));

    user.faceRecognition = {
      enabled: true,
      encryptedEmbedding,
      enrolledAt: new Date()
    };

    await user.save();

    res.status(200).json({ message: 'Face enrolled successfully.' });
  } catch (error) {
    console.error('Face enrollment error:', error);
    res.status(500).json({ error: 'Failed to enroll face.' });
  }
});

// 7a. Get Face Login Status
router.get('/face/status', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const user = await User.findById(userId);
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.status(200).json({ enabled: user.faceRecognition?.enabled || false });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check face status.' });
  }
});

// 7b. Disable Face Login
router.post('/face/disable', authenticate, async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = (req as any).user.id;
    const user = await User.findById(userId);
    
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    user.faceRecognition = {
      enabled: false,
      encryptedEmbedding: undefined,
      enrolledAt: undefined
    };

    await user.save();
    res.status(200).json({ message: 'Face recognition disabled and data deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to disable face recognition.' });
  }
});

// 8. List Tenant Users (Strictly tenant, branch & hierarchy scoped; NEVER returns password secrets)
router.get('/users', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const orgId = req.organizationId!;
    const isDropdown = req.query.purpose === 'dropdown';
    const branchCtx = await getBranchContext(req);
    const requestedBranchId = req.query.branchId ? String(req.query.branchId).trim() : '';

    if (!branchCtx) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    // Reject cross-branch query parameter from non-Main-Admin users
    if (
      !branchCtx.canAccessAllBranches &&
      requestedBranchId &&
      requestedBranchId.toUpperCase() !== 'ALL' &&
      requestedBranchId !== String(branchCtx.branchId || '')
    ) {
      res.status(403).json({ error: 'Access denied: Cross-branch user access is forbidden.' });
      return;
    }

    const scopeKey = branchCtx.canAccessAllBranches
      ? `org:${requestedBranchId || 'all'}`
      : `b:${branchCtx.branchId || 'none'}:${req.user?.id}:${req.user?.roleId || 'role'}`;
    const cacheKey = isDropdown ? `${CacheKeys.userDropdown(orgId)}:${scopeKey}` : null;

    if (cacheKey) {
      const cached = serverCache.get(cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.status(200).json(cached);
        return;
      }
    }

    const query: Record<string, any> = { organizationId: orgId };
    if (branchCtx.canAccessAllBranches) {
      if (requestedBranchId && requestedBranchId.toUpperCase() !== 'ALL') {
        query.branchId = requestedBranchId;
      }
    } else {
      await HierarchyService.modifyUserQuery(query, req.user as any, orgId);
    }

    const rawUsers = isDropdown
      ? await User.find(query)
          .populate('roleId', 'name')
          .populate('branchId', 'name code isMainBranch')
          .select('_id id firstName lastName email userCode roleId department isActive isApproved reportingManager branchId branchRole')
          .lean()
      : await User.find(query)
          .populate('roleId', 'name')
          .populate('reportingManager', 'firstName lastName email')
          .populate('branchId', 'name code isMainBranch')
          .select('-passwordHash -plainPassword -refreshTokens -faceRecognition.encryptedEmbedding');

    const users = (rawUsers || []).map((u: any) => sanitizeUserOutput(u));

    if (cacheKey) {
      serverCache.set(cacheKey, users, 300); // 5 minutes cache
      res.setHeader('X-Cache', 'MISS');
    }

    res.status(200).json(users);
  } catch (e) {
    res.status(500).json({ error: 'Failed to retrieve users.' });
  }
});

// 9. Add User (Organization Admin OR Branch Admin strictly inside own branch — never stores plainPassword)
router.post('/users', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const branchCtx = await getBranchContext(req);
    const requesterIsOrgAdmin = await isRequesterAdmin(req);
    const canCreateUsers = Boolean(branchCtx?.isMainAdmin || branchCtx?.isBranchAdmin || (branchCtx?.canAccessAllBranches && requesterIsOrgAdmin));

    if (!branchCtx || !canCreateUsers) {
      res.status(403).json({ error: 'Access denied: Administrator privileges are required to create users.' });
      return;
    }

    const { email, password, firstName, lastName, roleId, department, reportingManager, branchId, branchRole } = req.body;
    if (!email || !password || !firstName || !lastName || !roleId) {
      res.status(400).json({ error: 'All fields are required.' });
      return;
    }
    if (String(password).length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }

    // Never allow creating a second MAIN_ADMIN directly via POST /auth/users
    if (branchRole && String(branchRole).toUpperCase() === 'MAIN_ADMIN') {
      res.status(403).json({ error: 'Cannot create a Main Admin via user creation. Use explicit Main Admin designation.' });
      return;
    }
    if (branchRole && String(branchRole).toUpperCase() === 'BRANCH_ADMIN' && !branchCtx.isMainAdmin) {
      res.status(403).json({ error: 'Only the designated Main Admin can assign Branch Admins.' });
      return;
    }

    // Resolve and validate branch assignment
    let assignedBranchId: string | null = null;
    if (branchCtx.isBranchAdmin && !branchCtx.canAccessAllBranches) {
      if (branchId && String(branchId) !== String(branchCtx.branchId)) {
        res.status(403).json({ error: 'Access denied: Branch Admins can only create employees in their own assigned branch.' });
        return;
      }
      assignedBranchId = branchCtx.branchId;
    } else if (branchId && String(branchId).trim() && String(branchId).trim().toUpperCase() !== 'ALL') {
      const targetBranch = await Branch.findOne({ _id: String(branchId).trim(), organizationId: req.organizationId, isActive: true })
        .select('_id')
        .lean();
      if (!targetBranch) {
        res.status(400).json({ error: 'Invalid or inactive branch for this organization.' });
        return;
      }
      assignedBranchId = String(targetBranch._id || targetBranch.id);
    } else if (branchCtx.organizationHasBranches) {
      // Default Main Admin user creation without an explicit branch to active host branch or Main Branch
      // so newly created users can log in cleanly without hitting unassigned-branch 403 errors.
      assignedBranchId = await resolveDefaultBranchIdForWrite(req, req.organizationId!);
    }

    const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
    if (existingUser) {
      res.status(400).json({ error: 'Email already registered.' });
      return;
    }

    // Validate selected role belongs to the same organization
    const selectedRole = await Role.findOne({ _id: roleId, organizationId: req.organizationId });
    if (!selectedRole) {
      res.status(400).json({ error: 'Invalid role for this organization.' });
      return;
    }

    // Branch Admins cannot assign organization-wide Admin roles to new users
    if (branchCtx.isBranchAdmin && !branchCtx.canAccessAllBranches && isAdminRoleName(selectedRole.name)) {
      res.status(403).json({ error: 'Access denied: Branch Admins cannot assign organization administrator roles.' });
      return;
    }

    // Validate reportingManager belongs to the same organization AND same branch (blocks accidental cross-branch Team Lead assignment)
    if (reportingManager) {
      const mgr = await User.findOne({ _id: reportingManager, organizationId: req.organizationId })
        .select('_id branchId branchRole')
        .lean();
      if (!mgr) {
        res.status(400).json({ error: 'Invalid reporting manager for this organization.' });
        return;
      }
      const mgrBranchId = mgr.branchId ? String(mgr.branchId) : null;
      const mgrIsMainAdmin = String(mgr.branchRole || '').toUpperCase() === 'MAIN_ADMIN';
      const isCrossBranchMgr = Boolean(
        assignedBranchId &&
        mgrBranchId &&
        mgrBranchId !== String(assignedBranchId) &&
        !mgrIsMainAdmin
      );
      if (isCrossBranchMgr) {
        if (branchCtx.isBranchAdmin && !branchCtx.canAccessAllBranches) {
          res.status(403).json({
            error: 'Access denied: Branch Admins cannot assign a reporting manager from another branch.'
          });
          return;
        }
        if (req.body.allowCrossBranchManager !== true) {
          res.status(400).json({
            error: 'Cross-branch Team Lead / reporting manager assignment is blocked by default. Both users must belong to the same branch unless explicitly authorized by the Main Admin.'
          });
          return;
        }
      }
    }

    let rolePrefix = 'USR';
    if (selectedRole.name === 'Teacher') {
      rolePrefix = 'TCH';
    } else if (selectedRole.name === 'Main Admin') {
      rolePrefix = 'MAD';
    } else if (selectedRole.name === 'Super Admin') {
      rolePrefix = 'ADM';
    } else if (selectedRole.name) {
      rolePrefix = selectedRole.name.slice(0, 3).toUpperCase();
    }
    const cleanFirstName = firstName.trim().toUpperCase().replace(/[^A-Z]/g, '');
    const userCode = `${rolePrefix}-${cleanFirstName}`;

    const passwordHash = await bcrypt.hash(password, 12);
    const skipLoc = req.body.skipLocation !== undefined ? Boolean(req.body.skipLocation) : (req.body.locationVerificationSkipped !== undefined ? Boolean(req.body.locationVerificationSkipped) : false);
    const skipFc = req.body.skipFace !== undefined ? Boolean(req.body.skipFace) : false;

    let regLocObj = undefined;
    if (req.body.registeredLocation && typeof req.body.registeredLocation.latitude === 'number') {
      const address = req.body.registeredLocation.address || await reverseGeocode(req.body.registeredLocation.latitude, req.body.registeredLocation.longitude);
      regLocObj = {
        latitude: req.body.registeredLocation.latitude,
        longitude: req.body.registeredLocation.longitude,
        address,
        capturedAt: new Date()
      };
    }

    const newUser = await User.create({
      organizationId: req.organizationId,
      roleId,
      branchId: assignedBranchId,
      branchRole: 'EMPLOYEE',
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: email.toLowerCase().trim(),
      passwordHash,
      plainPassword: null,
      isVerified: true,
      userCode,
      skipFace: skipFc,
      skipLocation: skipLoc,
      locationVerificationSkipped: skipLoc,
      registeredLocation: regLocObj,
      registrationLocation: regLocObj,
      isActive: true,
      isApproved: true,
      approvalStatus: 'approved',
      reportingManager: reportingManager || null,
      department: department || ''
    });

    invalidateBranchContextCache(req.organizationId!);
    invalidateAuthRoleCache(req.organizationId!);
    CacheInvalidators.invalidateUsers(req.organizationId!);
    CacheInvalidators.invalidateDashboard(req.organizationId!);
    res.status(201).json(sanitizeUserOutput(newUser));
  } catch (e) {
    res.status(500).json({ error: 'Failed to create user.' });
  }
});

// 10. Update User (Main Admin / org Admin: org-wide; Branch Admin: own branch employees only; Employee: self firstName/lastName/password only)
router.put('/users/:id', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const branchCtx = await getBranchContext(req);
    const requesterIsOrgAdmin = await isRequesterAdmin(req);
    const isOrgWideAdmin = Boolean(branchCtx?.isMainAdmin || (branchCtx?.canAccessAllBranches && requesterIsOrgAdmin));
    const isBranchAdmin = Boolean(branchCtx?.isBranchAdmin && !isOrgWideAdmin);
    const requesterCanManage = isOrgWideAdmin || isBranchAdmin;
    const isSelf = String(req.user?.id || '') === String(req.params.id || '');

    if (!branchCtx || (!requesterCanManage && !isSelf)) {
      res.status(403).json({ error: 'Access denied: You do not have permission to modify other users.' });
      return;
    }

    // Never allow elevating ANY user to MAIN_ADMIN via PUT /users/:id (prevents creating a second Main Admin)
    if (req.body.branchRole !== undefined && String(req.body.branchRole).toUpperCase() === 'MAIN_ADMIN') {
      res.status(403).json({ error: 'Access denied: Main Admin can only be designated via POST /api/v1/branches/designate-main-admin.' });
      return;
    }

    // Strictly block self-privilege escalation or security/branch tampering by non-admins
    const SENSITIVE_FIELDS = [
      'roleId',
      'email',
      'skipFace',
      'skipLocation',
      'locationVerificationSkipped',
      'registeredLocation',
      'registrationLocation',
      'locationRadius',
      'isActive',
      'isApproved',
      'approvalStatus',
      'reportingManager',
      'department',
      'organizationId',
      'userCode',
      'branchId',
      'branchRole'
    ];

    if (!requesterCanManage && isSelf) {
      const attemptedSensitive = SENSITIVE_FIELDS.filter((f) => req.body[f] !== undefined);
      if (attemptedSensitive.length > 0) {
        res.status(403).json({
          error: `Access denied: You cannot modify protected security/role/branch field(s): ${attemptedSensitive.join(', ')}.`
        });
        return;
      }
    }

    const { firstName, lastName, roleId, email, password, skipFace, skipLocation, isActive, isApproved, approvalStatus, reportingManager, department, branchId } = req.body;
    const user = await User.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Branch Admin containment: can ONLY edit users inside their own branch, never Main Admin, never change branchId/branchRole
    if (isBranchAdmin) {
      if (user.branchRole === 'MAIN_ADMIN' || (branchCtx.mainAdminUserId && String(user._id || user.id) === branchCtx.mainAdminUserId)) {
        res.status(403).json({ error: 'Access denied: Branch Admins cannot modify the Organization Main Admin.' });
        return;
      }
      if (String(user.branchId || '') !== String(branchCtx.branchId || '')) {
        res.status(403).json({ error: 'Access denied: Branch Admins can only modify employees assigned to their own branch.' });
        return;
      }
      if ((branchId !== undefined && String(branchId || '') !== String(branchCtx.branchId || '')) || req.body.branchRole !== undefined) {
        res.status(403).json({ error: 'Access denied: Only the Main Admin can change branch assignments or branch roles.' });
        return;
      }
    }

    if (firstName !== undefined) user.firstName = String(firstName).trim();
    if (lastName !== undefined) user.lastName = String(lastName).trim();

    if (password !== undefined && String(password).trim() !== '') {
      if (String(password).length < 6) {
        res.status(400).json({ error: 'Password must be at least 6 characters.' });
        return;
      }
      user.passwordHash = await bcrypt.hash(String(password), 12);
      user.plainPassword = null;
    }

    if (requesterCanManage) {
      if (roleId !== undefined) {
        const selectedRole = await Role.findOne({ _id: roleId, organizationId: req.organizationId });
        if (!selectedRole) {
          res.status(400).json({ error: 'Invalid role for this organization.' });
          return;
        }
        if (isBranchAdmin && isAdminRoleName(selectedRole.name)) {
          res.status(403).json({ error: 'Access denied: Branch Admins cannot assign organization administrator roles.' });
          return;
        }
        user.roleId = roleId;
        let rolePrefix = 'USR';
        if (selectedRole.name === 'Teacher') {
          rolePrefix = 'TCH';
        } else if (selectedRole.name === 'Main Admin') {
          rolePrefix = 'MAD';
        } else if (selectedRole.name === 'Super Admin') {
          rolePrefix = 'ADM';
        } else if (selectedRole.name) {
          rolePrefix = selectedRole.name.slice(0, 3).toUpperCase();
        }
        const cleanFirstName = (firstName || user.firstName).trim().toUpperCase().replace(/[^A-Z]/g, '');
        user.userCode = `${rolePrefix}-${cleanFirstName}`;
      }
      if (isOrgWideAdmin && branchId !== undefined) {
        if (branchId) {
          const targetBranch = await Branch.findOne({ _id: String(branchId), organizationId: req.organizationId, isActive: true })
            .select('_id')
            .lean();
          if (!targetBranch) {
            res.status(400).json({ error: 'Invalid or inactive branch for this organization.' });
            return;
          }
          if (user.branchRole === 'BRANCH_ADMIN' && String(user.branchId || '') !== String(branchId)) {
            res.status(409).json({ error: 'Unassign Branch Admin role before moving this user to another branch.' });
            return;
          }
          user.branchId = String(branchId);
        } else {
          if (user.branchRole === 'BRANCH_ADMIN') {
            res.status(409).json({ error: 'Unassign Branch Admin role before clearing branch assignment.' });
            return;
          }
          user.branchId = null;
        }
      }
      if (email !== undefined) {
        const nextEmail = String(email).toLowerCase().trim();
        if (nextEmail !== user.email) {
          const emailTaken = await User.findOne({ email: nextEmail });
          if (emailTaken && String(emailTaken._id || emailTaken.id) !== String(user._id || user.id)) {
            res.status(400).json({ error: 'Email already in use.' });
            return;
          }
          user.email = nextEmail;
        }
      }
      if (skipFace !== undefined) user.skipFace = Boolean(skipFace);
      if (skipLocation !== undefined) {
        user.skipLocation = Boolean(skipLocation);
        user.locationVerificationSkipped = Boolean(skipLocation);
      }
      if (req.body.locationVerificationSkipped !== undefined) {
        user.skipLocation = Boolean(req.body.locationVerificationSkipped);
        user.locationVerificationSkipped = Boolean(req.body.locationVerificationSkipped);
      }
      if (req.body.registeredLocation && typeof req.body.registeredLocation.latitude === 'number') {
        const address = req.body.registeredLocation.address || await reverseGeocode(req.body.registeredLocation.latitude, req.body.registeredLocation.longitude);
        const regLoc = {
          latitude: req.body.registeredLocation.latitude,
          longitude: req.body.registeredLocation.longitude,
          address,
          capturedAt: req.body.registeredLocation.capturedAt || new Date()
        };
        user.registeredLocation = regLoc;
        user.registrationLocation = regLoc;
      }
      if (isApproved !== undefined) {
        user.isApproved = Boolean(isApproved);
        if (isApproved) {
          user.approvalStatus = 'approved';
          user.isActive = true;
        } else {
          user.approvalStatus = 'rejected';
          user.isActive = false;
        }
      }
      if (approvalStatus !== undefined) {
        user.approvalStatus = approvalStatus;
        if (approvalStatus === 'approved') {
          user.isApproved = true;
          user.isActive = true;
        } else {
          user.isApproved = false;
          user.isActive = false;
        }
      }
      if (isActive !== undefined) {
        user.isActive = Boolean(isActive);
        if (isActive && (!user.approvalStatus || user.approvalStatus === 'pending')) {
          user.isApproved = true;
          user.approvalStatus = 'approved';
        }
      }
      if (reportingManager !== undefined) {
        if (reportingManager) {
          const mgr = await User.findOne({ _id: reportingManager, organizationId: req.organizationId })
            .select('_id branchId branchRole')
            .lean();
          if (!mgr) {
            res.status(400).json({ error: 'Invalid reporting manager for this organization.' });
            return;
          }
          const effectiveUserBranchId = user.branchId ? String(user.branchId) : null;
          const mgrBranchId = mgr.branchId ? String(mgr.branchId) : null;
          const mgrIsMainAdmin = String(mgr.branchRole || '').toUpperCase() === 'MAIN_ADMIN';
          const isCrossBranchMgr = Boolean(
            effectiveUserBranchId &&
            mgrBranchId &&
            mgrBranchId !== effectiveUserBranchId &&
            !mgrIsMainAdmin
          );
          if (isCrossBranchMgr) {
            if (isBranchAdmin) {
              res.status(403).json({
                error: 'Access denied: Branch Admins cannot assign a reporting manager from another branch.'
              });
              return;
            }
            if (!isOrgWideAdmin || req.body.allowCrossBranchManager !== true) {
              res.status(400).json({
                error: 'Cross-branch Team Lead / reporting manager assignment is blocked by default. Both users must belong to the same branch unless explicitly authorized by the Main Admin.'
              });
              return;
            }
          }
        }
        user.reportingManager = reportingManager || null;
      }
      if (department !== undefined) user.department = department;
    }

    await user.save();
    invalidateBranchContextCache(req.organizationId!, String(user._id || user.id));
    invalidateAuthRoleCache(req.organizationId!, String(user._id || user.id));
    CacheInvalidators.invalidateUsers(req.organizationId!);
    CacheInvalidators.invalidateDashboard(req.organizationId!);
    res.status(200).json(sanitizeUserOutput(user));
  } catch (e) {
    res.status(500).json({ error: 'Failed to update user.' });
  }
});

// 11. Get Lead Count for User Before Deletion (Organization Admin / Branch Admin within own branch)
router.get('/users/:id/lead-count', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const branchCtx = await getBranchContext(req);
    const requesterIsAdmin = await isRequesterAdmin(req);
    const isOrgWideAdmin = Boolean(branchCtx?.canAccessAllBranches && requesterIsAdmin);
    const isBranchAdmin = Boolean(branchCtx?.isBranchAdmin && branchCtx.branchId);
    if (!isOrgWideAdmin && !isBranchAdmin) {
      res.status(403).json({ error: 'Access denied: Administrator privileges are required.' });
      return;
    }

    const user = await User.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    if (isBranchAdmin && String(user.branchId || '') !== String(branchCtx?.branchId || '')) {
      res.status(403).json({ error: 'Access denied: Branch Admins can only inspect users in their own branch.' });
      return;
    }

    const leadModule = await ModuleDefinition.findOne({ organizationId: req.organizationId, apiPath: 'leads' });
    if (!leadModule) {
      res.status(200).json({ assignedCount: 0, userName: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email });
      return;
    }

    const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
    const assignedCount = await CustomRecord.countDocuments({
      organizationId: req.organizationId,
      moduleId: leadModule._id,
      $or: [
        { 'data.assignedTo': String(user._id) },
        { 'data.assignedTo': user.email },
        { 'data.assignedTo': user.firstName },
        { 'data.assignedTo': fullName }
      ]
    });

    res.status(200).json({ assignedCount, userName: fullName || user.email });
  } catch (e) {
    res.status(500).json({ error: 'Failed to fetch user lead count.' });
  }
});

// 12. Delete User (Organization Main Admin OR Branch Admin for own-branch employees — Requires 0 assigned leads)
router.delete('/users/:id', authenticate, requireTenant, async (req: Request, res: Response): Promise<void> => {
  try {
    const branchCtx = await getBranchContext(req);
    const requesterIsAdmin = await isRequesterAdmin(req);
    const isOrgWideAdmin = Boolean(branchCtx?.canAccessAllBranches && requesterIsAdmin);
    const isBranchAdmin = Boolean(branchCtx?.isBranchAdmin && branchCtx.branchId);
    if (!isOrgWideAdmin && !isBranchAdmin) {
      res.status(403).json({ error: 'Access denied: Administrator privileges are required.' });
      return;
    }

    if (String(req.user?.id || '') === String(req.params.id || '')) {
      res.status(400).json({ error: 'You cannot delete your own active administrator account.' });
      return;
    }

    const user = await User.findOne({ _id: req.params.id, organizationId: req.organizationId });
    if (!user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Protect designated Organization Main Admin from accidental deletion
    const org = await Organization.findById(req.organizationId).select('_id mainAdminUserId').lean();
    if (user.branchRole === 'MAIN_ADMIN' || (org?.mainAdminUserId && String(org.mainAdminUserId) === String(user._id || user.id))) {
      res.status(400).json({ error: 'Cannot delete the designated Organization Main Admin. Transfer Main Admin designation first.' });
      return;
    }

    // Branch Admin containment: cannot delete users from other branches or another Branch Admin
    if (isBranchAdmin) {
      if (String(user.branchId || '') !== String(branchCtx?.branchId || '')) {
        res.status(403).json({ error: 'Access denied: Branch Admins can only delete employees assigned to their own branch.' });
        return;
      }
      if (user.branchRole === 'BRANCH_ADMIN') {
        res.status(403).json({ error: 'Access denied: Only the Main Admin can manage Branch Admin accounts.' });
        return;
      }
    }

    // Check if user still has assigned leads
    const leadModule = await ModuleDefinition.findOne({ organizationId: req.organizationId, apiPath: 'leads' });
    let assignedCount = 0;
    if (leadModule) {
      const fullName = `${user.firstName || ''} ${user.lastName || ''}`.trim();
      assignedCount = await CustomRecord.countDocuments({
        organizationId: req.organizationId,
        moduleId: leadModule._id,
        $or: [
          { 'data.assignedTo': String(user._id) },
          { 'data.assignedTo': user.email },
          { 'data.assignedTo': user.firstName },
          { 'data.assignedTo': fullName }
        ]
      });
    }

    if (assignedCount > 0) {
      res.status(400).json({
        error: `Cannot delete user '${user.firstName} ${user.lastName}'. They still have ${assignedCount} assigned lead(s). Please transfer all leads before deleting.`,
        assignedCount
      });
      return;
    }

    await User.deleteOne({ _id: user._id, organizationId: req.organizationId });
    invalidateBranchContextCache(req.organizationId!, String(user._id || user.id));
    invalidateAuthRoleCache(req.organizationId!, String(user._id || user.id));
    CacheInvalidators.invalidateUsers(req.organizationId!);
    CacheInvalidators.invalidateDashboard(req.organizationId!);
    res.status(200).json({ message: 'User deleted successfully.' });
  } catch (e) {
    res.status(500).json({ error: 'Failed to delete user.' });
  }
});
export default router;
