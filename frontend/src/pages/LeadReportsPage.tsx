import React, { useState, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import * as Icons from 'lucide-react';
import api from '../services/api';
import { useToastStore } from '../store/toastStore';
import { useBranchStore } from '../store/branchStore';
import MultiSelectDropdown from '../components/MultiSelectDropdown';

import {
  exportLeadReportXLSX,
  formatReportDateShortIST,
  formatReportDateTimeFullIST
} from '../utils/exportLeadReportXLSX';

export default function LeadReportsPage() {
  const [searchParams] = useSearchParams();
  const initialCamp = searchParams.get('campaign');

  const { showToast } = useToastStore();
  const selectedBranchId = useBranchStore((s) => s.selectedBranchId);
  // Multi-Select Filter States with Checkboxes (default All Years to match Dashboard totals)
  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);
  const [selectedYears, setSelectedYears] = useState<string[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);
  const [selectedLoanTypes, setSelectedLoanTypes] = useState<string[]>([]);
  const [selectedKpiCard, setSelectedKpiCard] = useState<string>('ALL LEADS');
  const [selectedCampaigns, setSelectedCampaigns] = useState<string[]>(initialCamp ? [initialCamp] : []);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [exporting, setExporting] = useState<boolean>(false);
  const forceRefreshRef = useRef<boolean>(false);
  const pageSize = 100;

  // Reset pagination & campaign filter when Main Admin switches branch context
  React.useEffect(() => {
    setPage(1);
    setSelectedCampaigns([]);
  }, [selectedBranchId]);

  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];
  const years = ['2024', '2025', '2026', '2027'];

  const fallbackStatusOptions = [
    'HOT LEADS',
    'WARM LEADS',
    'COOL LEAD',
    'CALL BACK',
    'GIVEN LOGIN',
    'CIBIL PENDING',
    'DOCUMENT PENDING',
    'STATUS PENDING',
    'APPROVAL PENDING',
    'APPROVED BUT NOT DISBUSE',
    'DISBUSED',
    'REJECTED',
    'FOLLOWUP',
    'DROPPED',
    'PENDING',
    'EXECUTIVE & BRANCH MEET',
    'DEMO LEADS'
  ];

  // Fallback master product names merged with configured DB products
  const fallbackLoanTypes = [
    'SALARIED PERSONAL LOAN',
    'BUSINESS LOAN',
    'HOME LOAN',
    'LAP'
  ];

  // High-scale React Query: SQL-aggregated KPI counts across ALL leads (500k+) + 100-row paginated table
  const { data: reportData, isLoading: loading, isError, error: queryError, refetch: fetchReportData } = useQuery<{
    summary: { totalLeads: number; filteredTotal: number; pipelineValue: number; cardCounts: Record<string, number> };
    pagination: { page: number; limit: number; total: number; totalPages: number };
    leads: any[];
    campaignsList: string[];
    statusesList: string[];
    loanTypesList: string[];
  }>({
    queryKey: [
      'lead-reports-dataset',
      selectedBranchId,
      page,
      pageSize,
      selectedKpiCard,
      selectedMonths,
      selectedYears,
      selectedCampaigns,
      selectedStatuses,
      selectedLoanTypes,
      fromDate,
      toDate
    ],
    queryFn: async () => {
      const shouldRefresh = forceRefreshRef.current;
      forceRefreshRef.current = false;
      const res = await api.get('/reports/lead-reports', {
        params: {
          page,
          limit: pageSize,
          kpiCard: selectedKpiCard,
          ...(selectedMonths.length > 0 ? { months: selectedMonths.join(',') } : {}),
          ...(selectedYears.length > 0 ? { years: selectedYears.join(',') } : {}),
          ...(selectedCampaigns.length > 0 ? { campaigns: selectedCampaigns.join(',') } : {}),
          ...(selectedStatuses.length > 0 ? { statuses: selectedStatuses.join(',') } : {}),
          ...(selectedLoanTypes.length > 0 ? { loanTypes: selectedLoanTypes.join(',') } : {}),
          ...(fromDate ? { fromDate } : {}),
          ...(toDate ? { toDate } : {}),
          ...(shouldRefresh ? { refresh: 'true' } : {})
        }
      });
      const d = res.data || {};
      return {
        summary: d.summary || { totalLeads: 0, filteredTotal: 0, pipelineValue: 0, cardCounts: { 'ALL LEADS': 0 } },
        pagination: d.pagination || { page: 1, limit: pageSize, total: 0, totalPages: 1 },
        leads: Array.isArray(d.leads) ? d.leads : [],
        campaignsList: Array.isArray(d.campaignsList) ? d.campaignsList : [],
        statusesList: Array.isArray(d.statusesList) ? d.statusesList : [],
        loanTypesList: Array.isArray(d.loanTypesList) ? d.loanTypesList : []
      };
    },
    staleTime: 60000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const filteredLeads: any[] = reportData?.leads || [];
  const pagination = reportData?.pagination || { page: 1, limit: pageSize, total: 0, totalPages: 1 };
  const cardCounts = reportData?.summary?.cardCounts || { 'ALL LEADS': 0 };
  const campaignsList: string[] = reportData?.campaignsList || [];
  const statusOptions: string[] = reportData?.statusesList?.length
    ? Array.from(new Set([...reportData.statusesList, ...fallbackStatusOptions]))
    : fallbackStatusOptions;
  const loanTypes: string[] = reportData?.loanTypesList?.length
    ? Array.from(new Set([...reportData.loanTypesList, ...fallbackLoanTypes]))
    : fallbackLoanTypes;

  const handleFilterClick = () => {
    setPage(1);
    forceRefreshRef.current = true;
    fetchReportData();
    showToast('Applied multi-select filter conditions.', 'info');
  };

  const exportCSV = async () => {
    if ((pagination.total || 0) === 0) {
      showToast('No lead data available for export.', 'warning');
      return;
    }
    try {
      setExporting(true);
      const activeScopeLabel = selectedKpiCard === 'PIPELINE VALUE' ? 'ALL LEADS' : selectedKpiCard;
      showToast(`Preparing Excel export for ${activeScopeLabel} (${pagination.total.toLocaleString('en-IN')} leads)...`, 'info');
      const res = await api.get('/reports/lead-reports', {
        params: {
          export: 'true',
          kpiCard: selectedKpiCard,
          ...(selectedMonths.length > 0 ? { months: selectedMonths.join(',') } : {}),
          ...(selectedYears.length > 0 ? { years: selectedYears.join(',') } : {}),
          ...(selectedCampaigns.length > 0 ? { campaigns: selectedCampaigns.join(',') } : {}),
          ...(selectedStatuses.length > 0 ? { statuses: selectedStatuses.join(',') } : {}),
          ...(selectedLoanTypes.length > 0 ? { loanTypes: selectedLoanTypes.join(',') } : {}),
          ...(fromDate ? { fromDate } : {}),
          ...(toDate ? { toDate } : {})
        }
      });
      const allExportLeads: any[] = res.data?.leads || [];
      if (allExportLeads.length === 0) {
        showToast('No lead data available for export.', 'warning');
        return;
      }
      const cleanScope = activeScopeLabel.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
      exportLeadReportXLSX(allExportLeads, `Lead_Report_${cleanScope}`);
      showToast(`Exported ${allExportLeads.length.toLocaleString('en-IN')} ${activeScopeLabel} records to Excel!`, 'success');
    } catch (err: any) {
      console.error('Export failed:', err);
      showToast(err.response?.data?.error || 'Failed to export lead report.', 'error');
    } finally {
      setExporting(false);
    }
  };

  // Helper date formatters in strict IST (Asia/Kolkata), matching exported Excel 1:1
  const formatDateShort = (dateStr?: any) => formatReportDateShortIST(dateStr) || 'N/A';
  const formatDateTimeFull = (dateStr?: any) => formatReportDateTimeFullIST(dateStr) || 'N/A';

  // SQL-aggregated summary stats across ALL matching leads (supports 500k+ records)
  const totalAmount = reportData?.summary?.pipelineValue ?? 0;
  const totalLeadsCount = reportData?.summary?.totalLeads ?? 0;

  const getCardCount = (label: string): number => {
    return cardCounts[label] ?? 0;
  };

  const statusCardsList = [
    // Row 1 (6 Cards)
    { label: 'ALL LEADS', icon: Icons.Users, topColor: 'border-t-indigo-600', iconColor: 'text-indigo-600', isAll: true },
    { label: 'HOT LEAD', icon: Icons.Flame, topColor: 'border-t-rose-500', iconColor: 'text-rose-500' },
    { label: 'WARM LEAD', icon: Icons.Sun, topColor: 'border-t-amber-500', iconColor: 'text-amber-500' },
    { label: 'COOL LEAD', icon: Icons.Circle, topColor: 'border-t-cyan-500', iconColor: 'text-cyan-500' },
    { label: 'CALL BACK', icon: Icons.PhoneCall, topColor: 'border-t-purple-500', iconColor: 'text-purple-500' },
    { label: 'GIVEN LOGIN', icon: Icons.LogIn, topColor: 'border-t-violet-600', iconColor: 'text-violet-600' },

    // Row 2 (6 Cards)
    { label: 'CIBIL PENDING', icon: Icons.AlertCircle, topColor: 'border-t-pink-500', iconColor: 'text-pink-500' },
    { label: 'DOCCUMENT PENDING', icon: Icons.FileText, topColor: 'border-t-teal-500', iconColor: 'text-teal-500' },
    { label: 'STATUS PENDING', icon: Icons.Clock, topColor: 'border-t-amber-500', iconColor: 'text-amber-500' },
    { label: 'APPROVED', icon: Icons.CheckCircle2, topColor: 'border-t-yellow-500', iconColor: 'text-yellow-600' },
    { label: 'DISBURSED', icon: Icons.Banknote, topColor: 'border-t-emerald-500', iconColor: 'text-emerald-600' },
    { label: 'REJECT', icon: Icons.XCircle, topColor: 'border-t-red-500', iconColor: 'text-red-500' },

    // Row 3 (5 Cards)
    { label: 'FOLLOW-UP', icon: Icons.PhoneForwarded, topColor: 'border-t-blue-500', iconColor: 'text-blue-500' },
    { label: 'DROPPED', icon: Icons.ArrowDownCircle, topColor: 'border-t-rose-500', iconColor: 'text-rose-500' },
    { label: 'PENDING', icon: Icons.Hourglass, topColor: 'border-t-amber-400', iconColor: 'text-amber-500' },
    { label: 'DEMO LEADS', icon: Icons.Sparkles, topColor: 'border-t-purple-500', iconColor: 'text-purple-500' },
    ...(cardCounts['EXECUTIVE & BRANCH MEET'] > 0
      ? [{ label: 'EXECUTIVE & BRANCH MEET', icon: Icons.Briefcase, topColor: 'border-t-sky-500', iconColor: 'text-sky-600' }]
      : []),
    { label: 'PIPELINE VALUE', icon: Icons.IndianRupee, topColor: 'border-t-amber-600', iconColor: 'text-amber-600', isValue: true }
  ];

  return (
    <div className="space-y-3.5 max-w-[1600px] mx-auto text-left px-2 sm:px-4 py-1.5">
      {/* 1. Header Bar matching Image 2 */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-2 border-b border-slate-200/80 dark:border-slate-800">
        <div className="flex items-start sm:items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center flex-shrink-0 shadow-sm">
            <Icons.BarChart2 className="w-4 h-4 stroke-[2.2]" />
          </div>
          <div>
            <div className="flex items-center gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-0.5">
              <span>Reports</span>
              <Icons.ChevronRight className="w-3 h-3 text-slate-400" />
              <span className="text-indigo-600 dark:text-indigo-400 font-extrabold">Lead Reports & Pipeline Analytics</span>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight uppercase">
                Lead Reports & Pipeline Analytics
              </h1>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 tracking-wider">
                <Icons.Users className="w-3 h-3" />
                {totalLeadsCount} Total Leads
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              Comprehensive chronological pipeline report, stage progression KPIs, and multi-filter analytics.
            </p>
          </div>
        </div>

        {/* Export Excel Button matching Image 2 */}
        <div className="flex items-center gap-2 self-start md:self-center">
          <button
            onClick={exportCSV}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg text-white bg-[#0284c7] hover:bg-[#0369a1] disabled:opacity-50 active:scale-[0.98] transition-all shadow-2xs cursor-pointer"
            title={`Export ${selectedKpiCard} (${(pagination.total || 0).toLocaleString('en-IN')} leads) to Excel`}
          >
            <Icons.Download className="w-3.5 h-3.5 text-sky-100" />
            <span>
              {exporting
                ? 'Exporting...'
                : `Export Excel — ${selectedKpiCard === 'PIPELINE VALUE' ? 'ALL LEADS' : selectedKpiCard} (${(pagination.total || 0).toLocaleString('en-IN')})`}
            </span>
          </button>
        </div>
      </div>

      {/* 2. The 17 Interactive Status KPI Cards Grid matching Image 2 */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-3 sm:gap-3.5">
        {statusCardsList.map((card) => {
          const isSelected = selectedKpiCard === card.label;
          const CardIcon = card.icon;

          let countVal = 0;
          let badgeText = '0.0%';
          let displayVal = '0';

          if (card.isValue) {
            displayVal = totalAmount >= 10000000 
              ? `₹${(totalAmount / 10000000).toFixed(2)}Cr` 
              : `₹${(totalAmount / 100000).toFixed(1)}L`;
            badgeText = 'Est. Volume';
          } else if (card.isAll) {
            countVal = totalLeadsCount;
            displayVal = countVal.toLocaleString('en-IN');
            badgeText = '100% Total';
          } else {
            countVal = getCardCount(card.label);
            displayVal = countVal.toLocaleString('en-IN');
            const pct = totalLeadsCount > 0 ? ((countVal / totalLeadsCount) * 100).toFixed(1) : '0.0';
            badgeText = `${pct}%`;
          }

          return (
            <div
              key={card.label}
              onClick={() => {
                setPage(1);
                if (selectedKpiCard === card.label && card.label !== 'ALL LEADS') {
                  setSelectedKpiCard('ALL LEADS');
                } else {
                  setSelectedKpiCard(card.label);
                }
              }}
              className={`relative flex flex-col justify-between p-3.5 rounded-2xl bg-white dark:bg-slate-900 transition-all duration-200 cursor-pointer select-none border-t-2 ${card.topColor} ${
                isSelected
                  ? 'ring-2 ring-indigo-500 border-indigo-500 shadow-md scale-[1.01]'
                  : 'border border-black/[0.08] dark:border-slate-800 hover:border-indigo-300 dark:hover:border-slate-700 shadow-3xs hover:shadow-xs'
              }`}
            >
              {/* Top: Label + Icon */}
              <div className="flex items-start justify-between gap-1.5 mb-2">
                <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 tracking-tight leading-tight uppercase truncate" title={card.label}>
                  {card.label}
                </span>
                <CardIcon className={`w-4 h-4 flex-shrink-0 ${card.iconColor}`} />
              </div>

              {/* Bottom: Count + Percentage Badge */}
              <div className="flex items-baseline justify-between gap-1 mt-1">
                <span className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white font-mono tracking-tight tabular-nums">
                  {displayVal}
                </span>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-md tabular-nums ${
                  card.isAll 
                    ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300' 
                    : card.isValue 
                    ? 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400' 
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}>
                  {badgeText}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* FILTER CONTROL CARD */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xs relative overflow-visible z-20">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500" />
        
        <div className="flex items-center justify-between gap-2 mb-5 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
              <Icons.Filter className="w-3.5 h-3.5" />
            </div>
            <h3 className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wider">
              Lead Analytics Filter Parameters
            </h3>
          </div>
          <button
            onClick={exportCSV}
            disabled={exporting}
            className="h-9 px-4 bg-indigo-50 hover:bg-indigo-100 disabled:opacity-50 text-indigo-700 dark:bg-indigo-950/60 dark:hover:bg-indigo-900 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800 text-xs font-bold uppercase tracking-wider rounded-xl shadow-3xs transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <Icons.Download className="w-3.5 h-3.5" />
            {exporting
              ? 'Exporting...'
              : `Export ${selectedKpiCard === 'PIPELINE VALUE' ? 'ALL LEADS' : selectedKpiCard} (${(pagination.total || 0).toLocaleString('en-IN')})`}
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-4">
          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider mb-1.5">
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                const v = e.target.value;
                setFromDate(v);
                if (v && toDate && v > toDate) setToDate(v);
                setPage(1);
              }}
              className="w-full h-10 px-3 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300 uppercase tracking-wider mb-1.5">
              To Date
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                const v = e.target.value;
                setToDate(v);
                if (v && fromDate && v < fromDate) setFromDate(v);
                setPage(1);
              }}
              className="w-full h-10 px-3 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 cursor-pointer"
            />
          </div>
          <MultiSelectDropdown
            label="Select Month"
            options={months}
            selectedValues={selectedMonths}
            onChange={(vals) => { setSelectedMonths(vals); setPage(1); }}
            placeholder="-All Months-"
          />
          <MultiSelectDropdown
            label="Select Year"
            options={years}
            selectedValues={selectedYears}
            onChange={(vals) => { setSelectedYears(vals); setPage(1); }}
            placeholder="-All Years-"
          />
          <MultiSelectDropdown
            label="Campaign Filter"
            options={campaignsList.length > 0 ? campaignsList : ['No Active Campaigns']}
            selectedValues={selectedCampaigns}
            onChange={(vals) => { setSelectedCampaigns(vals); setPage(1); }}
            placeholder="-All Campaigns-"
          />
          <MultiSelectDropdown
            label="Lead Status"
            options={statusOptions}
            selectedValues={selectedStatuses}
            onChange={(vals) => { setSelectedStatuses(vals); setPage(1); }}
            placeholder="-All Statuses-"
          />
          <MultiSelectDropdown
            label="Loan Type"
            options={loanTypes}
            selectedValues={selectedLoanTypes}
            onChange={(vals) => { setSelectedLoanTypes(vals); setPage(1); }}
            placeholder="-All Loan Types-"
          />
        </div>

        <div className="flex justify-end mt-6 pt-4 border-t border-slate-100 dark:border-slate-800">
          <button
            onClick={handleFilterClick}
            className="h-11 px-6 bg-gradient-to-r from-indigo-600 via-violet-600 to-purple-600 hover:from-indigo-700 hover:to-purple-700 active:scale-[0.98] text-white text-xs font-extrabold uppercase tracking-wider rounded-xl shadow-md shadow-indigo-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            <Icons.PieChart className="w-4 h-4" />
            Apply Report Filter
          </button>
        </div>
      </div>

      {/* DETAILED DATA TABLE (19 Columns matching user's spreadsheet in Images 1, 2, 3) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs relative">
        <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-500" />
        
        <div className="p-5 sm:p-6 pb-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-black text-slate-900 dark:text-white uppercase tracking-tight">
              Detailed Lead Audit Matrix (19 Columns)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Showing {filteredLeads.length > 0 ? ((pagination.page - 1) * pagination.limit + 1).toLocaleString('en-IN') : 0}–
              {((pagination.page - 1) * pagination.limit + filteredLeads.length).toLocaleString('en-IN')} of{' '}
              {(pagination.total || 0).toLocaleString('en-IN')} real pipeline records
            </p>
          </div>
          <button
            onClick={exportCSV}
            disabled={exporting}
            className="h-8 px-3 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 text-emerald-700 dark:bg-emerald-950/60 dark:hover:bg-emerald-900 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold uppercase rounded-lg transition-all flex items-center gap-1.5 cursor-pointer"
          >
            <Icons.FileSpreadsheet className="w-3.5 h-3.5" />
            {exporting
              ? 'Exporting...'
              : `Download ${selectedKpiCard === 'PIPELINE VALUE' ? 'ALL LEADS' : selectedKpiCard} (${(pagination.total || 0).toLocaleString('en-IN')})`}
          </button>
        </div>

        {isError ? (
          <div className="p-10 text-center">
            <p className="font-bold text-sm text-rose-600 dark:text-rose-400">
              {(queryError as any)?.response?.data?.error || (queryError as any)?.message || 'Failed to load lead reports.'}
            </p>
            <button
              type="button"
              onClick={handleFilterClick}
              className="mt-3 px-4 py-1.5 text-xs font-bold rounded-lg bg-rose-600 text-white hover:bg-rose-700 cursor-pointer"
            >
              Retry
            </button>
          </div>
        ) : loading ? (
          <div className="p-14 text-center text-xs text-slate-400">Loading lead report data...</div>
        ) : filteredLeads.length === 0 ? (
          <div className="py-14 text-center">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-indigo-500 to-purple-600 text-white flex items-center justify-center mx-auto mb-3 shadow-lg shadow-indigo-500/20">
              <Icons.Inbox className="w-6 h-6" />
            </div>
            <p className="font-extrabold text-sm text-slate-800 dark:text-slate-200">No lead records found</p>
            <p className="text-xs text-slate-400 mt-0.5">
              Try modifying your filter parameters above to view more leads.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto max-w-full">
            <table className="w-full text-left text-xs whitespace-nowrap min-w-[2000px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] font-black text-slate-700 dark:text-slate-200 uppercase tracking-wider h-11 bg-slate-50/90 dark:bg-slate-800/80 sticky top-0">
                  <th className="py-3 px-4 font-mono">Sl.No.</th>
                  <th className="py-3 px-4">Createddate</th>
                  <th className="py-3 px-4">data code</th>
                  <th className="py-3 px-4">location</th>
                  <th className="py-3 px-5">Customer Name</th>
                  <th className="py-3 px-5">Company name</th>
                  <th className="py-3 px-4">Mobile No</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">CASE DEATAILS</th>
                  <th className="py-3 px-5">Remarks</th>
                  <th className="py-3 px-4">lead_category</th>
                  <th className="py-3 px-4">Loan Amount</th>
                  <th className="py-3 px-5">Loan type</th>
                  <th className="py-3 px-5">Bank Names</th>
                  <th className="py-3 px-4">Source</th>
                  <th className="py-3 px-4">PSM</th>
                  <th className="py-3 px-4">Assigned To</th>
                  <th className="py-3 px-4">FollowUp Date</th>
                  <th className="py-3 px-4">Modified Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60 font-medium">
                {filteredLeads.map((item, idx) => {
                  const data = item.data || {};
                  
                  const slNo = (pagination.page - 1) * pagination.limit + idx + 1;
                  const createdDate = formatDateShort(item.createdAt || data.createdAt);
                  const campName = data.campaignName || data.campaign || (data.source && data.source.includes('DEMO') ? data.source : '');
                  const cleanCamp = campName ? String(campName).trim().toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-') : '';
                  const dataCode = (data.dataCode && !data.dataCode.startsWith('DC-') && !data.dataCode.startsWith('LND-'))
                    ? data.dataCode
                    : (data.data_code && !data.data_code.startsWith('DC-') && !data.data_code.startsWith('LND-'))
                    ? data.data_code
                    : (data.code && !data.code.startsWith('DC-') && !data.code.startsWith('LND-'))
                    ? data.code
                    : (cleanCamp ? `${cleanCamp}-DATA-${idx + 1}` : 'N/A');
                  const location = data.location || data.city || data.presentAddress || 'N/A';
                  
                  const customerName = data.customerName || [data.firstName, data.lastName].filter(Boolean).join(' ') || data.fullName || data.customer || data.name || 'N/A';
                  const companyName = data.company || data.firmName || data.firm_name || data.companyName || 'N/A';
                  const mobileNo = data.phone || data.mobile || data.contactNum || data.mobileNo || 'N/A';
                  const status = (data.status || 'HOT LEADS').toUpperCase();
                  const caseDetails = data.caseDetails || data.case_details || data.caseStatus || data.notes || data.remarks || 'Case under review';
                  const remarks = data.remarks || data.notes || data.remark || 'N/A';
                  const leadCategory = data.leadCategory || data.lead_category || data.category || 'A1 CATE';
                  
                  const loanAmountNum = Number(data.loanAmount || data.budget || data.amount);
                  const loanAmount = !isNaN(loanAmountNum) && loanAmountNum > 0 ? `₹${loanAmountNum.toLocaleString('en-IN')}` : 'N/A';
                  
                  const loanType = (data.loanType || data.loanProduct || data.product || 'SALARIED PERSONAL LOAN').toUpperCase();
                  const bankNames = data.bankNames || data.bank || data.businessPartner || 'N/A';
                  
                  // Source (Creator Name) - never fall back to registered campaign names
                  const registeredCampLower = new Set(campaignsList.map((c) => c.toLowerCase().trim()));
                  const assignedPerson = String(
                    (data.assignedTo && typeof data.assignedTo === 'object' ? `${data.assignedTo.firstName || ''} ${data.assignedTo.lastName || ''}`.trim() : data.assignedTo) ||
                    (data.assignedAgent && typeof data.assignedAgent === 'object' ? `${data.assignedAgent.firstName || ''} ${data.assignedAgent.lastName || ''}`.trim() : data.assignedAgent) ||
                    data.dialedBy ||
                    data.callerName ||
                    data.telecaller ||
                    ''
                  ).trim();

                  const rawSrc = String(data.source || '').trim();
                  const isCampSrc = rawSrc && (registeredCampLower.has(rawSrc.toLowerCase()) || rawSrc === campName);
                  let source = data.creatorName || data.createdByName || (!isCampSrc ? rawSrc : '');
                  if (!source || (source.toLowerCase() === 'super admin' && assignedPerson && assignedPerson.toLowerCase() !== 'super admin') || source === 'Ink CRM') {
                    source = assignedPerson || source || 'Telecaller';
                  }

                  // PSM
                  let psm = data.psm || data.psmName || 'N/A';
                  if (typeof psm === 'string' && psm.includes(',')) {
                    psm = Array.from(new Set(psm.split(',').map(s => s.trim()))).join(', ');
                  }
                  
                  let assignedTo = 'Unassigned';
                  if (data.assignedTo) {
                    if (typeof data.assignedTo === 'object') {
                      assignedTo = `${data.assignedTo.firstName || ''} ${data.assignedTo.lastName || ''}`.trim() || data.assignedTo.name || 'Assigned';
                    } else {
                      assignedTo = String(data.assignedTo);
                    }
                  }
                  
                  const followUpDate = data.followUpDate ? formatDateShort(data.followUpDate) : 'N/A';
                  const modifiedDate = formatDateTimeFull(item.updatedAt || data.updatedAt || item.createdAt);

                  return (
                    <tr key={item._id || idx} className="hover:bg-indigo-50/30 dark:hover:bg-slate-800/40 transition-colors h-12">
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400">{slNo}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300">{createdDate}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] font-bold text-indigo-600 dark:text-indigo-400">{dataCode}</td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{location}</td>
                      <td className="py-2.5 px-5 font-bold text-slate-900 dark:text-white">{customerName}</td>
                      <td className="py-2.5 px-5 text-slate-700 dark:text-slate-200">{companyName}</td>
                      <td className="py-2.5 px-4 font-mono text-slate-800 dark:text-slate-200">{mobileNo}</td>
                      <td className="py-2.5 px-4">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border font-mono ${
                          status.includes('DISBUS') || status.includes('APPROVED')
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800'
                            : status.includes('HOT')
                            ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800'
                            : status.includes('WARM') || status.includes('PENDING')
                            ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800'
                            : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
                        }`}>
                          {status}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300 max-w-[200px] truncate" title={caseDetails}>{caseDetails}</td>
                      <td className="py-2.5 px-5 text-slate-600 dark:text-slate-300 max-w-[220px] truncate" title={remarks}>{remarks}</td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{leadCategory}</td>
                      <td className="py-2.5 px-4 font-mono font-bold text-slate-900 dark:text-white">{loanAmount}</td>
                      <td className="py-2.5 px-5">
                        <span className="px-2 py-0.5 rounded bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 text-[10.5px] font-bold">
                          {loanType}
                        </span>
                      </td>
                      <td className="py-2.5 px-5 text-slate-700 dark:text-slate-200">{bankNames}</td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{source}</td>
                      <td className="py-2.5 px-4 text-slate-600 dark:text-slate-300">{psm}</td>
                      <td className="py-2.5 px-4 font-semibold text-slate-800 dark:text-slate-200">{assignedTo}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300">{followUpDate}</td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400">{modifiedDate}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && pagination.totalPages > 1 && (
          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/60 dark:bg-slate-900/60">
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Page <strong className="text-slate-800 dark:text-slate-200">{pagination.page}</strong> of{' '}
              <strong className="text-slate-800 dark:text-slate-200">{pagination.totalPages.toLocaleString('en-IN')}</strong> ({pagination.total.toLocaleString('en-IN')} leads)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage(1)}
                disabled={pagination.page <= 1}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                First
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={pagination.page <= 1}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                disabled={pagination.page >= pagination.totalPages}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
              <button
                type="button"
                onClick={() => setPage(pagination.totalPages)}
                disabled={pagination.page >= pagination.totalPages}
                className="px-2.5 py-1 text-xs font-bold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                Last
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

