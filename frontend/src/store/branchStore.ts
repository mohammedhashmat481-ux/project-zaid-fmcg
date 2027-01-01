import { create } from 'zustand';
import api from '../services/api';

export interface BranchSummaryItem {
  _id: string;
  id?: string;
  name: string;
  code: string;
  subdomain?: string | null;
  branchUrl?: string;
  isMainBranch: boolean;
  isActive: boolean;
  city?: string;
  state?: string;
  branchAdmin?: { id: string; name: string; email: string } | null;
  employeeCount?: number;
  userCount?: number;
  recordCount?: number;
}

export interface AuthoritativeBranchContext {
  organizationId: string;
  maxBranches: number;
  activeBranchCount: number;
  totalBranchCount: number;
  mainAdminUserId: string | null;
  isMainAdmin: boolean;
  isBranchAdmin: boolean;
  canAccessAllBranches: boolean;
  branchId: string | null;
  branchRole: 'MAIN_ADMIN' | 'BRANCH_ADMIN' | 'EMPLOYEE';
  primaryDomain?: string;
  hostMode?: string;
  hostBranchId?: string | null;
  hostBranchSubdomain?: string | null;
  hostBranchName?: string | null;
}

interface BranchState {
  context: AuthoritativeBranchContext | null;
  branches: BranchSummaryItem[];
  /**
   * For Main Admin: 'ALL' or a validated active branchId.
   * For Branch Admin / Employee: strictly locked to their assigned context.branchId (or 'ALL' if legacy single-branch org with 0 branches).
   */
  selectedBranchId: string;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  loadBranchContext: () => Promise<void>;
  setSelectedBranchId: (branchId: string) => void;
  getSelectedBranchName: () => string;
  reset: () => void;
}

const storageKeyForOrg = (orgId: string) => `inkcrm_selected_branch_${orgId}`;

let inFlightLoad: Promise<void> | null = null;

export const useBranchStore = create<BranchState>((set, get) => ({
  context: null,
  branches: [],
  selectedBranchId: 'ALL',
  loading: false,
  loaded: false,
  error: null,

  loadBranchContext: async () => {
    const token = localStorage.getItem('token');
    if (!token) return;
    if (inFlightLoad) return inFlightLoad;

    inFlightLoad = (async () => {
      set({ loading: true, error: null });
      try {
        const [ctxRes, listRes] = await Promise.all([
          api.get('/branches/context'),
          api.get('/branches').catch(() => ({ data: { branches: [] } }))
        ]);

        const ctx: AuthoritativeBranchContext | null = ctxRes.data || null;
        const rawBranches: BranchSummaryItem[] = Array.isArray(listRes.data?.branches)
          ? listRes.data.branches
          : [];

        if (!ctx) {
          set({ context: null, branches: [], selectedBranchId: 'ALL', loading: false, loaded: true });
          return;
        }

        const activeBranches = rawBranches.filter((b) => b.isActive !== false);
        let nextSelected = 'ALL';

        if (ctx.canAccessAllBranches) {
          // Restore Main Admin's previously selected branch ONLY if it still exists and is active.
          // If no selection is saved yet and Main Admin opened a specific branch subdomain, default to that host branch.
          const saved =
            typeof sessionStorage !== 'undefined'
              ? sessionStorage.getItem(storageKeyForOrg(ctx.organizationId))
              : null;
          if (saved && saved !== 'ALL' && activeBranches.some((b) => String(b._id) === saved)) {
            nextSelected = saved;
          } else if (!saved && ctx.hostBranchId && activeBranches.some((b) => String(b._id) === String(ctx.hostBranchId))) {
            nextSelected = String(ctx.hostBranchId);
          } else {
            nextSelected = 'ALL';
            if (typeof sessionStorage !== 'undefined') {
              sessionStorage.setItem(storageKeyForOrg(ctx.organizationId), 'ALL');
            }
          }
        } else {
          // Branch Admin & Employees are ALWAYS strictly locked to their assigned branch
          nextSelected = ctx.branchId ? String(ctx.branchId) : 'ALL';
        }

        set({
          context: ctx,
          branches: rawBranches,
          selectedBranchId: nextSelected,
          loading: false,
          loaded: true,
          error: null
        });
      } catch (err: any) {
        set({
          loading: false,
          loaded: true,
          error: err?.response?.data?.error || 'Failed to load branch context.'
        });
      } finally {
        inFlightLoad = null;
      }
    })();

    return inFlightLoad;
  },

  setSelectedBranchId: (branchId: string) => {
    const state = get();
    // Strictly prevent non-Main-Admin users from changing branch context
    if (!state.context?.canAccessAllBranches) {
      return;
    }

    const clean = String(branchId || 'ALL').trim();
    const isAll = !clean || clean.toUpperCase() === 'ALL';
    if (!isAll) {
      const target = state.branches.find((b) => String(b._id) === clean && b.isActive !== false);
      if (!target) {
        return;
      }
    }

    const finalValue = isAll ? 'ALL' : clean;
    if (finalValue === state.selectedBranchId) return;

    if (typeof sessionStorage !== 'undefined' && state.context.organizationId) {
      sessionStorage.setItem(storageKeyForOrg(state.context.organizationId), finalValue);
    }
    try {
      localStorage.removeItem('INKCRM_QUERY_OFFLINE_CACHE');
    } catch {}

    set({ selectedBranchId: finalValue });
  },

  getSelectedBranchName: () => {
    const { context, branches, selectedBranchId } = get();
    if (!context) return '';
    if (context.canAccessAllBranches) {
      if (!selectedBranchId || selectedBranchId === 'ALL') {
        return 'All Branches';
      }
      const match = branches.find((b) => String(b._id) === selectedBranchId);
      return match ? match.name : 'All Branches';
    }
    if (context.branchId) {
      const match = branches.find((b) => String(b._id) === String(context.branchId));
      return match ? match.name : 'Assigned Branch';
    }
    return '';
  },

  reset: () => {
    inFlightLoad = null;
    set({
      context: null,
      branches: [],
      selectedBranchId: 'ALL',
      loading: false,
      loaded: false,
      error: null
    });
  }
}));
