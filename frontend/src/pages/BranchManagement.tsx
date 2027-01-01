import React, { useEffect, useState, useCallback } from 'react';
import * as Icons from 'lucide-react';
import api from '../services/api';
import { useToastStore } from '../store/toastStore';
import { useAuthStore } from '../store/authStore';
import { useBranchStore } from '../store/branchStore';

interface BranchItem {
  _id: string;
  id?: string;
  name: string;
  code: string;
  subdomain?: string | null;
  branchUrl?: string;
  isMainBranch: boolean;
  isActive: boolean;
  address?: string;
  city?: string;
  state?: string;
  phone?: string;
  email?: string;
  branchAdminId?: string | { _id: string; firstName?: string; lastName?: string; email?: string } | null;
  branchAdmin?: { id: string; name: string; email: string } | null;
  employeeCount?: number;
  userCount?: number;
  recordCount?: number;
}

interface BranchContextPayload {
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
}

interface OrgUserOption {
  _id: string;
  firstName: string;
  lastName: string;
  email: string;
  branchId?: string | { _id: string; name?: string } | null;
  branchRole?: string | null;
  isActive?: boolean;
}

export default function BranchManagement() {
  const { showToast } = useToastStore();
  const { fetchProfile } = useAuthStore();
  const syncHeaderBranchStore = useBranchStore((s) => s.loadBranchContext);

  const [loading, setLoading] = useState(true);
  const [context, setContext] = useState<BranchContextPayload | null>(null);
  const [branches, setBranches] = useState<BranchItem[]>([]);
  const [users, setUsers] = useState<OrgUserOption[]>([]);
  const [comparisonData, setComparisonData] = useState<any | null>(null);

  // Modals
  const [showBranchModal, setShowBranchModal] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchItem | null>(null);
  const [branchForm, setBranchForm] = useState({
    name: '',
    code: '',
    subdomain: '',
    address: '',
    city: '',
    state: '',
    phone: '',
    email: '',
    isMainBranch: false
  });
  const [subdomainStatus, setSubdomainStatus] = useState<{
    checking: boolean;
    valid: boolean;
    available: boolean;
    error?: string;
    branchUrl?: string;
  }>({ checking: false, valid: true, available: true });
  const [savingBranch, setSavingBranch] = useState(false);

  const [showLimitModal, setShowLimitModal] = useState(false);
  const [newLimitValue, setNewLimitValue] = useState('10');
  const [savingLimit, setSavingLimit] = useState(false);

  const [showMainAdminModal, setShowMainAdminModal] = useState(false);
  const [selectedMainAdminId, setSelectedMainAdminId] = useState('');
  const [savingMainAdmin, setSavingMainAdmin] = useState(false);

  const [adminTargetBranch, setAdminTargetBranch] = useState<BranchItem | null>(null);
  const [selectedBranchAdminId, setSelectedBranchAdminId] = useState('');
  const [savingBranchAdmin, setSavingBranchAdmin] = useState(false);

  const [empTargetBranch, setEmpTargetBranch] = useState<BranchItem | null>(null);
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
  const [savingEmployees, setSavingEmployees] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ctxRes, listRes] = await Promise.all([
        api.get('/branches/context'),
        api.get('/branches')
      ]);
      const ctxData: BranchContextPayload = ctxRes.data;
      setContext(ctxData);
      setBranches(Array.isArray(listRes.data?.branches) ? listRes.data.branches : []);
      setNewLimitValue(String(ctxData.maxBranches || 10));

      if (ctxData.canAccessAllBranches) {
        const [usersRes, compRes] = await Promise.all([
          api.get('/auth/users', { params: { branchId: 'ALL' } }).catch(() => ({ data: [] })),
          api.get('/reports/branch-comparison').catch(() => ({ data: null }))
        ]);
        const rawUsers = Array.isArray(usersRes.data) ? usersRes.data : (usersRes.data?.users || []);
        setUsers(rawUsers);
        setComparisonData(compRes.data || null);
      } else {
        setComparisonData(null);
      }
      // Keep header branch selector synchronized whenever BranchManagement reloads
      syncHeaderBranchStore().catch(() => {});
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to load branch configuration.', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const canManageOrg = Boolean(context?.canAccessAllBranches);
  const primaryDomain = context?.primaryDomain || 'novaleadnexa.in';
  const hasMainBranch = branches.some((b) => b.isMainBranch);
  const designatedMainAdminUser = users.find((u) => String(u._id) === String(context?.mainAdminUserId || ''));

  useEffect(() => {
    if (!showBranchModal || !canManageOrg) return;
    const raw = branchForm.subdomain.trim().toLowerCase();
    if (!raw) {
      setSubdomainStatus({ checking: false, valid: true, available: true, branchUrl: `https://${primaryDomain}` });
      return;
    }
    let cancelled = false;
    setSubdomainStatus((prev) => ({ ...prev, checking: true, error: undefined }));
    const timer = setTimeout(async () => {
      try {
        const res = await api.get('/branches/check-subdomain', {
          params: { subdomain: raw, ...(editingBranch ? { excludeBranchId: editingBranch._id } : {}) }
        });
        if (!cancelled) {
          setSubdomainStatus({
            checking: false,
            valid: Boolean(res.data?.valid),
            available: Boolean(res.data?.available),
            error: res.data?.error,
            branchUrl: res.data?.branchUrl
          });
        }
      } catch {
        if (!cancelled) {
          setSubdomainStatus({ checking: false, valid: false, available: false, error: 'Could not verify subdomain availability.' });
        }
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [branchForm.subdomain, showBranchModal, editingBranch, canManageOrg, primaryDomain]);

  const openCreateBranch = () => {
    setEditingBranch(null);
    setBranchForm({
      name: '',
      code: '',
      subdomain: '',
      address: '',
      city: '',
      state: '',
      phone: '',
      email: '',
      isMainBranch: !hasMainBranch
    });
    setSubdomainStatus({ checking: false, valid: true, available: true, branchUrl: `https://${primaryDomain}` });
    setShowBranchModal(true);
  };

  const openEditBranch = (branch: BranchItem) => {
    setEditingBranch(branch);
    setBranchForm({
      name: branch.name || '',
      code: branch.code || '',
      subdomain: branch.subdomain || '',
      address: branch.address || '',
      city: branch.city || '',
      state: branch.state || '',
      phone: branch.phone || '',
      email: branch.email || '',
      isMainBranch: Boolean(branch.isMainBranch)
    });
    setSubdomainStatus({
      checking: false,
      valid: true,
      available: true,
      branchUrl: branch.branchUrl || (branch.subdomain ? `https://${branch.subdomain}.${primaryDomain}` : `https://${primaryDomain}`)
    });
    setShowBranchModal(true);
  };

  const handleSaveBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!branchForm.name.trim()) {
      showToast('Branch name is required.', 'warning');
      return;
    }
    if (branchForm.subdomain.trim() && (!subdomainStatus.valid || !subdomainStatus.available)) {
      showToast(subdomainStatus.error || 'Please enter a valid, available subdomain.', 'warning');
      return;
    }
    setSavingBranch(true);
    try {
      if (editingBranch) {
        await api.put(`/branches/${editingBranch._id}`, {
          name: branchForm.name.trim(),
          code: branchForm.code.trim(),
          subdomain: branchForm.subdomain.trim().toLowerCase() || null,
          address: branchForm.address.trim(),
          city: branchForm.city.trim(),
          state: branchForm.state.trim(),
          phone: branchForm.phone.trim(),
          email: branchForm.email.trim()
        });
        showToast('Branch updated successfully.', 'success');
      } else {
        await api.post('/branches', {
          name: branchForm.name.trim(),
          code: branchForm.code.trim() || undefined,
          subdomain: branchForm.subdomain.trim().toLowerCase() || null,
          address: branchForm.address.trim(),
          city: branchForm.city.trim(),
          state: branchForm.state.trim(),
          phone: branchForm.phone.trim(),
          email: branchForm.email.trim(),
          isMainBranch: branchForm.isMainBranch
        });
        showToast('Branch created successfully.', 'success');
      }
      setShowBranchModal(false);
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to save branch.', 'error');
    } finally {
      setSavingBranch(false);
    }
  };

  const handleToggleActive = async (branch: BranchItem) => {
    try {
      await api.put(`/branches/${branch._id}`, { isActive: !branch.isActive });
      showToast(branch.isActive ? 'Branch deactivated.' : 'Branch reactivated.', 'success');
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to update branch status.', 'error');
    }
  };

  const handleUpdateLimit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(newLimitValue, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
      showToast('Branch limit must be a whole number between 1 and 1000.', 'warning');
      return;
    }
    setSavingLimit(true);
    try {
      await api.put('/branches/settings/limit', { maxBranches: parsed });
      showToast(`Branch limit updated to ${parsed}.`, 'success');
      setShowLimitModal(false);
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to update branch limit.', 'error');
    } finally {
      setSavingLimit(false);
    }
  };

  const handleDesignateMainAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMainAdminId) {
      showToast('Please select a user to designate as Main Admin.', 'warning');
      return;
    }
    setSavingMainAdmin(true);
    try {
      await api.post('/branches/designate-main-admin', { userId: selectedMainAdminId });
      showToast('Organization Main Admin updated successfully.', 'success');
      setShowMainAdminModal(false);
      await fetchProfile();
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to designate Main Admin.', 'error');
    } finally {
      setSavingMainAdmin(false);
    }
  };

  const openAssignBranchAdmin = (branch: BranchItem) => {
    setAdminTargetBranch(branch);
    const currentAdminId =
      branch.branchAdmin?.id ||
      (typeof branch.branchAdminId === 'object' && branch.branchAdminId ? branch.branchAdminId._id : String(branch.branchAdminId || ''));
    setSelectedBranchAdminId(currentAdminId || '');
  };

  const handleAssignBranchAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminTargetBranch) return;
    setSavingBranchAdmin(true);
    try {
      await api.put(`/branches/${adminTargetBranch._id}/admin`, {
        userId: selectedBranchAdminId || null
      });
      showToast(selectedBranchAdminId ? 'Branch Admin assigned successfully.' : 'Branch Admin unassigned.', 'success');
      setAdminTargetBranch(null);
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to assign Branch Admin.', 'error');
    } finally {
      setSavingBranchAdmin(false);
    }
  };

  const openAssignEmployees = (branch: BranchItem) => {
    setEmpTargetBranch(branch);
    const assigned = users
      .filter((u) => {
        const ub = typeof u.branchId === 'object' && u.branchId ? u.branchId._id : u.branchId;
        return String(ub || '') === String(branch._id) && u.branchRole !== 'MAIN_ADMIN' && u.branchRole !== 'BRANCH_ADMIN';
      })
      .map((u) => String(u._id));
    setSelectedEmployeeIds(assigned);
  };

  const toggleEmployeeSelection = (uid: string) => {
    setSelectedEmployeeIds((prev) => (prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]));
  };

  const handleAssignEmployees = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!empTargetBranch) return;
    if (selectedEmployeeIds.length === 0) {
      showToast('Select at least one employee to assign to this branch.', 'warning');
      return;
    }
    setSavingEmployees(true);
    try {
      await api.put(`/branches/${empTargetBranch._id}/employees`, {
        userIds: selectedEmployeeIds
      });
      showToast(`Assigned ${selectedEmployeeIds.length} employee(s) to ${empTargetBranch.name}.`, 'success');
      setEmpTargetBranch(null);
      await loadData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to assign employees.', 'error');
    } finally {
      setSavingEmployees(false);
    }
  };

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center min-h-[320px]">
        <div className="flex flex-col items-center gap-2.5 text-content-muted">
          <Icons.Loader2 className="w-6 h-6 animate-spin text-brand" />
          <span className="text-xs font-semibold">Loading branch workspace...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-7xl mx-auto">
      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-content-primary flex items-center gap-2">
            <Icons.GitBranch className="w-5 h-5 text-brand" />
            Branch Management
          </h1>
          <p className="text-xs text-content-muted mt-0.5">
            {canManageOrg
              ? 'Manage organization branches, Branch Admins, employee branch ownership, and configurable branch capacity.'
              : 'View your assigned branch details and operational scope.'}
          </p>
        </div>

        {canManageOrg && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelectedMainAdminId(context?.mainAdminUserId || '');
                setShowMainAdminModal(true);
              }}
              className="px-3 py-2 text-xs font-semibold rounded-control border border-border-subtle bg-surface-card hover:bg-surface-page text-content-primary flex items-center gap-1.5 cursor-pointer"
            >
              <Icons.Crown className="w-3.5 h-3.5 text-amber-500" />
              {context?.mainAdminUserId ? 'Transfer Main Admin' : 'Designate Main Admin'}
            </button>
            <button
              type="button"
              onClick={() => setShowLimitModal(true)}
              className="px-3 py-2 text-xs font-semibold rounded-control border border-border-subtle bg-surface-card hover:bg-surface-page text-content-primary flex items-center gap-1.5 cursor-pointer"
            >
              <Icons.SlidersHorizontal className="w-3.5 h-3.5 text-brand" />
              Branch Limit ({context?.maxBranches ?? 10})
            </button>
            <button
              type="button"
              onClick={openCreateBranch}
              disabled={(context?.activeBranchCount ?? 0) >= (context?.maxBranches ?? 10)}
              className="px-3.5 py-2 text-xs font-semibold rounded-control bg-brand hover:bg-brand-dark text-white flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-xs"
            >
              <Icons.Plus className="w-3.5 h-3.5" />
              New Branch
            </button>
          </div>
        )}
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-surface-card border border-border-subtle rounded-card p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-content-muted">Active Branches</p>
          <p className="text-2xl font-bold text-content-primary mt-1 tabular-nums">
            {context?.activeBranchCount ?? 0}
            <span className="text-sm font-medium text-content-muted"> / {context?.maxBranches ?? 10}</span>
          </p>
          <p className="text-[11px] text-content-muted mt-1">Configurable organization branch limit</p>
        </div>

        <div className="bg-surface-card border border-border-subtle rounded-card p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-content-muted">Main Branch</p>
          <p className="text-sm font-bold text-content-primary mt-1.5 truncate">
            {branches.find((b) => b.isMainBranch)?.name || 'Not Created Yet'}
          </p>
          <p className="text-[11px] text-content-muted mt-1">
            {hasMainBranch ? 'Established primary branch' : 'Create Main Branch first'}
          </p>
        </div>

        <div className="bg-surface-card border border-border-subtle rounded-card p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-content-muted">Organization Main Admin</p>
          <p className="text-sm font-bold text-content-primary mt-1.5 truncate">
            {designatedMainAdminUser
              ? `${designatedMainAdminUser.firstName || ''} ${designatedMainAdminUser.lastName || ''}`.trim() || designatedMainAdminUser.email
              : (context?.mainAdminUserId ? 'Designated' : 'Not Designated')}
          </p>
          <p className="text-[11px] text-content-muted mt-1">Exactly one active Main Admin per org</p>
        </div>

        <div className="bg-surface-card border border-border-subtle rounded-card p-4 shadow-xs">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-content-muted">Your Branch Role</p>
          <p className="text-sm font-bold text-brand mt-1.5">
            {context?.branchRole === 'MAIN_ADMIN'
              ? 'Organization Main Admin'
              : context?.branchRole === 'BRANCH_ADMIN'
                ? 'Branch Admin'
                : 'Employee'}
          </p>
          <p className="text-[11px] text-content-muted mt-1">
            {context?.canAccessAllBranches ? 'Organization-wide visibility' : 'Strictly branch-isolated scope'}
          </p>
        </div>
      </div>

      {/* Branches Table */}
      <div className="bg-surface-card border border-border-subtle rounded-card shadow-xs overflow-hidden">
        <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between">
          <h2 className="text-xs font-bold uppercase tracking-wider text-content-secondary">
            Organization Branches ({branches.length})
          </h2>
          <button
            type="button"
            onClick={loadData}
            className="text-xs font-semibold text-brand hover:underline flex items-center gap-1 cursor-pointer"
          >
            <Icons.RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>

        {branches.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Icons.Building2 className="w-8 h-8 text-content-muted/60 mx-auto" />
            <p className="text-sm font-semibold text-content-primary">No branches created yet</p>
            <p className="text-xs text-content-muted max-w-md mx-auto">
              Create your Main Branch first, then add additional branches up to your configured limit ({context?.maxBranches ?? 10}).
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-surface-page border-b border-border-subtle text-[11px] font-bold uppercase tracking-wider text-content-muted">
                  <th className="px-4 py-2.5">Branch</th>
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Portal URL</th>
                  <th className="px-4 py-2.5">Branch Admin</th>
                  <th className="px-4 py-2.5">Location</th>
                  <th className="px-4 py-2.5 text-right">Employees</th>
                  <th className="px-4 py-2.5 text-right">Records</th>
                  <th className="px-4 py-2.5">Status</th>
                  {canManageOrg && <th className="px-4 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle text-xs">
                {branches.map((b) => (
                  <tr key={b._id} className="hover:bg-surface-page/60 transition-colors">
                    <td className="px-4 py-3 font-semibold text-content-primary">
                      <div className="flex items-center gap-2">
                        <span>{b.name}</span>
                        {b.isMainBranch && (
                          <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30">
                            Main Branch
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-content-secondary">{b.code}</td>
                    <td className="px-4 py-3 text-[11px]">
                      {b.subdomain ? (
                        <a
                          href={b.branchUrl || `https://${b.subdomain}.${primaryDomain}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-brand hover:underline font-medium"
                        >
                          <span>{b.subdomain}.{primaryDomain}</span>
                          <Icons.ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-content-muted">
                          {b.isMainBranch ? `${primaryDomain} (Main)` : 'Not assigned'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-content-secondary">
                      {b.branchAdmin?.name || <span className="text-content-muted italic">Unassigned</span>}
                    </td>
                    <td className="px-4 py-3 text-content-secondary">
                      {[b.city, b.state].filter(Boolean).join(', ') || '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-content-primary">
                      {b.employeeCount ?? b.userCount ?? 0}
                    </td>
                    <td className="px-4 py-3 text-right font-semibold tabular-nums text-content-primary">
                      {b.recordCount ?? 0}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          b.isActive
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                            : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${b.isActive ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                        {b.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManageOrg && (
                      <td className="px-4 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditBranch(b)}
                            className="px-2 py-1 rounded border border-border-subtle hover:bg-surface-page text-content-secondary hover:text-content-primary cursor-pointer"
                            title="Edit Branch"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => openAssignBranchAdmin(b)}
                            className="px-2 py-1 rounded border border-border-subtle hover:bg-surface-page text-content-secondary hover:text-content-primary cursor-pointer"
                            title="Assign Branch Admin"
                          >
                            Admin
                          </button>
                          <button
                            type="button"
                            onClick={() => openAssignEmployees(b)}
                            className="px-2 py-1 rounded border border-border-subtle hover:bg-surface-page text-content-secondary hover:text-content-primary cursor-pointer"
                            title="Assign Employees"
                          >
                            Team
                          </button>
                          {!b.isMainBranch && (
                            <button
                              type="button"
                              onClick={() => handleToggleActive(b)}
                              className={`px-2 py-1 rounded border cursor-pointer ${
                                b.isActive
                                  ? 'border-rose-500/30 text-rose-600 hover:bg-rose-500/10'
                                  : 'border-emerald-500/30 text-emerald-600 hover:bg-emerald-500/10'
                              }`}
                            >
                              {b.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Main Admin Branch Comparison Summary (Real Stored CRM Metrics — Zero Fabricated Telephony) */}
      {canManageOrg && comparisonData && Array.isArray(comparisonData.branches) && comparisonData.branches.length > 0 && (
        <div className="bg-surface-card border border-border-subtle rounded-card shadow-xs overflow-hidden">
          <div className="px-4 py-3 border-b border-border-subtle flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-content-secondary flex items-center gap-1.5">
                <Icons.BarChart3 className="w-3.5 h-3.5 text-brand" />
                Organization Branch Performance Comparison
              </h2>
              <p className="text-[11px] text-content-muted mt-0.5">
                Reconciled from stored CRM pipeline, follow-up, and saved disposition records (no fabricated telephony metrics).
              </p>
            </div>
            <span className="text-[11px] font-semibold text-content-muted tabular-nums">
              Org Total: {Number(comparisonData.organizationTotals?.totalPipelineLeads || 0).toLocaleString('en-IN')} Leads
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-surface-page border-b border-border-subtle text-[11px] font-bold uppercase tracking-wider text-content-muted">
                  <th className="px-4 py-2.5">Branch</th>
                  <th className="px-3 py-2.5 text-right">Pipeline Leads</th>
                  <th className="px-3 py-2.5 text-right">Hot</th>
                  <th className="px-3 py-2.5 text-right">Logins</th>
                  <th className="px-3 py-2.5 text-right">Approved</th>
                  <th className="px-3 py-2.5 text-right">Disbursed</th>
                  <th className="px-3 py-2.5 text-right">Today&apos;s Followups</th>
                  <th className="px-3 py-2.5 text-right">Worked / Dialed</th>
                  <th className="px-3 py-2.5 text-right">Active Users</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle tabular-nums">
                {comparisonData.branches.map((row: any) => (
                  <tr key={row.branchId || row.code} className="hover:bg-surface-page/60">
                    <td className="px-4 py-2.5 font-semibold text-content-primary">
                      {row.name} {row.isMainBranch && <span className="text-[10px] text-amber-600 font-bold">(Main)</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold">{Number(row.totalPipelineLeads || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right text-rose-600 dark:text-rose-400 font-medium">{Number(row.hotLeads || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right text-blue-600 dark:text-blue-400 font-medium">{Number(row.logins || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right text-emerald-600 dark:text-emerald-400 font-medium">{Number(row.approved || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right text-emerald-700 dark:text-emerald-300 font-bold">{Number(row.disbursed || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right">{Number(row.todayFollowups || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right">{Number(row.workedOrDialedRecords || 0).toLocaleString('en-IN')}</td>
                    <td className="px-3 py-2.5 text-right">{Number(row.activeUsers || 0).toLocaleString('en-IN')}</td>
                  </tr>
                ))}
                <tr className="bg-surface-page font-bold text-content-primary border-t-2 border-border-subtle">
                  <td className="px-4 py-2.5">All Branches Total</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.totalPipelineLeads || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.hotLeads || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.logins || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.approved || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.disbursed || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.todayFollowups || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.workedOrDialedRecords || 0).toLocaleString('en-IN')}</td>
                  <td className="px-3 py-2.5 text-right">{Number(comparisonData.organizationTotals?.activeUsers || 0).toLocaleString('en-IN')}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create / Edit Branch Modal */}
      {showBranchModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveBranch}
            className="bg-surface-card border border-border-subtle rounded-card shadow-raised w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-border-subtle pb-3">
              <h3 className="text-sm font-bold text-content-primary">
                {editingBranch ? `Edit Branch — ${editingBranch.name}` : 'Create New Branch'}
              </h3>
              <button type="button" onClick={() => setShowBranchModal(false)} className="text-content-muted hover:text-content-primary cursor-pointer">
                <Icons.X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-semibold text-content-secondary mb-1">Branch Name *</label>
                <input
                  type="text"
                  required
                  value={branchForm.name}
                  onChange={(e) => setBranchForm({ ...branchForm, name: e.target.value })}
                  placeholder="e.g., Main Branch or Bengaluru South"
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-content-secondary mb-1">
                  Branch Subdomain <span className="font-normal text-content-muted">(optional)</span>
                </label>
                <div className="flex items-center rounded-control border border-border-subtle bg-surface-page overflow-hidden focus-within:border-brand">
                  <input
                    type="text"
                    value={branchForm.subdomain}
                    onChange={(e) =>
                      setBranchForm({
                        ...branchForm,
                        subdomain: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '')
                      })
                    }
                    placeholder="e.g., bellary or bangalore"
                    className="flex-1 px-3 py-2 bg-transparent text-content-primary outline-none text-xs"
                  />
                  <span className="px-2.5 py-2 text-[11px] font-mono text-content-muted bg-surface-card border-l border-border-subtle">
                    .{primaryDomain}
                  </span>
                </div>
                <div className="mt-1 text-[11px] flex items-center justify-between gap-2">
                  {subdomainStatus.checking ? (
                    <span className="text-content-muted">Checking availability...</span>
                  ) : branchForm.subdomain.trim() ? (
                    subdomainStatus.valid && subdomainStatus.available ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                        Available: https://{branchForm.subdomain.trim()}.{primaryDomain}
                      </span>
                    ) : (
                      <span className="text-rose-600 dark:text-rose-400 font-medium">
                        {subdomainStatus.error || 'Subdomain unavailable'}
                      </span>
                    )
                  ) : (
                    <span className="text-content-muted">
                      Portal URL: https://{primaryDomain}
                    </span>
                  )}
                </div>
              </div>
              <div>
                <label className="block font-semibold text-content-secondary mb-1">Branch Code</label>
                <input
                  type="text"
                  value={branchForm.code}
                  onChange={(e) => setBranchForm({ ...branchForm, code: e.target.value })}
                  placeholder="Auto-generated if empty"
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary uppercase"
                />
              </div>
              <div>
                <label className="block font-semibold text-content-secondary mb-1">Phone</label>
                <input
                  type="text"
                  value={branchForm.phone}
                  onChange={(e) => setBranchForm({ ...branchForm, phone: e.target.value })}
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              <div>
                <label className="block font-semibold text-content-secondary mb-1">City</label>
                <input
                  type="text"
                  value={branchForm.city}
                  onChange={(e) => setBranchForm({ ...branchForm, city: e.target.value })}
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              <div>
                <label className="block font-semibold text-content-secondary mb-1">State</label>
                <input
                  type="text"
                  value={branchForm.state}
                  onChange={(e) => setBranchForm({ ...branchForm, state: e.target.value })}
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-content-secondary mb-1">Email</label>
                <input
                  type="email"
                  value={branchForm.email}
                  onChange={(e) => setBranchForm({ ...branchForm, email: e.target.value })}
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-content-secondary mb-1">Address</label>
                <input
                  type="text"
                  value={branchForm.address}
                  onChange={(e) => setBranchForm({ ...branchForm, address: e.target.value })}
                  className="w-full px-3 py-2 rounded-control border border-border-subtle bg-surface-page text-content-primary"
                />
              </div>
              {!editingBranch && !hasMainBranch && (
                <label className="sm:col-span-2 flex items-center gap-2 text-xs font-semibold text-content-primary cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={branchForm.isMainBranch}
                    onChange={(e) => setBranchForm({ ...branchForm, isMainBranch: e.target.checked })}
                  />
                  Designate as Organization Main Branch
                </label>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border-subtle">
              <button
                type="button"
                onClick={() => setShowBranchModal(false)}
                className="px-3 py-1.5 text-xs font-semibold rounded-control border border-border-subtle text-content-secondary cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBranch}
                className="px-4 py-1.5 text-xs font-semibold rounded-control bg-brand text-white hover:bg-brand-dark disabled:opacity-50 cursor-pointer"
              >
                {savingBranch ? 'Saving...' : editingBranch ? 'Save Changes' : 'Create Branch'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Update Branch Limit Modal */}
      {showLimitModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleUpdateLimit}
            className="bg-surface-card border border-border-subtle rounded-card shadow-raised w-full max-w-sm p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-content-primary">Configure Organization Branch Limit</h3>
            <p className="text-xs text-content-muted">
              Set the maximum active branches allowed (including the Main Branch). Current active branches: {context?.activeBranchCount ?? 0}.
            </p>
            <input
              type="number"
              min={Math.max(1, context?.activeBranchCount ?? 1)}
              max={1000}
              value={newLimitValue}
              onChange={(e) => setNewLimitValue(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-control border border-border-subtle bg-surface-page text-content-primary"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowLimitModal(false)} className="px-3 py-1.5 text-xs rounded-control border border-border-subtle cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={savingLimit} className="px-4 py-1.5 text-xs font-semibold rounded-control bg-brand text-white cursor-pointer">
                {savingLimit ? 'Saving...' : 'Update Limit'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Designate Main Admin Modal */}
      {showMainAdminModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleDesignateMainAdmin}
            className="bg-surface-card border border-border-subtle rounded-card shadow-raised w-full max-w-md p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-content-primary">Explicitly Designate Organization Main Admin</h3>
            <p className="text-xs text-content-muted">
              Exactly one active user may be designated as Organization Main Admin. Transferring updates organization governance atomically.
            </p>
            <select
              value={selectedMainAdminId}
              onChange={(e) => setSelectedMainAdminId(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-control border border-border-subtle bg-surface-page text-content-primary"
              required
            >
              <option value="">Select active user...</option>
              {users
                .filter((u) => u.isActive !== false)
                .map((u) => (
                  <option key={u._id} value={u._id}>
                    {`${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email} ({u.email})
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowMainAdminModal(false)} className="px-3 py-1.5 text-xs rounded-control border border-border-subtle cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={savingMainAdmin} className="px-4 py-1.5 text-xs font-semibold rounded-control bg-brand text-white cursor-pointer">
                {savingMainAdmin ? 'Saving...' : 'Confirm Main Admin'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Assign Branch Admin Modal */}
      {adminTargetBranch && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAssignBranchAdmin}
            className="bg-surface-card border border-border-subtle rounded-card shadow-raised w-full max-w-md p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-content-primary">
              Assign Branch Admin — {adminTargetBranch.name}
            </h3>
            <select
              value={selectedBranchAdminId}
              onChange={(e) => setSelectedBranchAdminId(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-control border border-border-subtle bg-surface-page text-content-primary"
            >
              <option value="">Unassign Branch Admin</option>
              {users
                .filter((u) => u.isActive !== false && String(u._id) !== String(context?.mainAdminUserId || ''))
                .map((u) => (
                  <option key={u._id} value={u._id}>
                    {`${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email} ({u.email})
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAdminTargetBranch(null)} className="px-3 py-1.5 text-xs rounded-control border border-border-subtle cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={savingBranchAdmin} className="px-4 py-1.5 text-xs font-semibold rounded-control bg-brand text-white cursor-pointer">
                {savingBranchAdmin ? 'Saving...' : 'Save Branch Admin'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Assign Employees Modal */}
      {empTargetBranch && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleAssignEmployees}
            className="bg-surface-card border border-border-subtle rounded-card shadow-raised w-full max-w-md p-5 space-y-4"
          >
            <h3 className="text-sm font-bold text-content-primary">
              Assign Employees — {empTargetBranch.name}
            </h3>
            <div className="max-h-64 overflow-y-auto divide-y divide-border-subtle border border-border-subtle rounded-control">
              {users
                .filter((u) => u.branchRole !== 'MAIN_ADMIN' && u.branchRole !== 'BRANCH_ADMIN')
                .map((u) => {
                  const uid = String(u._id);
                  const checked = selectedEmployeeIds.includes(uid);
                  return (
                    <label
                      key={uid}
                      className="flex items-center justify-between px-3 py-2 text-xs hover:bg-surface-page cursor-pointer"
                    >
                      <span className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleEmployeeSelection(uid)}
                        />
                        <span className="font-medium text-content-primary">
                          {`${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email}
                        </span>
                      </span>
                      <span className="text-[10px] text-content-muted">{u.email}</span>
                    </label>
                  );
                })}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEmpTargetBranch(null)} className="px-3 py-1.5 text-xs rounded-control border border-border-subtle cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={savingEmployees} className="px-4 py-1.5 text-xs font-semibold rounded-control bg-brand text-white cursor-pointer">
                {savingEmployees ? 'Assigning...' : `Assign Selected (${selectedEmployeeIds.length})`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
