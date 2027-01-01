import React, { useEffect, useState, useRef, useMemo } from 'react';
import * as XLSX from 'xlsx';
import { useParams, Link, useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { useDelayedLoading } from '../hooks/useDelayedLoading';
import { useDebounce } from '../hooks/useDebounce';
import * as Icons from 'lucide-react';
import { useModuleStore, ModuleDefinition } from '../store/moduleStore';
import { useAuthStore } from '../store/authStore';
import { useBranchStore } from '../store/branchStore';
import api, { FILE_BASE_URL } from '../services/api';
import { DynamicIcon } from '../components/Layout';
import { useToastStore } from '../store/toastStore';
import { useThemeStore } from '../store/themeStore';
import { formatDate } from '../utils/dateFormatter';
import { exportCampaignCSV } from '../utils/exportCampaignCSV';
import { exportLeadReportXLSX } from '../utils/exportLeadReportXLSX';
import { getStatusTokens } from '../utils/statusTokenMapper';
import { cn } from '../components/layout/SidebarComponents';
import { openAuthenticatedDocument } from '../utils/documentDownload';

const getLeadStatusIcon = (statusName: string, isFollowupToday: boolean) => {
  if (isFollowupToday) return Icons.CalendarClock;
  const s = statusName.toLowerCase();
  if (s.includes('hot')) return Icons.Flame;
  if (s.includes('warm')) return Icons.Sun;
  if (s.includes('cool')) return Icons.Snowflake;
  if (s.includes('follow')) return Icons.PhoneCall;
  if (s.includes('disbus') || s.includes('disburs')) return Icons.BadgeCheck;
  if (s.includes('approv')) return Icons.CheckCircle2;
  if (s.includes('reject')) return Icons.XCircle;
  if (s.includes('drop')) return Icons.Ban;
  if (s.includes('login')) return Icons.KeyRound;
  if (s.includes('doc')) return Icons.FileText;
  if (s.includes('cibil') || s.includes('cebil')) return Icons.AlertCircle;
  if (s.includes('call back') || s.includes('callback')) return Icons.PhoneForwarded;
  if (s.includes('meet') || s.includes('executive')) return Icons.Users2;
  return Icons.Layers;
};

const EXCLUDED_CAMPAIGN_STATUSES = new Set([
  'REJECTED',
  'DROPPED',
  'DISBUSED',
  'DISBURSED',
  'APPROVE BUT NOT DISBUSE',
  'APPROVED BUT NOT DISBUSE',
  'APPROVAL PENDING',
  'DOCUMENT PENDING',
  'CEBIL PENDING',
  'CIBIL PENDING',
  'CEDIL PENDING',
  'PENDING'
]);

const CAMPAIGN_STATUSES = [
  'Yet To Call',
  'Hot Leads',
  'Warm Leads',
  'Cool Lead',
  'Followup',
  'Not Interested',
  'Call Rejected',
  'Not Connected',
  'No Answer',
  'Number Busy',
  'Out of Service',
  'No Incoming Calls',
  'Switch Off',
  'Not Reachable',
  'Wrong Number',
  'Not Exists',
  'Repeated Number',
  'No Business'
];

type ViewMode = 'table' | 'kanban' | 'calendar' | 'timeline';

export default function ModuleView() {
  const { apiPath } = useParams<{ apiPath: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const { activeModule, setActiveModuleByPath, modules, loadingModules } = useModuleStore();
  const selectedBranchId = useBranchStore((s) => s.selectedBranchId);

  // Dynamic campaign status configuration (Custom statuses + Create Lead triggers + Dashboard visibility)
  const {
    data: campaignStatusConfig,
    refetch: refetchCampaignStatuses
  } = useQuery({
    queryKey: ['campaign-status-config'],
    queryFn: async () => {
      const res = await api.get('/records/campaigns/statuses').catch(() => ({
        data: {
          statuses: CAMPAIGN_STATUSES,
          triggerStatuses: ['HOT LEADS', 'WARM LEADS'],
          dashboardStatuses: ['HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'FOLLOWUP']
        }
      }));
      return res.data || { 
        statuses: CAMPAIGN_STATUSES, 
        triggerStatuses: ['HOT LEADS', 'WARM LEADS'],
        dashboardStatuses: ['HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'FOLLOWUP']
      };
    },
    enabled: apiPath === 'campaigns' || apiPath === 'leads',
    staleTime: 60000,
    placeholderData: keepPreviousData
  });

  const configuredStatuses: string[] = useMemo(() => {
    if (Array.isArray(campaignStatusConfig?.statuses) && campaignStatusConfig.statuses.length > 0) {
      return campaignStatusConfig.statuses;
    }
    return CAMPAIGN_STATUSES;
  }, [campaignStatusConfig]);

  const triggerStatuses: string[] = useMemo(() => {
    if (Array.isArray(campaignStatusConfig?.triggerStatuses) && campaignStatusConfig.triggerStatuses.length > 0) {
      return campaignStatusConfig.triggerStatuses.map((s: string) => s.trim().toUpperCase());
    }
    return ['HOT LEADS', 'WARM LEADS', 'COOL LEAD'];
  }, [campaignStatusConfig]);

  const dashboardStatuses: string[] = useMemo(() => {
    if (Array.isArray(campaignStatusConfig?.dashboardStatuses) && campaignStatusConfig.dashboardStatuses.length > 0) {
      return campaignStatusConfig.dashboardStatuses.map((s: string) => s.trim().toUpperCase());
    }
    return ['HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'FOLLOWUP'];
  }, [campaignStatusConfig]);

  // Campaign Status Settings Modal State (Super Admin dynamic management)
  const [showStatusModal, setShowStatusModal] = useState(false);
  const [modalStatuses, setModalStatuses] = useState<string[]>([]);
  const [modalTriggerStatuses, setModalTriggerStatuses] = useState<string[]>([]);
  const [modalDashboardStatuses, setModalDashboardStatuses] = useState<string[]>([]);
  const [newStatusInput, setNewStatusInput] = useState('');
  const [newStatusDashboard, setNewStatusDashboard] = useState(true);
  const [newStatusTrigger, setNewStatusTrigger] = useState(false);
  const [searchStatusModal, setSearchStatusModal] = useState('');
  const [savingStatusConfig, setSavingStatusConfig] = useState(false);

  useEffect(() => {
    if (showStatusModal) {
      setModalStatuses([...configuredStatuses]);
      setModalTriggerStatuses([...triggerStatuses]);
      setModalDashboardStatuses([...dashboardStatuses]);
      setNewStatusInput('');
      setNewStatusDashboard(true);
      setNewStatusTrigger(false);
      setSearchStatusModal('');
    }
  }, [showStatusModal, configuredStatuses, triggerStatuses, dashboardStatuses]);

  const handleToggleTriggerStatus = (statusName: string) => {
    const norm = statusName.trim().toUpperCase();
    setModalTriggerStatuses(prev => {
      const exists = prev.some(s => s.trim().toUpperCase() === norm);
      if (exists) {
        return prev.filter(s => s.trim().toUpperCase() !== norm);
      } else {
        return [...prev, norm];
      }
    });
  };

  const handleToggleDashboardStatus = (statusName: string) => {
    const norm = statusName.trim().toUpperCase();
    setModalDashboardStatuses(prev => {
      const exists = prev.some(s => s.trim().toUpperCase() === norm);
      if (exists) {
        return prev.filter(s => s.trim().toUpperCase() !== norm);
      } else {
        return [...prev, norm];
      }
    });
  };

  const handleAddNewStatus = () => {
    const trimmed = newStatusInput.trim();
    if (!trimmed) {
      showToast('Please enter a status name.', 'warning');
      return;
    }
    const norm = trimmed.toUpperCase();
    const alreadyExists = modalStatuses.some(s => s.trim().toUpperCase() === norm);
    if (alreadyExists) {
      showToast('This status already exists in the list.', 'warning');
      return;
    }
    setModalStatuses(prev => [...prev, trimmed]);
    if (newStatusDashboard) {
      setModalDashboardStatuses(prev => [...prev, norm]);
    }
    if (newStatusTrigger) {
      setModalTriggerStatuses(prev => [...prev, norm]);
    }
    setNewStatusInput('');
    setNewStatusDashboard(true);
    setNewStatusTrigger(false);
    showToast(`Added status "${trimmed}"`, 'success');
  };

  const handleDeleteStatus = (statusName: string) => {
    const norm = statusName.trim().toUpperCase();
    setModalStatuses(prev => prev.filter(s => s.trim().toUpperCase() !== norm));
    setModalTriggerStatuses(prev => prev.filter(s => s.trim().toUpperCase() !== norm));
    setModalDashboardStatuses(prev => prev.filter(s => s.trim().toUpperCase() !== norm));
  };

  const handleSaveStatusSettings = async () => {
    try {
      setSavingStatusConfig(true);
      await api.put('/records/campaigns/statuses', {
        statuses: modalStatuses,
        triggerStatuses: modalTriggerStatuses,
        dashboardStatuses: modalDashboardStatuses
      });
      await refetchCampaignStatuses();
      
      // Invalidate queries so Dashboard and Settings update instantly
      queryClient.invalidateQueries({ queryKey: ['campaign-status-config'] });
      queryClient.invalidateQueries({ queryKey: ['statuses-list'] });
      queryClient.invalidateQueries({ queryKey: ['master-statuses-list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-configured-statuses'] });
      queryClient.invalidateQueries({ queryKey: ['layout-configured-statuses'] });
      queryClient.invalidateQueries({ queryKey: ['sidebar-statuses'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-metrics'] });

      showToast('Campaign statuses, Dashboard links, and lead triggers saved successfully!', 'success');
      setShowStatusModal(false);
    } catch (err: any) {
      console.error('Failed to save campaign statuses', err);
      showToast(err.response?.data?.error || 'Failed to save campaign statuses', 'error');
    } finally {
      setSavingStatusConfig(false);
    }
  };

  const handleResetStatusDefaults = () => {
    setModalStatuses([...CAMPAIGN_STATUSES]);
    setModalTriggerStatuses(['HOT LEADS', 'WARM LEADS']);
    setModalDashboardStatuses(['HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'FOLLOWUP']);
    showToast('Reset to default campaign statuses.', 'info');
  };

  const { canAccessMenu } = useAuthStore();
  const { branding } = useThemeStore();
  const { showConfirm, showToast, showAlertModal } = useToastStore();

  useEffect(() => {
    if (apiPath && !canAccessMenu(apiPath.toLowerCase())) {
      navigate('/', { replace: true });
    }
  }, [apiPath, canAccessMenu, navigate]);

  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [searchVal, setSearchVal] = useState('');
  const debouncedSearchVal = useDebounce(searchVal, 300);
  const [filterField, setFilterField] = useState('');
  const [filterVal, setFilterVal] = useState('');
  const [page, setPage] = useState(1);

  // File upload and History timeline states
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingRecordId, setUploadingRecordId] = useState<string | null>(null);
  const [activeHistoryRecord, setActiveHistoryRecord] = useState<any | null>(null);
  const [historyActivities, setHistoryActivities] = useState<any[]>([]);
  const [historyDocuments, setHistoryDocuments] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Phone number masking state and toggle
  const [revealedPhones, setRevealedPhones] = useState<Record<string, boolean>>({});
  const togglePhoneReveal = (id: string) => {
    setRevealedPhones(prev => ({ ...prev, [id]: !prev[id] }));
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

  const getStatusTheme = (status?: string) => {
    const s = String(status || '').toUpperCase();
    if (s.includes('HOT')) {
      return {
        gradient: 'from-rose-500 via-pink-500 to-red-500',
        badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-900/40',
        dot: 'bg-rose-500'
      };
    }
    if (s.includes('DISBUS') || s.includes('APPROVED')) {
      return {
        gradient: 'from-emerald-500 via-teal-500 to-green-600',
        badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/40',
        dot: 'bg-emerald-500'
      };
    }
    if (s.includes('WARM') || s.includes('APPROVAL PENDING') || s.includes('DOCUMENT')) {
      return {
        gradient: 'from-amber-400 via-orange-400 to-amber-500',
        badge: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900/40',
        dot: 'bg-amber-500'
      };
    }
    if (s.includes('REJECT') || s.includes('DROP')) {
      return {
        gradient: 'from-slate-400 to-slate-600',
        badge: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
        dot: 'bg-slate-500'
      };
    }
    return {
      gradient: 'from-indigo-500 via-sky-500 to-blue-600',
      badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-900/40',
      dot: 'bg-indigo-500'
    };
  };

  const getCustomerInitials = (name?: string) => {
    if (!name || name === 'N/A') return 'LD';
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  };

  // Campaign expansion state for 12-column detailed view
  const [expandedCampaign, setExpandedCampaign] = useState<string | null>(null);
  const [campaignLeadsMap, setCampaignLeadsMap] = useState<Record<string, any[]>>({});
  const [loadingCampaignLeads, setLoadingCampaignLeads] = useState<Record<string, boolean>>({});

  const toggleExpandCampaign = async (campaignName: string) => {
    if (expandedCampaign === campaignName) {
      setExpandedCampaign(null);
      return;
    }
    setExpandedCampaign(campaignName);
    if (!campaignLeadsMap[campaignName]) {
      try {
        setLoadingCampaignLeads(prev => ({ ...prev, [campaignName]: true }));
        const res = await api.get(`/records/campaigns/my-campaigns/details/${encodeURIComponent(campaignName)}`);
        setCampaignLeadsMap(prev => ({ ...prev, [campaignName]: res.data.leads || [] }));
      } catch (err) {
        console.error(err);
      } finally {
        setLoadingCampaignLeads(prev => ({ ...prev, [campaignName]: false }));
      }
    }
  };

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

  // Inline editing state for lead cards (matching My Campaign high-density target UI)
  const [leadCardStates, setLeadCardStates] = useState<Record<string, Record<string, any>>>({});
  const [editingLeadCards, setEditingLeadCards] = useState<Record<string, boolean>>({});

  const handleLeadCardFieldChange = (recordId: string, field: string, value: any) => {
    setLeadCardStates(prev => ({
      ...prev,
      [recordId]: {
        ...(prev[recordId] || {}),
        [field]: value
      }
    }));
  };

  const toggleLeadCardEdit = (recordId: string) => {
    setEditingLeadCards(prev => ({
      ...prev,
      [recordId]: !prev[recordId]
    }));
  };

  const handleSaveLeadCard = async (rec: any) => {
    const currentOverrides = leadCardStates[rec._id] || {};
    try {
      const updatedData: Record<string, any> = {
        ...(rec.data || {}),
        ...currentOverrides
      };

      if (currentOverrides.leadName !== undefined) {
        const parts = String(currentOverrides.leadName).trim().split(' ');
        updatedData.firstName = parts[0] || '';
        updatedData.lastName = parts.slice(1).join(' ');
        updatedData.fullName = currentOverrides.leadName;
        updatedData.customerName = currentOverrides.leadName;
        updatedData.leadName = currentOverrides.leadName;
      }

      if (currentOverrides.location !== undefined) {
        updatedData.location = currentOverrides.location;
        updatedData.city = currentOverrides.location;
      }

      if (currentOverrides.firmName !== undefined) {
        updatedData.company = currentOverrides.firmName;
        updatedData.firm = currentOverrides.firmName;
        updatedData.firmName = currentOverrides.firmName;
      }

      if (currentOverrides.dataCode !== undefined) {
        updatedData.dataCode = currentOverrides.dataCode;
        updatedData.data_code = currentOverrides.dataCode;
      }

      if (currentOverrides.leadCategory !== undefined) {
        updatedData.leadCategory = currentOverrides.leadCategory;
        updatedData.lead_category = currentOverrides.leadCategory;
      }

      if (currentOverrides.mobile !== undefined) {
        updatedData.phone = currentOverrides.mobile;
        updatedData.mobile = currentOverrides.mobile;
        updatedData.contactNumber = currentOverrides.mobile;
        updatedData.mobileNo = currentOverrides.mobile;
      }

      if (currentOverrides.amount !== undefined) {
        const cleanAmt = String(currentOverrides.amount).replace(/[^0-9.]/g, '');
        updatedData.loanAmount = cleanAmt ? Number(cleanAmt) : currentOverrides.amount;
        updatedData.amount = cleanAmt ? Number(cleanAmt) : currentOverrides.amount;
        updatedData.budget = cleanAmt ? Number(cleanAmt) : currentOverrides.amount;
      }

      if (currentOverrides.product !== undefined) {
        updatedData.loanType = currentOverrides.product;
        updatedData.product = currentOverrides.product;
      }

      if (currentOverrides.bankPartner !== undefined) {
        updatedData.businessPartner = currentOverrides.bankPartner;
        updatedData.bankPartner = currentOverrides.bankPartner;
        updatedData.bank = currentOverrides.bankPartner;
      }

      if (currentOverrides.psm !== undefined) {
        updatedData.psm = currentOverrides.psm;
        updatedData.psmName = currentOverrides.psm;
      }

      if (currentOverrides.caseDetails !== undefined) {
        updatedData.caseDetails = currentOverrides.caseDetails;
      }

      if (currentOverrides.remarks !== undefined) {
        updatedData.remarks = currentOverrides.remarks;
        updatedData.notes = currentOverrides.remarks;
      }

      if (currentOverrides.followupDate !== undefined) {
        updatedData.followUpDate = currentOverrides.followupDate;
        updatedData.followupDate = currentOverrides.followupDate;
      }

      if (currentOverrides.status !== undefined) {
        updatedData.status = currentOverrides.status;
      }

      await api.put(`/records/${apiPath || 'leads'}/${rec._id}`, {
        data: updatedData
      });

      showToast('Lead details saved successfully!', 'success');
      setEditingLeadCards(prev => ({ ...prev, [rec._id]: false }));
      refetch();
    } catch (err: any) {
      console.error('Failed to save lead:', err);
      showToast(err?.response?.data?.message || 'Failed to save lead details.', 'error');
    }
  };

  const handleStatusDropdownChange = async (rec: any, newStatus: string) => {
    handleLeadCardFieldChange(rec._id, 'status', newStatus);
    try {
      await api.put(`/records/${apiPath || 'leads'}/${rec._id}`, {
        data: {
          ...(rec.data || {}),
          status: newStatus
        }
      });
      showToast(`Status updated to ${newStatus}`, 'success');
      refetch();
    } catch (err: any) {
      console.error('Failed to update status:', err);
      showToast('Failed to update status.', 'error');
    }
  };

  const getLeadStatusMeta = (status: string) => {
    const s = String(status || '').trim().toUpperCase();
    if (s.includes('HOT')) {
      return { color: 'text-rose-600 dark:text-rose-400', bg: 'bg-rose-50 dark:bg-rose-950/40', border: 'border-rose-200 dark:border-rose-900/60', icon: Icons.Flame };
    }
    if (s.includes('WARM') || s.includes('DEMO')) {
      return { color: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-50 dark:bg-amber-950/40', border: 'border-amber-200 dark:border-amber-900/60', icon: Icons.Zap };
    }
    if (s.includes('COOL')) {
      return { color: 'text-cyan-600 dark:text-cyan-400', bg: 'bg-cyan-50 dark:bg-cyan-950/40', border: 'border-cyan-200 dark:border-cyan-900/60', icon: Icons.Snowflake };
    }
    if (s.includes('CEBIL') || s.includes('DOCUMENT')) {
      return { color: 'text-blue-600 dark:text-blue-400', bg: 'bg-blue-50 dark:bg-blue-950/40', border: 'border-blue-200 dark:border-blue-900/60', icon: Icons.FileWarning };
    }
    if (s.includes('APPROVAL') || s.includes('LOGIN')) {
      return { color: 'text-orange-600 dark:text-orange-400', bg: 'bg-orange-50 dark:bg-orange-950/40', border: 'border-orange-200 dark:border-orange-900/60', icon: Icons.Clock };
    }
    if (s.includes('DISBURS') || s.includes('APPROV') || s.includes('WON')) {
      return { color: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-50 dark:bg-emerald-950/40', border: 'border-emerald-200 dark:border-emerald-900/60', icon: Icons.CheckCircle2 };
    }
    if (s.includes('REJECT') || s.includes('DROP') || s.includes('DEAD')) {
      return { color: 'text-slate-600 dark:text-slate-400', bg: 'bg-slate-100 dark:bg-slate-800', border: 'border-slate-300 dark:border-slate-700', icon: Icons.XCircle };
    }
    return { color: 'text-teal-600 dark:text-teal-400', bg: 'bg-teal-50 dark:bg-teal-950/40', border: 'border-teal-200 dark:border-teal-800', icon: Icons.RotateCcw };
  };

  const availableLeadStatuses = useMemo(() => {
    const defaults = [
      'HOT LEADS',
      'WARM LEADS',
      'COOL LEAD',
      'CEBIL PENDING',
      'DOCUMENT PENDING',
      'APPROVAL PENDING',
      'APPROVED BUT NOT DISBUSE',
      'DISBUSED',
      'REJECTED',
      'FOLLOWUP',
      'DROPPED',
      'PENDING',
      'GIVEN LOGIN'
    ];
    const list = [...defaults];
    if (Array.isArray(campaignStatusConfig?.statuses)) {
      const RAW_CALL_DISPOSITIONS = [
        'NEW', 'YET TO CALL', 'NOT CALLED', 'UNASSIGNED', 'NUMBER BUSY', 'BUSY',
        'OUT OF SERVICE', 'NO INCOMING CALLS', 'SWITCH OFF', 'SWITCHED OFF',
        'CALL REJECTED', 'NOT CONNECTED', 'NOT REACHABLE', 'NOT INTESTED',
        'NOT INTERESTED', 'NOT EXISTS', 'DOES NOT EXIST', 'NO ANSWER',
        'NO BUSINESS', 'WRONG NUMBER', 'REPEATED NUMBER'
      ];
      campaignStatusConfig.statuses.forEach((s: string) => {
        const trimmed = String(s).trim();
        const upper = trimmed.toUpperCase();
        if (trimmed && !RAW_CALL_DISPOSITIONS.includes(upper) && !list.some(x => x.toUpperCase() === upper)) {
          list.push(trimmed);
        }
      });
    }
    return list;
  }, [campaignStatusConfig]);

  // --- Campaign Assignment custom screen states ---
  const [caCampaigns, setCaCampaigns] = useState<any[]>([]);
  const [caSelectedCampaign, setCaSelectedCampaign] = useState('');
  const [caRoles, setCaRoles] = useState<any[]>([]);
  const [caSelectedRole, setCaSelectedRole] = useState('');
  const [caAgents, setCaAgents] = useState<any[]>([]);
  const [caSelectedAgents, setCaSelectedAgents] = useState<string[]>([]);
  const [caFile, setCaFile] = useState<File | null>(null);
  const [caParsedLeads, setCaParsedLeads] = useState<any[]>([]);
  const [campaignFilterTab, setCampaignFilterTab] = useState<'all' | 'in_progress' | 'completed'>('all');
  const [caAllocatedStats, setCaAllocatedStats] = useState<Record<string, number>>({});
  const [caCampaignAgentStats, setCaCampaignAgentStats] = useState<Record<string, Record<string, number>>>({});
  const [caDialedStats, setCaDialedStats] = useState<Record<string, number>>({});
  const [caLoadingStats, setCaLoadingStats] = useState(false);
  const [caAssigning, setCaAssigning] = useState(false);
  const [caAssignProgress, setCaAssignProgress] = useState('');
  const [caLoadingAgents, setCaLoadingAgents] = useState(false);

  useEffect(() => {
    if (apiPath === 'campaignassignments') {
      loadCampaignAssignmentsData();
    }
  }, [apiPath]);

  const loadCampaignAssignmentsData = async (specificCamp?: string) => {
    try {
      setCaLoadingStats(true);
      const campToQuery = specificCamp !== undefined ? specificCamp : caSelectedCampaign;
      const statsUrl = campToQuery 
        ? `/records/campaigns/allocation-stats?campaign=${encodeURIComponent(campToQuery)}`
        : '/records/campaigns/allocation-stats';

      const [campaignsRes, rolesRes, statsRes, usersRes] = await Promise.allSettled([
        queryClient.fetchQuery({
          queryKey: ['campaigns-dropdown-100'],
          queryFn: async () => (await api.get('/records/campaigns?limit=100')).data,
          staleTime: 60 * 1000
        }),
        queryClient.fetchQuery({
          queryKey: ['roles'],
          queryFn: async () => (await api.get('/auth/roles')).data,
          staleTime: 10 * 60 * 1000
        }),
        api.get(statsUrl).then(r => r.data),
        queryClient.fetchQuery({
          queryKey: ['users-dropdown'],
          queryFn: async () => (await api.get('/auth/users?purpose=dropdown')).data,
          staleTime: 5 * 60 * 1000
        })
      ]);

      let loadedCampaigns = caCampaigns;
      let activeCampaign = campToQuery;
      if (campaignsRes.status === 'fulfilled') {
        const records = campaignsRes.value?.records || [];
        loadedCampaigns = records;
        setCaCampaigns(records);
        if (records.length > 0 && !activeCampaign) {
          const firstCamp = records[0].data?.campaignName || records[0].data?.name || records[0].name || '';
          activeCampaign = firstCamp;
          setCaSelectedCampaign(firstCamp);
        }
      }

      if (rolesRes.status === 'fulfilled') {
        setCaRoles(rolesRes.value || []);
      }

      if (statsRes.status === 'fulfilled') {
        const data = statsRes.value || {};
        const agentStatsByCamp = data.campaignAgentStats || {};
        setCaCampaignAgentStats(agentStatsByCamp);
        setCaDialedStats(data.dialedStats || {});

        const campLower = (activeCampaign || '').trim().toLowerCase();
        if (campLower && agentStatsByCamp[campLower]) {
          setCaAllocatedStats(agentStatsByCamp[campLower]);
        } else {
          setCaAllocatedStats({});
        }
      }

      if (usersRes.status === 'fulfilled') {
        const allUsers = usersRes.value || [];
        const activeUsers = allUsers.filter((u: any) => u.isActive !== false);
        setCaAgents(activeUsers);
        setCaSelectedAgents(activeUsers.map((u: any) => u._id));
      }
    } catch (err) {
      console.error('Failed to load campaign assignments metadata:', err);
    } finally {
      setCaLoadingStats(false);
    }
  };

  const handleCampaignChange = (newCamp: string) => {
    setCaSelectedCampaign(newCamp);
    const campLower = (newCamp || '').trim().toLowerCase();
    if (campLower && caCampaignAgentStats[campLower]) {
      setCaAllocatedStats(caCampaignAgentStats[campLower]);
    } else {
      setCaAllocatedStats({});
    }
    if (campLower) {
      api.get(`/records/campaigns/allocation-stats?campaign=${encodeURIComponent(newCamp)}`).then(res => {
        const stats = res.data?.campaignAgentStats?.[campLower] || res.data?.stats;
        if (stats && Object.keys(stats).length > 0) {
          setCaAllocatedStats(stats);
        } else {
          setCaAllocatedStats({});
        }
      }).catch(() => {});
    }
  };

  const handleLoadAgents = async () => {
    setCaLoadingAgents(true);
    try {
      const res = await api.get('/auth/users?purpose=dropdown');
      const allUsers = res.data || [];
      const activeUsers = allUsers.filter((u: any) => u.isActive !== false);
      let filtered = activeUsers;
      if (caSelectedRole && caSelectedRole !== 'ALL') {
        filtered = activeUsers.filter((u: any) => {
          const rId = typeof u.roleId === 'object' ? (u.roleId?._id || u.roleId?.id) : u.roleId;
          return rId === caSelectedRole;
        });
      }
      setCaAgents(filtered);
      setCaSelectedAgents(filtered.map((u: any) => u._id));
      showToast(`Loaded ${filtered.length} agent(s).`, 'info');
    } catch (err) {
      console.error('Failed to load agents:', err);
      showToast('Failed to load agents.', 'error');
    } finally {
      setCaLoadingAgents(false);
    }
  };

  const parseCSV = (text: string): any[] => {
    const lines = text.split(/\r?\n/);
    if (lines.length === 0) return [];
    
    const headers = lines[0].split(',').map(h => h.trim().replace(/^["']|["']$/g, ''));
    const results: any[] = [];
    
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      
      const values: string[] = [];
      let currentVal = '';
      let insideQuotes = false;
      
      for (let j = 0; j < line.length; j++) {
        const char = line[j];
        if (char === '"') {
          insideQuotes = !insideQuotes;
        } else if (char === ',' && !insideQuotes) {
          values.push(currentVal.trim().replace(/^["']|["']$/g, ''));
          currentVal = '';
        } else {
          currentVal += char;
        }
      }
      values.push(currentVal.trim().replace(/^["']|["']$/g, ''));
      
      // Skip rows where all meaningful values are empty (ignore Slno/index columns)
      const hasContent = values.some((val, idx) => {
        const header = (headers[idx] || '').toLowerCase();
        if (header === 'slno' || header === 'sl no' || header === 'sno' || header === 'id') return false;
        return val.trim() !== '';
      });
      if (!hasContent) continue;

      const row: Record<string, string> = {};
      headers.forEach((header, index) => {
        row[header] = values[index] || '';
      });
      results.push(row);
    }
    return results;
  };

  // Parse Excel (XLSX/XLS) files using SheetJS
  const parseExcelFile = (buffer: ArrayBuffer): any[] => {
    const workbook = XLSX.read(buffer, { type: 'array' });
    const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
    
    // Read as 2D array to accurately detect the true header row even if title rows exist
    const raw2D: any[][] = XLSX.utils.sheet_to_json(firstSheet, { header: 1, raw: false, defval: '' });
    if (!raw2D || raw2D.length === 0) return [];

    // Find the header row index: scan top rows for row with at least 2 non-empty column names
    let headerRowIdx = 0;
    for (let r = 0; r < Math.min(raw2D.length, 10); r++) {
      const row = raw2D[r];
      if (!Array.isArray(row)) continue;
      const nonEmptyCols = row.filter((c: any) => c !== undefined && c !== null && String(c).trim() !== '');
      if (nonEmptyCols.length >= 2) {
        headerRowIdx = r;
        break;
      }
    }

    const headers = (raw2D[headerRowIdx] || []).map((h: any) => String(h || '').trim());
    const results: any[] = [];

    for (let r = headerRowIdx + 1; r < raw2D.length; r++) {
      const rowArr = raw2D[r];
      if (!rowArr || rowArr.length === 0) continue;

      const cleanRow: Record<string, string> = {};
      let hasMeaningfulContent = false;

      headers.forEach((header, colIdx) => {
        if (!header) return;
        let val = rowArr[colIdx];
        if (val === undefined || val === null) {
          val = '';
        } else {
          val = String(val).trim();
          // Remove trailing .0 from phone numbers or integers formatted as float
          if (/^\d+\.0+$/.test(val)) {
            val = val.replace(/\.0+$/, '');
          }
        }
        cleanRow[header] = val;

        const cleanH = header.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!['slno', 'sl no', 'sno', 'id', 'srno', 'sr no'].includes(cleanH) && val !== '') {
          hasMeaningfulContent = true;
        }
      });

      if (hasMeaningfulContent) {
        results.push(cleanRow);
      }
    }

    console.log(`[parseExcelFile] Parsed ${results.length} valid rows from Excel file (Header detected at row ${headerRowIdx + 1})`);
    return results;
  };

  const handleFileSelection = (file: File | null) => {
    setCaFile(file);
    if (!file) {
      setCaParsedLeads([]);
      return;
    }
    const fileName = file.name.toLowerCase();
    const isExcel = fileName.endsWith('.xlsx') || fileName.endsWith('.xls');

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        let parsed: any[] = [];
        if (isExcel) {
          const buffer = e.target?.result as ArrayBuffer;
          parsed = parseExcelFile(buffer);
        } else {
          const text = e.target?.result as string;
          parsed = parseCSV(text);
        }
        setCaParsedLeads(parsed);
        if (parsed.length > 0) {
          showToast(`File verified: ${parsed.length} leads loaded. Ready for equal distribution.`, 'info');
        } else {
          showToast('The uploaded file is empty or has no valid rows.', 'warning');
        }
      } catch (err) {
        console.error('File parsing error:', err);
        showToast('Failed to parse the selected file.', 'error');
        setCaParsedLeads([]);
      }
    };

    if (isExcel) {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file);
    }
  };

  const handleAssignData = async () => {
    if (!caSelectedCampaign) {
      showToast('Please select a Campaign.', 'warning');
      return;
    }
    if (caSelectedAgents.length === 0) {
      showToast('Please check at least one employee in the table.', 'warning');
      return;
    }
    if (!caFile) {
      showToast('Please upload an Excel or CSV file.', 'warning');
      return;
    }

    setCaAssigning(true);
    setCaAssignProgress('Preparing lead distribution...');
    try {
      let leadsToSend = caParsedLeads;
      if (!leadsToSend || leadsToSend.length === 0) {
        const fileName = caFile.name.toLowerCase();
        const isExcel = fileName.endsWith('.xlsx') || fileName.endsWith('.xls');
        const bufferOrText = await caFile.arrayBuffer();
        if (isExcel) {
          leadsToSend = parseExcelFile(bufferOrText);
        } else {
          const text = new TextDecoder().decode(bufferOrText);
          leadsToSend = parseCSV(text);
        }
      }

      if (!leadsToSend || leadsToSend.length === 0) {
        showToast('The uploaded file is empty or invalid.', 'warning');
        setCaAssigning(false);
        setCaAssignProgress('');
        return;
      }

      const agentNames = caAgents
        .filter((a: any) => caSelectedAgents.includes(a._id))
        .map((a: any) => `${a.firstName || ''} ${a.lastName || ''}`.trim() || a.name || 'Agent');

      // High-performance batch allocation:
      // Chunk into batches of 25,000 for ultra-fast response and zero timeouts on 50k - 150k+ datasets
      const BATCH_SIZE = 25000;
      const totalLeads = leadsToSend.length;
      const totalBatches = Math.ceil(totalLeads / BATCH_SIZE);
      let totalAssigned = 0;

      for (let b = 0; b < totalBatches; b++) {
        const start = b * BATCH_SIZE;
        const end = Math.min(start + BATCH_SIZE, totalLeads);
        const batchLeads = leadsToSend.slice(start, end);

        if (totalBatches > 1) {
          setCaAssignProgress(`Allocating batch ${b + 1} of ${totalBatches} (${start.toLocaleString('en-IN')} - ${end.toLocaleString('en-IN')} of ${totalLeads.toLocaleString('en-IN')} leads)...`);
        } else {
          setCaAssignProgress(`Allocating ${totalLeads.toLocaleString('en-IN')} leads...`);
        }

        const res = await api.post('/records/campaigns/bulk-assign', {
          campaignName: caSelectedCampaign,
          agentNames,
          leads: batchLeads,
          startIndex: start
        });

        totalAssigned += (res.data?.totalAssigned || batchLeads.length);
      }

      showAlertModal({
        title: 'Leads Allocated Successfully',
        message: `Successfully assigned ${totalLeads.toLocaleString('en-IN')} leads equally among ${agentNames.length} agents for campaign '${caSelectedCampaign}'.`,
        type: 'success'
      });
      
      setCaFile(null);
      setCaParsedLeads([]);
      setCaAssignProgress('');
      
      queryClient.invalidateQueries({ queryKey: ['records', 'leads'] });
      loadCampaignAssignmentsData(caSelectedCampaign);
    } catch (err: any) {
      console.error(err);
      showToast(err.response?.data?.error || 'Failed to process bulk assignment.', 'error');
    } finally {
      setCaAssigning(false);
      setCaAssignProgress('');
    }
  };
  const renderCampaignAssignments = () => {
    const totalAgentAllocated = caAgents.reduce((sum: number, agent: any) => {
      const fullName = `${agent.firstName || ''} ${agent.lastName || ''}`.trim() || agent.name || 'Agent';
      const allocated = caAllocatedStats[fullName] || 
                        (agent.firstName ? caAllocatedStats[agent.firstName] : 0) || 
                        (agent.email ? caAllocatedStats[agent.email] : 0) || 
                        (agent.userCode ? caAllocatedStats[agent.userCode] : 0) || 
                        caAllocatedStats[agent._id] || 
                        0;
      return sum + allocated;
    }, 0);

    const equalPerAgent = (caSelectedAgents.length > 0 && caParsedLeads.length > 0)
      ? Math.floor(caParsedLeads.length / caSelectedAgents.length)
      : 0;
    const equalRemainder = (caSelectedAgents.length > 0 && caParsedLeads.length > 0)
      ? caParsedLeads.length % caSelectedAgents.length
      : 0;

    return (
      <div className="space-y-6 text-left">


        {/* 4 Vibrant Metric Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Card 1: Available Campaigns */}
          <div className="bg-white dark:bg-slate-900 border border-violet-100/90 dark:border-slate-800 rounded-2xl p-5 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 to-indigo-600" />
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Available Campaigns
              </span>
              <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-violet-600 to-indigo-600 flex items-center justify-center text-white shadow-xs">
                <Icons.Layers className="w-4.5 h-4.5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
                {caCampaigns.length}
              </span>
              <span className="text-[11px] font-bold text-violet-700 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/50 px-2.5 py-0.5 rounded-md">
                Active Sources
              </span>
            </div>
          </div>

          {/* Card 2: Team Roles */}
          <div className="bg-white dark:bg-slate-900 border border-blue-100/90 dark:border-slate-800 rounded-2xl p-5 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-600 to-indigo-600" />
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Team Roles
              </span>
              <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-white shadow-xs">
                <Icons.Users2 className="w-4.5 h-4.5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
                {caRoles.length}
              </span>
              <span className="text-[11px] font-bold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 px-2.5 py-0.5 rounded-md">
                Role Groups
              </span>
            </div>
          </div>

          {/* Card 3: Loaded Agents */}
          <div className="bg-white dark:bg-slate-900 border border-teal-100/90 dark:border-slate-800 rounded-2xl p-5 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-500" />
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Loaded Agents
              </span>
              <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-teal-600 to-emerald-600 flex items-center justify-center text-white shadow-xs">
                <Icons.UserCheck className="w-4.5 h-4.5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
                {caAgents.length}
              </span>
              <span className="text-[11px] font-bold text-teal-700 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/50 px-2.5 py-0.5 rounded-md">
                {caSelectedAgents.length} Selected
              </span>
            </div>
          </div>

          {/* Card 4: Total Assigned */}
          <div className="bg-white dark:bg-slate-900 border border-amber-100/90 dark:border-slate-800 rounded-2xl p-5 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500" />
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Total Assigned
              </span>
              <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-xs">
                <Icons.Zap className="w-4.5 h-4.5" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-2xl font-black text-slate-900 dark:text-white font-mono">
                {totalAgentAllocated.toLocaleString()}
              </span>
              <span className="text-[11px] font-bold text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 px-2.5 py-0.5 rounded-md">
                Allocated Leads
              </span>
            </div>
          </div>
        </div>

        {/* Top Control Card (Campaign Distribution Studio) */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-xs relative overflow-hidden text-left">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 via-indigo-600 via-teal-500 to-emerald-500" />
          
          <div className="flex items-center justify-between mb-5 pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div className="w-6 h-6 rounded-lg bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                <Icons.Sparkles className="w-3.5 h-3.5" />
              </div>
              <span className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wider">
                Campaign Distribution Studio
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-end">
            <div className="text-left">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5 flex items-center gap-1.5">
                <Icons.Layers className="w-3.5 h-3.5 text-violet-500" />
                Select Campaign
              </label>
              <select 
                value={caSelectedCampaign} 
                onChange={e => handleCampaignChange(e.target.value)} 
                className="w-full h-11 px-4 text-xs font-semibold bg-slate-50/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15 transition-all cursor-pointer shadow-inner-sm"
              >
                <option value="">Select Campaign</option>
                {caCampaigns.map((c: any) => {
                  const name = c.data?.campaignName || c.data?.name || c.name;
                  return <option key={c._id} value={name}>{name}</option>;
                })}
              </select>
            </div>

            <div className="text-left">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5 flex items-center gap-1.5">
                <Icons.Users2 className="w-3.5 h-3.5 text-blue-500" />
                Agent Type (Role)
              </label>
              <select 
                value={caSelectedRole} 
                onChange={e => setCaSelectedRole(e.target.value)} 
                className="w-full h-11 px-4 text-xs font-semibold bg-slate-50/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15 transition-all cursor-pointer shadow-inner-sm"
              >
                <option value="ALL">All Roles (All Team Members)</option>
                {caRoles.map((r: any) => (
                  <option key={r._id} value={r._id}>{r.name}</option>
                ))}
              </select>
            </div>

            <div className="flex gap-2.5">
              <button 
                type="button" 
                onClick={handleLoadAgents}
                className="flex-1 h-11 bg-gradient-to-r from-violet-600 via-indigo-600 to-indigo-700 hover:from-violet-700 hover:to-indigo-800 active:scale-[0.98] text-white text-xs font-extrabold uppercase tracking-wider rounded-xl shadow-md shadow-violet-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                disabled={caLoadingAgents}
              >
                {caLoadingAgents ? (
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                ) : (
                  <>
                    <Icons.Search className="w-4 h-4" /> Load Now
                  </>
                )}
              </button>
              
              <Link 
                to="/modules/campaigns"
                className="h-11 px-4 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold uppercase tracking-wider rounded-xl shadow-3xs transition-all flex items-center justify-center"
              >
                View Details
              </Link>
            </div>
          </div>

          <div className="border-t border-slate-100 dark:border-slate-800 my-6"></div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 items-end">
            <div className="md:col-span-2 text-left">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5 flex items-center gap-1.5">
                <Icons.FileSpreadsheet className="w-3.5 h-3.5 text-teal-600" />
                Upload Excel / CSV File
              </label>
              
              <div 
                onClick={() => document.getElementById('ca-file-input')?.click()}
                className={`border-2 border-dashed rounded-2xl p-4 flex flex-col items-center justify-center cursor-pointer transition-all ${
                  caFile 
                    ? 'border-emerald-400 bg-emerald-50/30 dark:bg-emerald-950/30' 
                    : 'border-slate-200/90 dark:border-slate-700 hover:border-violet-500 bg-slate-50/50 dark:bg-slate-900/40'
                }`}
              >
                <input 
                  id="ca-file-input"
                  type="file" 
                  accept=".csv,.xlsx,.xls"
                  onChange={e => handleFileSelection(e.target.files?.[0] || null)}
                  className="hidden"
                />
                {caFile ? (
                  <div className="flex items-center gap-3 w-full">
                    <div className="p-2.5 bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 rounded-xl shadow-3xs">
                      <Icons.FileSpreadsheet className="w-6 h-6" />
                    </div>
                    <div className="flex-1 min-w-0 text-left">
                      <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">{caFile.name}</p>
                      <p className="text-xs text-slate-500 font-medium">
                        {(caFile.size / 1024).toFixed(1)} KB • {caParsedLeads.length > 0 ? (
                          <strong className="text-emerald-600 dark:text-emerald-400 font-mono">
                            {caParsedLeads.length} leads loaded {caSelectedAgents.length > 0 ? `(${Math.floor(caParsedLeads.length / caSelectedAgents.length)} leads each)` : ''}
                          </strong>
                        ) : 'Ready to assign'}
                      </p>
                    </div>
                    <button 
                      type="button" 
                      onClick={(e) => {
                        e.stopPropagation();
                        handleFileSelection(null);
                      }}
                      className="p-2 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-lg transition-colors cursor-pointer"
                    >
                      <Icons.X className="w-4 h-4" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-3 py-1">
                    <div className="p-2.5 bg-violet-50 dark:bg-slate-800 text-violet-600 dark:text-violet-400 rounded-xl border border-violet-100 dark:border-slate-700 shadow-3xs">
                      <Icons.UploadCloud className="w-5 h-5" />
                    </div>
                    <div className="text-left">
                      <p className="text-xs font-bold text-slate-800 dark:text-white">Click to select file (.csv, .xlsx, .xls)</p>
                      <p className="text-[10px] text-slate-500 font-medium">File data will be allocated to selected employees</p>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div>
              <button 
                type="button" 
                onClick={handleAssignData}
                className="w-full h-12 bg-gradient-to-r from-emerald-600 via-teal-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 active:scale-[0.98] text-white rounded-xl font-extrabold text-xs uppercase tracking-wider shadow-md shadow-emerald-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                disabled={caAssigning || !caFile}
              >
                {caAssigning ? (
                  <div className="flex items-center gap-2">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                    <span className="text-xs font-bold">{caAssignProgress || 'Assigning Data...'}</span>
                  </div>
                ) : (
                  <>
                    <Icons.CheckCircle2 className="w-4.5 h-4.5" /> Assign Data
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Employee Allocation Table Card */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs relative">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 via-indigo-600 via-teal-500 to-emerald-500" />
          
          <div className="p-5 sm:p-6 pb-4 border-b border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white text-left uppercase tracking-tight">
                Assign Campaigns for Below Employees
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Check employees who should receive batch leads from the uploaded dataset.
              </p>
            </div>
            {caAgents.length > 0 && (
              <span className="text-xs font-bold text-violet-700 dark:text-violet-300 bg-violet-50 dark:bg-violet-950/60 px-3.5 py-1 rounded-full border border-violet-200/80 dark:border-violet-800/60 uppercase tracking-wider font-mono">
                Selected: {caSelectedAgents.length} of {caAgents.length} Agents
              </span>
            )}
          </div>

          {caParsedLeads.length > 0 && caSelectedAgents.length > 0 && (
            <div className="mx-6 mt-4 p-3 rounded-xl bg-gradient-to-r from-emerald-50 to-teal-50 dark:from-emerald-950/40 dark:to-teal-950/40 border border-emerald-200/80 dark:border-emerald-800/60 flex items-center justify-between gap-3 text-xs text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center gap-2">
                <Icons.CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="font-bold">
                  Equal Distribution: {caParsedLeads.length} leads ÷ {caSelectedAgents.length} selected agents = {equalPerAgent} leads each {equalRemainder > 0 ? `(+${equalRemainder} distributed)` : ''}
                </span>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-200/70 dark:bg-emerald-900/60 font-mono font-bold text-[11px] text-emerald-900 dark:text-emerald-100">
                {equalPerAgent} Leads / Member
              </span>
            </div>
          )}
          
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse min-w-[700px]">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-700 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider h-11 bg-slate-50/90 dark:bg-slate-800/80">
                  <th className="py-2 px-4 w-12 text-center">
                    <input 
                      type="checkbox"
                      checked={caAgents.length > 0 && caSelectedAgents.length === caAgents.length}
                      onChange={e => {
                        if (e.target.checked) {
                          setCaSelectedAgents(caAgents.map(a => a._id));
                        } else {
                          setCaSelectedAgents([]);
                        }
                      }}
                      className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer w-4 h-4"
                    />
                  </th>
                  <th className="py-3 px-4">Full Name</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4">Reporting Manager</th>
                  <th className="py-3 px-4 text-center">Total Allocated #</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {caAgents.map((agent: any) => {
                  const fullName = `${agent.firstName || ''} ${agent.lastName || ''}`.trim() || agent.name || 'Agent';
                  const allocated = caAllocatedStats[fullName] || 
                                    (agent.firstName ? caAllocatedStats[agent.firstName] : 0) || 
                                    (agent.email ? caAllocatedStats[agent.email] : 0) || 
                                    (agent.userCode ? caAllocatedStats[agent.userCode] : 0) || 
                                    caAllocatedStats[agent._id] || 
                                    0;
                  const isChecked = caSelectedAgents.includes(agent._id);
                  const selectedIdx = isChecked ? caSelectedAgents.indexOf(agent._id) : -1;
                  const willReceive = (isChecked && caParsedLeads.length > 0 && caSelectedAgents.length > 0)
                    ? equalPerAgent + (selectedIdx < equalRemainder ? 1 : 0)
                    : 0;
                  
                  return (
                    <tr 
                      key={agent._id} 
                      className={`transition-colors h-14 ${
                        isChecked 
                          ? 'bg-violet-50/40 dark:bg-slate-800/50 hover:bg-violet-50/60' 
                          : 'hover:bg-slate-50/60 dark:hover:bg-slate-800/30'
                      }`}
                    >
                      <td className="px-4 py-2 text-center">
                        <input 
                          type="checkbox"
                          checked={isChecked}
                          onChange={e => {
                            if (e.target.checked) {
                              setCaSelectedAgents([...caSelectedAgents, agent._id]);
                            } else {
                              setCaSelectedAgents(caSelectedAgents.filter(id => id !== agent._id));
                            }
                          }}
                          className="rounded border-slate-300 text-violet-600 focus:ring-violet-500 cursor-pointer w-4 h-4"
                        />
                      </td>
                      <td className="px-4 py-2 text-left">
                        <div className="flex items-center gap-3">
                          <div className="w-8.5 h-8.5 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white flex items-center justify-center font-bold text-xs uppercase shadow-3xs">
                            {agent.firstName ? agent.firstName[0] : 'U'}
                          </div>
                          <div>
                            <span className="font-bold text-slate-900 dark:text-slate-100 block">
                              {fullName}
                            </span>
                            <span className="text-[10px] text-slate-400 dark:text-slate-500 font-mono">
                              {agent.email || agent.userCode || 'Agent'}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2 text-left">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold bg-violet-50 dark:bg-violet-950/50 text-violet-700 dark:text-violet-300 border border-violet-200/80 dark:border-violet-800/50">
                          {agent.roleId?.name || 'No Role'}
                        </span>
                      </td>
                      <td className="px-4 py-2 text-left">
                        {agent.reportingManager ? (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/60 dark:border-slate-700/60">
                            {agent.reportingManager.firstName} {agent.reportingManager.lastName}
                          </span>
                        ) : (
                          <span className="text-slate-400 dark:text-slate-500 font-medium italic">Unassigned</span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-center">
                        <div className="inline-flex items-center justify-center gap-1.5">
                          <span className="inline-flex items-center justify-center px-3 py-1 rounded-full text-xs font-bold font-mono bg-sky-50 dark:bg-sky-950/60 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60 min-w-[3rem] shadow-3xs">
                            {allocated}
                          </span>
                          {willReceive > 0 && (
                            <span className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono bg-emerald-100 text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300 border border-emerald-300/80 shadow-3xs animate-pulse">
                              +{willReceive} New
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {caAgents.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-14 text-center">
                      <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-violet-600 to-indigo-600 text-white flex items-center justify-center mx-auto mb-3 shadow-lg shadow-violet-500/20">
                        <Icons.Users className="w-6 h-6" />
                      </div>
                      <p className="font-extrabold text-sm text-slate-800 dark:text-slate-200">No employees loaded</p>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Select an agent role type above and click "Load Now" to display team members.
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  };

  // Campaigns local state for inline form
  const [campaignNameInput, setCampaignNameInput] = useState('');
  const [editCampaignId, setEditCampaignId] = useState<string | null>(null);
  const [isSubmittingCampaign, setIsSubmittingCampaign] = useState(false);

  const handleSaveCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!campaignNameInput.trim()) {
      showToast('Campaign Name is required', 'warning');
      return;
    }

    setIsSubmittingCampaign(true);
    try {
      if (editCampaignId) {
        // Update Campaign
        await api.put(`/records/campaigns/${editCampaignId}`, {
          data: { campaignName: campaignNameInput.trim() }
        });
      } else {
        // Create Campaign with required default fields
        await api.post(`/records/campaigns`, {
          data: {
            campaignName: campaignNameInput.trim(),
            status: 'Planned',
            type: 'Email'
          }
        });
      }
      showAlertModal({
        title: editCampaignId ? 'Saved Successfully' : 'Created Successfully',
        message: editCampaignId ? 'The campaign has been updated successfully.' : 'The new campaign has been created successfully.',
        type: 'success'
      });
      setCampaignNameInput('');
      setEditCampaignId(null);
      refetch();
      queryClient.invalidateQueries({ queryKey: ['records', 'campaigns'] });
    } catch (err: any) {
      const serverData = err.response?.data;
      let msg = serverData?.error || 'Failed to save campaign';
      if (serverData?.details && Array.isArray(serverData.details) && serverData.details.length > 0) {
        msg = `${msg}: ${serverData.details.join(' ')}`;
      }
      showToast(msg, 'error');
    } finally {
      setIsSubmittingCampaign(false);
    }
  };

  const handleEditClick = (rec: any) => {
    setEditCampaignId(rec._id);
    setCampaignNameInput(rec.data?.campaignName || '');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  
  // Fetch dynamic campaign allocation & dialed stats
  const { data: campaignStatsData } = useQuery({
    queryKey: ['campaign-allocation-stats', selectedBranchId],
    queryFn: async () => {
      const res = await api.get('/records/campaigns/allocation-stats');
      return res.data || {};
    },
    enabled: apiPath === 'campaigns' || apiPath === 'campaignassignments',
    staleTime: 60000,
    placeholderData: keepPreviousData
  });

  const campAllocStats = campaignStatsData?.campaignAllocatedStats || {};
  const campDialedStats = campaignStatsData?.campaignDialedStats || {};

  const getAllocatedNumbers = (name: string) => {
    const key = (name || '').toLowerCase().trim();
    if (campAllocStats[key] !== undefined) return campAllocStats[key];
    return 0;
  };

  const getDialedNumbers = (name: string) => {
    const key = (name || '').toLowerCase().trim();
    if (campDialedStats[key] !== undefined) return campDialedStats[key];
    return 0;
  };

  const handleDownloadCampaign = async (rec: any) => {
    const campaignName = (
      rec.data?.campaignName ||
      rec.data?.source ||
      rec.data?.campaign ||
      rec.data?.name ||
      rec.name
    )?.toString().trim();

    if (!campaignName) {
      showToast('Campaign name not found.', 'error');
      return;
    }

    try {
      showToast(`Exporting report for "${campaignName}"...`, 'info');
      const res = await api.get(`/records/campaigns/my-campaigns/details/${encodeURIComponent(campaignName)}?all=true`);
      const leads = res.data?.leads || [];

      if (leads.length === 0) {
        showToast(`No lead records found under campaign "${campaignName}".`, 'warning');
        return;
      }

      exportLeadReportXLSX(leads, campaignName);
      showToast(`Exported all ${leads.length.toLocaleString()} leads for campaign "${campaignName}"!`, 'success');
    } catch (err) {
      console.error(err);
      showToast('Failed to export campaign data.', 'error');
    }
  };

  const handleDeleteCampaign = (id: string, name: string) => {
    showConfirm({
      title: 'Delete Campaign',
      message: `Are you sure you want to delete campaign "${name}"? All related allocations and records will be permanently affected. This action cannot be undone.`,
      confirmText: 'Delete Campaign',
      cancelText: 'Cancel',
      type: 'danger',
      onConfirm: async () => {
        try {
          await api.delete(`/records/campaigns/${id}`);
          showAlertModal({
            title: 'Campaign Deleted',
            message: `Campaign "${name}" was deleted successfully.`,
            type: 'success'
          });
          refetch();
          queryClient.invalidateQueries({ queryKey: ['records', 'campaigns'] });
          queryClient.invalidateQueries({ queryKey: ['campaigns-dropdown-100'] });
          queryClient.invalidateQueries({ queryKey: ['records', 'leads'] });
          queryClient.invalidateQueries({ queryKey: ['my-campaigns-list'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard-campaigns-list'] });
          queryClient.invalidateQueries({ queryKey: ['campaign-matrix-report'] });
          queryClient.invalidateQueries({ queryKey: ['campaign-allocation-stats'] });
          queryClient.invalidateQueries({ queryKey: ['dashboard-metrics'] });
        } catch (err: any) {
          showAlertModal({
            title: 'Delete Failed',
            message: err.response?.data?.error || 'Failed to delete campaign',
            type: 'error'
          });
        }
      }
    });
  };

  // Read ?status=, ?followup=, and ?search= from URL and apply as filter
  const urlStatus = searchParams.get('status');
  const urlFollowup = searchParams.get('followup');
  const urlSearch = searchParams.get('search');

  const [highlightedLeadId, setHighlightedLeadId] = useState<string | null>(null);
  const pendingFocusLeadIdRef = useRef<string | null>(null);

  useEffect(() => {
    const state = location.state as { focusLeadId?: string } | null;
    if (state?.focusLeadId) {
      pendingFocusLeadIdRef.current = state.focusLeadId;
      setHighlightedLeadId(state.focusLeadId);
    }
  }, [location.state]);

  // Set Active Module in store on path mount/change
  useEffect(() => {
    if (apiPath) {
      setActiveModuleByPath(apiPath);
      const state = location.state as { returnPage?: number; returnSearch?: string } | null;
      setPage(state?.returnPage && state.returnPage > 1 ? state.returnPage : 1);
      if (state?.returnSearch !== undefined) {
        setSearchVal(state.returnSearch);
      } else if (urlSearch) {
        setSearchVal(urlSearch);
      } else {
        setSearchVal('');
      }
      if (urlStatus) {
        setFilterField('status');
        setFilterVal(urlStatus);
      } else if (urlFollowup === 'today') {
        setFilterField('followup');
        setFilterVal('today');
      } else {
        setFilterField('');
        setFilterVal('');
      }
    }
  }, [apiPath, urlStatus, urlFollowup, urlSearch, modules.length]);

  // Reset pagination cleanly when Main Admin switches active branch
  useEffect(() => {
    setPage(1);
  }, [selectedBranchId]);

  // Query records: campaigns fetch all (up to 500) so global stats & 10-per-page pagination work across all campaigns; leads use limit 10
  const isCampaignPath = apiPath === 'campaigns' || apiPath === 'campaignassignments';
  const queryLimit = isCampaignPath ? 500 : 10;
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['records', apiPath, selectedBranchId, debouncedSearchVal, filterField, filterVal, isCampaignPath ? 1 : page, queryLimit],
    queryFn: async ({ signal }) => {
      const limit = queryLimit;
      const params: Record<string, any> = {
        page: isCampaignPath ? 1 : page,
        limit,
        search: debouncedSearchVal
      };
      if (filterField && filterVal) {
        if (filterField === 'followup') {
          params.followup = filterVal;
        } else {
          params[`data.${filterField}`] = filterVal;
        }
      }
      const res = await api.get(`/records/${apiPath}`, { params, signal });
      return res.data;
    },
    enabled: !!apiPath,
    placeholderData: keepPreviousData,
    staleTime: 60000,
    refetchOnWindowFocus: false
  });

  const { showLoading: showDelayedSkeleton, isTakingLonger } = useDelayedLoading(isLoading && !data, 400);

  // Scroll to and briefly highlight the lead card we just returned from editing
  useEffect(() => {
    const focusId = pendingFocusLeadIdRef.current;
    if (!focusId || !data?.records?.length) return;
    if (!data.records.some((r: any) => r._id === focusId)) return;

    pendingFocusLeadIdRef.current = null;
    const scrollTimer = window.setTimeout(() => {
      const el = document.getElementById(`lead-card-${focusId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 80);
    const clearTimer = window.setTimeout(() => {
      setHighlightedLeadId((prev) => (prev === focusId ? null : prev));
    }, 3500);

    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
    };
  }, [data?.records]);

  const campaignSummaryStats = useMemo(() => {
    const records = data?.records || [];
    let totalAllocated = 0;
    let totalDialed = 0;
    let inProgressCount = 0;
    let completedCount = 0;

    records.forEach((rec: any) => {
      const name = rec.data?.campaignName || rec.data?.source || rec.data?.campaign || rec.data?.name || rec.name || '';
      const allocated = getAllocatedNumbers(name);
      const dialed = getDialedNumbers(name);
      totalAllocated += allocated;
      totalDialed += dialed;
      if (allocated > 0 && dialed >= allocated) {
        completedCount++;
      } else {
        inProgressCount++;
      }
    });

    const overallRate = totalAllocated > 0 ? Math.round((totalDialed / totalAllocated) * 100) : 0;
    return {
      totalCampaigns: data?.pagination?.total ?? records.length,
      inProgressCount,
      completedCount,
      totalAllocated,
      totalDialed,
      yetToDial: Math.max(0, totalAllocated - totalDialed),
      overallRate
    };
  }, [data?.records, data?.pagination?.total, campaignStatsData]);

  const filteredCampaignRecords = useMemo(() => {
    const records = data?.records || [];
    if (campaignFilterTab === 'all') return records;
    return records.filter((rec: any) => {
      const name = rec.data?.campaignName || rec.data?.source || rec.data?.campaign || rec.data?.name || rec.name || '';
      const allocated = getAllocatedNumbers(name);
      const dialed = getDialedNumbers(name);
      const isCompleted = allocated > 0 && dialed >= allocated;
      if (campaignFilterTab === 'completed') return isCompleted;
      if (campaignFilterTab === 'in_progress') return !isCompleted;
      return true;
    });
  }, [data?.records, campaignFilterTab, campaignStatsData]);

  const CAMPAIGNS_PER_PAGE = 10;
  const paginatedCampaignRecords = useMemo(() => {
    const start = (page - 1) * CAMPAIGNS_PER_PAGE;
    return filteredCampaignRecords.slice(start, start + CAMPAIGNS_PER_PAGE);
  }, [filteredCampaignRecords, page]);

  const { data: usersDropdown } = useQuery({
    queryKey: ['moduleview-users-dropdown', selectedBranchId],
    queryFn: async () => {
      const res = await api.get('/auth/users?purpose=dropdown');
      return res.data || [];
    },
    staleTime: 60000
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

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    refetch();
  };

  const handleLoadAll = () => {
    setSearchVal('');
    setFilterVal('');
    setFilterField('');
    setPage(1);
    if (urlStatus || urlFollowup) {
      navigate('/modules/leads');
    } else {
      refetch();
    }
  };

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/records/${apiPath}/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['records', apiPath] });
      queryClient.invalidateQueries({ queryKey: ['sidebar-leads'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-metrics'] });
      queryClient.invalidateQueries({ queryKey: ['my-campaigns-list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-campaigns-list'] });
      queryClient.invalidateQueries({ queryKey: ['campaign-matrix-report'] });
      queryClient.invalidateQueries({ queryKey: ['campaign-allocation-stats'] });
      queryClient.invalidateQueries({ queryKey: ['records', 'campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['records', 'leads'] });
    }
  });

  const handleDelete = (id: string) => {
    showConfirm({
      title: 'Delete Record',
      message: `Are you sure you want to delete this ${activeModule?.singularLabel || 'record'}?`,
      onConfirm: () => {
        deleteMutation.mutate(id, {
          onSuccess: () => {
            showAlertModal({
              title: 'Deleted Successfully',
              message: `The ${activeModule?.singularLabel || 'record'} has been permanently deleted.`,
              type: 'success'
            });
          },
          onError: () => {
            showToast('Failed to delete record.', 'error');
          }
        });
      }
    });
  };

  // CSV / XLSX Export Utility
  const handleExportCSV = () => {
    if (!data?.records || !activeModule) return;
    
    if (activeModule.apiPath === 'leads') {
      exportLeadReportXLSX(data.records, 'Leads_Report');
      showToast(`Exported ${data.records.length} lead records to Excel!`, 'success');
      return;
    }

    // Header
    const fields = activeModule.fields.map((f) => f.name);
    const headers = activeModule.fields.map((f) => f.label).join(',');
    
    // Rows
    const rows = data.records.map((rec: any) =>
      fields.map((f) => `"${String(rec.data[f] || '').replace(/"/g, '""')}"`).join(',')
    );

    const csvContent = 'data:text/csv;charset=utf-8,' + [headers, ...rows].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `${activeModule.apiPath}_export.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Kanban view card layout assembler
  const renderKanban = (moduleDef: ModuleDefinition, records: any[]) => {
    // Find first dropdown field (e.g. status) to group by
    const statusField = moduleDef.fields.find((f) => f.type === 'dropdown');
    if (!statusField) {
      return (
        <div className="py-12 text-center text-slate-500 border rounded-xl border-dashed">
          Kanban view requires at least one dropdown status field in the module definition.
        </div>
      );
    }

    const columns = statusField.options || ['New', 'In Progress', 'Completed'];

    return (
      <div className="flex gap-6 overflow-x-auto pb-4 snap-x snap-mandatory scroll-smooth touch-pan-x overscroll-x-contain hide-scrollbar">
        {columns.map((col) => {
          const colRecords = records.filter(
            (r) => String(r.data[statusField.name] || '').toLowerCase() === col.toLowerCase()
          );

          return (
            <div key={col} className="bg-slate-100/60 dark:bg-slate-800/40 border border-slate-200/50 dark:border-slate-700/50 rounded-xl p-4 flex flex-col min-w-[280px] sm:min-w-[320px] w-[280px] sm:w-[320px] max-w-[320px] flex-shrink-0 snap-center max-h-[600px]">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-6">
                <span className="font-semibold text-sm text-slate-700 dark:text-slate-300">{col}</span>
                <span className="text-[10px] font-bold px-2 py-0.5 bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 rounded-full">
                  {colRecords.length}
                </span>
              </div>
              <div className="space-y-3 flex-1 overflow-y-auto pr-1">
                {colRecords.map((rec) => (
                  <div
                    key={rec._id}
                    onClick={() => navigate(`/modules/${moduleDef.apiPath}/${rec._id}`, {
                      state: {
                        returnTo: `${location.pathname}${location.search}`,
                        returnPage: page,
                        returnSearch: searchVal,
                        focusLeadId: rec._id,
                      }
                    })}
                    className="p-4 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-primary dark:hover:border-primary/50 rounded-lg shadow-sm cursor-pointer transition-all hover:scale-[1.01]"
                  >
                    <p className="font-semibold text-sm text-slate-800 dark:text-white truncate">
                      {rec.data.firstName || rec.data.lastName
                        ? `${rec.data.firstName || ''} ${rec.data.lastName || ''}`.trim()
                        : rec.data.fullName || rec.data.companyName || rec.data.dealName || rec.data.title || rec._id}
                    </p>
                    <div className="mt-2 space-y-1">
                      {moduleDef.fields.slice(0, 3).map((f) => (
                        <p key={f.name} className="text-[11px] text-slate-400 truncate">
                          <span className="font-medium text-slate-500">{f.label}:</span> {String(rec.data[f.name] || '')}
                        </p>
                      ))}
                    </div>
                  </div>
                ))}
                {colRecords.length === 0 && (
                  <div className="py-6 text-center text-xs text-slate-400 border border-dashed rounded-lg border-slate-300 dark:border-slate-700">Drop cards here</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  // Calendar cell layout builder
  const renderCalendar = (moduleDef: ModuleDefinition, records: any[]) => {
    const dateField = moduleDef.fields.find((f) => f.type === 'date');
    if (!dateField) {
      return (
        <div className="py-12 text-center text-slate-500 border rounded-xl border-dashed">
          Calendar view requires at least one date field in the module definition.
        </div>
      );
    }

    // Dynamic month assembly (e.g. June 2026)
    const today = new Date();
    const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    const startDayIndex = new Date(today.getFullYear(), today.getMonth(), 1).getDay(); // sun=0

    const calendarGrid = [];
    // empty blocks
    for (let i = 0; i < startDayIndex; i++) {
      calendarGrid.push(null);
    }
    // day blocks
    for (let i = 1; i <= daysInMonth; i++) {
      calendarGrid.push(i);
    }

    return (
      <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-6 shadow-sm">
        <div className="flex justify-between items-center mb-6">
          <h3 className="font-semibold text-lg text-slate-800 dark:text-white">
            {today.toLocaleString('default', { month: 'long' })} {today.getFullYear()}
          </h3>
          <span className="text-xs text-slate-400 flex items-center gap-1.5">
            <Icons.Calendar className="w-4 h-4 text-primary" /> Mapping: <span className="font-semibold text-slate-500">{dateField.label}</span>
          </span>
        </div>
        <div className="overflow-x-auto pb-2">
          <div className="min-w-[650px] pr-1">
            <div className="grid grid-cols-7 gap-2 text-center text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
              <div>Sun</div><div>Mon</div><div>Tue</div><div>Wed</div><div>Thu</div><div>Fri</div><div>Sat</div>
            </div>

            <div className="grid grid-cols-7 gap-2">
              {calendarGrid.map((day, idx) => {
                if (!day) return <div key={`empty-${idx}`} className="h-24 bg-slate-50 dark:bg-slate-900/30 rounded-lg"></div>;

                // Match records falling on this day
                const dayRecords = records.filter((r) => {
                  if (!r.data[dateField.name]) return false;
                  const recDate = new Date(r.data[dateField.name]);
                  return recDate.getDate() === day && recDate.getMonth() === today.getMonth();
                });

                return (
                  <div key={day} className="h-28 border border-slate-100 dark:border-slate-700 rounded-lg p-2 flex flex-col text-left hover:bg-slate-50/50 dark:hover:bg-slate-700/20 transition-all">
                    <span className="text-xs font-bold text-slate-500">{day}</span>
                    <div className="mt-1 space-y-1 flex-1 overflow-y-auto scrollbar-none">
                      {dayRecords.map((r) => (
                        <Link
                          key={r._id}
                          to={`/modules/${moduleDef.apiPath}/${r._id}`}
                          className="block text-[9px] font-semibold bg-primary/10 text-primary px-1.5 py-0.5 rounded truncate"
                        >
                          {r.data.fullName || r.data.companyName || r.data.dealName || r.data.title || r._id.substring(18)}
                        </Link>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  };

  // Timeline view builder
  const renderTimeline = (records: any[]) => {
    return (
      <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-6 shadow-sm">
        <h3 className="font-semibold text-lg text-slate-800 dark:text-white mb-6">Module Audit Trail</h3>
        <div className="relative pl-6 border-l border-slate-200 dark:border-slate-700 space-y-6">
          {records.map((rec) => (
            <div key={rec._id} className="relative">
              {/* Dot marker */}
              <div className="absolute -left-[30px] top-1.5 w-3.5 h-3.5 rounded-full border-2 border-white dark:border-slate-800 bg-primary shadow-sm"></div>
              
              <div className="text-xs text-left">
                <p className="text-[10px] font-bold text-slate-400 uppercase">{formatDate(rec.createdAt)} {new Date(rec.createdAt).toLocaleTimeString()}</p>
                <p className="text-slate-700 dark:text-slate-300 mt-1">
                  Record Created: <Link to={`/modules/${apiPath}/${rec._id}`} className="font-semibold text-primary hover:underline">
                    {rec.data.fullName || rec.data.companyName || rec.data.dealName || rec.data.title || rec._id}
                  </Link>
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {Object.keys(rec.data).slice(0, 3).map((k) => (
                    <span key={k} className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-700 text-[10px] text-slate-500">
                      {k}: {String(rec.data[k])}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  if (!activeModule && apiPath !== 'campaigns' && apiPath !== 'campaignassignments') {
    if (loadingModules) {
      return (
        <div className="space-y-4 p-4 animate-pulse">
          <div className="h-10 bg-slate-200/80 dark:bg-slate-800 rounded-xl w-48" />
          <div className="h-96 bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-slate-800 rounded-2xl" />
        </div>
      );
    }
    return (
      <div className="py-16 text-center text-slate-500 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/60 dark:border-slate-800">
        <Icons.FolderClosed className="w-10 h-10 mx-auto mb-2 text-slate-400" />
        <p className="font-bold text-sm">Module not found</p>
      </div>
    );
  }

  const renderCampaignsList = () => {
    return (
      <div className="space-y-3.5 text-left">
        {/* Top Header Bar with Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
          <div>
            <h2 className="text-xl sm:text-2xl font-black text-slate-800 dark:text-white uppercase tracking-tight">
              Campaign Drives
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Monitor active calling drives, allocated leads, and configure telecalling statuses.
            </p>
          </div>
          <div className="flex items-center gap-2.5 flex-wrap self-start sm:self-auto">
            <Link
              to="/modules/campaignassignments"
              className="h-10 px-4 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50/80 hover:bg-blue-100 dark:bg-blue-950/40 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 font-bold text-xs flex items-center gap-2 shadow-xs transition-all cursor-pointer"
            >
              <Icons.UserCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 stroke-[2.2]" />
              <span>Assign Campaign</span>
            </Link>
            <button
              type="button"
              onClick={() => setShowStatusModal(true)}
              className="h-10 px-4 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-white hover:bg-indigo-50/80 dark:bg-slate-900 dark:hover:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center gap-2 shadow-xs transition-all cursor-pointer"
            >
              <Icons.SlidersHorizontal className="w-4 h-4 text-indigo-600 dark:text-indigo-400 stroke-[2.2]" />
              <span>Campaign Statuses</span>
            </button>
          </div>
        </div>

        {/* 6 Vibrant Metric Cards matching Image 1 */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
          {/* Card 1: Total Campaigns */}
          <div className="bg-white dark:bg-slate-900 border border-violet-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 to-indigo-600" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Total Campaigns
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-violet-600 to-indigo-600 flex items-center justify-center text-white shadow-xs">
                <Icons.Megaphone className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5 flex-wrap">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.totalCampaigns}
              </span>
              <span className="text-[10px] font-bold text-violet-700 dark:text-violet-400 bg-violet-50 dark:bg-violet-950/50 px-2 py-0.5 rounded-md">
                Active Drives
              </span>
            </div>
          </div>

          {/* Card 2: In Progress */}
          <div className="bg-white dark:bg-slate-900 border border-blue-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-blue-600 to-indigo-600" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                In Progress
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-white shadow-xs">
                <Icons.PhoneCall className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5 flex-wrap">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.inProgressCount}
              </span>
              <span className="text-[10px] font-bold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-950/50 px-2 py-0.5 rounded-md">
                Active Calling
              </span>
            </div>
          </div>

          {/* Card 3: Completed */}
          <div className="bg-white dark:bg-slate-900 border border-emerald-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-emerald-600 to-teal-600" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Completed
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-600 flex items-center justify-center text-white shadow-xs">
                <Icons.CheckCircle className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5 flex-wrap">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.completedCount}
              </span>
              <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded-md">
                100% Dialed
              </span>
            </div>
          </div>

          {/* Card 4: Allocated Leads */}
          <div className="bg-white dark:bg-slate-900 border border-cyan-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-cyan-500 to-blue-600" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Allocated Leads
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-cyan-500 to-blue-600 flex items-center justify-center text-white shadow-xs">
                <Icons.Users className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5 flex-wrap">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.totalAllocated.toLocaleString()}
              </span>
              <span className="text-[10px] font-bold text-cyan-700 dark:text-cyan-400 bg-cyan-50 dark:bg-cyan-950/50 px-2 py-0.5 rounded-md">
                Pipeline Leads
              </span>
            </div>
          </div>

          {/* Card 5: Total Dialed */}
          <div className="bg-white dark:bg-slate-900 border border-teal-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-teal-500 to-emerald-600" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Total Dialed
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-teal-500 to-emerald-600 flex items-center justify-center text-white shadow-xs">
                <Icons.PhoneOutgoing className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5 flex-wrap">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.totalDialed.toLocaleString()}
              </span>
              <span className="text-[10px] font-bold text-teal-700 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/50 px-2 py-0.5 rounded-md">
                Contacted
              </span>
            </div>
          </div>

          {/* Card 6: Dialing Rate */}
          <div className="bg-white dark:bg-slate-900 border border-amber-100/90 dark:border-slate-800 rounded-2xl p-4 shadow-xs relative overflow-hidden text-left hover:shadow-md transition-all group">
            <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500" />
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider">
                Dialing Rate
              </span>
              <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-500 flex items-center justify-center text-white shadow-xs">
                <Icons.Zap className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-center justify-between gap-1.5">
              <span className="text-xl font-black text-slate-900 dark:text-white font-mono">
                {campaignSummaryStats.overallRate}%
              </span>
              <div className="w-14 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden border border-slate-200/60 dark:border-slate-700/60">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all"
                  style={{ width: `${Math.max(campaignSummaryStats.overallRate, 4)}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Create Campaign Studio Card */}
        <form
          onSubmit={handleSaveCampaign}
          className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden text-left"
        >
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 via-indigo-600 to-teal-500" />

          <div className="flex items-center justify-between mb-3 pb-2.5 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                <Icons.Sparkles className="w-4 h-4" />
              </div>
              <div>
                <span className="text-xs font-black text-slate-800 dark:text-slate-200 uppercase tracking-wider block">
                  {editCampaignId ? 'Edit Campaign Details' : 'Create Campaign'}
                </span>
                <span className="text-[11px] text-slate-400">
                  {editCampaignId ? 'Update the name of your campaign drive' : 'Launch a new calling drive and allocate leads to your telecallers'}
                </span>
              </div>
            </div>
            {editCampaignId && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                Editing Mode
              </span>
            )}
          </div>

          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex-1 max-w-2xl">
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
                Campaign Name <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Icons.Tag className="w-4 h-4 text-violet-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="campaign-name-input"
                  type="text"
                  value={campaignNameInput}
                  onChange={(e) => setCampaignNameInput(e.target.value)}
                  placeholder="e.g. Q3 Telecalling Drive, HNI Real Estate, Loan Festival..."
                  className="w-full h-11 pl-10 pr-4 text-xs sm:text-sm font-semibold bg-slate-50/80 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15 transition-all shadow-inner-sm"
                />
              </div>
            </div>
            <div className="flex items-center gap-2 self-end md:self-auto mt-2 md:mt-0">
              {editCampaignId && (
                <button
                  type="button"
                  onClick={() => {
                    setCampaignNameInput('');
                    setEditCampaignId(null);
                  }}
                  className="h-11 px-5 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-xs font-bold uppercase tracking-wider rounded-xl shadow-3xs transition-all cursor-pointer"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                disabled={isSubmittingCampaign || !campaignNameInput.trim()}
                className="h-11 px-6 bg-gradient-to-r from-violet-600 via-indigo-600 to-purple-600 hover:from-violet-700 hover:to-purple-700 active:scale-[0.98] disabled:opacity-50 text-white text-xs font-extrabold uppercase tracking-wider rounded-xl shadow-md shadow-violet-500/25 transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                {isSubmittingCampaign ? (
                  <Icons.Loader className="w-4 h-4 animate-spin" />
                ) : (
                  <Icons.Plus className="w-4 h-4 stroke-[2.5]" />
                )}
                <span>{editCampaignId ? 'Update Campaign' : '+ Create Campaign'}</span>
              </button>
            </div>
          </div>
        </form>

        {/* Edit Campaign Modal (Only opens if user clicks edit button on a campaign) */}
        {editCampaignId && (
          <div 
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs transition-all"
            onClick={() => {
              setEditCampaignId(null);
              setCampaignNameInput('');
            }}
          >
            <div 
              className="relative w-full max-w-md bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl p-6 text-left"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100 dark:border-slate-800">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-violet-50 dark:bg-violet-950/60 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                    <Icons.Edit3 className="w-4 h-4" />
                  </div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                    Edit Campaign Name
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditCampaignId(null);
                    setCampaignNameInput('');
                  }}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <Icons.X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleSaveCampaign} className="space-y-4">
                <div>
                  <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600 dark:text-slate-400 mb-1.5">
                    Campaign Name <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={campaignNameInput}
                    onChange={(e) => setCampaignNameInput(e.target.value)}
                    placeholder="Enter campaign name..."
                    className="w-full h-10 px-3 text-xs sm:text-sm font-semibold bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-violet-500"
                    autoFocus
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditCampaignId(null);
                      setCampaignNameInput('');
                    }}
                    className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingCampaign || !campaignNameInput.trim()}
                    className="h-9 px-4 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {isSubmittingCampaign ? (
                      <Icons.Loader className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Icons.Check className="w-3.5 h-3.5" />
                    )}
                    <span>Save Changes</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Filter Tabs Bar matching Image 1 */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl p-2.5 px-4 shadow-xs">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => { setCampaignFilterTab('all'); setPage(1); }}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                campaignFilterTab === 'all'
                  ? 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300 border border-violet-200 dark:border-violet-800 shadow-3xs'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icons.Layers className="w-3.5 h-3.5" />
              <span>All Campaigns</span>
              <span className="px-1.5 py-0.2 rounded-full bg-violet-100 dark:bg-violet-900/60 text-violet-800 dark:text-violet-200 text-[10px] font-mono">
                {campaignSummaryStats.totalCampaigns}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setCampaignFilterTab('in_progress'); setPage(1); }}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                campaignFilterTab === 'in_progress'
                  ? 'bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800 shadow-3xs'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icons.PhoneCall className="w-3.5 h-3.5" />
              <span>In Progress</span>
              <span className="px-1.5 py-0.2 rounded-full bg-blue-100 dark:bg-blue-900/60 text-blue-800 dark:text-blue-200 text-[10px] font-mono">
                {campaignSummaryStats.inProgressCount}
              </span>
            </button>
            <button
              type="button"
              onClick={() => { setCampaignFilterTab('completed'); setPage(1); }}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 cursor-pointer ${
                campaignFilterTab === 'completed'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shadow-3xs'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icons.CheckCircle className="w-3.5 h-3.5" />
              <span>Completed</span>
              <span className="px-1.5 py-0.2 rounded-full bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-200 text-[10px] font-mono">
                {campaignSummaryStats.completedCount}
              </span>
            </button>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Showing <span className="font-bold text-slate-900 dark:text-white font-mono">{paginatedCampaignRecords.length}</span> of <span className="font-bold text-slate-900 dark:text-white font-mono">{filteredCampaignRecords.length}</span> campaigns
            </div>
            <button
              type="button"
              onClick={() => setShowStatusModal(true)}
              className="h-8.5 px-3 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/80 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center gap-1.5 shadow-3xs transition-all cursor-pointer"
              title="Configure campaign statuses, Dashboard metrics, and Create Lead triggers"
            >
              <Icons.SlidersHorizontal className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
              <span>Campaign Statuses</span>
            </button>
          </div>
        </div>

        {/* Campaign Table matching Image 1 */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs relative">
          <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-violet-600 via-indigo-600 via-teal-500 to-emerald-500" />
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px] text-left text-xs text-slate-800 dark:text-slate-200">
              <thead>
                <tr className="bg-slate-50/90 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700/80">
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    Campaign
                  </th>
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    Created Date
                  </th>
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider text-center">
                    Allocated Leads
                  </th>
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider text-center">
                    Dialed
                  </th>
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider">
                    Calling Progress
                  </th>
                  <th className="px-6 py-4 text-[11px] font-black text-slate-600 dark:text-slate-300 uppercase tracking-wider text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {paginatedCampaignRecords.map((rec: any) => {
                  const name = rec.data?.campaignName || rec.data?.source || rec.data?.campaign || rec.data?.name || rec.name || 'Unnamed Campaign';
                  const allocated = getAllocatedNumbers(name);
                  const dialed = getDialedNumbers(name);
                  const progress = allocated > 0 ? Math.round((dialed / allocated) * 100) : 0;
                  const createdDate = rec.createdAt ? new Date(rec.createdAt) : new Date();
                  const createdDateStr = createdDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) + ', ' + createdDate.toLocaleTimeString('en-US', {
                    hour: 'numeric',
                    minute: '2-digit',
                    hour12: true
                  });

                  return (
                    <tr key={rec._id} className="hover:bg-violet-50/30 dark:hover:bg-slate-800/60 transition-colors">
                      <td className="px-6 py-4 font-bold text-slate-900 dark:text-white">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white flex items-center justify-center shadow-xs flex-shrink-0">
                            <Icons.Megaphone className="w-5 h-5 stroke-[2.2]" />
                          </div>
                          <div>
                            <span className="capitalize block text-sm font-extrabold text-slate-900 dark:text-white tracking-tight">
                              {name}
                            </span>
                            <span className="inline-flex items-center px-2 py-0.5 mt-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800/60">
                              Active Campaign
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-slate-500 dark:text-slate-400 font-medium">
                        <span className="inline-flex items-center gap-1.5 bg-slate-50 dark:bg-slate-800/80 px-2.5 py-1 rounded-lg border border-slate-200/60 dark:border-slate-700/60 text-xs font-semibold text-slate-700 dark:text-slate-300">
                          <Icons.Calendar className="w-3.5 h-3.5 text-violet-500" />
                          {createdDateStr}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-center">
                        <span className="inline-flex items-center justify-center font-bold px-3 py-1 rounded-full bg-cyan-50 dark:bg-cyan-950/40 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800/60 font-mono text-xs shadow-3xs">
                          {allocated.toLocaleString()} Leads
                        </span>
                      </td>
                      <td className="px-6 py-4 text-center">
                        <span className="inline-flex items-center justify-center font-bold px-3 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 font-mono text-xs shadow-3xs">
                          {dialed.toLocaleString()} Dialed
                        </span>
                      </td>
                      <td className="px-6 py-4 min-w-[150px]">
                        <div className="space-y-1.5">
                          <div className="flex justify-between items-center text-xs">
                            <span className="font-extrabold text-slate-800 dark:text-slate-100 font-mono">{progress}%</span>
                            <span className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-md ${
                              progress >= 100
                                ? 'text-emerald-700 bg-emerald-100/80 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : progress > 0
                                ? 'text-violet-700 bg-violet-100/80 dark:bg-violet-950/60 dark:text-violet-300'
                                : 'text-slate-500 bg-slate-100 dark:bg-slate-800'
                            }`}>
                              {progress >= 100 ? 'Completed' : progress > 0 ? 'In Progress' : 'Pending'}
                            </span>
                          </div>
                          <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden border border-slate-200/60 dark:border-slate-700/60 p-0.5">
                            <div
                              className="h-full rounded-full transition-all bg-gradient-to-r from-violet-600 via-indigo-600 to-emerald-500"
                              style={{ width: `${Math.max(progress, 3)}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <div className="inline-flex items-center justify-end gap-2">
                          <Link
                            to={`/modules/campaignassignments`}
                            className="h-8.5 px-3 bg-blue-50 hover:bg-blue-100 active:bg-blue-150 text-blue-700 dark:bg-blue-950/50 dark:hover:bg-blue-900/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800/80 rounded-xl text-xs font-bold shadow-3xs transition-all inline-flex items-center gap-1.5 cursor-pointer"
                            title="Assign Leads to Campaign"
                          >
                            <Icons.UserCheck className="w-3.5 h-3.5" />
                            <span>Assign</span>
                          </Link>
                          <button
                            type="button"
                            onClick={() => handleDownloadCampaign(rec)}
                            className="h-8.5 px-3 bg-violet-50 hover:bg-violet-100 active:bg-violet-150 text-violet-700 dark:bg-violet-950/50 dark:hover:bg-violet-900/60 dark:text-violet-300 border border-violet-200 dark:border-violet-800/80 rounded-xl text-xs font-bold shadow-3xs transition-all inline-flex items-center gap-1.5 cursor-pointer"
                            title="Download 12-Column CSV"
                          >
                            <Icons.Download className="w-3.5 h-3.5" />
                            <span>Export</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleEditClick(rec)}
                            className="w-8.5 h-8.5 rounded-xl bg-amber-50 hover:bg-amber-100 active:bg-amber-150 text-amber-700 dark:bg-amber-950/50 dark:hover:bg-amber-900/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800/80 flex items-center justify-center transition-all shadow-3xs cursor-pointer"
                            title="Edit Campaign"
                          >
                            <Icons.Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteCampaign(rec._id, name)}
                            className="w-8.5 h-8.5 rounded-xl bg-rose-50 hover:bg-rose-100 active:bg-rose-150 text-rose-600 dark:bg-rose-950/50 dark:hover:bg-rose-900/60 dark:text-rose-400 border border-rose-200 dark:border-rose-800/80 flex items-center justify-center transition-all shadow-3xs cursor-pointer"
                            title="Delete Campaign"
                          >
                            <Icons.Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {filteredCampaignRecords.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-16 text-center">
                      <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-violet-600 to-indigo-600 text-white flex items-center justify-center mx-auto mb-3 shadow-lg shadow-violet-500/20">
                        <Icons.Megaphone className="w-7 h-7" />
                      </div>
                      <p className="font-extrabold text-base text-slate-800 dark:text-slate-100">No campaigns found</p>
                      <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
                        {campaignFilterTab !== 'all'
                          ? `No campaigns in "${campaignFilterTab.replace('_', ' ')}" status.`
                          : 'Enter a campaign name above to launch your first targeted marketing drive.'}
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Campaign Pagination Bar (10 campaigns per page) */}
          {(() => {
            const totalRecords = filteredCampaignRecords.length;
            const totalPages = Math.max(1, Math.ceil(totalRecords / CAMPAIGNS_PER_PAGE));
            if (totalPages <= 1) return null;

            return (
              <div className="flex items-center justify-between px-6 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Page <span className="font-bold text-slate-900 dark:text-white font-mono">{page}</span> of <span className="font-bold text-slate-900 dark:text-white font-mono">{totalPages}</span>
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p: number) => Math.max(1, p - 1))}
                    className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-300 disabled:opacity-40 cursor-pointer hover:bg-slate-50 transition-colors"
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p: number) => Math.min(totalPages, p + 1))}
                    className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-300 disabled:opacity-40 cursor-pointer hover:bg-slate-50 transition-colors"
                  >
                    Next
                  </button>
                </div>
              </div>
            );
          })()}

        {/* CAMPAIGN STATUSES & TRIGGER CONFIGURATION MODAL (Super Admin / Admin) */}
        {showStatusModal && (
          <div 
            className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs transition-all animate-in fade-in duration-150"
            onClick={() => setShowStatusModal(false)}
          >
            <div 
              className="relative w-full max-w-xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col max-h-[90vh] overflow-hidden text-left"
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-400 flex items-center justify-center flex-shrink-0 border border-indigo-100 dark:indigo-900/50">
                    <Icons.SlidersHorizontal className="w-4 h-4 stroke-[2.2]" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider">
                      Campaign Status Settings
                    </h3>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Configure statuses and choose which ones automatically open the Create Lead form.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setShowStatusModal(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  title="Close"
                >
                  <Icons.X className="w-4 h-4" />
                </button>
              </div>

              {/* Modal Body */}
              <div className="p-5 overflow-y-auto space-y-4 flex-1">
                {/* Add New Status Card */}
                <div className="bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700/80 p-3.5 rounded-xl space-y-2.5">
                  <span className="block text-[11px] font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Create New Campaign Status
                  </span>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <div className="relative flex-1">
                      <input
                        type="text"
                        placeholder="Status name (e.g. Cool Lead, Followup Required)..."
                        value={newStatusInput}
                        onChange={(e) => setNewStatusInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddNewStatus();
                          }
                        }}
                        className="w-full h-9 px-3 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-800 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500/20"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleAddNewStatus}
                      className="h-9 px-3.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-lg flex items-center justify-center gap-1.5 cursor-pointer transition-all shadow-3xs flex-shrink-0"
                    >
                      <Icons.Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>Add Status</span>
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3 pt-1">
                    <button
                      type="button"
                      onClick={() => setNewStatusDashboard(!newStatusDashboard)}
                      className={`flex items-center gap-2 cursor-pointer select-none text-xs font-semibold px-3 py-1.5 rounded-lg border transition-all ${
                        newStatusDashboard
                          ? 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border-indigo-300 dark:border-indigo-800 shadow-3xs'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className={`w-4 h-4 rounded flex items-center justify-center border transition-all ${
                        newStatusDashboard
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent'
                      }`}>
                        <Icons.Check className="w-3 h-3 stroke-[3]" />
                      </span>
                      <Icons.LayoutDashboard className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>Show in <strong>Dashboard</strong></span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setNewStatusTrigger(!newStatusTrigger)}
                      className={`flex items-center gap-2 cursor-pointer select-none text-xs font-semibold px-3 py-1.5 rounded-lg border transition-all ${
                        newStatusTrigger
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-300 dark:border-emerald-800 shadow-3xs'
                          : 'bg-slate-50 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className={`w-4 h-4 rounded flex items-center justify-center border transition-all ${
                        newStatusTrigger
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent'
                      }`}>
                        <Icons.Check className="w-3 h-3 stroke-[3]" />
                      </span>
                      <Icons.UserPlus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>Automatically opens <strong>Create Lead</strong></span>
                    </button>
                  </div>
                </div>

                {/* Status List with Search */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                      All Campaign Statuses ({modalStatuses.length})
                    </span>
                    <div className="relative w-44">
                      <Icons.Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        placeholder="Filter list..."
                        value={searchStatusModal}
                        onChange={(e) => setSearchStatusModal(e.target.value)}
                        className="w-full h-7 pl-7 pr-2 text-[11px] bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-md text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:border-indigo-500"
                      />
                    </div>
                  </div>

                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden max-h-[300px] overflow-y-auto bg-white dark:bg-slate-900">
                    {modalStatuses
                      .filter(s => s.toLowerCase().includes(searchStatusModal.trim().toLowerCase()))
                      .map((statusName) => {
                        const norm = statusName.trim().toUpperCase();
                        const isTrigger = modalTriggerStatuses.some(ts => ts.trim().toUpperCase() === norm);
                        const isDashboard = modalDashboardStatuses.some(ds => ds.trim().toUpperCase() === norm);

                        return (
                          <div
                            key={statusName}
                            className="flex items-center justify-between px-3.5 py-2 hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors gap-2"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-2.5 h-2.5 rounded-full bg-indigo-500 flex-shrink-0" />
                              <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate uppercase">
                                {statusName}
                              </span>
                            </div>

                            <div className="flex items-center gap-2 flex-shrink-0">
                              {/* Toggle 1: Show in Dashboard */}
                              <button 
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleToggleDashboardStatus(statusName);
                                }}
                                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-all border select-none ${
                                  isDashboard
                                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border-indigo-400 dark:border-indigo-700 shadow-3xs'
                                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300 hover:text-slate-600'
                                }`}
                                title={isDashboard ? 'Visible on Dashboard KPI metrics' : 'Hidden from Dashboard'}
                              >
                                <span className={`w-3.5 h-3.5 rounded flex items-center justify-center border transition-all ${
                                  isDashboard
                                    ? 'bg-indigo-600 border-indigo-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent'
                                }`}>
                                  <Icons.Check className="w-2.5 h-2.5 stroke-[3]" />
                                </span>
                                <Icons.LayoutDashboard className="w-3 h-3" />
                                <span>Dashboard</span>
                              </button>

                              {/* Toggle 2: Opens Create Lead */}
                              <button 
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleToggleTriggerStatus(statusName);
                                }}
                                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-all border select-none ${
                                  isTrigger
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-700 shadow-3xs'
                                    : 'bg-slate-50 dark:bg-slate-800/80 text-slate-400 border-slate-200 dark:border-slate-700 hover:border-slate-300 hover:text-slate-600'
                                }`}
                                title={isTrigger ? 'Triggers Create Lead form prefill' : 'Normal status update (does not open form)'}
                              >
                                <span className={`w-3.5 h-3.5 rounded flex items-center justify-center border transition-all ${
                                  isTrigger
                                    ? 'bg-emerald-600 border-emerald-600 text-white'
                                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-transparent'
                                }`}>
                                  <Icons.Check className="w-2.5 h-2.5 stroke-[3]" />
                                </span>
                                <Icons.UserPlus className="w-3 h-3" />
                                <span>Opens Create Lead</span>
                              </button>

                              {/* Delete custom status button */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleDeleteStatus(statusName);
                                }}
                                className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer"
                                title="Delete status"
                              >
                                <Icons.Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                  </div>

                  <div className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200/80 dark:border-indigo-900/50 rounded-xl p-3 text-[11px] text-indigo-950 dark:text-indigo-200 space-y-1">
                    <div className="flex items-center gap-2 font-bold text-indigo-800 dark:text-indigo-300">
                      <Icons.Info className="w-4 h-4 flex-shrink-0 text-indigo-600 dark:text-indigo-400" />
                      <span>How Super Admin Controls Status Options:</span>
                    </div>
                    <ul className="list-disc list-inside space-y-0.5 text-slate-600 dark:text-slate-300 pl-1 text-[11px]">
                      <li>
                        <strong>Dashboard:</strong> Linked with <em>Settings &gt; Status</em>. Live lead counts for checked statuses reflect automatically as metric cards on your Dashboard.
                      </li>
                      <li>
                        <strong>Opens Create Lead:</strong> Automatically opens the <em>Create Lead</em> form when selected.
                      </li>
                      <li>
                        <strong>Example (Cool Lead):</strong> Keep <strong>Dashboard</strong> checked so Cool Lead displays on your Dashboard, but leave <strong>Opens Create Lead</strong> unchecked so telecallers simply set the status without opening the Create Lead form.
                      </li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between px-5 py-3 border-t border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50">
                <button
                  type="button"
                  onClick={handleResetStatusDefaults}
                  className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-300 underline cursor-pointer"
                >
                  Reset to Defaults
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowStatusModal(false)}
                    className="h-8.5 px-3.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveStatusSettings}
                    disabled={savingStatusConfig}
                    className="h-8.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white text-xs font-bold transition-all shadow-xs cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {savingStatusConfig ? (
                      <>
                        <Icons.Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Saving...</span>
                      </>
                    ) : (
                      <>
                        <Icons.Check className="w-3.5 h-3.5" />
                        <span>Save Changes</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
    );
  };

  if (apiPath === 'campaignassignments') {
    return (
      <div className="space-y-6">
        {renderCampaignAssignments()}
      </div>
    );
  }

  if (apiPath === 'campaigns') {
    return (
      <div className="space-y-3">
        {renderCampaignsList()}
      </div>
    );
  }

  if (!activeModule) {
    return (
      <div className="py-16 text-center text-slate-500 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/60 dark:border-slate-800">
        <Icons.FolderClosed className="w-10 h-10 mx-auto mb-2 text-slate-400" />
        <p className="font-bold text-sm">Module not found</p>
      </div>
    );
  }

  return (
    <div className={apiPath === 'leads' ? "space-y-2.5 sm:space-y-3" : "space-y-6"}>
      {apiPath === 'leads' ? (
        <div className="space-y-2.5">
          {/* Header Title Bar with Back Button, Status Icon, Live Count & Create Lead CTA */}
          <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2 sm:gap-2.5 min-w-0 flex-wrap">
              {/* Back Button to return to Dashboard / Previous View */}
              <button
                type="button"
                onClick={() => {
                  if (window.history.state && window.history.state.idx > 0) {
                    navigate(-1);
                  } else {
                    navigate('/');
                  }
                }}
                className="h-8.5 px-3 rounded-lg bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 text-xs font-bold flex items-center gap-1.5 shadow-3xs transition-all cursor-pointer flex-shrink-0"
                title="Back to Dashboard"
              >
                <Icons.ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>Back</span>
              </button>

              {/* Dynamic Status Icon */}
              {(() => {
                const isFollowupToday = urlFollowup === 'today';
                const statusTokens = (urlStatus || isFollowupToday)
                  ? getStatusTokens(urlStatus || "Today's Followups")
                  : null;
                const StatusIcon = getLeadStatusIcon(urlStatus || '', isFollowupToday);
                return (
                  <div className={cn(
                    "w-8.5 h-8.5 rounded-lg flex items-center justify-center flex-shrink-0 border shadow-3xs",
                    statusTokens 
                      ? statusTokens.iconBgClass 
                      : "bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200/90 dark:border-slate-700"
                  )}>
                    <StatusIcon className={cn("w-4 h-4", statusTokens ? statusTokens.iconTextClass : "text-slate-700 dark:text-slate-200")} />
                  </div>
                );
              })()}

              {/* Status Title & Count Badge */}
              <div className="flex items-center gap-2 min-w-0">
                <h1 className="text-base sm:text-lg font-black text-slate-900 dark:text-white uppercase tracking-tight truncate">
                  {urlFollowup === 'today'
                    ? "TODAY'S FOLLOWUPS"
                    : urlStatus 
                      ? (urlStatus.toUpperCase().endsWith('LEADS') ? urlStatus.toUpperCase() : `${urlStatus.toUpperCase()} LEADS`) 
                      : urlSearch
                        ? `SEARCH: ${urlSearch.toUpperCase()}`
                        : 'ALL LEADS'}
                </h1>
                <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-700 shadow-3xs font-mono whitespace-nowrap">
                  {(data?.pagination?.total ?? data?.pagination?.totalRecords ?? (data?.records?.length || 0)).toLocaleString('en-IN')} Total
                </span>
              </div>

              {/* Clear Filter button if filtered */}
              {(urlStatus || urlFollowup || urlSearch) && (
                <Link
                  to="/modules/leads"
                  onClick={() => setSearchVal('')}
                  className="h-7 px-2.5 text-[11px] font-bold bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-950/40 dark:hover:text-rose-400 border border-slate-200/90 hover:border-rose-200/90 dark:border-slate-700 dark:hover:border-rose-900/60 rounded-lg transition-colors flex items-center gap-1 shadow-3xs cursor-pointer flex-shrink-0"
                  title="Reset filters and show all leads"
                >
                  <Icons.X className="w-3 h-3 stroke-[2.5]" />
                  <span>Clear Filter</span>
                </Link>
              )}
            </div>

            {/* Right Action: Create Lead */}
            <Link
              to="/modules/leads/new"
              className="h-8.5 px-3.5 bg-[#17223B] hover:bg-[#223050] active:bg-[#0F172A] text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-3xs transition-all flex items-center gap-1.5 cursor-pointer flex-shrink-0 ml-auto"
            >
              <Icons.Plus className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Create Lead</span>
            </Link>
          </div>

          {/* Compact Executive Search Bar */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-xl px-3 py-2 shadow-3xs">
            <form 
              onSubmit={handleSearchSubmit}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full"
            >
              <div className="relative flex-1">
                <Icons.Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchVal}
                  onChange={(e) => setSearchVal(e.target.value)}
                  placeholder="Search by name, lead number, created by, mobile..."
                  className="w-full h-8.5 pl-8.5 pr-8 text-xs bg-slate-50 dark:bg-slate-800/80 border border-slate-200/90 dark:border-slate-700 rounded-lg text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-slate-400 dark:focus:border-slate-500 focus:bg-white dark:focus:bg-slate-900 transition-all font-medium"
                />
                {searchVal && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchVal('');
                      setPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 rounded cursor-pointer"
                    title="Clear search"
                  >
                    <Icons.X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  type="submit"
                  className="h-8.5 px-4 bg-[#17223B] hover:bg-[#223050] active:bg-[#0F172A] text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-3xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Icons.Search className="w-3.5 h-3.5 stroke-[2.2]" />
                  <span>Search</span>
                </button>
                <button
                  type="button"
                  onClick={handleLoadAll}
                  className="h-8.5 px-3.5 bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 border border-slate-200/90 dark:border-slate-700 text-xs font-bold uppercase tracking-wider rounded-lg shadow-3xs transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  title="Reset filters and load all leads"
                >
                  <Icons.RotateCcw className="w-3.5 h-3.5 stroke-[2]" />
                  <span>Load All</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : (
        <>
          {/* Title & Add new header bar */}
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-primary/10 text-primary rounded-xl">
                <DynamicIcon name={activeModule.icon} className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-2xl uppercase font-bold tracking-tight text-slate-800 dark:text-white">
                  {urlStatus ? `${urlStatus} Leads` : activeModule.pluralLabel}
                </h1>
                <p className="text-sm text-slate-500 mt-1">
                  {urlStatus ? `Showing leads with status: ${urlStatus}` : 'Manage database records'}
                </p>
              </div>
              {urlStatus && (
                <Link
                  to={`/modules/${activeModule.apiPath}`}
                  className="ml-2 px-3 py-1.5 text-xs font-semibold bg-rose-100 text-rose-600 rounded-lg hover:bg-rose-200 transition-all flex items-center gap-1"
                >
                  <Icons.X className="w-3 h-3" /> Clear Filter
                </Link>
              )}
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                onClick={handleExportCSV}
                className="flex-1 sm:flex-none justify-center px-4 py-2 border border-[#EAE4DA] bg-white hover:bg-[#F8F5F1] rounded-xl text-xs font-bold uppercase tracking-wider transition-all text-[#1F2937] flex items-center gap-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.02)]"
              >
                <Icons.Download className="w-4 h-4" /> Export CSV
              </button>
              <Link
                to={`/modules/${activeModule.apiPath}/new`}
                className="flex-1 sm:flex-none justify-center px-5 py-2 bg-[#17223B] hover:bg-[#24324A] text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-[0_2px_6px_rgba(23,34,59,0.12)] hover:shadow-[0_4px_12px_rgba(23,34,59,0.2)]"
              >
                <Icons.Plus className="w-4 h-4" /> Add {activeModule.singularLabel}
              </Link>
            </div>
          </div>

          {/* Filtering Controls */}
          <div className="flex flex-col md:flex-row md:items-center justify-end gap-4 border-b border-slate-200 dark:border-slate-700/50 pb-4">

            {/* Inline Search / Filters */}
            <div className="flex items-center gap-3 flex-wrap">
              <div className="relative">
                <Icons.Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                <input
                  type="text"
                  value={searchVal}
                  onChange={(e) => setSearchVal(e.target.value)}
                  placeholder="Search rows..."
                  className="pl-9 pr-4 py-1.5 text-xs bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary focus:border-primary text-slate-700 dark:text-slate-300"
                />
              </div>

              {/* Quick status dropdown filter */}
              {activeModule.fields.find((f) => f.type === 'dropdown') && (
                <div className="flex items-center gap-1 text-xs">
                  <span className="text-slate-400">Filter:</span>
                  <select
                    value={filterVal}
                    onChange={(e) => {
                      const dropField = activeModule.fields.find((f) => f.type === 'dropdown');
                      setFilterField(dropField?.name || '');
                      setFilterVal(e.target.value);
                    }}
                    className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none text-slate-700 dark:text-slate-300"
                  >
                    <option value="">All Stages</option>
                    {activeModule.fields
                      .find((f) => f.type === 'dropdown')
                      ?.options?.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                  </select>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Render selected Mode Layout */}
      {showDelayedSkeleton && !data ? (
        <div className="space-y-4 py-8">
          <div className="h-10 bg-slate-200 dark:bg-slate-700 rounded animate-shimmer"></div>
          <div className="h-32 bg-slate-100 dark:bg-slate-800 rounded animate-shimmer"></div>
          {isTakingLonger && (
            <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl text-center space-y-2">
              <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">Taking longer than usual...</p>
              <button
                onClick={() => refetch()}
                className="px-3 py-1 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-colors cursor-pointer"
              >
                Retry Connection
              </button>
            </div>
          )}
        </div>
      ) : isError && !data ? (
        <div className="py-12 text-center bg-white dark:bg-slate-900 border border-red-200 dark:border-red-900/50 rounded-xl p-6 max-w-md mx-auto space-y-3">
          <div className="w-10 h-10 rounded-full bg-red-100 dark:bg-red-950/50 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto">
            <Icons.AlertCircle className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-bold text-slate-800 dark:text-white">Failed to load records</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {(error as any)?.message || "The request could not reach the server."}
          </p>
          <button
            onClick={() => refetch()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-colors cursor-pointer"
          >
            <Icons.RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      ) : (
        <>
          {viewMode === 'table' && (
            apiPath === 'leads' ? (
              <div className="space-y-6">
                {data?.records.map((rec: any, idx: number) => {
                  const leadSerial = (page - 1) * 10 + idx + 1;
                  const leadNo = rec.data?.leadNo || rec.data?.leadNumber
                    ? String(rec.data.leadNo || rec.data.leadNumber).padStart(2, '0')
                    : String(leadSerial).padStart(2, '0');

                  const isEditing = !!editingLeadCards[rec._id];
                  const cardState = leadCardStates[rec._id] || {};

                  // Lead Name
                  const rawLeadName = `${rec.data?.firstName || ''} ${rec.data?.lastName || ''}`.trim() || rec.data?.fullName || rec.data?.customerName || rec.data?.name || rec.data?.leadName || '';
                  const cleanLeadName = (rawLeadName && !['N/A', 'UNDEFINED', 'NULL'].includes(rawLeadName.toUpperCase())) ? rawLeadName : '';
                  const currentLeadName = cardState.leadName !== undefined ? cardState.leadName : cleanLeadName;

                  // Location
                  const rawLocation = rec.data?.city || rec.data?.location || rec.data?.Location || rec.data?.LOCATION || rec.data?.place || rec.data?.area || rec.data?.state || '';
                  let cleanLocation = (rawLocation && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(rawLocation).toUpperCase())) ? String(rawLocation).trim() : '';
                  if (!cleanLocation && rec.data) {
                    for (const [k, v] of Object.entries(rec.data)) {
                      const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                      if (
                        cleanK.includes('location') || cleanK.includes('city') || cleanK.includes('place') ||
                        cleanK.includes('district') || cleanK.includes('area') || cleanK.includes('address') ||
                        cleanK.includes('branch') || cleanK.includes('state') || cleanK.includes('town') ||
                        cleanK.includes('zone') || cleanK.includes('region')
                      ) {
                        if (v && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).toUpperCase()) && String(v).trim()) {
                          cleanLocation = String(v).trim();
                          break;
                        }
                      }
                    }
                  }
                  const currentLocation = cardState.location !== undefined ? cardState.location : cleanLocation;

                  // Firm / Company
                  const rawFirm = rec.data?.company || rec.data?.firm || rec.data?.firmName || rec.data?.companyName || '';
                  let cleanFirm = (rawFirm && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(rawFirm).toUpperCase())) ? String(rawFirm).trim() : '';
                  if (!cleanFirm && rec.data) {
                    for (const [k, v] of Object.entries(rec.data)) {
                      const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                      if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('employer') || cleanK.includes('organization') || cleanK.includes('business')) {
                        if (v && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).toUpperCase()) && String(v).trim()) {
                          cleanFirm = String(v).trim();
                          break;
                        }
                      }
                    }
                  }
                  const currentFirmCompany = cardState.firmName !== undefined ? cardState.firmName : cleanFirm;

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
                  const currentDataCode = cardState.dataCode !== undefined ? cardState.dataCode : cleanDataCode;

                  // Mobile Number
                  const rawPhone = extractLeadPhone(rec.data) || extractLeadPhone(rec) || '';
                  const cleanPhone = (rawPhone && !['N/A', 'UNDEFINED', 'NULL', 'XXXXXXXXXX'].includes(rawPhone.toUpperCase())) ? rawPhone : '';
                  const currentMobile = cardState.mobile !== undefined ? cardState.mobile : cleanPhone;
                  const displayedPhone = maskPhoneNumber(currentMobile || rawPhone, false);

                  // Followup Date
                  const rawFollowup = rec.data?.followUpDate || rec.data?.followupDate || rec.data?.follow_up_date || '';
                  const cleanFollowup = (rawFollowup && !['N/A', 'UNDEFINED', 'NULL'].includes(String(rawFollowup).toUpperCase())) ? String(rawFollowup).trim() : '';
                  const currentFollowupDate = cardState.followupDate !== undefined ? cardState.followupDate : cleanFollowup;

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
                  const currentLeadCategory = cardState.leadCategory !== undefined ? cardState.leadCategory : cleanCategory;

                  // Amount
                  const rawAmount = rec.data?.loanAmount || rec.data?.amount || rec.data?.loan_amount || rec.data?.budget;
                  const cleanAmount = (rawAmount != null && !['N/A', 'UNDEFINED', 'NULL', ''].includes(String(rawAmount).toUpperCase())) ? String(rawAmount).trim() : '';
                  const currentAmount = cardState.amount !== undefined ? cardState.amount : cleanAmount;

                  // Pending at & Assigned To
                  const pendingAtVal = rec.data?.assignToTeam || rec.data?.pendingAt || (rec.data?.assignedTo ? 'SALES MANAGER' : '—');
                  const assignedToName = rec.data?.assignedToName || (rec.data?.assignedTo || rec.data?.assignTo || rec.assignedTo ? resolveUserDisplayName(rec.data?.assignedTo || rec.data?.assignTo || rec.assignedTo) : '—');

                  // Product
                  const rawProduct = rec.data?.loanType || rec.data?.product || rec.data?.loan_type || '';
                  const cleanProduct = (rawProduct && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN', 'PERSONAL DETAILS'].includes(String(rawProduct).toUpperCase())) ? String(rawProduct).trim() : '';
                  const currentProduct = cardState.product !== undefined ? cardState.product : cleanProduct;

                  // Bank Partner
                  const rawBankPartner = rec.data?.businessPartner || rec.data?.bankPartner || rec.data?.bank_partner || rec.data?.bank || '';
                  const cleanBankPartner = (rawBankPartner && !['N/A', 'UNDEFINED', 'NULL'].includes(String(rawBankPartner).toUpperCase())) ? String(rawBankPartner).trim() : '';
                  const currentBankPartner = cardState.bankPartner !== undefined ? cardState.bankPartner : cleanBankPartner;

                  // PSM
                  const rawPsm = rec.data?.psmName || (rec.data?.psm ? resolveUserDisplayName(rec.data.psm) : '');
                  const cleanPsm = (rawPsm && !['N/A', 'UNDEFINED', 'NULL', 'UNASSIGNED'].includes(String(rawPsm).toUpperCase())) ? String(rawPsm).trim() : '';
                  const currentPsm = cardState.psm !== undefined ? cardState.psm : cleanPsm;

                  // Case Details
                  const rawCaseDetails = rec.data?.caseDetails || rec.data?.case_details || '';
                  const cleanCaseDetails = (rawCaseDetails && !['N/A', 'UNDEFINED', 'NULL'].includes(String(rawCaseDetails).toUpperCase())) ? String(rawCaseDetails).trim() : '';
                  const currentCaseDetails = cardState.caseDetails !== undefined ? cardState.caseDetails : cleanCaseDetails;

                  // Status
                  const currentStatus = cardState.status !== undefined ? cardState.status : (rec.data?.status || 'NEW');
                  const statusMeta = getLeadStatusMeta(currentStatus);
                  const StatusIcon = statusMeta.icon;

                  // Source & Created By
                  const isCampString = (str: string) => {
                    if (!str) return false;
                    const s = str.trim();
                    if (rec.data?.campaignName && s.toLowerCase() === String(rec.data.campaignName).trim().toLowerCase()) return true;
                    if (rec.data?.campaign && s.toLowerCase() === String(rec.data.campaign).trim().toLowerCase()) return true;
                    if (rec.data?.campaign_name && s.toLowerCase() === String(rec.data.campaign_name).trim().toLowerCase()) return true;
                    if (/^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s)) return true;
                    return false;
                  };

                  const assignedPerson = String(
                    (rec.data?.assignedTo && typeof rec.data.assignedTo === 'object' ? `${rec.data.assignedTo.firstName || ''} ${rec.data.assignedTo.lastName || ''}`.trim() : rec.data?.assignedTo) ||
                    rec.data?.dialedBy ||
                    rec.data?.callerName ||
                    rec.data?.telecaller ||
                    ''
                  ).trim();

                  let resolvedCreator = '';
                  const explicitSource = rec.data?.source ? String(rec.data.source).trim() : '';
                  const explicitCreator = rec.data?.creatorName ? String(rec.data.creatorName).trim() : '';
                  const explicitCreatedBy = rec.data?.createdByName ? String(rec.data.createdByName).trim() : '';

                  if (explicitSource && !isCampString(explicitSource) && explicitSource.toLowerCase() !== 'super admin') {
                    resolvedCreator = explicitSource;
                  } else if (explicitCreator && explicitCreator.toLowerCase() !== 'super admin') {
                    resolvedCreator = explicitCreator;
                  } else if (explicitCreatedBy && explicitCreatedBy.toLowerCase() !== 'super admin') {
                    resolvedCreator = explicitCreatedBy;
                  } else if (assignedPerson && assignedPerson.toLowerCase() !== 'super admin') {
                    resolvedCreator = assignedPerson;
                  } else {
                    const rawCreatedBy = rec.createdBy;
                    if (rawCreatedBy && typeof rawCreatedBy === 'object') {
                      const fullName = `${rawCreatedBy.firstName || ''} ${rawCreatedBy.lastName || ''}`.trim();
                      resolvedCreator = fullName || rawCreatedBy.name || rawCreatedBy.email?.split('@')[0] || '';
                    } else if (typeof rawCreatedBy === 'string' && rawCreatedBy.length < 25 && !rawCreatedBy.match(/^[0-9a-fA-F]{24}$/)) {
                      resolvedCreator = rawCreatedBy;
                    }
                    if (!resolvedCreator) {
                      resolvedCreator = explicitSource || explicitCreator || 'Telecaller';
                    }
                  }

                  const createdByName = resolvedCreator;
                  const sourceNameDisplay = resolvedCreator;

                  const assignedByName = rec.data?.assignedByName 
                    ? resolveUserDisplayName(rec.data.assignedByName) 
                    : (rec.data?.assignedBy 
                        ? resolveUserDisplayName(rec.data.assignedBy) 
                        : (createdByName && createdByName !== 'System' && createdByName !== 'N/A' ? createdByName : (assignedPerson || 'Telecaller')));

                  // Remarks
                  const rawRemarks = (rec.data?.remarks || rec.data?.notes || '').replace(/<[^>]*>/g, '');
                  const cleanRemarks = (rawRemarks && !['N/A', 'UNDEFINED', 'NULL'].includes(String(rawRemarks).toUpperCase())) ? String(rawRemarks).trim() : '';
                  const currentRemarks = cardState.remarks !== undefined ? cardState.remarks : cleanRemarks;

                  return (
                    <div 
                      key={rec._id} 
                      id={`lead-card-${rec._id}`}
                      className={cn(
                        "relative rounded-2xl bg-white dark:bg-slate-900 border shadow-[0_1px_3px_rgba(0,0,0,0.04),0_1px_2px_rgba(0,0,0,0.02)] hover:shadow-md hover:border-slate-300 dark:hover:border-slate-700 p-3 sm:px-4 sm:py-2.5 text-xs overflow-hidden mb-2 last:mb-0 text-left transition-all duration-150",
                        highlightedLeadId === rec._id
                          ? "border-indigo-500 ring-2 ring-indigo-500/40 bg-indigo-50/30 dark:bg-indigo-950/20"
                          : "border-slate-200/90 dark:border-slate-800"
                      )}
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
                            <span className="text-slate-900 dark:text-white font-extrabold">{leadSerial}</span>
                          </div>

                          {/* Col 2: Lead Name */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Lead Name:&nbsp;</span>
                            <span 
                              className="font-black text-sky-600 dark:text-sky-400 uppercase tracking-tight text-[12.5px] truncate max-w-[170px]" 
                              title={currentLeadName || '—'}
                            >
                              {currentLeadName || '—'}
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
                            <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[180px] text-[12px]" title={currentFirmCompany || '—'}>
                              {currentFirmCompany || '—'}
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
                            <span className="text-slate-900 dark:text-slate-100 font-extrabold uppercase truncate inline-block max-w-[165px]" title={currentLocation || '—'}>
                              {currentLocation || '—'}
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
                            <span className="text-slate-800 dark:text-slate-200 font-bold">{rec.updatedAt ? formatDate(rec.updatedAt) : 'N/A'}</span>
                          </div>

                          {/* ===== ROW 3 ===== */}
                          {/* Col 1: Data Code */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Data Code:&nbsp;</span>
                            {currentDataCode ? (
                              <span className="inline-block px-2 py-0.5 rounded-md bg-indigo-100/90 dark:bg-indigo-950 text-indigo-900 dark:text-indigo-200 font-mono text-[10.5px] font-black border border-indigo-300 dark:border-indigo-700 shadow-3xs">
                                {currentDataCode}
                              </span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500 font-bold">—</span>
                            )}
                          </div>

                          {/* Col 2: Mobile No. */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Mobile No.:&nbsp;</span>
                            <span className="font-mono font-black text-slate-900 dark:text-white tracking-wide text-[11.5px]">
                              {displayedPhone || '—'}
                            </span>
                          </div>

                          {/* Col 3: Followup Date */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Followup Date:&nbsp;</span>
                            {currentFollowupDate ? (
                              <span className="inline-block px-2 py-0.5 rounded-md bg-blue-100/90 dark:bg-blue-950 text-blue-900 dark:text-blue-200 font-mono text-[10.5px] font-bold border border-blue-300 dark:border-blue-700 shadow-3xs">
                                {formatDate(currentFollowupDate) || currentFollowupDate}
                              </span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500 font-bold">—</span>
                            )}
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
                            <span className="text-slate-900 dark:text-slate-100 font-extrabold uppercase truncate inline-block max-w-[155px]" title={currentLeadCategory || '—'}>
                              {currentLeadCategory || '—'}
                            </span>
                          </div>

                          {/* Col 2: Amount */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Amount:&nbsp;</span>
                            {currentAmount ? (
                              <span className="font-black text-emerald-600 dark:text-emerald-400 font-mono tracking-tight text-[12px] truncate inline-block max-w-[150px]">
                                {String(currentAmount || '').startsWith('₹') ? currentAmount : (!isNaN(Number(currentAmount)) ? `₹${Number(currentAmount).toLocaleString('en-IN')}` : currentAmount)}
                              </span>
                            ) : (
                              <span className="text-slate-400 dark:text-slate-500 font-bold">—</span>
                            )}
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
                            <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={currentProduct || '—'}>
                              {currentProduct || '—'}
                            </span>
                          </div>

                          {/* Col 2: Bank Partner */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Bank Partner:&nbsp;</span>
                            <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={currentBankPartner || '—'}>
                              {currentBankPartner || '—'}
                            </span>
                          </div>

                          {/* Col 3: PSM */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">PSM:&nbsp;</span>
                            <span className="text-slate-900 dark:text-white font-black uppercase truncate inline-block max-w-[165px]" title={currentPsm || '—'}>
                              {currentPsm || '—'}
                            </span>
                          </div>

                          {/* Col 4: Case Details */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Case Details:&nbsp;</span>
                            <span className="text-slate-800 dark:text-slate-200 font-bold truncate inline-block max-w-[150px]" title={currentCaseDetails || '—'}>
                              {currentCaseDetails || '—'}
                            </span>
                          </div>

                          {/* ===== ROW 6 ===== */}
                          {/* Col 1: Source */}
                          <div className="leading-tight min-h-[20px] flex items-center">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Source:&nbsp;</span>
                            <span className="text-slate-800 dark:text-slate-200 font-extrabold truncate inline-block max-w-[165px]" title={sourceNameDisplay}>
                              {sourceNameDisplay || '—'}
                            </span>
                          </div>

                          {/* Col 2, 3, 4: Remarks */}
                          <div className="leading-tight min-h-[20px] flex items-center sm:col-span-3">
                            <span className="font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap text-[11px]">Remarks:&nbsp;</span>
                            <span className="text-slate-700 dark:text-slate-300 font-semibold italic truncate inline-block max-w-[500px]" title={currentRemarks || '—'}>
                              {currentRemarks || '—'}
                            </span>
                          </div>
                        </div>

                        {/* Card Footer: Action Toolbar matching Target UI (Image 3) */}
                        <div className="mt-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-1.5">
                          {/* Left: Status Pill Badge Button */}
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[10.5px] font-black uppercase tracking-wider shadow-3xs ${statusMeta.color} ${statusMeta.bg} border ${statusMeta.border}`}
                              title="Current Lead Status"
                            >
                              <StatusIcon className="w-3.5 h-3.5 flex-shrink-0" />
                              <span>{currentStatus}</span>
                            </span>
                          </div>

                          {/* Right: Actions matching Target UI (Image 3) */}
                          <div className="flex flex-wrap items-center gap-1.5">
                            {/* WA Chat (Green) */}
                            <button 
                              type="button"
                              onClick={() => {
                                const phoneNum = currentMobile || rawPhone;
                                let cleanPhone = String(phoneNum).replace(/\D/g, '').trim();
                                if (cleanPhone) {
                                  if (cleanPhone.length === 10) cleanPhone = `91${cleanPhone}`;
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
                                const phoneNum = currentMobile || rawPhone;
                                const cleanPhone = String(phoneNum).replace(/[^\d+]/g, '').trim();
                                if (cleanPhone) {
                                  const name = currentLeadName || 'Lead';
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

                            {/* Edit Button (White/Outline) */}
                            <button 
                              type="button"
                              onClick={() => navigate(`/modules/leads/${rec._id}`, {
                                state: {
                                  returnTo: `${location.pathname}${location.search}`,
                                  returnPage: page,
                                  returnSearch: searchVal,
                                  focusLeadId: rec._id,
                                }
                              })}
                              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-700 text-[11px] font-bold px-2.5 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:shadow-sm active:scale-97 cursor-pointer"
                              title="Edit lead details"
                            >
                              <Icons.Edit className="w-3.5 h-3.5" />
                              <span>Edit</span>
                            </button>

                            {/* Upload File (Outline) */}
                            <button
                              type="button"
                              onClick={() => handleUploadClick(rec._id)}
                              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-700 text-[11px] font-bold px-2.5 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:shadow-sm active:scale-97 cursor-pointer"
                              title="Upload document for this lead"
                            >
                              <Icons.Upload className="w-3.5 h-3.5" />
                              <span>Upload File</span>
                            </button>

                            {/* History (Outline) */}
                            <button
                              type="button"
                              onClick={() => openHistory(rec)}
                              className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-750 text-slate-700 dark:text-slate-200 border border-slate-300/90 dark:border-slate-700 text-[11px] font-bold px-2.5 py-1 rounded-lg transition-all shadow-[0_1px_2px_rgba(0,0,0,0.04)] hover:shadow-sm active:scale-97 cursor-pointer"
                              title="View audit & call history"
                            >
                              <Icons.History className="w-3.5 h-3.5" />
                              <span>History</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}

                {data?.records.length === 0 && (
                  <div className="p-12 text-center text-slate-400 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-800">
                    No leads records found.
                  </div>
                )}
              </div>
            ) : (
              <div className="bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700/50 rounded-xl overflow-hidden shadow-sm">
                <div className="overflow-x-auto pb-2 -mx-2 px-2 sm:mx-0 sm:px-0">
                  <table className="w-full min-w-[800px] text-left text-sm text-slate-600 dark:text-slate-300">
                    <thead className="bg-slate-50 dark:bg-slate-900/50 text-xs font-semibold text-slate-500 uppercase border-b border-slate-200 dark:border-slate-700">
                      <tr>
                        <th className="px-6 py-4">Name / ID</th>
                        {activeModule.fields.slice(1, 5).map((field) => (
                          <th key={field.name} className="px-6 py-4">
                            {field.label}
                          </th>
                        ))}
                        <th className="px-6 py-4">Created At</th>
                        <th className="px-6 py-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-700">
                      {data?.records.map((rec: any) => {
                        const leadName = rec.data.firstName || rec.data.lastName
                          ? `${rec.data.firstName || ''} ${rec.data.lastName || ''}`.trim()
                          : null;
                        const mainVal =
                          leadName ||
                          rec.data.fullName ||
                          rec.data.companyName ||
                          rec.data.dealName ||
                          rec.data.title ||
                          rec._id;

                        return (
                          <tr key={rec._id} className="hover:bg-slate-50 dark:hover:bg-slate-700/20 transition-colors">
                            <td className="px-6 py-4 font-semibold text-slate-900 dark:text-white truncate max-w-[200px]">
                              <Link to={`/modules/${activeModule.apiPath}/${rec._id}`} className="hover:underline text-primary">
                                {mainVal}
                              </Link>
                            </td>
                            {activeModule.fields.slice(1, 5).map((field) => (
                              <td key={field.name} className="px-6 py-4 truncate max-w-[150px]">
                                {field.type === 'currency' 
                                  ? `₹${Number(rec.data[field.name] || 0).toLocaleString('en-IN')}` 
                                  : field.type === 'date'
                                    ? formatDate(rec.data[field.name])
                                    : String(rec.data[field.name] || '-')}
                              </td>
                            ))}
                            <td className="px-6 py-4 text-xs text-slate-400">
                              {formatDate(rec.createdAt)}
                            </td>
                            <td className="px-6 py-4 text-right space-x-3">
                              <Link
                                to={`/modules/${activeModule.apiPath}/${rec._id}`}
                                className="text-primary hover:text-indigo-400 font-medium text-xs"
                              >
                                Edit
                              </Link>
                              <button
                                onClick={() => handleDelete(rec._id)}
                                className="text-rose-500 hover:text-rose-400 font-medium text-xs"
                              >
                                Delete
                              </button>
                            </td>
                          </tr>
                        );
                      })}

                      {data?.records.length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-slate-400">
                            No records loaded matching queries.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          )}

          {/* Pagination bar - 10 leads per page */}
          {(() => {
            const totalRecords = data?.pagination?.total ?? data?.pagination?.totalRecords ?? (data?.records?.length || 0);
            const totalPages = Math.max(1, data?.pagination?.totalPages || Math.ceil(totalRecords / 10));
            const startIdx = totalRecords === 0 ? 0 : (page - 1) * 10 + 1;
            const endIdx = Math.min(page * 10, totalRecords);

            // Compute array of page numbers to show (e.g., 1, 2, 3, 4, 5...)
            const getPageNumbers = () => {
              const pages: (number | string)[] = [];
              if (totalPages <= 7) {
                for (let i = 1; i <= totalPages; i++) pages.push(i);
              } else {
                if (page <= 4) {
                  pages.push(1, 2, 3, 4, 5, '...', totalPages);
                } else if (page >= totalPages - 3) {
                  pages.push(1, '...', totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages);
                } else {
                  pages.push(1, '...', page - 1, page, page + 1, '...', totalPages);
                }
              }
              return pages;
            };

            const handlePageChange = (newPage: number) => {
              if (newPage >= 1 && newPage <= totalPages && newPage !== page) {
                setPage(newPage);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }
            };

            return (
              <div className="px-6 py-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl flex flex-col md:flex-row justify-between items-center gap-4 text-xs shadow-xs mt-6">
                <div className="text-slate-500 dark:text-slate-400 font-medium">
                  {totalRecords > 0 ? (
                    <>
                      Showing <span className="font-bold text-slate-900 dark:text-white font-mono">{startIdx}</span> to{' '}
                      <span className="font-bold text-slate-900 dark:text-white font-mono">{endIdx}</span> of{' '}
                      <span className="font-bold text-slate-900 dark:text-white font-mono">{totalRecords}</span> {apiPath === 'leads' ? 'leads' : 'records'}
                      <span className="ml-2 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 font-mono text-[11px]">
                        (Page {page} of {totalPages})
                      </span>
                    </>
                  ) : (
                    <span>No {apiPath === 'leads' ? 'leads' : 'records'} found</span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap justify-center">
                  {/* First Page */}
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => handlePageChange(1)}
                    className="h-8.5 px-2.5 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer"
                    title="First Page"
                  >
                    «
                  </button>

                  {/* Previous Page */}
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => handlePageChange(page - 1)}
                    className="h-8.5 px-3 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs disabled:opacity-30 disabled:cursor-not-allowed transition-all flex items-center gap-1 cursor-pointer"
                  >
                    <Icons.ChevronLeft className="w-3.5 h-3.5" />
                    <span>Previous</span>
                  </button>

                  {/* Numbered Page Buttons */}
                  <div className="hidden sm:flex items-center gap-1">
                    {getPageNumbers().map((pNum, pIdx) => {
                      if (pNum === '...') {
                        return (
                          <span key={`dots-${pIdx}`} className="px-2 py-1 text-slate-400 select-none">
                            ...
                          </span>
                        );
                      }
                      const isCurrent = pNum === page;
                      return (
                        <button
                          key={`page-${pNum}`}
                          type="button"
                          onClick={() => handlePageChange(Number(pNum))}
                          className={`h-8.5 min-w-[34px] px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                            isCurrent
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {pNum}
                        </button>
                      );
                    })}
                  </div>

                  {/* Next Page */}
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => handlePageChange(page + 1)}
                    className="h-8.5 px-3 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs disabled:opacity-30 disabled:cursor-not-allowed transition-all flex items-center gap-1 cursor-pointer"
                  >
                    <span>Next</span>
                    <Icons.ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  {/* Last Page */}
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => handlePageChange(totalPages)}
                    className="h-8.5 px-2.5 border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer"
                    title="Last Page"
                  >
                    »
                  </button>
                </div>
              </div>
            );
          })()}

          {viewMode === 'kanban' && renderKanban(activeModule, data?.records || [])}

          {viewMode === 'calendar' && renderCalendar(activeModule, data?.records || [])}

          {viewMode === 'timeline' && renderTimeline(data?.records || [])}
        </>
      )}
      {/* Hidden file uploader */}
      <input 
        type="file" 
        ref={fileInputRef} 
        onChange={handleFileChange} 
        className="hidden" 
      />

      {/* Record History & Timeline Modal */}
      {activeHistoryRecord && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full max-h-[85vh] flex flex-col shadow-2xl border border-slate-100 dark:border-slate-800 overflow-hidden animate-in fade-in zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="p-6 border-b border-slate-100 dark:border-slate-800 flex justify-between items-center bg-slate-50/50 dark:bg-slate-900/50">
              <div>
                <h3 className="font-bold text-slate-800 dark:text-white text-lg uppercase tracking-tight">
                  Lead Audit History
                </h3>
                <p className="text-xs text-slate-400 font-medium mt-0.5">
                  Lead Name: <span className="text-slate-800 dark:text-white font-bold">{activeHistoryRecord.data?.firstName} {activeHistoryRecord.data?.lastName}</span> • Lead No: <span className="font-mono font-bold text-indigo-600">LND-{activeHistoryRecord._id.slice(-6).toUpperCase()}</span>
                </p>
              </div>
              <button 
                onClick={() => setActiveHistoryRecord(null)}
                className="w-8 h-8 rounded-full flex items-center justify-center bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-500 dark:text-slate-400 transition-colors"
              >
                <Icons.X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">
              {loadingHistory ? (
                <div className="flex justify-center items-center py-12">
                  <Icons.Loader2 className="w-8 h-8 text-indigo-500 animate-spin" />
                </div>
              ) : (
                <>
                  {/* Documents Section */}
                  <div>
                    <h4 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                      <Icons.File className="w-3.5 h-3.5 text-amber-500" /> Attached Documents ({historyDocuments.length})
                    </h4>
                    {historyDocuments.length > 0 ? (
                      <div className="space-y-2">
                        {historyDocuments.map((doc: any) => (
                          <div key={doc._id} className="flex justify-between items-center p-3 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-805">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <Icons.FileText className="w-4 h-4 text-indigo-500 flex-shrink-0" />
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">{doc.name}</p>
                                <p className="text-[10px] text-slate-400">{(doc.size / 1024).toFixed(1)} KB</p>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => openAuthenticatedDocument(doc._id || doc.id, doc.name)}
                              className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline flex items-center gap-1 cursor-pointer"
                            >
                              <Icons.Download className="w-3.5 h-3.5" /> Download
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400 italic">No files attached to this record.</p>
                    )}
                  </div>

                  {/* Comprehensive Audit & Modification History */}
                  <div>
                    <h4 className="text-xs font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider mb-4 flex items-center gap-1.5 border-b border-slate-100 dark:border-slate-800 pb-2">
                      <Icons.History className="w-4 h-4 text-indigo-600" /> Full Audit & Modification History ({historyActivities.length})
                    </h4>

                    {historyActivities.length > 0 ? (
                      <div className="relative border-l-2 border-slate-200 dark:border-slate-800 ml-3 pl-6 space-y-6">
                        {historyActivities.map((act: any) => {
                          const dateObj = new Date(act.createdAt);
                          const dateStr = formatDate(act.createdAt);
                          const timeStr = dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
                          const performerName = act.userId ? `${act.userId.firstName || ''} ${act.userId.lastName || ''}`.trim() : (act.performedBy ? `${act.performedBy.firstName || ''} ${act.performedBy.lastName || ''}`.trim() : 'System Router');
                          
                          const d = act.details || {};
                          const fieldName = d.fieldName || '';
                          const isStatusChange = act.type === 'status_change' || fieldName === 'status';
                          const isAssignment = act.type === 'assignment' || fieldName === 'assignedTo';
                          const isCreation = act.type === 'create';

                          return (
                            <div key={act._id} className="relative bg-slate-50/80 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 p-3.5 rounded-2xl space-y-2">
                              {/* Dot Icon */}
                              <span className={`absolute -left-[31px] top-4 w-4 h-4 rounded-full border-2 border-white dark:border-slate-900 ${
                                isStatusChange ? 'bg-indigo-600' : isAssignment ? 'bg-emerald-600' : isCreation ? 'bg-blue-600' : 'bg-amber-500'
                              }`} />

                              {/* Header & Event Badge */}
                              <div className="flex items-center justify-between gap-2">
                                <span className={`text-[10px] font-extrabold uppercase px-2.5 py-0.5 rounded-md border ${
                                  isStatusChange ? 'bg-indigo-50 border-indigo-200 text-indigo-700' :
                                  isAssignment ? 'bg-emerald-50 border-emerald-200 text-emerald-700' :
                                  isCreation ? 'bg-blue-50 border-blue-200 text-blue-700' :
                                  'bg-amber-50 border-amber-200 text-amber-700'
                                }`}>
                                  {isStatusChange ? 'STATUS UPDATED' : isAssignment ? 'LEAD TRANSFERRED / ASSIGNED' : isCreation ? 'LEAD CREATED' : `EDITED (${fieldName.toUpperCase()})`}
                                </span>
                                <span className="text-[10px] font-bold text-slate-400">
                                  {dateStr} • {timeStr}
                                </span>
                              </div>

                              {/* Activity Details: Old vs New Values */}
                              <div className="text-xs space-y-1">
                                {isStatusChange && (
                                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                                    Status Changed: <span className="line-through text-rose-500 font-bold">{d.oldValue || 'N/A'}</span> ➔ <span className="text-emerald-600 font-bold uppercase">{d.newValue || 'Updated'}</span>
                                  </div>
                                )}

                                {isAssignment && (
                                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                                    Lead Transferred To: <span className="line-through text-slate-400">{d.oldValue || 'Unassigned'}</span> ➔ <span className="text-indigo-600 font-bold">{d.newValue || 'Agent'}</span>
                                  </div>
                                )}

                                {!isStatusChange && !isAssignment && !isCreation && (
                                  <div className="font-semibold text-slate-800 dark:text-slate-200">
                                    {fieldName ? `Field '${fieldName}': ` : ''}
                                    <span className="line-through text-slate-400">{String(d.oldValue || 'N/A')}</span> ➔ <span className="text-slate-900 dark:text-white font-bold">{String(d.newValue || 'N/A')}</span>
                                  </div>
                                )}

                                {isCreation && (
                                  <div className="font-semibold text-slate-700 dark:text-slate-300">
                                    Lead initially registered in system with status: <span className="font-bold text-indigo-600 uppercase">{activeHistoryRecord.data?.status || 'New'}</span>
                                  </div>
                                )}

                                {d.commentText && (
                                  <p className="text-[11px] text-slate-500 italic mt-1 bg-white dark:bg-slate-900 p-2 rounded-lg border border-slate-100 dark:border-slate-800">
                                    "{d.commentText}"
                                  </p>
                                )}
                              </div>

                              {/* Performed By footer */}
                              <div className="text-[10px] text-slate-400 font-semibold pt-1 border-t border-slate-200/50 dark:border-slate-700/50 flex items-center justify-between">
                                <span>Action by: <span className="text-slate-700 dark:text-slate-300 font-bold">{performerName}</span></span>
                                <span>Record ID: LND-{activeHistoryRecord._id.slice(-6).toUpperCase()}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400 italic text-center py-6">No modification history logged for this record yet.</p>
                    )}
                  </div>
                </>
              )}
            </div>
            
            {/* Modal Footer */}
            <div className="p-4 bg-slate-50/50 dark:bg-slate-900/50 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button 
                onClick={() => setActiveHistoryRecord(null)}
                className="px-5 py-2.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs rounded-xl uppercase transition-colors"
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
