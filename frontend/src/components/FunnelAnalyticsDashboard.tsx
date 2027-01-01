import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import * as Icons from 'lucide-react';
import api from '../services/api';
import { useBranchStore } from '../store/branchStore';

type PeriodType = 'daily' | 'monthly' | 'annually';
type MetricKey = 'callsMade' | 'hotLeads' | 'logins' | 'approved' | 'disbursed' | 'targetAchievement';

interface FunnelAnalyticsDashboardProps {
  defaultPeriod?: 'daily' | 'monthly' | 'annual';
  defaultPreset?: string;
}

interface MetricConfig {
  key: MetricKey;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  cardActiveRing: string;
  iconBg: string;
  iconColor: string;
  bannerGradient: string;
  barGradient: string;
  nameBadgeBg: string;
  totalBannerBg: string;
  accentPill: string;
}

const METRIC_CONFIGS: MetricConfig[] = [
  {
    key: 'callsMade',
    label: 'CALLS MADE',
    shortLabel: 'Calls Made',
    icon: Icons.PhoneCall,
    cardActiveRing: 'ring-2 ring-indigo-600 border-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/30',
    iconBg: 'bg-indigo-100 dark:bg-indigo-900/50',
    iconColor: 'text-indigo-600 dark:text-indigo-400',
    bannerGradient: 'from-indigo-700 via-blue-700 to-indigo-800',
    barGradient: 'from-indigo-700 via-blue-600 to-cyan-500',
    nameBadgeBg: 'bg-[#1e1b4b] text-white',
    totalBannerBg: 'from-indigo-700 to-blue-800 border-amber-400',
    accentPill: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/50 dark:text-indigo-300'
  },
  {
    key: 'hotLeads',
    label: 'HOT LEADS',
    shortLabel: 'Hot Leads',
    icon: Icons.Flame,
    cardActiveRing: 'ring-2 ring-rose-600 border-rose-500 bg-rose-50/40 dark:bg-rose-950/30',
    iconBg: 'bg-rose-100 dark:bg-rose-900/50',
    iconColor: 'text-rose-600 dark:text-rose-400',
    bannerGradient: 'from-rose-600 via-red-600 to-orange-600',
    barGradient: 'from-rose-600 via-red-500 to-amber-500',
    nameBadgeBg: 'bg-[#4c0519] text-white',
    totalBannerBg: 'from-rose-700 to-red-800 border-amber-400',
    accentPill: 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300'
  },
  {
    key: 'logins',
    label: 'LOGINS',
    shortLabel: 'Logins',
    icon: Icons.FileCheck2,
    cardActiveRing: 'ring-2 ring-blue-600 border-blue-500 bg-blue-50/40 dark:bg-blue-950/30',
    iconBg: 'bg-blue-100 dark:bg-blue-900/50',
    iconColor: 'text-blue-600 dark:text-blue-400',
    bannerGradient: 'from-[#0f3d91] via-[#1558c0] to-[#0d3b8c]',
    barGradient: 'from-[#0a3c8f] via-[#1366d6] to-[#2ea3ff]',
    nameBadgeBg: 'bg-[#092b6b] text-white',
    totalBannerBg: 'from-[#0b337a] to-[#1249a8] border-amber-400',
    accentPill: 'bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300'
  },
  {
    key: 'approved',
    label: 'APPROVED',
    shortLabel: 'Approved',
    icon: Icons.CheckCircle2,
    cardActiveRing: 'ring-2 ring-amber-500 border-amber-500 bg-amber-50/40 dark:bg-amber-950/30',
    iconBg: 'bg-amber-100 dark:bg-amber-900/50',
    iconColor: 'text-amber-600 dark:text-amber-400',
    bannerGradient: 'from-amber-600 via-orange-500 to-amber-700',
    barGradient: 'from-amber-600 via-amber-500 to-yellow-400',
    nameBadgeBg: 'bg-[#451a03] text-white',
    totalBannerBg: 'from-amber-600 to-orange-700 border-amber-300',
    accentPill: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
  },
  {
    key: 'disbursed',
    label: 'DISBURSED',
    shortLabel: 'Disbursed',
    icon: Icons.Banknote,
    cardActiveRing: 'ring-2 ring-emerald-600 border-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/30',
    iconBg: 'bg-emerald-100 dark:bg-emerald-900/50',
    iconColor: 'text-emerald-600 dark:text-emerald-400',
    bannerGradient: 'from-emerald-700 via-emerald-600 to-teal-700',
    barGradient: 'from-emerald-700 via-emerald-500 to-teal-400',
    nameBadgeBg: 'bg-[#022c22] text-white',
    totalBannerBg: 'from-emerald-700 to-teal-800 border-amber-400',
    accentPill: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
  },
  {
    key: 'targetAchievement',
    label: 'TARGET ACHIEVEMENT',
    shortLabel: 'Target Achievement',
    icon: Icons.Award,
    cardActiveRing: 'ring-2 ring-pink-600 border-pink-500 bg-pink-50/40 dark:bg-pink-950/30',
    iconBg: 'bg-pink-100 dark:bg-pink-900/50',
    iconColor: 'text-pink-600 dark:text-pink-400',
    bannerGradient: 'from-pink-600 via-rose-600 to-fuchsia-700',
    barGradient: 'from-pink-600 via-rose-500 to-orange-400',
    nameBadgeBg: 'bg-[#500724] text-white',
    totalBannerBg: 'from-pink-700 to-rose-800 border-amber-400',
    accentPill: 'bg-pink-100 text-pink-700 dark:bg-pink-900/50 dark:text-pink-300'
  }
];

const MONTHS = [
  { label: 'January', val: '01' },
  { label: 'February', val: '02' },
  { label: 'March', val: '03' },
  { label: 'April', val: '04' },
  { label: 'May', val: '05' },
  { label: 'June', val: '06' },
  { label: 'July', val: '07' },
  { label: 'August', val: '08' },
  { label: 'September', val: '09' },
  { label: 'October', val: '10' },
  { label: 'November', val: '11' },
  { label: 'December', val: '12' }
];

const YEARS = ['2024', '2025', '2026', '2027'];

export default function FunnelAnalyticsDashboard({
  defaultPeriod = 'daily'
}: FunnelAnalyticsDashboardProps) {
  const navigate = useNavigate();
  const selectedBranchId = useBranchStore((s) => s.selectedBranchId);

  const normalizePeriod = (p: string): PeriodType => (p === 'annual' ? 'annually' : (p as PeriodType));
  const [period, setPeriod] = useState<PeriodType>(() => normalizePeriod(defaultPeriod));
  const [selectedMetric, setSelectedMetric] = useState<MetricKey>('logins');
  const [selectedCampaign, setSelectedCampaign] = useState<string>('ALL');
  const [selectedRole, setSelectedRole] = useState<string>('ALL');
  const [selectedUser, setSelectedUser] = useState<string>('ALL');
  const [hideZeroCallers, setHideZeroCallers] = useState<boolean>(false);
  const [searchCaller, setSearchCaller] = useState<string>('');

  const getTodayStr = () => {
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    } catch {
      return new Date().toISOString().slice(0, 10);
    }
  };

  const [fromDate, setFromDate] = useState<string>(getTodayStr);
  const [toDate, setToDate] = useState<string>(getTodayStr);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', month: '2-digit' }).format(new Date());
    } catch {
      const m = new Date().getMonth() + 1;
      return m < 10 ? `0${m}` : `${m}`;
    }
  });
  const [selectedYear, setSelectedYear] = useState<string>(() => {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric' }).format(new Date());
    } catch {
      return String(new Date().getFullYear());
    }
  });
  const forceRefreshRef = useRef<boolean>(false);

  const { data: usersList = [] } = useQuery<any[]>({
    queryKey: ['users-dropdown', selectedBranchId],
    queryFn: async () => (await api.get('/auth/users?purpose=dropdown').catch(() => ({ data: [] }))).data || [],
    staleTime: 5 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const { data: rolesList = [] } = useQuery<any[]>({
    queryKey: ['roles'],
    queryFn: async () => (await api.get('/auth/roles').catch(() => ({ data: [] }))).data || [],
    staleTime: 10 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  useEffect(() => {
    setPeriod(normalizePeriod(defaultPeriod));
  }, [defaultPeriod]);

  const filteredUsers = useMemo(() => {
    if (!selectedRole || selectedRole === 'ALL') return usersList;
    return usersList.filter((u: any) => {
      const rId = String(u.roleId?._id || u.roleId?.id || u.roleId || '');
      const rName = String(u.roleId?.name || u.role?.name || u.role || '').toLowerCase();
      const selRoleObj = rolesList.find((r: any) => String(r._id || r.id) === String(selectedRole));
      const selRoleName = (selRoleObj?.name || '').toLowerCase();
      return rId === String(selectedRole) || (selRoleName && rName === selRoleName);
    });
  }, [usersList, selectedRole, rolesList]);

  const handleRoleChange = (newRole: string) => {
    setSelectedRole(newRole);
    if (newRole !== 'ALL' && selectedUser !== 'ALL') {
      const stillValid = usersList.some((u: any) => {
        const uId = String(u._id || u.id);
        if (uId !== String(selectedUser)) return false;
        const rId = String(u.roleId?._id || u.roleId?.id || u.roleId || '');
        const rName = String(u.roleId?.name || u.role?.name || u.role || '').toLowerCase();
        const selRoleObj = rolesList.find((r: any) => String(r._id || r.id) === String(newRole));
        const selRoleName = (selRoleObj?.name || '').toLowerCase();
        return rId === String(newRole) || (selRoleName && rName === selRoleName);
      });
      if (!stillValid) setSelectedUser('ALL');
    }
  };

  // Same exact endpoint & data source as Daily/Monthly/Annual Report
  const { data: matrixResponse, isLoading: loading, refetch } = useQuery({
    queryKey: ['campaign-matrix-report', selectedBranchId, period, selectedCampaign, fromDate, toDate, selectedMonth, selectedYear, selectedUser, selectedRole],
    queryFn: async () => {
      const shouldRefresh = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const res = await api.get('/reports/campaign-matrix', {
        params: {
          period,
          metric: 'callsMade',
          campaignName: selectedCampaign,
          date: fromDate,
          fromDate,
          toDate,
          month: selectedMonth,
          year: selectedYear,
          userId: selectedUser,
          roleId: selectedRole,
          ...(shouldRefresh ? { refresh: 'true' } : {})
        }
      });
      return res.data;
    },
    staleTime: 60000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const handleLiveRefresh = () => {
    forceRefreshRef.current = true;
    refetch();
  };

  const activeMetricConfig = useMemo(
    () => METRIC_CONFIGS.find((c) => c.key === selectedMetric) || METRIC_CONFIGS[2],
    [selectedMetric]
  );

  const summary = useMemo(() => {
    return matrixResponse?.summary || {
      callsMade: 0,
      hotLeads: 0,
      logins: 0,
      approved: 0,
      disbursed: 0,
      targetAchievement: 0
    };
  }, [matrixResponse]);

  const campaignsList: string[] = matrixResponse?.campaignsList || [];

  const activeRows = useMemo(() => {
    const matrix = matrixResponse?.matrices?.[selectedMetric] || matrixResponse?.matrix;
    const rows: { callerName: string; total: number }[] = matrix?.rows || [];
    const term = searchCaller.trim().toLowerCase();
    return [...rows]
      .filter((r) => {
        if (hideZeroCallers && (r.total || 0) <= 0) return false;
        if (term && !r.callerName.toLowerCase().includes(term)) return false;
        return true;
      })
      .sort((a, b) => (b.total || 0) - (a.total || 0) || a.callerName.localeCompare(b.callerName));
  }, [matrixResponse, selectedMetric, hideZeroCallers, searchCaller]);

  const maxBarValue = useMemo(() => {
    const max = activeRows.reduce((acc, r) => Math.max(acc, r.total || 0), 0);
    return max > 0 ? max : 1;
  }, [activeRows]);

  const activeTotalValue = useMemo(() => {
    if (selectedMetric === 'targetAchievement') {
      return `${summary.targetAchievement ?? 0}%`;
    }
    if (searchCaller.trim()) {
      const filteredSum = activeRows.reduce((acc, r) => acc + (Number(r.total) || 0), 0);
      return filteredSum.toLocaleString('en-IN');
    }
    return ((summary as any)[selectedMetric] ?? 0).toLocaleString('en-IN');
  }, [summary, selectedMetric, searchCaller, activeRows]);

  const formattedPeriodSubtitle = useMemo(() => {
    const formatDisplayDate = (iso: string) => {
      try {
        const d = new Date(`${iso}T00:00:00Z`);
        return d.toLocaleDateString('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'long', year: 'numeric' }).toUpperCase();
      } catch {
        return iso;
      }
    };
    if (period === 'daily') {
      return fromDate === toDate
        ? `TEAM PERFORMANCE • ${formatDisplayDate(fromDate)}`
        : `TEAM PERFORMANCE • ${formatDisplayDate(fromDate)} TO ${formatDisplayDate(toDate)}`;
    }
    if (period === 'monthly') {
      const mLabel = selectedMonth === 'ALL'
        ? 'ALL MONTHS'
        : (MONTHS.find((m) => m.val === selectedMonth)?.label || selectedMonth).toUpperCase();
      const yLabel = selectedYear === 'ALL' ? 'ALL YEARS' : selectedYear;
      return `TEAM PERFORMANCE • ${mLabel} ${yLabel}`;
    }
    return `TEAM PERFORMANCE • ${selectedYear === 'ALL' ? 'ALL YEARS' : selectedYear}`;
  }, [period, fromDate, toDate, selectedMonth, selectedYear]);

  const periodPrefix = period === 'daily' ? 'DAILY' : period === 'monthly' ? 'MONTHLY' : 'ANNUAL';

  return (
    <div className="flex flex-col h-full bg-[#FBFBFA] dark:bg-[#0B0F19] text-slate-800 dark:text-slate-100 overflow-y-auto">
      {/* 1. Header Banner */}
      <div className="flex-shrink-0 px-3 sm:px-5 py-3 border-b border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900 sticky top-0 z-30 shadow-2xs">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 tracking-wide uppercase border border-indigo-200/60 dark:border-indigo-800/50">
                <Icons.BarChart3 className="w-3 h-3" /> Performance Funnel
              </span>
              <span className="text-xs text-slate-300 dark:text-slate-700">•</span>
              <span className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                Synced with {period === 'daily' ? 'Daily' : period === 'monthly' ? 'Monthly' : 'Annual'} Report
              </span>
            </div>
            <h1 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
              {period === 'daily' ? 'Daily Funnel' : period === 'monthly' ? 'Monthly Funnel' : 'Annual Funnel'}
            </h1>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Period Switcher Tabs */}
            <div className="inline-flex p-0.5 bg-slate-100 dark:bg-slate-800 rounded-lg border border-slate-200/80 dark:border-slate-700/80 shadow-inner">
              <button
                type="button"
                onClick={() => { setPeriod('daily'); navigate('/reports/funnel-daily'); }}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  period === 'daily'
                    ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Daily Funnel
              </button>
              <button
                type="button"
                onClick={() => { setPeriod('monthly'); navigate('/reports/funnel-monthly'); }}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  period === 'monthly'
                    ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Monthly Funnel
              </button>
              <button
                type="button"
                onClick={() => { setPeriod('annually'); navigate('/reports/funnel-annual'); }}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  period === 'annually'
                    ? 'bg-white dark:bg-slate-700 text-blue-700 dark:text-blue-300 shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Annual Funnel
              </button>
            </div>

            <button
              type="button"
              onClick={handleLiveRefresh}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-700/60 text-slate-700 dark:text-slate-200 transition-colors shadow-2xs cursor-pointer"
              title="Refresh live funnel data"
            >
              <Icons.RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>
      </div>

      {/* 2. Main Content */}
      <div className="p-4 sm:p-6 md:p-8 space-y-6 flex-1">
        {/* Filter Parameters (Matches Report Section) */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 shadow-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 flex items-center justify-center flex-shrink-0">
                <Icons.SlidersHorizontal className="w-5 h-5 stroke-[2.2]" />
              </div>
              <div>
                <h2 className="text-sm font-black text-slate-900 dark:text-white uppercase tracking-wider">
                  FUNNEL FILTER PARAMETERS
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-medium mt-0.5">
                  Same live filters as {period === 'daily' ? 'Daily' : period === 'monthly' ? 'Monthly' : 'Annual'} Report across {filteredUsers.length || 0} users
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleLiveRefresh}
              disabled={loading}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs font-black text-white bg-[#0284c7] hover:bg-[#0369a1] active:scale-[0.98] transition-all shadow-sm shadow-sky-600/20 cursor-pointer self-start sm:self-auto"
            >
              <Icons.CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
              <span>APPLY FILTER</span>
            </button>
          </div>

          <div className={`grid gap-4 pt-4 ${period === 'daily' ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5' : period === 'monthly' ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-5' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'}`}>
            {period === 'daily' && (
              <>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                    <Icons.Calendar className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    From Date
                  </label>
                  <input
                    type="date"
                    value={fromDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                        setFromDate(val);
                        if (val > toDate) setToDate(val);
                      }
                    }}
                    className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                    <Icons.Calendar className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                    To Date
                  </label>
                  <input
                    type="date"
                    value={toDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val && /^\d{4}-\d{2}-\d{2}$/.test(val)) {
                        setToDate(val);
                        if (val < fromDate) setFromDate(val);
                      }
                    }}
                    className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
                  />
                </div>
              </>
            )}

            {period === 'monthly' && (
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Icons.Calendar className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  Select Month
                </label>
                <select
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
                >
                  <option value="ALL">-All Months-</option>
                  {MONTHS.map((m) => (
                    <option key={m.val} value={m.val}>{m.label}</option>
                  ))}
                </select>
              </div>
            )}

            {(period === 'monthly' || period === 'annually') && (
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Icons.CalendarDays className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                  Select Year
                </label>
                <select
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
                >
                  <option value="ALL">-All Years-</option>
                  {YEARS.map((y) => (
                    <option key={y} value={y}>{y}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Campaign */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Icons.Megaphone className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                Select Campaign
              </label>
              <select
                value={selectedCampaign}
                onChange={(e) => setSelectedCampaign(e.target.value)}
                className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
              >
                <option value="ALL">All Campaigns</option>
                {campaignsList.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            {/* Role */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Icons.Shield className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                Select Role
              </label>
              <select
                value={selectedRole}
                onChange={(e) => handleRoleChange(e.target.value)}
                className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
              >
                <option value="ALL">-All Roles-</option>
                {rolesList.map((r: any) => (
                  <option key={r._id || r.id} value={r._id || r.id}>{r.name}</option>
                ))}
              </select>
            </div>

            {/* User */}
            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Icons.User className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                Select User
              </label>
              <select
                value={selectedUser}
                onChange={(e) => setSelectedUser(e.target.value)}
                className="w-full h-10 px-3.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500 cursor-pointer"
              >
                <option value="ALL">-All Users-</option>
                {filteredUsers.map((u: any) => {
                  const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.name || u.email;
                  return (
                    <option key={u._id || u.id} value={u._id || u.id}>{fullName}</option>
                  );
                })}
              </select>
            </div>
          </div>
        </section>

        {/* Metric Selector Cards (Click any card to switch Funnel Graph) */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <span className="text-[11px] font-black text-slate-500 dark:text-slate-400 uppercase tracking-wider">
              SELECT METRIC TO VIEW IN FUNNEL GRAPH:
            </span>
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${activeMetricConfig.accentPill}`}>
              <Icons.CheckCircle2 className="w-3.5 h-3.5" />
              Active: {activeMetricConfig.label}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {METRIC_CONFIGS.map((card) => {
              const IconComp = card.icon;
              const isSelected = selectedMetric === card.key;
              const rawVal = (summary as any)[card.key] ?? 0;
              const displayVal = card.key === 'targetAchievement' ? `${rawVal}%` : Number(rawVal).toLocaleString('en-IN');

              return (
                <button
                  key={card.key}
                  type="button"
                  onClick={() => setSelectedMetric(card.key)}
                  className={`text-left p-4 rounded-2xl border transition-all cursor-pointer bg-white dark:bg-slate-900 shadow-3xs hover:shadow-md ${
                    isSelected
                      ? card.cardActiveRing
                      : 'border-slate-200/90 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 leading-tight">
                      {card.label}
                    </span>
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center flex-shrink-0 ${card.iconBg}`}>
                      <IconComp className={`w-4 h-4 ${card.iconColor}`} />
                    </div>
                  </div>
                  <div className="mt-2 text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                    {displayVal}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Funnel Leaderboard Graph (Inspired by Reference Images 2 & 3) */}
        <section className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-gradient-to-b from-slate-50 via-white to-sky-50/40 dark:from-slate-900 dark:via-slate-900 dark:to-slate-950 shadow-lg overflow-hidden">
          {/* Top Poster-Style Banner */}
          <div className={`bg-gradient-to-r ${activeMetricConfig.bannerGradient} px-5 sm:px-8 py-4 text-white shadow-sm`}>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-white/15 backdrop-blur-sm border border-white/25 flex items-center justify-center flex-shrink-0">
                  <Icons.Users className="w-6 h-6 text-white" />
                </div>
                <div>
                  <h2 className="text-lg sm:text-2xl font-black tracking-wide uppercase leading-tight">
                    {periodPrefix} {activeMetricConfig.label} FUNNEL
                  </h2>
                  <div className="inline-flex items-center gap-2 mt-1 px-3 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[11px] font-black tracking-wider uppercase shadow-2xs">
                    <span>{formattedPeriodSubtitle}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative">
                  <Icons.Search className="w-3.5 h-3.5 text-white/70 absolute left-2.5 top-2.5 pointer-events-none" />
                  <input
                    type="text"
                    value={searchCaller}
                    onChange={(e) => setSearchCaller(e.target.value)}
                    placeholder="Search caller..."
                    className="h-8 pl-8 pr-3 text-xs rounded-lg bg-white/15 text-white placeholder-white/70 border border-white/25 focus:outline-none focus:bg-white/20 w-40"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setHideZeroCallers((prev) => !prev)}
                  className="h-8 px-3 rounded-lg bg-white/15 hover:bg-white/25 text-white border border-white/25 text-xs font-bold transition-colors cursor-pointer"
                >
                  {hideZeroCallers ? 'Show All (incl. 0)' : 'Hide 0s'}
                </button>
              </div>
            </div>
          </div>

          {/* Horizontal Ranked Bar Chart */}
          <div className="p-5 sm:p-8 space-y-3">
            {loading && activeRows.length === 0 ? (
              <div className="py-16 flex flex-col items-center justify-center text-slate-400 gap-2">
                <Icons.Loader2 className="w-7 h-7 animate-spin text-indigo-500" />
                <span className="text-xs font-semibold">Loading funnel leaderboard...</span>
              </div>
            ) : activeRows.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-sm font-semibold">
                No callers match the current filters.
              </div>
            ) : (
              <div className="space-y-2.5">
                {activeRows.map((row, idx) => {
                  const val = row.total || 0;
                  const pct = val > 0 ? Math.max(8, Math.round((val / maxBarValue) * 100)) : 0;
                  const displayVal = selectedMetric === 'targetAchievement' ? `${val}%` : val.toLocaleString('en-IN');

                  return (
                    <div
                      key={row.callerName}
                      className="flex items-center gap-2.5 sm:gap-4 group"
                    >
                      {/* Left Caller Name Ribbon */}
                      <div className={`w-36 sm:w-48 flex-shrink-0 flex items-center justify-between gap-2 px-3.5 py-2 rounded-l-xl rounded-r-md shadow-xs ${activeMetricConfig.nameBadgeBg} transition-transform group-hover:scale-[1.01]`}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className={`text-[10px] font-black w-5 h-5 rounded-full flex items-center justify-center flex-shrink-0 ${
                            idx === 0 && val > 0
                              ? 'bg-amber-400 text-slate-950'
                              : idx === 1 && val > 0
                              ? 'bg-slate-200 text-slate-900'
                              : idx === 2 && val > 0
                              ? 'bg-amber-600 text-white'
                              : 'bg-white/15 text-white/90'
                          }`}>
                            {idx + 1}
                          </span>
                          <span className="text-xs sm:text-sm font-extrabold truncate" title={row.callerName}>
                            {row.callerName}
                          </span>
                        </div>
                      </div>

                      {/* Vertical Divider Line */}
                      <div className="w-0.5 h-9 bg-slate-300 dark:bg-slate-700 flex-shrink-0" />

                      {/* Proportional Horizontal Bar */}
                      <div className="flex-1 flex items-center gap-3 min-w-0">
                        {val > 0 ? (
                          <div className="flex-1 flex items-center gap-2.5 min-w-0">
                            <div
                              style={{ width: `${pct}%` }}
                              className={`h-9 rounded-r-xl bg-gradient-to-r ${activeMetricConfig.barGradient} shadow-sm flex items-center justify-end px-3.5 transition-all duration-500 ease-out min-w-[44px]`}
                            >
                              <span className="text-sm sm:text-base font-black text-white drop-shadow-xs">
                                {displayVal}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <div className="h-9 w-11 rounded-r-xl bg-slate-200/80 dark:bg-slate-800 border border-slate-300/80 dark:border-slate-700 flex items-center justify-center">
                              <span className="text-xs font-black text-slate-500 dark:text-slate-400">
                                {displayVal}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Bottom Summary Banner (Matches Image 3: TOTAL LOGINS: 34) */}
            <div className="pt-6 flex flex-col sm:flex-row items-center justify-center gap-4">
              <div className={`inline-flex items-center gap-3 px-8 py-3 rounded-2xl bg-gradient-to-r ${activeMetricConfig.totalBannerBg} border-2 text-white shadow-md`}>
                <Icons.Trophy className="w-6 h-6 text-amber-300 flex-shrink-0" />
                <span className="text-base sm:text-xl font-black tracking-wide uppercase">
                  TOTAL {activeMetricConfig.label}:
                </span>
                <span className="text-xl sm:text-2xl font-black text-amber-300">
                  {activeTotalValue}
                </span>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
