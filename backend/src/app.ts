import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import path from 'path';
import fs from 'fs';
import jwt from 'jsonwebtoken';
import { queryPg, getDbStatus } from './config/postgres';
import { resolveTenant } from './middleware/tenantMiddleware';
import { isRequesterAdmin } from './middleware/authorization';
import { getBranchContext } from './middleware/branchScope';
import { resolveRequestBranchHost, enforceHostBranchAccess } from './utils/branchHost';
import { HierarchyService } from './utils/hierarchy';
import CustomRecord from './models/CustomRecord';
import User from './models/User';
import { logger } from './utils/logger';
import { getUploadDir } from './utils/uploadPaths';
import { slowRequestLogger, getRequestMetrics } from './middleware/slowRequestLogger';
import { serverCache } from './utils/cache';

// Import routers
import authRoutes from './routes/authRoutes';
import tenantRoutes from './routes/tenantRoutes';
import moduleRoutes from './routes/moduleRoutes';
import recordRoutes from './routes/recordRoutes';
import workflowRoutes from './routes/workflowRoutes';
import reportRoutes from './routes/reportRoutes';
import dashboardRoutes from './routes/dashboardRoutes';
import documentRoutes from './routes/documentRoutes';
import auditRoutes from './routes/auditRoutes';
import statusRoutes from './routes/statusRoutes';
import notificationRoutes from './routes/notificationRoutes';
import searchRoutes from './routes/searchRoutes';
import branchRoutes from './routes/branchRoutes';

const app = express();

// Trust only loopback reverse proxy (local Nginx on 127.0.0.1 / ::1) — never arbitrary external clients
app.set('trust proxy', 'loopback');

// Enable HTTP ETag for conditional 304 caching
app.set('etag', 'strong');

// 1. High-Performance Gzip/Deflate Compression
app.use(compression({
  threshold: 1024,
  level: 6
}));

// 2. Slow Request Performance Profiler (>300ms)
app.use(slowRequestLogger);

// 2. Helmet Security Headers Setup (Configured to allow API connect-src across www and apex domains)
app.use(helmet({
  crossOriginResourcePolicy: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      connectSrc: [
        "'self'",
        "https://www.novaleadnexa.in",
        "https://novaleadnexa.in",
        "https://*.novaleadnexa.in",
        "http://localhost:5000",
        "http://localhost:5173",
        "ws:",
        "wss:"
      ],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "blob:", "https:", "http:"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
    }
  }
}));

// 3. Access Logger Middleware
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const ip = (req.headers['x-forwarded-for'] as string) || req.socket.remoteAddress || '127.0.0.1';
    logger.access(req.method, req.originalUrl, res.statusCode, duration, ip);
  });
  next();
});

// 4. Robust CORS Setup supporting www & apex domains, credentials, and OPTIONS preflights
const defaultAllowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://localhost:5000',
  'https://novaleadnexa.in',
  'https://www.novaleadnexa.in',
  'http://novaleadnexa.in',
  'http://www.novaleadnexa.in'
];

const envAllowedOrigins = process.env.ALLOWED_ORIGINS 
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean) 
  : [];

const allAllowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...envAllowedOrigins]));

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    if (!origin) {
      return callback(null, true);
    }
    if (
      origin.includes('localhost') || 
      origin.includes('127.0.0.1') ||
      origin.includes('192.168.') ||
      origin.includes('10.') ||
      /^https?:\/\/([a-z0-9-]+\.)?novaleadnexa\.in(:\d+)?$/i.test(origin) ||
      allAllowedOrigins.includes(origin) ||
      allAllowedOrigins.includes('*')
    ) {
      return callback(null, true);
    }
    callback(new Error(`Not allowed by CORS: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'x-tenant-id',
    'X-Requested-With',
    'Accept',
    'Origin',
    'Access-Control-Request-Method',
    'Access-Control-Request-Headers'
  ],
  optionsSuccessStatus: 204
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

app.use(express.json({ limit: '200mb' }));
app.use(express.urlencoded({ limit: '200mb', extended: true }));

// 5. Custom NoSQL Injection Protection
const sanitizeObject = (obj: any): any => {
  if (obj instanceof Object) {
    for (const key in obj) {
      if (key.startsWith('$')) {
        delete obj[key];
      } else if (obj[key] instanceof Object) {
        sanitizeObject(obj[key]);
      }
    }
  }
  return obj;
};

app.use((req, res, next) => {
  if (req.body) sanitizeObject(req.body);
  if (req.query) sanitizeObject(req.query);
  if (req.params) sanitizeObject(req.params);
  next();
});

// Guard /uploads/* so public organization branding images remain accessible on Login,
// while sensitive lead/KYC documents & company documents require authenticated tenant + access verification.
app.use('/uploads', async (req, res, next) => {
  try {
    let decodedPath = '';
    try {
      decodedPath = decodeURIComponent(req.path || '');
    } catch {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }

    if (
      !decodedPath ||
      decodedPath.includes('..') ||
      decodedPath.includes('\0') ||
      decodedPath.includes('\\') ||
      decodedPath.includes('//')
    ) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }

    const fileName = path.basename(decodedPath);
    if (!fileName || fileName === '.' || fileName === '..' || `/${fileName}` !== decodedPath) {
      res.status(400).json({ error: 'Invalid file name.' });
      return;
    }

    const relUploadPath = `/uploads/${fileName}`;

    // 1. Allow public organization branding assets (logo, favicon, login background) unauthenticated
    try {
      const publicBranding = await queryPg(
        `SELECT id FROM organizations
         WHERE logo_url = $1 OR favicon_url = $1 OR login_bg_url = $1
            OR logo_url LIKE $2 OR favicon_url LIKE $2 OR login_bg_url LIKE $2
         LIMIT 1`,
        [relUploadPath, `%/${fileName}`]
      );
      if (publicBranding && publicBranding.length > 0) {
        return next();
      }
    } catch {
      // Fail closed if DB check fails
      res.status(503).json({ error: 'Unable to verify file access.' });
      return;
    }

    // 2. All non-branding files require valid JWT authentication
    const authHeader = req.headers.authorization;
    const token =
      (authHeader && authHeader.startsWith('Bearer ') ? authHeader.split(' ')[1] : null) ||
      (req as any).cookies?.token;

    const jwtSecret = process.env.JWT_SECRET;
    if (!token || !jwtSecret) {
      res.status(401).json({ error: 'Authentication required to access uploaded documents.' });
      return;
    }

    let payload: any;
    try {
      payload = jwt.verify(token, jwtSecret);
    } catch {
      res.status(401).json({ error: 'Invalid or expired authentication token.' });
      return;
    }

    const orgId = payload?.organizationId;
    const userId = payload?.id;
    if (!orgId || !userId || payload?.faceAuth || payload?.onboarding || payload?.mfa) {
      res.status(401).json({ error: 'Invalid token identity.' });
      return;
    }

    // Populate req.user & req.organizationId for authorization helpers
    (req as any).user = payload;
    (req as any).organizationId = orgId;

    // 2b. Verify live active user account (immediately blocks deactivated/deleted users even within JWT TTL)
    const activeCacheKey = `auth:active:${orgId}:${userId}`;
    let activeFlag = serverCache.get<boolean>(activeCacheKey);
    if (typeof activeFlag !== 'boolean') {
      const dbUser = await User.findOne({ _id: userId, organizationId: orgId })
        .select('_id isActive')
        .lean();
      activeFlag = Boolean(dbUser && dbUser.isActive !== false);
      serverCache.set(activeCacheKey, activeFlag, 30);
    }
    if (!activeFlag) {
      res.status(401).json({ error: 'Account is deactivated or no longer exists.' });
      return;
    }

    // 2c. Resolve authoritative branch context & enforce trusted host-to-branch access policy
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

    const branchCtx = await getBranchContext(req);
    if (!branchCtx) {
      res.status(401).json({ error: 'Authentication required.' });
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

    if (branchCtx.organizationHasBranches && !branchCtx.canAccessAllBranches && !branchCtx.branchId) {
      res.status(403).json({
        error: 'Access denied: Your account is not assigned to any branch. Contact your Organization Main Admin.'
      });
      return;
    }

    // 3. Check document table ownership, branch isolation & access rights
    const docRows = await queryPg(
      `SELECT id, organization_id, branch_id, uploaded_by, record_id
       FROM documents
       WHERE file_path = $1 OR file_path LIKE $2
       LIMIT 1`,
      [relUploadPath, `%/${fileName}`]
    );

    if (docRows && docRows.length > 0) {
      const doc = docRows[0];
      if (String(doc.organization_id) !== String(orgId)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      // Authoritative cross-branch isolation check on uploaded documents
      if (!branchCtx.canAccessAllBranches && branchCtx.branchId && String(doc.branch_id || '') !== branchCtx.branchId) {
        res.status(403).json({ error: 'Access denied: Cross-branch document access is forbidden.' });
        return;
      }

      const scope = await HierarchyService.getVisibilityScope((req as any).user, orgId);

      // Strict cross-branch isolation on uploaded documents
      if (scope.branchId && String(doc.branch_id || '') !== scope.branchId) {
        res.status(403).json({ error: 'Access denied: Cross-branch document access is forbidden.' });
        return;
      }

      if (scope.isOrgWide || (scope.isSuper && (!scope.branchId || String(doc.branch_id || '') === scope.branchId))) {
        return next();
      }

      if (doc.uploaded_by && scope.allowedUserIds.includes(String(doc.uploaded_by))) {
        return next();
      }

      if (doc.record_id) {
        const record = await CustomRecord.findOne({ _id: doc.record_id, organizationId: orgId });
        if (record && (await HierarchyService.checkRecordAccess(record, (req as any).user, orgId))) {
          return next();
        }
      }

      res.status(403).json({ error: 'Access denied: You do not have permission to view this document.' });
      return;
    }

    // 4. Check organization company document (Organization-wide Admin of the same org only)
    const orgDocRows = await queryPg(
      `SELECT id FROM organizations
       WHERE id = $1 AND (company_doc_url = $2 OR company_doc_url LIKE $3)
       LIMIT 1`,
      [orgId, relUploadPath, `%/${fileName}`]
    );
    if (orgDocRows && orgDocRows.length > 0) {
      if (branchCtx.canAccessAllBranches && (await isRequesterAdmin(req))) {
        return next();
      }
      res.status(403).json({ error: 'Access denied: Administrator privileges required for organization documents.' });
      return;
    }

    // 5. Fail closed for any unregistered/unknown file in /uploads/*
    res.status(403).json({ error: 'Access denied.' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to authorize document access.' });
  }
});

// Serve static uploaded files (supporting all deployment folder structures)
const candidateUploadDirs = [
  getUploadDir(),
  path.resolve(process.cwd(), 'uploads'),
  path.resolve(process.cwd(), '../uploads'),
  path.resolve(__dirname, '../../uploads'),
  path.resolve(__dirname, '../../../uploads')
];

const registeredDirs = new Set<string>();
for (const dir of candidateUploadDirs) {
  if (dir && !registeredDirs.has(dir) && fs.existsSync(dir)) {
    registeredDirs.add(dir);
    app.use('/uploads', express.static(dir));
  }
}

// 6. Health, Ready, and Version check endpoints (placed before tenant resolver)
app.get('/health', async (req, res) => {
  const dbInfo = getDbStatus();
  const isProd = process.env.NODE_ENV === 'production';
  let dbConnected = false;
  let dbStatus = 'disconnected';
  try {
    await queryPg('SELECT 1');
    dbConnected = true;
    dbStatus = 'connected';
  } catch (e: any) {
    dbStatus = `disconnected: ${e.message}`;
  }

  const prodEngineValid = !isProd || dbInfo.engine === 'postgresql';
  const healthy = dbConnected && prodEngineValid;

  const mem = process.memoryUsage();
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'UP' : 'DEGRADED',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
    database: dbStatus,
    databaseEngine: dbInfo.engine,
    memory: {
      rssMb: Math.round(mem.rss / 1024 / 1024),
      heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(mem.heapTotal / 1024 / 1024)
    },
    cache: serverCache.stats(),
    performance: getRequestMetrics()
  });
});

app.get('/ready', async (req, res) => {
  const dbInfo = getDbStatus();
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && dbInfo.engine !== 'postgresql') {
    res.status(503).json({
      status: 'NOT_READY',
      database: 'invalid_engine',
      databaseEngine: dbInfo.engine,
      error: 'Production requires PostgreSQL; local PGlite is not permitted.'
    });
    return;
  }
  try {
    await queryPg('SELECT 1');
    res.status(200).json({
      status: 'READY',
      database: 'connected',
      databaseEngine: dbInfo.engine
    });
  } catch (err: any) {
    res.status(503).json({
      status: 'NOT_READY',
      database: 'disconnected',
      databaseEngine: dbInfo.engine,
      error: err.message
    });
  }
});

app.get('/version', (req, res) => {
  res.status(200).json({
    version: '1.0.0',
    environment: process.env.NODE_ENV || 'development',
    buildTime: new Date().toISOString()
  });
});

// Multi-tenant resolver middleware runs on all API routes
app.use(resolveTenant);

// Mount API routes (No 15-minute rate limiters)
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/tenants', tenantRoutes);
app.use('/api/v1/modules', moduleRoutes);
app.use('/api/v1/records', recordRoutes);
app.use('/api/v1/workflows', workflowRoutes);
app.use('/api/v1/reports', reportRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/documents', documentRoutes);
app.use('/api/v1/audit', auditRoutes);
app.use('/api/v1/statuses', statusRoutes);
app.use('/api/v1/notifications', notificationRoutes);
app.use('/api/v1/search', searchRoutes);
app.use('/api/v1/branches', branchRoutes);

// Serve compiled React frontend static files
const frontendDistPath = path.join(__dirname, '../../frontend/dist');
app.use(express.static(frontendDistPath));

// Fallback SPA routing for client side React router
app.get('*', (req, res, next) => {
  if (
    req.originalUrl.startsWith('/api') || 
    req.originalUrl.startsWith('/uploads') || 
    req.originalUrl.startsWith('/health') || 
    req.originalUrl.startsWith('/ready') ||
    req.originalUrl.startsWith('/version')
  ) {
    return next();
  }
  const indexPath = path.join(frontendDistPath, 'index.html');
  const fs = require('fs');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.json({ message: 'Welcome to inkCRM API Server' });
  }
});

// 7. Centralized Error Handling Middleware (Hides stack traces in production)
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  logger.error(err.stack || err.message);
  
  const isProd = process.env.NODE_ENV === 'production';
  const statusCode = err.statusCode || err.status || 500;
  
  res.status(statusCode).json({
    success: false,
    error: isProd ? 'Internal Server Error' : err.message || 'Something went wrong on the server!'
  });
});

export default app;
