import { Request } from 'express';
import Branch from '../models/Branch';
import Organization from '../models/Organization';
import { serverCache } from './cache';

export const PRIMARY_APP_DOMAIN = (process.env.PRIMARY_APP_DOMAIN || 'novaleadnexa.in')
  .trim()
  .toLowerCase()
  .replace(/^\.+|\.+$/g, '');

export const RESERVED_BRANCH_SUBDOMAINS = new Set([
  'www',
  'api',
  'admin',
  'mail',
  'ftp',
  'smtp',
  'imap',
  'pop',
  'ns1',
  'ns2',
  'cpanel',
  'webmail',
  'autoconfig',
  'autodiscover',
  'app',
  'portal',
  'auth',
  'login',
  'static',
  'assets',
  'cdn',
  'status',
  'root',
  'localhost',
  'staging',
  'dev',
  'test',
  'support',
  'billing',
  'webhooks',
  'docs',
  'help',
  'blog',
  'shop',
  'store',
  'db',
  'postgres',
  'redis'
]);

const SUBDOMAIN_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VALID_HOSTNAME_REGEX = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;
const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;

export interface NormalizedSubdomainResult {
  valid: boolean;
  value: string | null;
  error?: string;
}

export const normalizeAndValidateBranchSubdomain = (raw: any): NormalizedSubdomainResult => {
  if (raw === undefined || raw === null) {
    return { valid: true, value: null };
  }
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned) {
    return { valid: true, value: null };
  }
  if (cleaned.length < 2 || cleaned.length > 63) {
    return {
      valid: false,
      value: null,
      error: 'Branch subdomain must be between 2 and 63 characters.'
    };
  }
  if (!SUBDOMAIN_LABEL_REGEX.test(cleaned)) {
    return {
      valid: false,
      value: null,
      error: 'Branch subdomain may contain only lowercase letters, numbers, and hyphens (cannot start or end with a hyphen).'
    };
  }
  if (RESERVED_BRANCH_SUBDOMAINS.has(cleaned)) {
    return {
      valid: false,
      value: null,
      error: `Subdomain '${cleaned}' is reserved and cannot be assigned to a branch.`
    };
  }
  return { valid: true, value: cleaned };
};

export const buildBranchPortalUrl = (subdomain?: string | null, isMainBranch?: boolean): string => {
  const clean = subdomain ? String(subdomain).trim().toLowerCase() : '';
  if (clean) {
    return `https://${clean}.${PRIMARY_APP_DOMAIN}`;
  }
  return isMainBranch ? `https://${PRIMARY_APP_DOMAIN}` : `https://${PRIMARY_APP_DOMAIN}`;
};

export interface ParsedHostInfo {
  valid: boolean;
  hostname: string;
  mode: 'main_domain' | 'branch_subdomain' | 'invalid_host';
  subdomain: string | null;
  isLoopback: boolean;
  forgedProxyHeaderDetected: boolean;
}

/**
 * Extracts and validates the request hostname strictly from req.headers.host.
 * - Never trusts arbitrary client-supplied X-Forwarded-Host to override Host.
 * - Validates RFC 1123 hostname syntax and blocks header injection / spoofing.
 */
export const parseTrustedRequestHost = (req: Request): ParsedHostInfo => {
  const rawHostHeader = req.headers.host;
  const rawXfhHeader = req.headers['x-forwarded-host'];

  if (!rawHostHeader || typeof rawHostHeader !== 'string') {
    return {
      valid: false,
      hostname: '',
      mode: 'invalid_host',
      subdomain: null,
      isLoopback: false,
      forgedProxyHeaderDetected: false
    };
  }

  // Reject multiple hosts, whitespace, credentials (@), path separators, or control characters
  const trimmedHost = rawHostHeader.trim();
  if (/[\s,@/\\]/.test(trimmedHost)) {
    return {
      valid: false,
      hostname: trimmedHost,
      mode: 'invalid_host',
      subdomain: null,
      isLoopback: false,
      forgedProxyHeaderDetected: false
    };
  }

  // Strip optional :port (handling bracketed IPv6 [::1]:5000 cleanly)
  let hostname = trimmedHost.toLowerCase();
  if (hostname.startsWith('[')) {
    const closeIdx = hostname.indexOf(']');
    if (closeIdx === -1) {
      return {
        valid: false,
        hostname,
        mode: 'invalid_host',
        subdomain: null,
        isLoopback: false,
        forgedProxyHeaderDetected: false
      };
    }
    hostname = hostname.slice(1, closeIdx);
  } else {
    const colonCount = (hostname.match(/:/g) || []).length;
    if (colonCount > 1) {
      return {
        valid: false,
        hostname,
        mode: 'invalid_host',
        subdomain: null,
        isLoopback: false,
        forgedProxyHeaderDetected: false
      };
    }
    if (colonCount === 1) {
      const [h, p] = hostname.split(':');
      if (!/^\d{1,5}$/.test(p)) {
        return {
          valid: false,
          hostname,
          mode: 'invalid_host',
          subdomain: null,
          isLoopback: false,
          forgedProxyHeaderDetected: false
        };
      }
      hostname = h;
    }
  }

  // Strip trailing dot only if valid FQDN
  hostname = hostname.replace(/\.$/, '');

  // Detect conflicting/forged X-Forwarded-Host header (we NEVER allow X-Forwarded-Host to override Host)
  let forgedProxyHeaderDetected = false;
  if (rawXfhHeader) {
    const xfhStr = Array.isArray(rawXfhHeader) ? rawXfhHeader.join(',') : String(rawXfhHeader);
    const xfhNorm = xfhStr.trim().toLowerCase().split(':')[0].replace(/\.$/, '');
    if (xfhNorm && xfhNorm !== hostname) {
      forgedProxyHeaderDetected = true;
    }
  }

  // Allow loopback IPv6/IPv4 and localhost for local dev & reverse-proxy health checks
  if (hostname === '::1' || hostname === '127.0.0.1' || hostname === 'localhost') {
    return {
      valid: true,
      hostname,
      mode: 'main_domain',
      subdomain: null,
      isLoopback: true,
      forgedProxyHeaderDetected
    };
  }

  // Direct IPv4 (e.g., internal health probe) -> treat as main_domain only if valid IPv4
  if (IPV4_REGEX.test(hostname)) {
    return {
      valid: true,
      hostname,
      mode: 'main_domain',
      subdomain: null,
      isLoopback: hostname.startsWith('127.'),
      forgedProxyHeaderDetected
    };
  }

  // Strict RFC 1123 hostname validation
  if (!hostname || hostname.length > 253 || hostname.includes('..') || !VALID_HOSTNAME_REGEX.test(hostname)) {
    return {
      valid: false,
      hostname,
      mode: 'invalid_host',
      subdomain: null,
      isLoopback: false,
      forgedProxyHeaderDetected
    };
  }

  // Check primary domain (e.g., novaleadnexa.in, www.novaleadnexa.in, <branch>.novaleadnexa.in)
  if (hostname === PRIMARY_APP_DOMAIN || hostname === `www.${PRIMARY_APP_DOMAIN}`) {
    return {
      valid: true,
      hostname,
      mode: 'main_domain',
      subdomain: null,
      isLoopback: false,
      forgedProxyHeaderDetected
    };
  }

  const rootSuffix = `.${PRIMARY_APP_DOMAIN}`;
  if (hostname.endsWith(rootSuffix)) {
    const prefix = hostname.slice(0, -rootSuffix.length);
    // Reject multi-level nested subdomains (e.g. a.b.novaleadnexa.in)
    if (!prefix || prefix.includes('.') || !SUBDOMAIN_LABEL_REGEX.test(prefix)) {
      return {
        valid: false,
        hostname,
        mode: 'invalid_host',
        subdomain: null,
        isLoopback: false,
        forgedProxyHeaderDetected
      };
    }
    return {
      valid: true,
      hostname,
      mode: 'branch_subdomain',
      subdomain: prefix,
      isLoopback: false,
      forgedProxyHeaderDetected
    };
  }

  // Local dev/test convenience: <branch>.localhost or <branch>.lvh.me (NEVER active for external domains)
  if (process.env.NODE_ENV !== 'production') {
    for (const devRoot of ['.localhost', '.lvh.me']) {
      if (hostname.endsWith(devRoot)) {
        const prefix = hostname.slice(0, -devRoot.length);
        if (prefix && !prefix.includes('.') && SUBDOMAIN_LABEL_REGEX.test(prefix)) {
          if (prefix === 'www') {
            return {
              valid: true,
              hostname,
              mode: 'main_domain',
              subdomain: null,
              isLoopback: true,
              forgedProxyHeaderDetected
            };
          }
          return {
            valid: true,
            hostname,
            mode: 'branch_subdomain',
            subdomain: prefix,
            isLoopback: true,
            forgedProxyHeaderDetected
          };
        }
      }
    }
  }

  return {
    valid: false,
    hostname,
    mode: 'invalid_host',
    subdomain: null,
    isLoopback: false,
    forgedProxyHeaderDetected
  };
};

export interface ResolvedBranchHost {
  status: 'main_domain' | 'active_branch' | 'disabled_branch' | 'unknown_subdomain' | 'invalid_host';
  hostname: string;
  subdomain: string | null;
  isLoopback: boolean;
  forgedProxyHeaderDetected: boolean;
  branch: {
    id: string;
    organizationId: string;
    name: string;
    code: string;
    subdomain: string;
    isMainBranch: boolean;
    isActive: boolean;
    organizationName?: string;
  } | null;
}

export const invalidateBranchHostCache = (subdomain?: string | null): void => {
  if (subdomain) {
    serverCache.delete(`branch:host:${String(subdomain).trim().toLowerCase()}`);
  } else {
    serverCache.invalidatePattern('branch:host:');
  }
};

export const resolveRequestBranchHost = async (req: Request): Promise<ResolvedBranchHost> => {
  const parsed = parseTrustedRequestHost(req);
  if (!parsed.valid || parsed.mode === 'invalid_host') {
    return {
      status: 'invalid_host',
      hostname: parsed.hostname,
      subdomain: null,
      isLoopback: parsed.isLoopback,
      forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
      branch: null
    };
  }

  if (parsed.mode === 'main_domain' || !parsed.subdomain) {
    return {
      status: 'main_domain',
      hostname: parsed.hostname,
      subdomain: null,
      isLoopback: parsed.isLoopback,
      forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
      branch: null
    };
  }

  const sub = parsed.subdomain;
  if (RESERVED_BRANCH_SUBDOMAINS.has(sub)) {
    return {
      status: 'unknown_subdomain',
      hostname: parsed.hostname,
      subdomain: sub,
      isLoopback: parsed.isLoopback,
      forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
      branch: null
    };
  }

  const cacheKey = `branch:host:${sub}`;
  let cached = serverCache.get<{
    found: boolean;
    branch: ResolvedBranchHost['branch'];
  }>(cacheKey);

  if (!cached) {
    const dbBranch = await Branch.findOne({ subdomain: sub })
      .select('_id organizationId name code subdomain isMainBranch isActive')
      .lean();
    if (!dbBranch) {
      cached = { found: false, branch: null };
    } else {
      const org = await Organization.findById(dbBranch.organizationId).select('_id name').lean();
      cached = {
        found: true,
        branch: {
          id: String(dbBranch._id || dbBranch.id),
          organizationId: String(dbBranch.organizationId),
          name: String(dbBranch.name),
          code: String(dbBranch.code),
          subdomain: String(dbBranch.subdomain || sub),
          isMainBranch: Boolean(dbBranch.isMainBranch),
          isActive: dbBranch.isActive !== false,
          organizationName: org?.name ? String(org.name) : undefined
        }
      };
    }
    serverCache.set(cacheKey, cached, 30);
  }

  if (!cached.found || !cached.branch) {
    return {
      status: 'unknown_subdomain',
      hostname: parsed.hostname,
      subdomain: sub,
      isLoopback: parsed.isLoopback,
      forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
      branch: null
    };
  }

  if (!cached.branch.isActive) {
    return {
      status: 'disabled_branch',
      hostname: parsed.hostname,
      subdomain: sub,
      isLoopback: parsed.isLoopback,
      forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
      branch: cached.branch
    };
  }

  return {
    status: 'active_branch',
    hostname: parsed.hostname,
    subdomain: sub,
    isLoopback: parsed.isLoopback,
    forgedProxyHeaderDetected: parsed.forgedProxyHeaderDetected,
    branch: cached.branch
  };
};

export interface HostAccessCheckResult {
  allowed: boolean;
  status: number;
  code?: string;
  error?: string;
  expectedUrl?: string;
}

/**
 * Authoritatively enforces hostname-to-branch access policy for both login and protected API requests.
 * Policy:
 *  - invalid_host -> 400
 *  - unknown_subdomain -> 404
 *  - disabled_branch -> 403
 *  - active_branch:
 *      - Different organization -> 403
 *      - Designated Main Admin (same org) -> ALLOWED
 *      - Branch Admin / Employee -> ALLOWED ONLY if user.branchId === host.branch.id, else 403
 *  - main_domain (novaleadnexa.in):
 *      - Main Admin / legacy org admin -> ALLOWED
 *      - Main Branch users -> ALLOWED
 *      - Non-Main-Branch user whose branch has a configured subdomain (when accessing non-loopback main domain) -> 403 with redirect guidance
 */
export const enforceHostBranchAccess = async (
  hostRes: ResolvedBranchHost,
  user: {
    organizationId: string;
    branchId: string | null;
    isMainAdmin: boolean;
    canAccessAllBranches: boolean;
  }
): Promise<HostAccessCheckResult> => {
  if (hostRes.status === 'invalid_host') {
    return {
      allowed: false,
      status: 400,
      code: 'INVALID_HOSTNAME',
      error: 'Invalid or untrusted request hostname.'
    };
  }

  if (hostRes.status === 'unknown_subdomain') {
    return {
      allowed: false,
      status: 404,
      code: 'UNKNOWN_BRANCH_SUBDOMAIN',
      error: 'This branch portal does not exist or is not configured.'
    };
  }

  if (hostRes.status === 'disabled_branch') {
    return {
      allowed: false,
      status: 403,
      code: 'BRANCH_PORTAL_DISABLED',
      error: 'This branch portal is currently disabled. Contact your Organization Main Admin.'
    };
  }

  if (hostRes.status === 'active_branch' && hostRes.branch) {
    if (String(user.organizationId) !== String(hostRes.branch.organizationId)) {
      return {
        allowed: false,
        status: 403,
        code: 'CROSS_ORG_BRANCH_HOST',
        error: 'Access denied: This branch portal belongs to another organization.'
      };
    }

    if (user.isMainAdmin || user.canAccessAllBranches) {
      return { allowed: true, status: 200 };
    }

    if (!user.branchId || String(user.branchId) !== String(hostRes.branch.id)) {
      return {
        allowed: false,
        status: 403,
        code: 'BRANCH_HOST_MISMATCH',
        error: 'Access denied: You can only access your assigned branch portal.'
      };
    }

    return { allowed: true, status: 200 };
  }

  // main_domain (novaleadnexa.in / www.novaleadnexa.in / localhost)
  if (user.isMainAdmin || user.canAccessAllBranches) {
    return { allowed: true, status: 200 };
  }

  // On the real primary root domain (not loopback localhost/127.0.0.1), if a non-Main-Branch user
  // belongs to a branch with a configured dedicated subdomain, restrict them to their branch subdomain.
  if (!hostRes.isLoopback && user.branchId) {
    const userBranch = await Branch.findOne({ _id: user.branchId, organizationId: user.organizationId })
      .select('_id isMainBranch isActive subdomain')
      .lean();
    if (userBranch && userBranch.isActive === false) {
      return {
        allowed: false,
        status: 403,
        code: 'BRANCH_DISABLED',
        error: 'Your assigned branch is currently inactive. Contact your Organization Main Admin.'
      };
    }
    if (userBranch && !userBranch.isMainBranch && userBranch.subdomain) {
      const expectedUrl = buildBranchPortalUrl(userBranch.subdomain, false);
      return {
        allowed: false,
        status: 403,
        code: 'USE_ASSIGNED_BRANCH_SUBDOMAIN',
        error: `Please sign in through your assigned branch portal: ${expectedUrl}`,
        expectedUrl
      };
    }
  }

  return { allowed: true, status: 200 };
};
