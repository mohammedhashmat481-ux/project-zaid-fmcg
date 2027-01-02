import axios from 'axios';
import { useBranchStore } from '../store/branchStore';

const getApiBaseUrl = (): string => {
  const envUrl = import.meta.env.VITE_API_URL;

  if (typeof window !== 'undefined') {
    const { hostname } = window.location;
    const isLocal = hostname === 'localhost' || hostname === '127.0.0.1';

    if (!isLocal) {
      // 1. If explicitly relative (e.g. '/api/v1'), return as-is for same-origin proxying
      if (envUrl && envUrl.startsWith('/')) {
        return envUrl;
      }
      // 2. If envUrl was compiled with novaleadnexa.in (with or without www),
      // force relative /api/v1 so it matches the current page origin and bypasses CSP/CORS blocking
      if (envUrl && (envUrl.includes('novaleadnexa.in') || envUrl.includes(hostname))) {
        return '/api/v1';
      }
      // 3. Fallback for remote production deployments: relative /api/v1
      return '/api/v1';
    }
  }

  // Local development fallback
  if (envUrl) {
    return envUrl;
  }
  return 'http://localhost:5000/api/v1';
};

const API_BASE_URL = getApiBaseUrl();

export const getFileBaseUrl = (): string => {
  if (import.meta.env.VITE_FILE_BASE_URL) {
    return import.meta.env.VITE_FILE_BASE_URL.replace(/\/+$/, '');
  }
  try {
    const parsed = new URL(API_BASE_URL, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5000');
    return parsed.origin;
  } catch (e) {
    return typeof window !== 'undefined' ? window.location.origin : '';
  }
};

export const FILE_BASE_URL = getFileBaseUrl();

export const resolveFileUrl = (url?: string | null): string => {
  if (!url || typeof url !== 'string') return '';
  if (url.startsWith('data:') || url.startsWith('blob:')) return url;

  // Always strip accidental localhost:5000 or 127.0.0.1:5000 prefixes
  const clean = url.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, '');

  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return clean;
  }

  const normalized = clean.startsWith('/') ? clean : `/${clean}`;
  const base = getFileBaseUrl();
  return base ? `${base}${normalized}` : normalized;
};

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json'
  }
});

// Request Interceptor: Attach JWT token and Tenant ID
api.interceptors.request.use(
  (config) => {
    // 1. Inject access token
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }

    // 2. Inject tenant ID context
    const tenantId = localStorage.getItem('tenantId');
    if (tenantId && tenantId !== 'undefined' && tenantId !== 'null') {
      config.headers['x-tenant-id'] = tenantId;
    }

    // 3. Propagate Main Admin's selected branch context cleanly to branch-scoped CRM APIs
    //    (Backend independently enforces authorization for every request; non-Main-Admins never send override)
    try {
      const { context: branchCtx, selectedBranchId } = useBranchStore.getState();
      if (branchCtx?.canAccessAllBranches && selectedBranchId && selectedBranchId !== 'ALL') {
        const rawUrl = String(config.url || '');
        const cleanPath = rawUrl.split('?')[0].toLowerCase();
        const method = String(config.method || 'get').toLowerCase();

        const isOrgWideMasterOrConfig =
          cleanPath.startsWith('/branches') ||
          cleanPath.startsWith('/auth/me') ||
          cleanPath.startsWith('/auth/roles') ||
          cleanPath.startsWith('/auth/login') ||
          cleanPath.startsWith('/auth/refresh') ||
          cleanPath.startsWith('/auth/logout') ||
          cleanPath.startsWith('/modules') ||
          cleanPath.startsWith('/statuses') ||
          cleanPath.startsWith('/tenants') ||
          cleanPath.startsWith('/workflows') ||
          cleanPath.startsWith('/reports/branch-comparison') ||
          cleanPath.startsWith('/records/departments') ||
          cleanPath.startsWith('/records/products') ||
          cleanPath.startsWith('/records/bankmasters') ||
          cleanPath.startsWith('/records/bankingpartners') ||
          cleanPath.startsWith('/records/campaigns/statuses');

        const isBranchScopedApi =
          !isOrgWideMasterOrConfig &&
          (cleanPath.startsWith('/dashboard/') ||
            cleanPath.startsWith('/records/') ||
            cleanPath.startsWith('/reports/') ||
            cleanPath.startsWith('/search') ||
            cleanPath.startsWith('/documents') ||
            cleanPath.startsWith('/audit') ||
            cleanPath.startsWith('/notifications') ||
            cleanPath.startsWith('/auth/users'));

        if (isBranchScopedApi) {
          if (method === 'get' && !rawUrl.includes('branchId=')) {
            const existingParams = config.params && typeof config.params === 'object' ? config.params : {};
            if (existingParams.branchId === undefined) {
              config.params = { ...existingParams, branchId: selectedBranchId };
            }
          } else if (
            method === 'post' &&
            (cleanPath.startsWith('/records/') || cleanPath.startsWith('/notifications/test')) &&
            config.data &&
            typeof config.data === 'object' &&
            !(config.data instanceof FormData) &&
            config.data.branchId === undefined
          ) {
            config.data = { ...config.data, branchId: selectedBranchId };
          }
        }
      }
    } catch {
      // Never block requests if store isn't initialized yet
    }

    return config;
  },
  (error) => Promise.reject(error)
);

// Single-flight refresh token mutex to prevent 100+ refresh storms
let refreshPromise: Promise<string | null> | null = null;

const refreshAuthToken = async (): Promise<string | null> => {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const refreshToken = localStorage.getItem('refreshToken');
      if (!refreshToken) return null;

      const res = await axios.post(`${API_BASE_URL}/auth/refresh`, { refreshToken });
      const newToken = res.data?.token;
      if (res.data?.refreshToken) {
        localStorage.setItem('refreshToken', res.data.refreshToken);
      }
      if (newToken) {
        localStorage.setItem('token', newToken);
        return newToken;
      }
      return null;
    } catch (e) {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

// Response Interceptor: Handle Token Expiration (MFA or 401)
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Do not attempt refresh on the refresh endpoint itself
    if (originalRequest?.url?.includes('/auth/refresh')) {
      return Promise.reject(error);
    }

    if (error.response?.status === 401 && !originalRequest._retry) {
      originalRequest._retry = true;
      const newToken = await refreshAuthToken();

      if (newToken) {
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } else {
        // No refresh token or refresh failed, clear credentials and redirect to login
        localStorage.removeItem('token');
        localStorage.removeItem('refreshToken');
        localStorage.removeItem('user');
        localStorage.removeItem('tenantId');
        if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
          window.location.href = '/login';
        }
      }
    } else if (
      error.response?.status === 404 && originalRequest?.url?.includes('/auth/me')
    ) {
      // User/role/tenant context invalid - log out
      localStorage.removeItem('token');
      localStorage.removeItem('refreshToken');
      localStorage.removeItem('user');
      localStorage.removeItem('tenantId');
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }

    return Promise.reject(error);
  }
);

export default api;
export { API_BASE_URL };
