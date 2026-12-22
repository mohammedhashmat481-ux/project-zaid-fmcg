import React, { useEffect, useState, useRef } from 'react';
import * as Icons from 'lucide-react';
import api, { FILE_BASE_URL } from '../services/api';
import { useThemeStore } from '../store/themeStore';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import { formatDate } from '../utils/dateFormatter';
import { useToastStore } from '../store/toastStore';
import SalesFunnel3D from '../components/SalesFunnel3D';
import SalesCallingVisualIntelligence from '../components/SalesCallingVisualIntelligence';
import { getStatusTokens } from '../utils/statusTokenMapper';

// Reusable Animated Number component with tabular-nums and ease-out interpolation
function AnimatedNumber({
  value,
  duration = 500,
  prefix = '',
  suffix = '',
  format
}: {
  value: number;
  duration?: number;
  prefix?: string;
  suffix?: string;
  format?: (n: number) => string;
}) {
  const [displayValue, setDisplayValue] = useState<number>(0);
  const startRef = useRef<number | null>(null);
  const targetRef = useRef<number>(value);

  useEffect(() => {
    targetRef.current = value;
    startRef.current = null;
    let frameId: number;

    const animate = (timestamp: number) => {
      if (!startRef.current) startRef.current = timestamp;
      const progress = Math.min((timestamp - startRef.current) / duration, 1);
      // easeOutCubic
      const ease = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(targetRef.current * ease);
      setDisplayValue(current);

      if (progress < 1) {
        frameId = requestAnimationFrame(animate);
      }
    };

    frameId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frameId);
  }, [value, duration]);

  const formatted = format ? format(displayValue) : displayValue.toLocaleString('en-IN');
  return (
    <span className="tabular-nums">
      {prefix}{formatted}{suffix}
    </span>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const { showToast } = useToastStore();
  const { branding } = useThemeStore();
  const [followupTab, setFollowupTab] = useState<'today' | 'upcoming'>('today');

  // File upload and History timeline states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingRecordId, setUploadingRecordId] = useState<string | null>(null);
  const [activeHistoryRecord, setActiveHistoryRecord] = useState<any | null>(null);
  const [historyActivities, setHistoryActivities] = useState<any[]>([]);
  const [historyDocuments, setHistoryDocuments] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Phone masking
  const [revealedPhones, setRevealedPhones] = useState<Record<string, boolean>>({});
  const togglePhoneReveal = (id: string) => {
    setRevealedPhones(prev => ({ ...prev, [id]: !prev[id] }));
  };

  // Download Today's Follow-ups ONLY (Excel .xlsx with full lead details)
  const [downloadingFollowups, setDownloadingFollowups] = useState(false);
  const handleDownloadTodayFollowups = async (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (downloadingFollowups) return;
    try {
      setDownloadingFollowups(true);
      const res = await api.get('/dashboard/today-followups/export');
      const rows: any[] = res.data?.records || [];
      const exportDate = res.data?.date || new Date().toISOString().slice(0, 10);

      if (rows.length === 0) {
        showToast("No today's follow-ups available to download.", 'info');
        return;
      }

      const XLSX = await import('xlsx');
      const sheetRows = rows.map((item, index) => ({
        'S.No': index + 1,
        'Lead No': item.leadNo || '',
        'Customer Name': item.customerName || '',
        'Phone': item.phone || '',
        'Email': item.email || '',
        'Company / Firm': item.company || '',
        'Location': item.location || '',
        'Status': item.status || '',
        'Follow-up Date': item.followUpDate || '',
        'Loan Type': item.loanType || '',
        'Loan Amount': item.loanAmount || '',
        'Bank Partner': item.bankPartner || '',
        'Assigned To': item.assignedTo || '',
        'PSM': item.psm || '',
        'Created By': item.createdBy || '',
        'Campaign': item.campaign || '',
        'Case Details': item.caseDetails || '',
        'Remarks / Notes': item.remarks || '',
        'Created Date': item.createdAt ? formatDate(item.createdAt) : ''
      }));

      const worksheet = XLSX.utils.json_to_sheet(sheetRows);
      worksheet['!cols'] = [
        { wch: 6 },
        { wch: 10 },
        { wch: 24 },
        { wch: 15 },
        { wch: 24 },
        { wch: 22 },
        { wch: 18 },
        { wch: 18 },
        { wch: 15 },
        { wch: 18 },
        { wch: 14 },
        { wch: 18 },
        { wch: 20 },
        { wch: 18 },
        { wch: 20 },
        { wch: 24 },
        { wch: 26 },
        { wch: 30 },
        { wch: 14 }
      ];
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, "Today's Followups");
      XLSX.writeFile(workbook, `Todays_Followups_${exportDate}.xlsx`);
      showToast(`Downloaded ${rows.length.toLocaleString('en-IN')} today's follow-ups.`, 'success');
    } catch (err) {
      console.error('Failed to download today followups:', err);
      showToast("Failed to download today's follow-ups.", 'error');
    } finally {
      setDownloadingFollowups(false);
    }
  };

  const extractLeadPhone = (obj: any): string => {
    if (!obj || typeof obj !== 'object') return '';
    const direct = obj.phone || obj.mobile || obj.contactNumber || obj.mobileNo || obj.name_contact_num || obj.contact_num || obj.contactNum || obj.contact || obj.phoneNumber || obj.phone_number || obj.mobile_no || obj.contact_number;
    if (direct && String(direct).trim() !== '' && String(direct).trim() !== 'N/A') {
      return String(direct).trim();
    }
    for (const key of Object.keys(obj)) {
      const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (
        cleanKey.includes('phone') ||
        cleanKey.includes('mobile') ||
        cleanKey.includes('contact') ||
        cleanKey.includes('cell') ||
        cleanKey === 'mob' ||
        cleanKey === 'tel'
      ) {
        const val = obj[key];
        if (val !== undefined && val !== null && String(val).trim() !== '' && String(val).trim() !== 'N/A') {
          return String(val).trim();
        }
      }
    }
    return '';
  };

  const maskPhoneNumber = (phone?: string, isRevealed: boolean = false) => {
    if (!phone || phone === 'N/A') return 'N/A';
    const clean = String(phone).trim();
    if (isRevealed) return clean;
    if (clean.length <= 4) return '******';
    if (clean.length === 10) {
      return `${clean.slice(0, 5)}*****`;
    }
    const prefixLen = Math.min(4, Math.floor(clean.length / 2));
    return `${clean.slice(0, prefixLen)}${'*'.repeat(Math.max(4, clean.length - prefixLen))}`;
  };

  // Fetch dynamic configured statuses from database (shared ['statuses'] cache key)
  const { data: configuredStatuses = [] } = useQuery({
    queryKey: ['statuses'],
    queryFn: async () => {
      const res = await api.get('/statuses').catch(() => ({ data: [] }));
      return Array.isArray(res.data) ? res.data : [];
    },
    staleTime: 10 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  // Fetch campaigns for Campaign Status section (capped at 100 for fast payload)
  const { data: campaignRecords } = useQuery({
    queryKey: ['dashboard-campaigns-list'],
    queryFn: async () => {
      const res = await api.get('/records/campaigns?limit=100').catch(() => ({ data: { records: [] } }));
      return res.data?.records || res.data || [];
    },
    staleTime: 60000,
    placeholderData: keepPreviousData
  });

  const handleUploadClick = (recordId: string) => {
    setUploadingRecordId(recordId);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !uploadingRecordId) return;

    const formData = new FormData();
    formData.append('file', file);
    formData.append('recordId', uploadingRecordId);

    try {
      await api.post('/documents/upload', formData, {
        headers: {
          'Content-Type': 'multipart/form-data'
        }
      });
      showToast('File uploaded successfully!', 'success');
    } catch (err) {
      showToast('Failed to upload file.', 'error');
    } finally {
      setUploadingRecordId(null);
    }
  };

  const openHistory = async (rec: any) => {
    setActiveHistoryRecord(rec);
    setLoadingHistory(true);
    try {
      const [activitiesRes, docsRes] = await Promise.all([
        api.get(`/records/leads/${rec._id}/activities`),
        api.get(`/documents`, { params: { recordId: rec._id } })
      ]);
      setHistoryActivities(activitiesRes.data);
      setHistoryDocuments(docsRes.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingHistory(false);
    }
  };

  // Fetch live dashboard metrics from database with 60s polling intervals and 60s cache
  const { 
    data: metricsData, 
    isLoading, 
    isError: isMetricsError, 
    error: metricsError, 
    refetch: refetchMetrics 
  } = useQuery({
    queryKey: ['dashboard-metrics'],
    queryFn: async () => {
      const res = await api.get('/dashboard/metrics');
      return res.data;
    },
    staleTime: 60000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData,
    retry: 1,
    refetchInterval: (query) => (query.state.error ? false : 60000),
    refetchOnWindowFocus: false
  });

  const { showLoading: showDelayedSkeleton, isTakingLonger } = useDelayedLoading(isLoading && !metricsData, 400);

  const { data: usersDropdown } = useQuery({
    queryKey: ['users-dropdown'],
    queryFn: async () => {
      const res = await api.get('/auth/users?purpose=dropdown');
      return res.data || [];
    },
    staleTime: 5 * 60 * 1000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData
  });

    // Fetch live leads for Visual Intelligence charts (cached for 30 seconds)
  const { data: visualLeads = [] } = useQuery({
    queryKey: ['dashboard-visual-leads'],
    queryFn: async () => {
      const res = await api.get('/records/leads?limit=100').catch(() => ({ data: { records: [] } }));
      return res.data?.records || res.data || [];
    },
    staleTime: 30 * 1000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const { data: myCampaignsData } = useQuery({
    queryKey: ['my-campaigns-list'],
    queryFn: async () => {
      const res = await api.get('/records/campaigns/my-campaigns');
      const data = res.data?.campaigns || res.data;
      return Array.isArray(data) ? data : [];
    },
    staleTime: 60000,
    gcTime: 15 * 60 * 1000,
    placeholderData: keepPreviousData
  });

  const resolveUserDisplayName = (val: any) => {
    if (!val) return 'Unassigned';
    if (typeof val === 'object') {
      if (val.firstName || val.lastName) return `${val.firstName || ''} ${val.lastName || ''}`.trim();
      if (val.name) return val.name;
      if (val.email) return val.email.split('@')[0];
    }
    const str = String(val).trim();
    if (!str || str === 'undefined' || str === 'null') return 'Unassigned';
    if (Array.isArray(usersDropdown)) {
      const found = usersDropdown.find((u: any) => 
        u._id === str || u.id === str || u.email?.toLowerCase() === str.toLowerCase() || u.userCode === str
      );
      if (found) {
        return `${found.firstName || ''} ${found.lastName || ''}`.trim() || found.name || found.email || str;
      }
    }
    if (/^[0-9a-fA-F]{24}$/.test(str)) {
      return 'Assigned Agent';
    }
    return str;
  };

  useEffect(() => {
    if (metricsData) {
      if (metricsData.todayFollowupsCount > 0) {
        setFollowupTab('today');
      } else if (metricsData.upcomingFollowupsCount > 0 || metricsData.isUpcoming) {
        setFollowupTab('upcoming');
      }
    }
  }, [metricsData]);

  // Canonical key resolver for status matching
  const getCanonicalKey = (name: string): string => {
    const upper = (name || '').toUpperCase().trim();
    if (upper === 'HOT' || upper === 'HOT LEAD' || upper === 'HOT LEADS') return 'HOT LEADS';
    if (upper === 'WARM' || upper === 'WARM LEAD' || upper === 'WARM LEADS' || upper === 'DEMO') return 'WARM LEADS';
    if (upper === 'COOL' || upper === 'COOL LEAD' || upper === 'COOL LEADS') return 'COOL LEAD';
    if (upper === 'CEDIL PENDING' || upper === 'CEBIL PENDING' || upper === 'CEDIL' || upper === 'CEBIL') return 'CEBIL PENDING';
    if (upper === 'DOCUMENT PENDING' || upper === 'DOCUMENTS PENDING' || upper === 'DOCS PENDING') return 'DOCUMENT PENDING';
    if (upper === 'APPROVAL PENDING' || upper === 'APPROVALS PENDING') return 'APPROVAL PENDING';
    if (upper === 'APPROVED BUT NOT DISBUSE' || upper === 'APPROVED BUT NOT DISBUSED' || upper === 'APPROVED BUT NOT DISBURSE') return 'APPROVED BUT NOT DISBUSE';
    if (upper === 'DISBUSED' || upper === 'DISBURSED' || upper === 'DISBURSED PENDING') return 'DISBUSED';
    if (upper === 'REJECTED' || upper === 'REJECT' || upper === 'REJECT PENDING') return 'REJECTED';
    if (upper === 'FOLLOWUP' || upper === 'FOLLOW-UP' || upper === 'FOLLOW UP') return 'FOLLOWUP';
    if (upper === 'DROPPED' || upper === 'DROP' || upper === 'DEAD LEADS' || upper === 'CLOSED') return 'DROPPED';
    if (upper === 'PENDING') return 'PENDING';
    if (upper === 'GIVEN LOGIN' || upper === 'LOGIN' || upper === 'LOGIN PENDING') return 'GIVEN LOGIN';
    return upper;
  };

  const getStatusCount = (lbl: string) => {
    if (!metricsData?.statusCounts) return 0;
    const raw = (lbl || '').trim();
    if (!raw) return 0;
    const upper = raw.toUpperCase();

    if (upper === "TODAY'S FOLLOWUPS") {
      return metricsData.todayFollowupsCount || 0;
    }

    const canonical = getCanonicalKey(raw);
    const counts = metricsData.statusCounts;

    // 1. Direct canonical lookup
    if (counts[canonical] !== undefined) {
      return Number(counts[canonical]);
    }
    // 2. Direct uppercase / raw lookup
    if (counts[upper] !== undefined) {
      return Number(counts[upper]);
    }
    if (counts[raw] !== undefined) {
      return Number(counts[raw]);
    }

    // 3. Stripped variations (e.g. "COOL" <-> "COOL LEAD")
    const stripped = upper.replace(/\s+LEADS?$/i, '').trim();
    if (stripped && counts[stripped] !== undefined) {
      return Number(counts[stripped]);
    }
    if (stripped && counts[`${stripped} LEAD`] !== undefined) {
      return Number(counts[`${stripped} LEAD`]);
    }
    if (stripped && counts[`${stripped} LEADS`] !== undefined) {
      return Number(counts[`${stripped} LEADS`]);
    }

    // 4. Singular / Plural variation tolerance
    const withoutS = upper.endsWith('S') ? upper.slice(0, -1) : upper;
    const withS = upper.endsWith('S') ? upper : `${upper}S`;
    if (counts[withoutS] !== undefined) {
      return Number(counts[withoutS]);
    }
    if (counts[withS] !== undefined) {
      return Number(counts[withS]);
    }

    return 0;
  };

  // Standard 13 Pipeline Stage Cards in accurate CRM workflow order
  const STANDARD_PIPELINE_CARDS = [
    { key: 'HOT LEADS', label: 'HOT LEADS', rawName: 'HOT LEADS', icon: Icons.Flame, accentColor: '#EF4444', sub: 'Stage #2', category: 'pipeline' },
    { key: 'WARM LEADS', label: 'WARM LEADS', rawName: 'WARM LEADS', icon: Icons.Sun, accentColor: '#F59E0B', sub: 'Stage #3', category: 'pipeline' },
    { key: 'COOL LEAD', label: 'COOL LEAD', rawName: 'COOL LEAD', icon: Icons.Snowflake, accentColor: '#06B6D4', sub: 'Stage #4', category: 'pipeline' },
    { key: 'CEBIL PENDING', label: 'CEBIL PENDING', rawName: 'CEBIL PENDING', icon: Icons.FileWarning, accentColor: '#E11D48', sub: 'Stage #5', category: 'followups' },
    { key: 'DOCUMENT PENDING', label: 'DOCUMENT PENDING', rawName: 'DOCUMENT PENDING', icon: Icons.FileText, accentColor: '#0284C7', sub: 'Stage #6', category: 'followups' },
    { key: 'APPROVAL PENDING', label: 'APPROVAL PENDING', rawName: 'APPROVAL PENDING', icon: Icons.Clock, accentColor: '#EA580C', sub: 'Stage #7', category: 'followups' },
    { key: 'APPROVED BUT NOT DISBUSE', label: 'APPROVED BUT NOT DISBUSE', rawName: 'APPROVED BUT NOT DISBUSE', icon: Icons.CheckCircle, accentColor: '#F59E0B', sub: 'Stage #8', category: 'pipeline' },
    { key: 'DISBUSED', label: 'DISBUSED', rawName: 'DISBUSED', icon: Icons.Banknote, accentColor: '#16A34A', sub: '✔ Closed Won', category: 'pipeline' },
    { key: 'REJECTED', label: 'REJECTED', rawName: 'REJECTED', icon: Icons.XOctagon, accentColor: '#E11D48', sub: '✕ Closed Final', category: 'pipeline' },
    { key: 'FOLLOWUP', label: 'FOLLOWUP', rawName: 'FOLLOWUP', icon: Icons.PhoneCall, accentColor: '#0284C7', sub: 'Stage #11', category: 'followups' },
    { key: 'DROPPED', label: 'DROPPED', rawName: 'DROPPED', icon: Icons.ArrowDownCircle, accentColor: '#EA580C', sub: '✕ Closed Final', category: 'pipeline' },
    { key: 'PENDING', label: 'PENDING', rawName: 'PENDING', icon: Icons.Hourglass, accentColor: '#F59E0B', sub: 'Stage #13', category: 'followups' },
    { key: 'GIVEN LOGIN', label: 'GIVEN LOGIN', rawName: 'GIVEN LOGIN', icon: Icons.KeyRound, accentColor: '#8B5CF6', sub: 'Stage #14', category: 'pipeline' }
  ];

  // Construct metric cards: uses database configured statuses from Settings -> Status, or falls back to defaults
  const getDynamicMetricCards = () => {
    const todaysFollowupsCard = {
      key: "TODAY'S FOLLOWUPS",
      label: "TODAY'S FOLLOWUPS",
      rawName: "TODAY'S FOLLOWUPS",
      category: 'followups',
      icon: Icons.Calendar,
      sub: 'Due Today',
      accentColor: '#4F46E5'
    };

    // 1. If statuses are configured in the database, render directly from configured statuses
    if (Array.isArray(configuredStatuses) && configuredStatuses.length > 0) {
      const cards = configuredStatuses
        .slice()
        .sort((a: any, b: any) => (a.order ?? 0) - (b.order ?? 0))
        .filter((s: any) => s.dashboardVisibility !== false)
        .map((st: any) => {
          const upper = (st.name || '').toUpperCase().trim();
          const IconComp = (Icons as any)[st.icon] || Icons.Circle;
          const themeTokens = getStatusTokens(st);
          return {
            key: upper,
            label: upper,
            rawName: st.name,
            category: st.pipelinePosition > 0 ? 'pipeline' : 'overview',
            accentColor: st.color || themeTokens.accentHex,
            icon: IconComp,
            sub: st.isFinal 
              ? (st.isSuccess ? '✔ Closed Won' : '✕ Closed Final') 
              : (st.pipelinePosition > 0 ? `Stage #${st.pipelinePosition}` : 'Pipeline Stage')
          };
        });

      return [...cards, todaysFollowupsCard];
    }

    // 2. Fallback to default pipeline cards if database has no statuses yet
    return [...STANDARD_PIPELINE_CARDS, todaysFollowupsCard];
  };

  // Convert pipeline stage data to array with dynamic percentage scaling
  const rawPipeline = [
    { 
      name: 'Lead Ingestion / New', 
      val: metricsData?.pipelineData?.['Prospecting'] ?? (getStatusCount('NEW') * 50000), 
      count: getStatusCount('NEW'),
      icon: Icons.UserPlus,
      color: '#4F46E5',
      bgTint: 'rgba(79, 70, 229, 0.1)'
    },
    { 
      name: 'Qualification & Hot Leads', 
      val: metricsData?.pipelineData?.['Qualification'] ?? 0, 
      count: getStatusCount('HOT') + getStatusCount('WARM') + getStatusCount('COOL LEAD'),
      icon: Icons.Flame,
      color: '#059669',
      bgTint: 'rgba(5, 150, 105, 0.1)'
    },
    { 
      name: 'Proposal & Documentation', 
      val: metricsData?.pipelineData?.['Proposal'] ?? 0, 
      count: getStatusCount('DOCUMENT PENDING') + getStatusCount('CEBIL PENDING') + getStatusCount('CEDIL PENDING'),
      icon: Icons.FileText,
      color: '#D97706',
      bgTint: 'rgba(217, 119, 6, 0.1)'
    },
    { 
      name: 'Negotiation & Approval', 
      val: metricsData?.pipelineData?.['Negotiation'] ?? 0, 
      count: getStatusCount('APPROVAL PENDING'),
      icon: Icons.TrendingUp,
      color: '#EA580C',
      bgTint: 'rgba(234, 88, 12, 0.1)'
    },
    { 
      name: 'Disbursed / Closed Won', 
      val: metricsData?.pipelineData?.['Closed Won'] ?? 0, 
      count: getStatusCount('APPROVED') + getStatusCount('DISBURSED') + getStatusCount('DISBUSED'),
      icon: Icons.CheckCircle2,
      color: '#7C3AED',
      bgTint: 'rgba(124, 58, 237, 0.1)'
    }
  ];

  const maxPipelineVal = Math.max(...rawPipeline.map(s => Number(s.val) || 0), 1);

  const totalPipeline = rawPipeline.reduce((a, b) => a + Number(b.val), 0);
  const activeDeals = metricsData?.dealStatus?.open || 0;
  const avgDealSize = activeDeals > 0 ? Math.round(totalPipeline / activeDeals) : 0;

  const wonCount = metricsData?.dealStatus?.won || 0;
  const lostCount = metricsData?.dealStatus?.lost || 0;
  const totalClosed = wonCount + lostCount;
  const winRate = totalClosed > 0 ? Math.round((wonCount / totalClosed) * 100) : 0;

  if (showDelayedSkeleton && !metricsData) {
    return (
      <div className="space-y-6 max-w-[1400px] mx-auto text-left px-4 md:px-8 py-6">
        <div className="h-8 w-64 rounded-control animate-shimmer bg-surface-raised"></div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-32 rounded-card animate-shimmer bg-surface-card border border-border-subtle"></div>
          ))}
        </div>
        {isTakingLonger && (
          <div className="p-4 bg-status-warm-bg border border-status-warm-border rounded-card text-center space-y-2">
            <p className="text-xs font-semibold text-status-warm-text">Taking longer than usual...</p>
            <button
              onClick={() => refetchMetrics()}
              className="px-3.5 py-1.5 bg-brand-500 hover:bg-brand-600 text-brand-contrast text-xs font-semibold rounded-control shadow-card transition-colors cursor-pointer"
            >
              Retry Connection
            </button>
          </div>
        )}
      </div>
    );
  }

  if (isMetricsError && !metricsData) {
    return (
      <div className="max-w-[1400px] mx-auto text-left px-4 md:px-8 py-12">
        <div className="p-6 rounded-card bg-surface-card border border-status-danger-border shadow-card text-center max-w-lg mx-auto space-y-4">
          <div className="w-12 h-12 rounded-control bg-status-danger-bg text-status-danger flex items-center justify-center mx-auto border border-status-danger-border">
            <Icons.AlertCircle className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-base font-bold text-content-primary">Unable to Load Dashboard Data</h3>
            <p className="text-xs text-content-muted mt-1">
              {(metricsError as any)?.message || 'The request was blocked or could not reach the server.'}
            </p>
          </div>
          <button
            onClick={() => refetchMetrics()}
            className="inline-flex items-center gap-2 px-4 py-2 bg-brand-500 hover:bg-brand-600 text-brand-contrast text-xs font-semibold rounded-control shadow-card transition-colors cursor-pointer"
          >
            <Icons.RefreshCw className="w-3.5 h-3.5" />
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-[1400px] mx-auto text-left px-0 py-0.5">
      
      {/* 1. COMPACT TELEMETRY HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-border-subtle">
        <div>
          <h1 className="text-lg sm:text-xl font-bold text-content-primary tracking-tight">
            Dashboard
          </h1>
          <p className="text-xs text-content-muted mt-0.5">
            Live pipeline velocity, status distributions, and scheduled follow-ups
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Total Leads Badge */}
          <Link
            to="/modules/leads"
            className="group h-8.5 px-3 bg-surface-card hover:bg-surface-raised text-content-secondary hover:text-content-primary rounded-control flex items-center gap-2 border border-border-subtle shadow-card transition-colors text-xs font-semibold"
            title="View All Leads"
          >
            <Icons.Layers className="w-3.5 h-3.5 text-brand-500" />
            <span className="hidden sm:inline">All Leads:</span>
            <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-brand-500/10 text-brand-600 dark:text-brand-400 tabular-nums">
              {(metricsData?.totalLeads ?? 0).toLocaleString('en-IN')}
            </span>
          </Link>

          {/* Quick Create Lead CTA */}
          <Link 
            to="/modules/leads/new" 
            className="group h-8.5 px-3.5 bg-brand-500 hover:bg-brand-600 active:bg-brand-700 text-brand-contrast rounded-control flex items-center gap-2 shadow-card hover:shadow-card-hover transition-all text-xs font-semibold"
          >
            <Icons.Plus className="w-4.5 h-4.5 stroke-[2.5]" />
            <span>Create Lead</span>
          </Link>
        </div>
      </div>

      {/* 2. OVERVIEW STATUS KPI CARDS (Compact, Flat, High-Density Linear/Stripe Style) */}
      <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 sm:gap-3">
        {getDynamicMetricCards().map((metric, idx) => {
          const Icon = metric.icon;
          const count = getStatusCount(metric.rawName || metric.label);
          const isZero = count === 0;
          const tokens = getStatusTokens({
            name: metric.rawName || metric.label,
            color: metric.accentColor
          });

          return (
            <Link
              to={
                metric.rawName === "TODAY'S FOLLOWUPS"
                  ? '/modules/leads?followup=today'
                  : `/modules/leads?status=${encodeURIComponent(metric.rawName || metric.label)}`
              }
              key={idx} 
              className="group flex flex-col justify-between bg-surface-card border border-border-subtle rounded-control shadow-2xs hover:shadow-card hover:-translate-y-0.5 hover:border-brand-500/40 transition-all duration-150 relative overflow-hidden text-left p-3 select-none"
            >
              {/* 2.5px Top Accent Bar */}
              <div 
                className="absolute top-0 left-0 right-0 h-[2.5px]"
                style={{ backgroundColor: tokens.accentHex }}
              />

              {/* Card Header: Label & Tinted Icon */}
              <div className="flex items-center justify-between gap-2 mb-1.5 pt-0.5">
                <span 
                  className="text-[11px] font-bold uppercase tracking-wider text-content-secondary truncate"
                  title={metric.label}
                >
                  {metric.label}
                </span>
                <div 
                  className={`w-6 h-6 rounded-control flex items-center justify-center flex-shrink-0 transition-transform duration-150 group-hover:scale-105 ${tokens.iconBgClass}`}
                >
                  <Icon className="w-3 h-3 stroke-[2.2]" />
                </div>
              </div>

              {/* Card Metric: Number & Zero State */}
              <div className="flex items-baseline gap-1.5 mb-2">
                <span className="text-2xl font-bold tracking-tight text-content-primary tabular-nums leading-none">
                  <AnimatedNumber value={count} />
                </span>
                {isZero && (
                  <span className="text-[10px] font-medium text-content-muted">
                    No leads
                  </span>
                )}
              </div>

              {/* Card Footer: Status Dot + Subtext + Download (TODAY'S FOLLOWUPS only) + Arrow */}
              <div className="pt-2 border-t border-border-subtle/70 flex items-center justify-between gap-2 mt-auto">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${tokens.dotClass}`}
                    style={{ backgroundColor: tokens.accentHex }}
                  />
                  <span className="text-[10.5px] font-medium text-content-muted truncate">
                    {metric.sub}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0">
                  {metric.rawName === "TODAY'S FOLLOWUPS" && (
                    <button
                      type="button"
                      onClick={handleDownloadTodayFollowups}
                      disabled={isZero || downloadingFollowups}
                      title={isZero ? "No follow-ups to download" : "Download Today's Follow-ups (Excel)"}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-control text-[10.5px] font-semibold bg-brand-500/10 text-brand-600 dark:text-brand-400 hover:bg-brand-500 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      {downloadingFollowups ? (
                        <Icons.Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Icons.Download className="w-3 h-3" />
                      )}
                      <span>{downloadingFollowups ? 'Exporting...' : 'Download'}</span>
                    </button>
                  )}
                  <Icons.ArrowRight className="w-3 h-3 text-content-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand-500 flex-shrink-0" />
                </div>
              </div>
            </Link>
          );
        })}
      </div>

      {/* 3. CAMPAIGN STATUS & EXECUTION TELEMETRY */}
      {(() => {
        const campaignsList: any[] = Array.isArray(myCampaignsData) ? myCampaignsData : ((myCampaignsData as any)?.campaigns || []);
        const totalCampaigns = campaignsList.length;
        const completedCampaigns = campaignsList.filter((c: any) => c.yetToDial === 0 && (c.totalAssigned > 0 || c.dialed > 0)).length;
        const inProgressCampaigns = campaignsList.filter((c: any) => c.yetToDial > 0 && c.dialed > 0).length;
        const yetToStartCampaigns = campaignsList.filter((c: any) => c.dialed === 0 && c.totalAssigned > 0).length;

        const totalLeadsDialed = campaignsList.reduce((acc: number, c: any) => acc + (Number(c.dialed) || 0), 0);
        const totalLeadsAllocated = campaignsList.reduce((acc: number, c: any) => acc + (Number(c.totalAssigned) || 0), 0);
        const remainingLeads = Math.max(0, totalLeadsAllocated - totalLeadsDialed);
        const dialedPercentage = totalLeadsAllocated > 0 ? Math.round((totalLeadsDialed / totalLeadsAllocated) * 100) : 0;
        const activeCampaignName = campaignsList[0]?.campaignName || (totalCampaigns > 0 ? "Active Telephony Drive" : "No active campaigns assigned");

        return (
          <div id="campaign-section" className="w-full">
            <div className="bg-surface-card border border-border-subtle rounded-card p-5 sm:p-6 shadow-card transition-all duration-150">
              
              {/* Header Bar */}
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-5">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-control bg-status-warm-bg border border-status-warm-border flex items-center justify-center text-status-warm shadow-xs flex-shrink-0">
                    <Icons.Megaphone className="w-5 h-5 stroke-[2]" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base sm:text-lg font-bold text-content-primary tracking-tight">Campaign Status</h3>
                      <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-status-warm-bg text-status-warm-text border border-status-warm-border tabular-nums">
                        {totalCampaigns} Drives
                      </span>
                    </div>
                    <p className="text-xs text-content-muted mt-0.5">Execution overview across assigned dialing queues</p>
                  </div>
                </div>

                <Link 
                  to="/my-campaign" 
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-content-secondary hover:text-content-primary bg-surface-card hover:bg-surface-raised px-3.5 py-2 rounded-control border border-border-subtle shadow-card transition-colors"
                >
                  <span>View All Campaigns</span>
                  <Icons.ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              {/* 4 Clean Metric Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-5">
                {/* 1. TOTAL CAMPAIGNS */}
                <div 
                  onClick={() => navigate('/my-campaign')}
                  className="p-4 sm:p-5 bg-surface-card border border-border-subtle rounded-card shadow-card hover:shadow-card-hover hover:border-brand-500/30 transition-all cursor-pointer group text-left"
                >
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-semibold text-content-muted uppercase tracking-wider">Total Campaigns</span>
                    <div className="w-8 h-8 rounded-control bg-brand-500/10 text-brand-600 dark:text-brand-400 flex items-center justify-center">
                      <Icons.Megaphone className="w-4 h-4 stroke-[2]" />
                    </div>
                  </div>
                  <h4 className="text-2xl sm:text-3xl font-bold text-content-primary tracking-tight tabular-nums">
                    <AnimatedNumber value={totalCampaigns} />
                  </h4>
                  <p className="text-xs text-content-muted mt-1">All active telephony drives</p>
                </div>

                {/* 2. COMPLETED CAMPAIGN */}
                <div 
                  onClick={() => navigate('/my-campaign')}
                  className="p-4 sm:p-5 bg-surface-card border border-border-subtle rounded-card shadow-card hover:shadow-card-hover hover:border-status-success/30 transition-all cursor-pointer group text-left"
                >
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-semibold text-content-muted uppercase tracking-wider">Completed</span>
                    <div className="w-8 h-8 rounded-control bg-status-success-bg text-status-success flex items-center justify-center border border-status-success-border">
                      <Icons.CheckCircle2 className="w-4 h-4 stroke-[2]" />
                    </div>
                  </div>
                  <h4 className="text-2xl sm:text-3xl font-bold text-content-primary tracking-tight tabular-nums">
                    <AnimatedNumber value={completedCampaigns} />
                  </h4>
                  <p className="text-xs text-content-muted mt-1">100% Dialed & Closed</p>
                </div>

                {/* 3. INPROGRESS */}
                <div 
                  onClick={() => navigate('/my-campaign')}
                  className="p-4 sm:p-5 bg-surface-card border border-border-subtle rounded-card shadow-card hover:shadow-card-hover hover:border-status-info/30 transition-all cursor-pointer group text-left"
                >
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-semibold text-content-muted uppercase tracking-wider">In Progress</span>
                    <div className="w-8 h-8 rounded-control bg-status-info-bg text-status-info flex items-center justify-center border border-status-info-border">
                      <Icons.PhoneCall className="w-4 h-4 stroke-[2]" />
                    </div>
                  </div>
                  <h4 className="text-2xl sm:text-3xl font-bold text-content-primary tracking-tight tabular-nums">
                    <AnimatedNumber value={inProgressCampaigns} />
                  </h4>
                  <p className="text-xs text-content-muted mt-1">Currently active calling</p>
                </div>

                {/* 4. YET TO START */}
                <div 
                  onClick={() => navigate('/my-campaign')}
                  className="p-4 sm:p-5 bg-surface-card border border-border-subtle rounded-card shadow-card hover:shadow-card-hover hover:border-status-warm/30 transition-all cursor-pointer group text-left"
                >
                  <div className="flex justify-between items-center mb-2">
                    <span className="text-xs font-semibold text-content-muted uppercase tracking-wider">Yet To Start</span>
                    <div className="w-8 h-8 rounded-control bg-status-warm-bg text-status-warm flex items-center justify-center border border-status-warm-border">
                      <Icons.Clock className="w-4 h-4 stroke-[2]" />
                    </div>
                  </div>
                  <h4 className="text-2xl sm:text-3xl font-bold text-content-primary tracking-tight tabular-nums">
                    <AnimatedNumber value={yetToStartCampaigns} />
                  </h4>
                  <p className="text-xs text-content-muted mt-1">Queued drives</p>
                </div>
              </div>

              {/* Execution Progress Banner */}
              <div className="p-5 sm:p-6 bg-slate-900 border border-slate-800 rounded-card shadow-card relative overflow-hidden text-left text-white">
                <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-brand-500 via-indigo-500 to-emerald-400 opacity-90" />

                <div className="flex items-center justify-between text-xs mb-3 relative z-10">
                  <div className="flex items-center gap-2">
                    <Icons.Activity className="w-4 h-4 text-brand-400" />
                    <span className="font-semibold uppercase tracking-wider text-xs text-white">
                      Overall Campaign Execution
                    </span>
                  </div>

                  <div className="bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 font-bold text-xs px-2.5 py-0.5 rounded-full flex items-center gap-1.5 tabular-nums">
                    <span className="relative flex h-2 w-2">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                      <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                    </span>
                    <span>{dialedPercentage}% DIALED</span>
                  </div>
                </div>

                <div className="flex items-baseline justify-between text-xs sm:text-sm mb-2 px-0.5 relative z-10">
                  <div className="flex items-baseline gap-2">
                    <span className="text-base sm:text-lg font-bold text-white tracking-tight tabular-nums">
                      {totalLeadsDialed.toLocaleString('en-IN')}
                    </span>
                    <span className="text-xs text-slate-400">
                      of {totalLeadsAllocated.toLocaleString('en-IN')} Leads Dialed
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-slate-300 tabular-nums">
                    {remainingLeads.toLocaleString('en-IN')} Remaining
                  </span>
                </div>

                <div className="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden mb-3 relative">
                  <div 
                    className="h-full rounded-full transition-all duration-700 ease-out relative" 
                    style={{ 
                      width: `${totalLeadsAllocated > 0 ? Math.max(dialedPercentage, 4) : 0}%`,
                      background: 'linear-gradient(90deg, #3B82F6 0%, #06B6D4 50%, #10B981 100%)'
                    }} 
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs relative z-10">
                  <div className="flex items-center gap-2 bg-white/5 border border-white/10 px-3 py-1 rounded-control max-w-full sm:max-w-md truncate">
                    <Icons.PhoneCall className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                    <span className="text-slate-300 font-medium text-xs truncate">
                      {activeCampaignName}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-control self-start sm:self-auto">
                    <Icons.Target className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-400 font-semibold text-xs">
                      Target: 100%
                    </span>
                  </div>
                </div>

              </div>

            </div>
          </div>
        );
      })()}

      {/* 3.5. SALES & CALLING VISUAL INTELLIGENCE (Image 1 Feature) */}
      <SalesCallingVisualIntelligence
        leads={visualLeads}
        statusCounts={metricsData?.statusCounts}
        totalLeadsCount={metricsData?.totalLeads}
      />

      {/* 4. TODAY'S & UPCOMING FOLLOWUP LEADS DETAILS */}
      <div className="bg-surface-card border border-border-subtle rounded-card p-5 sm:p-6 shadow-card overflow-hidden text-left">
        <div className="pb-4 border-b border-border-subtle flex flex-wrap items-center justify-between gap-4 mb-5">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-control bg-brand-500/10 border border-brand-500/20 flex items-center justify-center text-brand-600 dark:text-brand-400 shadow-xs">
              <Icons.CalendarClock className="w-4.5 h-4.5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-content-primary">
                Followup Leads Details
              </h2>
              <p className="text-xs text-content-muted mt-0.5">
                {followupTab === 'today' ? "Scheduled for action today" : "Upcoming scheduled followups"}
              </p>
            </div>
          </div>

          {/* Segmented Pill Tabs + Download Button (Today's Followups ONLY) */}
          <div className="flex flex-wrap items-center gap-2">
            {followupTab === 'today' && (
              <button
                type="button"
                onClick={handleDownloadTodayFollowups}
                disabled={!(metricsData?.todayFollowupsCount > 0) || downloadingFollowups}
                title="Download all Today's Follow-ups as Excel"
                className="px-3 py-1.5 rounded-control text-xs font-semibold bg-brand-500 hover:bg-brand-600 text-brand-contrast disabled:opacity-40 disabled:cursor-not-allowed shadow-card transition-all flex items-center gap-1.5 cursor-pointer"
              >
                {downloadingFollowups ? (
                  <Icons.Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Icons.Download className="w-3.5 h-3.5" />
                )}
                <span>{downloadingFollowups ? 'Downloading...' : 'Download Excel'}</span>
              </button>
            )}

            <div className="flex items-center bg-surface-raised border border-border-subtle p-1 rounded-control shadow-card">
              <button
                onClick={() => setFollowupTab('today')}
                className={`px-3 py-1.5 rounded-control text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  followupTab === 'today'
                    ? 'bg-surface-card text-brand-600 dark:text-brand-400 shadow-card'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                <Icons.Calendar className="w-3.5 h-3.5" />
                <span>Today's Followups</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums font-mono ${
                  followupTab === 'today' ? 'bg-brand-500/10 text-brand-600 dark:text-brand-400 font-bold' : 'bg-surface-card text-content-muted'
                }`}>
                  {metricsData?.todayFollowupsCount || 0}
                </span>
              </button>

              <button
                onClick={() => setFollowupTab('upcoming')}
                className={`px-3 py-1.5 rounded-control text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer ${
                  followupTab === 'upcoming'
                    ? 'bg-surface-card text-brand-600 dark:text-brand-400 shadow-card'
                    : 'text-content-secondary hover:text-content-primary'
                }`}
              >
                <Icons.Clock className="w-3.5 h-3.5" />
                <span>Upcoming Followups</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums font-mono ${
                  followupTab === 'upcoming' ? 'bg-brand-500/10 text-brand-600 dark:text-brand-400 font-bold' : 'bg-surface-card text-content-muted'
                }`}>
                  {metricsData?.upcomingFollowupsCount || 0}
                </span>
              </button>
            </div>
          </div>
        </div>
        
        <div className="space-y-4">
          {(() => {
            const activeList = followupTab === 'today'
              ? (metricsData?.todayFollowupsList || [])
              : (metricsData?.upcomingFollowupsList?.length ? metricsData.upcomingFollowupsList : (metricsData?.todayFollowupsList || []));

            if (!activeList || activeList.length === 0) {
              return (
                <div className="py-12 bg-surface-raised border border-border-subtle rounded-card flex flex-col items-center justify-center text-center">
                  <div className="w-12 h-12 rounded-full bg-surface-card border border-border-subtle flex items-center justify-center mb-3 text-content-muted">
                    <Icons.CheckCircle2 className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-semibold text-content-primary">
                    {followupTab === 'today' ? "No follow-ups scheduled today." : "No upcoming follow-ups scheduled."}
                  </h3>
                  <p className="text-xs text-content-muted mt-0.5">All scheduled outreach items are up to date.</p>
                </div>
              );
            }

            return activeList.map((rec: any, idx: number) => {
              const leadSerial = idx + 1;
              const leadNo = rec.data?.leadNo || rec.data?.leadNumber
                ? String(rec.data.leadNo || rec.data.leadNumber).padStart(2, '0')
                : String(leadSerial).padStart(2, '0');
              const leadName = `${rec.data?.firstName || ''} ${rec.data?.lastName || ''}`.trim() || rec.data?.fullName || rec.data?.customerName || rec.data?.name || rec.data?.leadName || 'N/A';
              const leadLocation = rec.data?.location || [rec.data?.city, rec.data?.state].filter(Boolean).join(', ') || rec.data?.city || rec.data?.presentAddress || rec.data?.address || 'N/A';
              const amountVal = rec.data?.budget ?? rec.data?.loanAmount ?? rec.data?.amount;
              const formattedAmount = amountVal != null && amountVal !== '' ? `₹${Number(amountVal).toLocaleString('en-IN')}` : 'N/A';
              const createdByName = rec.createdBy?.firstName 
                ? `${rec.createdBy.firstName} ${rec.createdBy.lastName || ''}`.trim()
                : (rec.createdBy?.name || rec.createdBy?.email?.split('@')[0] || (typeof rec.createdBy === 'string' && rec.createdBy.length < 25 && !rec.createdBy.match(/^[0-9a-fA-F]{24}$/) ? rec.createdBy : '') || rec.data?.source || rec.data?.createdBy || 'Super Admin');

              const assignedToName = rec.data?.assignedToName || resolveUserDisplayName(rec.data?.assignedTo || rec.data?.assignTo || rec.assignedTo);
              const assignedByName = rec.data?.assignedByName 
                ? resolveUserDisplayName(rec.data.assignedByName) 
                : (rec.data?.assignedBy 
                    ? resolveUserDisplayName(rec.data.assignedBy) 
                    : (createdByName && createdByName !== 'System' && createdByName !== 'N/A' ? createdByName : 'System Router'));
              const psmName = rec.data?.psmName || resolveUserDisplayName(rec.data?.psm || rec.data?.assignedTo || 'Unassigned');
              const statusTokens = getStatusTokens(rec.data?.status || 'HOT');
              const rawStatus = (rec.data?.status || 'NEW').toUpperCase();
              const statusBadgeText = rawStatus.endsWith('LEAD') || rawStatus.endsWith('LEADS') 
                ? rawStatus 
                : `${rawStatus} LEAD`;

              let statusBadgeStyle = 'border border-slate-300 bg-slate-50 text-slate-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300';
              let StatusBadgeIcon: any = Icons.Sparkles;

              if (rawStatus.includes('HOT')) {
                statusBadgeStyle = 'border border-rose-200 bg-rose-50 text-rose-600 dark:bg-rose-950/40 dark:border-rose-900/60 dark:text-rose-400';
                StatusBadgeIcon = Icons.Flame;
              } else if (rawStatus.includes('CALL NOT CONNECT') || rawStatus.includes('NOT CONNECT')) {
                statusBadgeStyle = 'border border-sky-200 bg-sky-50 text-sky-600 dark:bg-sky-950/40 dark:border-sky-900/60 dark:text-sky-400';
                StatusBadgeIcon = Icons.PhoneOff;
              } else if (rawStatus.includes('WARM') || rawStatus.includes('DEMO')) {
                statusBadgeStyle = 'border border-amber-200 bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:border-amber-900/60 dark:text-amber-400';
                StatusBadgeIcon = Icons.Zap;
              } else if (rawStatus.includes('DISBURS') || rawStatus.includes('APPROV') || rawStatus.includes('WON')) {
                statusBadgeStyle = 'border border-emerald-200 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-900/60 dark:text-emerald-400';
                StatusBadgeIcon = Icons.CheckCircle2;
              } else if (rawStatus.includes('REJECT') || rawStatus.includes('DROP') || rawStatus.includes('DEAD')) {
                statusBadgeStyle = 'border border-slate-300 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400';
                StatusBadgeIcon = Icons.XCircle;
              } else {
                statusBadgeStyle = 'border border-indigo-200 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:border-indigo-900/60 dark:text-indigo-400';
                StatusBadgeIcon = Icons.PhoneCall;
              }

              const dataCodeVal = rec.data?.dataCode || rec.data?.data_code || rec.data?.code || (rec.data?.campaignName ? `${String(rec.data.campaignName).trim().toUpperCase().replace(/[^A-Z0-9]/g, '-')}-DATA-${leadSerial}` : 'N/A');
              const leadCategoryVal = rec.data?.leadCategory || rec.data?.lead_category || 'N/A';
              const campaignVal = rec.data?.campaignName || rec.data?.campaign || 'N/A';
              const sourceVal = rec.data?.source || rec.data?.leadSource || 'Direct';

              const remarksText = rec.data?.notes 
                ? rec.data.notes.replace(/<[^>]*>/g, '') 
                : (rec.data?.remarks || 'N/A');

              const rawPhone = extractLeadPhone(rec.data) || '';
              const displayedPhone = rawPhone && rawPhone !== 'N/A'
                ? maskPhoneNumber(rawPhone, false)
                : 'N/A';

              // Data Code
              const rawDataCode = rec.data?.dataCode || rec.data?.data_code || rec.data?.code || rec.data?.datacode || '';
              let cleanDataCode = (rawDataCode && !['N/A', 'UNDEFINED', 'NULL'].includes(String(rawDataCode).toUpperCase())) ? String(rawDataCode).trim() : '';
              if (!cleanDataCode && rec.data) {
                for (const [k, v] of Object.entries(rec.data)) {
                  const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                  if (cleanK.includes('datacode') || cleanK.includes('leadcode') || cleanK.includes('customercode') || cleanK.includes('datano') || cleanK === 'code' || cleanK === 'dcode') {
                    if (v && !['N/A', 'UNDEFINED', 'NULL'].includes(String(v).toUpperCase()) && String(v).trim()) {
                      cleanDataCode = String(v).trim();
                      break;
                    }
                  }
                }
              }

              // Lead Category
              const rawCategory = rec.data?.leadCategory || rec.data?.lead_category || rec.data?.category || '';
              let cleanCategory = (rawCategory && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN'].includes(String(rawCategory).toUpperCase())) ? String(rawCategory).trim() : '';
              if (!cleanCategory && rec.data) {
                for (const [k, v] of Object.entries(rec.data)) {
                  const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                  if (cleanK.includes('category') || cleanK.includes('leadcat') || cleanK.includes('cattype') || cleanK.includes('leadtype')) {
                    if (v && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN'].includes(String(v).toUpperCase()) && String(v).trim()) {
                      cleanCategory = String(v).trim();
                      break;
                    }
                  }
                }
              }

              const pendingAtVal = rec.data?.assignToTeam || rec.data?.pendingAt || (rec.data?.assignedTo ? 'SALES MANAGER' : '—');
              const currentStatus = rec.data?.status || 'NEW';

              return (
                <div 
                  key={rec._id} 
                  className="relative rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 shadow-[0_1px_3px_rgba(0,0,0,0.04),0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-md hover:border-slate-300 dark:hover:border-slate-700 p-3 sm:px-4 sm:py-2.5 text-xs overflow-hidden mb-2 last:mb-0 text-left transition-all duration-150"
                >
                  {/* Top Red Accent Ribbon matching Target UI (Image 3) */}
                  <div className="absolute top-0 left-0 right-0 h-[3px] bg-gradient-to-r from-red-500 via-rose-500 to-red-600 rounded-t-2xl" />
                  
                  <div>
                    {/* 4-Column CSS Grid perfectly compact matching Target UI (Image 3) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-3.5 gap-y-1 text-xs">
                      {/* ===== ROW 1 ===== */}
                      {/* Col 1: Sl No. */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Sl No.:&nbsp;</span>
                        <span className="text-slate-900 dark:text-white font-extrabold">{idx + 1}</span>
                      </div>

                      {/* Col 2: Lead Name */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Lead Name:&nbsp;</span>
                        <span 
                          className="font-black text-sky-600 dark:text-sky-400 uppercase tracking-tight text-[12.5px] truncate max-w-[170px]" 
                          title={leadName}
                        >
                          {leadName}
                        </span>
                      </div>

                      {/* Col 3: Created On */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Created On:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-bold">{formatDate(rec.createdAt)}</span>
                      </div>

                      {/* Col 4: Firm/Company */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Firm/Company:&nbsp;</span>
                        <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[180px] text-[12px]" title={rec.data?.company || rec.data?.firm || '—'}>
                          {rec.data?.company || rec.data?.firm || '—'}
                        </span>
                      </div>

                      {/* ===== ROW 2 ===== */}
                      {/* Col 1: Lead No. */}
                      <div className="leading-tight min-h-[20px] flex items-center gap-1.5">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Lead No.:&nbsp;</span>
                        <span className="inline-block px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white font-mono text-[10.5px] font-black border border-slate-300 dark:border-slate-650 shadow-3xs">
                          {leadNo}
                        </span>
                      </div>

                      {/* Col 2: Location */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Location:&nbsp;</span>
                        <span className="text-slate-900 dark:text-slate-100 font-extrabold uppercase truncate inline-block max-w-[165px]" title={leadLocation}>
                          {leadLocation || '—'}
                        </span>
                      </div>

                      {/* Col 3: By */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">By:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-bold truncate inline-block max-w-[170px]" title={createdByName}>
                          {createdByName}
                        </span>
                      </div>

                      {/* Col 4: Modified On */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Modified On:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-bold">{formatDate(rec.updatedAt)}</span>
                      </div>

                      {/* ===== ROW 3 ===== */}
                      {/* Col 1: Data Code */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Data Code:&nbsp;</span>
                        {cleanDataCode ? (
                          <span className="inline-block px-2 py-0.5 rounded-md bg-indigo-100/90 dark:bg-indigo-950 text-indigo-900 dark:text-indigo-200 font-mono text-[10.5px] font-black border border-indigo-300 dark:border-indigo-700 shadow-3xs">
                            {cleanDataCode}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500 font-bold">—</span>
                        )}
                      </div>

                      {/* Col 2: Mobile No. */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Mobile No.:&nbsp;</span>
                        <span className="font-mono font-black text-slate-900 dark:text-white tracking-wide text-[11.5px]">
                          {displayedPhone}
                        </span>
                      </div>

                      {/* Col 3: Followup Date */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Followup Date:&nbsp;</span>
                        <span className="inline-block px-2 py-0.5 rounded-md bg-blue-100/90 dark:bg-blue-950 text-blue-900 dark:text-blue-200 font-mono text-[10.5px] font-bold border border-blue-300 dark:border-blue-700 shadow-3xs">
                          {rec.data?.followUpDate ? formatDate(rec.data.followUpDate) : '—'}
                        </span>
                      </div>

                      {/* Col 4: Assigned By */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Assigned By:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-bold truncate inline-block max-w-[170px]" title={assignedByName}>
                          {assignedByName}
                        </span>
                      </div>

                      {/* ===== ROW 4 ===== */}
                      {/* Col 1: Lead Category */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Lead Category:&nbsp;</span>
                        <span className="text-slate-900 dark:text-slate-100 font-extrabold uppercase truncate inline-block max-w-[155px]" title={cleanCategory || '—'}>
                          {cleanCategory || '—'}
                        </span>
                      </div>

                      {/* Col 2: Amount */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Amount:&nbsp;</span>
                        <span className={formattedAmount !== 'N/A' && formattedAmount !== '—' ? "text-emerald-600 dark:text-emerald-400 font-black font-mono tracking-tight text-[12px]" : "text-slate-700 dark:text-slate-300"}>
                          {formattedAmount}
                        </span>
                      </div>

                      {/* Col 3: Pending at */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Pending at:&nbsp;</span>
                        <span className="font-black uppercase truncate inline-block max-w-[170px] text-slate-800 dark:text-slate-200" title={pendingAtVal}>
                          {pendingAtVal}
                        </span>
                      </div>

                      {/* Col 4: Assigned To */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Assigned To:&nbsp;</span>
                        <span className="text-indigo-600 dark:text-indigo-400 font-black truncate inline-block max-w-[170px]" title={assignedToName}>
                          {assignedToName}
                        </span>
                      </div>

                      {/* ===== ROW 5 ===== */}
                      {/* Col 1: Product */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Product:&nbsp;</span>
                        <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={rec.data?.loanType || rec.data?.product || '—'}>
                          {rec.data?.loanType || rec.data?.product || '—'}
                        </span>
                      </div>

                      {/* Col 2: Bank Partner */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Bank Partner:&nbsp;</span>
                        <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={rec.data?.businessPartner || rec.data?.bankPartner || '—'}>
                          {rec.data?.businessPartner || rec.data?.bankPartner || '—'}
                        </span>
                      </div>

                      {/* Col 3: PSM */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">PSM:&nbsp;</span>
                        <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={psmName}>
                          {psmName || '—'}
                        </span>
                      </div>

                      {/* Col 4: Case Details */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Case Details:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-bold truncate inline-block max-w-[150px]" title={rec.data?.caseDetails || '—'}>
                          {rec.data?.caseDetails || '—'}
                        </span>
                      </div>

                      {/* ===== ROW 6 ===== */}
                      {/* Col 1: Source */}
                      <div className="leading-tight min-h-[20px] flex items-center">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Source:&nbsp;</span>
                        <span className="text-slate-800 dark:text-slate-200 font-extrabold truncate inline-block max-w-[165px]" title={sourceVal}>
                          {sourceVal || '—'}
                        </span>
                      </div>

                      {/* Col 2, 3, 4: Remarks */}
                      <div className="leading-tight min-h-[20px] flex items-center sm:col-span-3">
                        <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Remarks:&nbsp;</span>
                        <span className="italic text-slate-700 dark:text-slate-300 font-semibold truncate inline-block max-w-[500px]" title={remarksText}>
                          {remarksText || '—'}
                        </span>
                      </div>
                    </div>

                    {/* Card Footer: Action Toolbar matching Target UI (Image 3) */}
                    <div className="mt-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[10.5px] font-black uppercase tracking-wider ${statusBadgeStyle} shadow-3xs`}>
                          <StatusBadgeIcon className="w-3.5 h-3.5" />
                          <span>{rec.data?.status || 'NEW'}</span>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {/* WA Chat (Green) */}
                        <button 
                          type="button"
                          onClick={() => {
                            const rawPhone = rec.data?.phone || rec.data?.mobile || rec.data?.contactNumber || rec.data?.contactNum || rec.data?.mobileNo || rec.data?.contact_num || '';
                            let cleanPhone = String(rawPhone).replace(/\D/g, '').trim();
                            if (cleanPhone) {
                              if (cleanPhone.length === 10) {
                                cleanPhone = `91${cleanPhone}`;
                              }
                              window.open(`https://wa.me/${cleanPhone}`, '_blank');
                            } else {
                              showToast('No phone number available for this lead.', 'warning');
                            }
                          }}
                          className="inline-flex items-center gap-1.5 bg-[#10b981] hover:bg-[#059669] active:bg-[#047857] text-white text-[11px] font-bold px-3 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(16,185,129,0.25)] hover:shadow-sm active:scale-97 cursor-pointer"
                        >
                          <Icons.MessageSquare className="w-3.5 h-3.5" />
                          <span>WA Chat</span>
                        </button>
                        
                        {/* Call (Purple/Indigo) */}
                        <button 
                          type="button"
                          onClick={() => {
                            const rawPhone = rec.data?.phone || rec.data?.mobile || rec.data?.contactNumber || rec.data?.contactNum || rec.data?.mobileNo || rec.data?.contact_num || '';
                            const cleanPhone = String(rawPhone).replace(/[^\d+]/g, '').trim();
                            if (cleanPhone) {
                              const name = `${rec.data?.firstName || ''} ${rec.data?.lastName || ''}`.trim() || rec.data?.fullName || rec.data?.customerName || rec.data?.name || 'Lead';
                              showToast(`Calling ${name} (${cleanPhone})...`, 'info');
                              window.location.href = `tel:${cleanPhone}`;
                            } else {
                              showToast('No phone number available for this lead.', 'warning');
                            }
                          }}
                          className="inline-flex items-center gap-1.5 bg-[#4f46e5] hover:bg-[#4338ca] active:bg-[#3730a3] text-white text-[11px] font-bold px-3 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(79,70,229,0.25)] hover:shadow-sm active:scale-97 cursor-pointer"
                        >
                          <Icons.PhoneCall className="w-3.5 h-3.5" />
                          <span>Call</span>
                        </button>
                        
                        {/* Edit (Outline button) */}
                        <Link 
                          to={`/modules/leads/${rec._id}`}
                          state={{ returnTo: '/', focusLeadId: rec._id }}
                          className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-700 text-[11px] font-bold px-2.5 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:shadow-sm active:scale-97"
                        >
                          <Icons.Edit3 className="w-3.5 h-3.5" />
                          <span>Edit</span>
                        </Link>
                      </div>
                    </div>
                  </div>
                </div>
              );
            });
          })()}
        </div>
      </div>

      {/* 5. 3D CONICAL SALES FUNNEL & PIPELINE METRICS */}
      <div className="space-y-4">
        <SalesFunnel3D
          stages={rawPipeline.map(s => ({
            name: s.name,
            val: Number(s.val),
            count: Number(s.count),
            pct: Math.round((Number(s.val) / maxPipelineVal) * 100),
            icon: s.icon
          }))}
          maxVal={maxPipelineVal}
        />

        {/* Pipeline Summary 4-Col KPI Bar */}
        <div className="w-full grid grid-cols-2 sm:grid-cols-4 bg-surface-card border border-border-subtle rounded-card p-4 sm:p-5 items-center gap-4 shadow-card text-left">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-control bg-brand-500/10 border border-brand-500/20 text-brand-600 dark:text-brand-400 flex items-center justify-center flex-shrink-0">
              <Icons.Briefcase className="w-4.5 h-4.5 stroke-[2.2]" />
            </div>
            <div className="text-left min-w-0">
              <p className="text-xs font-semibold text-content-muted uppercase tracking-wider truncate">Total Pipeline</p>
              <p className="text-base font-bold text-content-primary tracking-tight mt-0.5 truncate tabular-nums">₹{totalPipeline.toLocaleString('en-IN')}</p>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:border-l border-border-subtle sm:pl-4">
            <div className="w-9 h-9 rounded-control bg-status-success-bg border border-status-success-border text-status-success flex items-center justify-center flex-shrink-0">
              <Icons.Percent className="w-4.5 h-4.5 stroke-[2.2]" />
            </div>
            <div className="text-left min-w-0">
              <p className="text-xs font-semibold text-content-muted uppercase tracking-wider truncate">Win Rate</p>
              <p className="text-base font-bold text-content-primary tracking-tight mt-0.5 truncate tabular-nums">{winRate}%</p>
            </div>
          </div>
          
          <div className="flex items-center gap-3 sm:border-l border-border-subtle sm:pl-4">
            <div className="w-9 h-9 rounded-control bg-status-info-bg border border-status-info-border text-status-info flex items-center justify-center flex-shrink-0">
              <Icons.Calendar className="w-4.5 h-4.5 stroke-[2.2]" />
            </div>
            <div className="text-left min-w-0">
              <p className="text-xs font-semibold text-content-muted uppercase tracking-wider truncate">Avg. Cycle</p>
              <p className="text-base font-bold text-content-primary tracking-tight mt-0.5 truncate tabular-nums">28 Days</p>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:border-l border-border-subtle sm:pl-4">
            <div className="w-9 h-9 rounded-control bg-status-warm-bg border border-status-warm-border text-status-warm flex items-center justify-center flex-shrink-0">
              <Icons.IndianRupee className="w-4.5 h-4.5 stroke-[2.2]" />
            </div>
            <div className="text-left min-w-0">
              <p className="text-xs font-semibold text-content-muted uppercase tracking-wider truncate">Avg. Deal</p>
              <p className="text-base font-bold text-content-primary tracking-tight mt-0.5 truncate tabular-nums">₹{avgDealSize.toLocaleString('en-IN')}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Hidden file uploader */}
      <input 
        type="file" 
        ref={fileInputRef} 
        onChange={handleFileChange} 
        className="hidden" 
      />

      {/* Record History & Timeline Modal */}
      {activeHistoryRecord && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4 text-left">
          <div className="bg-surface-overlay border border-border-strong rounded-card max-w-lg w-full max-h-[85vh] flex flex-col shadow-overlay overflow-hidden">
            {/* Modal Header */}
            <div className="p-4 border-b border-border-subtle flex justify-between items-center bg-surface-raised">
              <div>
                <h3 className="font-bold text-content-primary text-xs uppercase tracking-wider">
                  Lead Audit History
                </h3>
                <p className="text-xs text-content-muted mt-0.5">
                  {activeHistoryRecord.data?.firstName} {activeHistoryRecord.data?.lastName}
                </p>
              </div>
              <button 
                onClick={() => setActiveHistoryRecord(null)}
                className="w-7 h-7 rounded-control flex items-center justify-center bg-surface-card hover:bg-surface-raised border border-border-subtle text-content-secondary transition-colors cursor-pointer"
              >
                <Icons.X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {loadingHistory ? (
                <div className="flex justify-center items-center py-10">
                  <Icons.Loader2 className="w-6 h-6 text-brand-500 animate-spin" />
                </div>
              ) : (
                <>
                  {/* Documents Section */}
                  <div>
                    <h4 className="text-xs font-semibold text-content-muted uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
                      <Icons.File className="w-3.5 h-3.5 text-content-secondary" /> Attached Documents ({historyDocuments.length})
                    </h4>
                    {historyDocuments.length > 0 ? (
                      <div className="space-y-2">
                        {historyDocuments.map((doc: any) => (
                          <div key={doc._id} className="flex justify-between items-center p-3 bg-surface-raised border border-border-subtle rounded-control">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Icons.FileText className="w-4 h-4 text-brand-500 flex-shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-content-primary truncate">{doc.name}</p>
                                <p className="text-[10px] text-content-muted tabular-nums">{(doc.size / 1024).toFixed(1)} KB</p>
                              </div>
                            </div>
                            <a 
                              href={`${FILE_BASE_URL}${doc.filePath}`} 
                              target="_blank" 
                              rel="noreferrer"
                              className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline flex items-center gap-1"
                            >
                              <Icons.Download className="w-3.5 h-3.5" /> Download
                            </a>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-content-muted italic">No files attached to this record.</p>
                    )}
                  </div>

                  {/* Timeline Section */}
                  <div>
                    <h4 className="text-xs font-semibold text-content-muted uppercase tracking-wider mb-2.5 flex items-center gap-1.5">
                      <Icons.Clock className="w-3.5 h-3.5 text-content-secondary" /> System Activities
                    </h4>
                    {historyActivities.length > 0 ? (
                      <div className="relative border-l border-border-subtle ml-2 pl-4 space-y-4">
                        {historyActivities.map((act: any) => (
                          <div key={act._id} className="relative">
                            <span className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-brand-500 ring-4 ring-surface-card" />
                            <div className="text-xs">
                              <p className="font-semibold text-content-primary">{act.action}</p>
                              {act.details && Object.keys(act.details).length > 0 && (
                                <p className="text-[11px] text-content-secondary mt-0.5">
                                  {act.details.status && `Status: ${act.details.status}`}
                                  {act.details.assignedTo && ` Assigned To: ${act.details.assignedTo}`}
                                </p>
                              )}
                              <p className="text-[10px] text-content-muted mt-1 tabular-nums">
                                {act.performedBy ? `${act.performedBy.firstName} ${act.performedBy.lastName}` : 'System'} • {new Date(act.createdAt).toLocaleString()}
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-content-muted italic">No activity log found for this record.</p>
                    )}
                  </div>
                </>
              )}
            </div>
            
            {/* Modal Footer */}
            <div className="p-4 bg-surface-raised border-t border-border-subtle flex justify-end">
              <button 
                onClick={() => setActiveHistoryRecord(null)}
                className="flex items-center justify-center px-4 h-8 text-xs font-semibold bg-brand-500 hover:bg-brand-600 text-brand-contrast rounded-control transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
