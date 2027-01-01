import React, { useEffect, useState, useRef, useMemo } from 'react';
import { useLocation, useNavigate, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import api, { resolveFileUrl } from '../services/api';
import { useModuleStore } from '../store/moduleStore';
import { useAuthStore } from '../store/authStore';
import { useBranchStore } from '../store/branchStore';
import { useThemeStore } from '../store/themeStore';
import { useToastStore } from '../store/toastStore';
import loginLogo from '../assets/login-logo.png';
import * as Icons from 'lucide-react';
import { getStatusTokens } from '../utils/statusTokenMapper';
import {
  SidebarItem,
  SidebarAccordion,
  SidebarGroup,
  SidebarProfile,
  cn
} from './layout/SidebarComponents';

// Dynamic Icon resolver
export const DynamicIcon = ({ name, className = 'w-4 h-4' }: { name: string; className?: string }) => {
  const IconComponent = (Icons as any)[name] || Icons.FileText;
  return <IconComponent className={className} strokeWidth={1.75} />;
};

interface LayoutProps {
  children: React.ReactNode;
}

export default function Layout({ children }: LayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();

  const { modules, fetchModules } = useModuleStore();
  const { user, logout, canAccessMenu } = useAuthStore();
  const {
    context: branchContext,
    branches: orgBranches,
    selectedBranchId,
    loadBranchContext,
    setSelectedBranchId,
    getSelectedBranchName
  } = useBranchStore();
  const { branding, fetchBranding } = useThemeStore();
  const { showToast } = useToastStore();

  // Mobile drawer open state
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  // Desktop sidebar collapsed state (persisted)
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    return localStorage.getItem('inkcrm_sidebar_collapsed') === 'true';
  });

  const toggleCollapsed = () => {
    setIsCollapsed(prev => {
      const next = !prev;
      localStorage.setItem('inkcrm_sidebar_collapsed', String(next));
      return next;
    });
  };

  const [darkMode, setDarkMode] = useState(() => {
    return localStorage.getItem('theme') === 'dark' || (localStorage.getItem('theme') === null && branding?.themeSettings?.mode === 'dark');
  });
  const [showUserDropdown, setShowUserDropdown] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);

  // Global Command Palette (Ctrl/Cmd+K)
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchDebounceRef = useRef<number | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  const handleGlobalSearch = (val: string) => {
    setSearchQuery(val);
    if (searchDebounceRef.current) {
      window.clearTimeout(searchDebounceRef.current);
    }
    if (searchAbortRef.current) {
      searchAbortRef.current.abort();
      searchAbortRef.current = null;
    }

    const trimmed = val.trim();
    if (!trimmed || (trimmed.length < 2 && !/^\d+$/.test(trimmed))) {
      setSearchResults([]);
      setIsSearching(false);
      return;
    }

    setIsSearching(true);
    searchDebounceRef.current = window.setTimeout(async () => {
      const controller = new AbortController();
      searchAbortRef.current = controller;
      try {
        const res = await api.get('/search', {
          params: { q: trimmed },
          signal: controller.signal
        });
        if (controller.signal.aborted) return;
        const rawResults = res.data || [];
        const flatResults: any[] = [];

        if (Array.isArray(rawResults)) {
          for (const item of rawResults) {
            if (item.records && Array.isArray(item.records)) {
              const mod = item.module || {};
              for (const rec of item.records) {
                const leadName = `${rec.data?.firstName || ''} ${rec.data?.lastName || ''}`.trim() ||
                  rec.data?.fullName ||
                  rec.data?.customerName ||
                  rec.data?.name ||
                  rec.data?.leadName ||
                  'Lead';
                const leadNo = rec.data?.leadNo || rec.data?.leadNumber || rec.data?.lead_no || '';
                const phone = rec.data?.phone || rec.data?.mobile || rec.data?.contactNumber || '';
                const maskedPhone = phone && String(phone).length >= 5
                  ? `${String(phone).slice(0, 5)}*****`
                  : (phone || '');
                const status = rec.data?.status || 'NEW';
                const company = rec.data?.company || rec.data?.firm || rec.data?.firmName || '';
                const city = rec.data?.city || rec.data?.location || '';

                flatResults.push({
                  _id: rec._id,
                  id: rec._id,
                  modulePath: mod.apiPath || 'leads',
                  moduleName: mod.singularLabel || 'Lead',
                  leadName,
                  leadNo,
                  status,
                  company,
                  phone: maskedPhone,
                  rawPhone: phone ? String(phone).trim() : '',
                  city,
                  rawRecord: rec
                });
              }
            } else if (item._id || item.id) {
              const rec = item;
              const leadName = `${rec.data?.firstName || ''} ${rec.data?.lastName || ''}`.trim() ||
                rec.data?.fullName ||
                rec.data?.customerName ||
                rec.title ||
                rec.name ||
                'Lead';
              const leadNo = rec.data?.leadNo || rec.data?.leadNumber || rec.leadNo || '';
              const status = rec.data?.status || rec.status || 'NEW';
              const company = rec.data?.company || rec.data?.firm || '';
              const phone = rec.data?.phone || rec.data?.mobile || '';
              const maskedPhone = phone && String(phone).length >= 5
                ? `${String(phone).slice(0, 5)}*****`
                : (phone || '');
              flatResults.push({
                _id: rec._id || rec.id,
                id: rec._id || rec.id,
                modulePath: rec.modulePath || 'leads',
                moduleName: rec.moduleName || 'Lead',
                leadName,
                leadNo,
                status,
                company,
                phone: maskedPhone,
                city: rec.data?.city || rec.data?.location || ''
              });
            }
          }
        }
        setSearchResults(flatResults);
      } catch (e: any) {
        if (e?.name !== 'CanceledError' && e?.code !== 'ERR_CANCELED') {
          console.error('Search error:', e);
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, 220);
  };

  // Keyboard shortcut for Cmd+K / Ctrl+K
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(prev => !prev);
      } else if (e.key === 'Escape') {
        setCommandPaletteOpen(false);
        setShowUserDropdown(false);
        setShowNotifications(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (commandPaletteOpen) {
      setTimeout(() => searchInputRef.current?.focus(), 50);
    } else {
      setSearchQuery('');
      setSearchResults([]);
    }
  }, [commandPaletteOpen]);

  useEffect(() => {
    if (darkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
  }, [darkMode]);

  // Close mobile drawer on route navigation
  useEffect(() => {
    setMobileDrawerOpen(false);
    setShowUserDropdown(false);
    setShowNotifications(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (!branding) {
      const cachedSub = localStorage.getItem('tenantSubdomain') || 'sales';
      fetchBranding(cachedSub);
    }
  }, [branding, fetchBranding]);

  useEffect(() => {
    fetchModules().catch(() => {});
  }, [fetchModules]);

  useEffect(() => {
    if (user) {
      loadBranchContext().catch(() => {});
    }
  }, [user?.id, loadBranchContext]);

  const activeBranches = useMemo(
    () => orgBranches.filter((b) => b.isActive !== false),
    [orgBranches]
  );

  const handleHeaderBranchSwitch = (nextBranchId: string) => {
    setSelectedBranchId(nextBranchId);
    // Immediately clear stale branch-scoped queries and refetch active views
    queryClient.invalidateQueries({ queryKey: ['dashboard-metrics'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard-campaigns-list'] });
    queryClient.invalidateQueries({ queryKey: ['records'] });
    queryClient.invalidateQueries({ queryKey: ['my-campaigns-list'] });
    queryClient.invalidateQueries({ queryKey: ['campaign-allocation-stats'] });
    queryClient.invalidateQueries({ queryKey: ['campaign-matrix-report'] });
    queryClient.invalidateQueries({ queryKey: ['lead-reports-dataset'] });
    queryClient.invalidateQueries({ queryKey: ['telecaller-performance'] });
    queryClient.invalidateQueries({ queryKey: ['users-list'] });
    queryClient.invalidateQueries({ queryKey: ['users-dropdown'] });
    queryClient.invalidateQueries({ queryKey: ['moduleview-users-dropdown'] });
    queryClient.invalidateQueries({ queryKey: ['campaign-users-dropdown'] });
    queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
    queryClient.invalidateQueries({ queryKey: ['unread-notifications-count'] });

    const label =
      nextBranchId === 'ALL'
        ? 'All Branches'
        : activeBranches.find((b) => String(b._id) === nextBranchId)?.name || 'Selected Branch';
    showToast(`Switched branch view to ${label}.`, 'info');
  };

  // Lead metrics for sidebar badge (Shares identical queryKey and cache with Dashboard page)
  const { data: metricsData } = useQuery({
    queryKey: ['dashboard-metrics', selectedBranchId],
    queryFn: async () => {
      const res = await api.get('/dashboard/metrics');
      return res.data;
    },
    staleTime: 60000,
    refetchInterval: (query) => (query.state.error ? false : (location.pathname === '/' ? 60000 : false)),
    refetchOnWindowFocus: false
  });

  // Notifications queries (poll every 2 minutes instead of 60s to reduce background load)
  const { data: notificationsData } = useQuery({
    queryKey: ['user-notifications', selectedBranchId],
    queryFn: async () => {
      const res = await api.get('/notifications', { params: { limit: 20 } });
      return res.data;
    },
    staleTime: 60000,
    refetchInterval: (query) => (query.state.error ? false : 120000),
    refetchOnWindowFocus: false,
    enabled: !!user
  });

  const { data: unreadData } = useQuery({
    queryKey: ['unread-notifications-count', selectedBranchId],
    queryFn: async () => {
      const res = await api.get('/notifications/unread-count');
      return res.data;
    },
    staleTime: 60000,
    refetchInterval: (query) => (query.state.error ? false : 120000),
    refetchOnWindowFocus: false,
    enabled: !!user
  });

  // Dynamic configured statuses for Sidebar "Leads Process" submenu (shared cache key with Dashboard & MyCampaign)
  const { data: configuredStatuses = [] } = useQuery({
    queryKey: ['statuses'],
    queryFn: async () => {
      const res = await api.get('/statuses').catch(() => ({ data: [] }));
      return Array.isArray(res.data) ? res.data : [];
    },
    staleTime: 10 * 60 * 1000
  });

  const fallbackLeadStatuses = [
    { name: 'HOT LEADS', icon: 'Flame', color: '#EF4444' },
    { name: 'WARM LEADS', icon: 'Sun', color: '#F59E0B' },
    { name: 'COOL LEAD', icon: 'Snowflake', color: '#06B6D4' },
    { name: 'CEBIL PENDING', icon: 'FileWarning', color: '#0284C7' },
    { name: 'DOCUMENT PENDING', icon: 'FileText', color: '#0D9488' },
    { name: 'APPROVAL PENDING', icon: 'Clock', color: '#F97316' },
    { name: 'APPROVED BUT NOT DISBUSE', icon: 'CheckCircle', color: '#10B981' },
    { name: 'DISBUSED', icon: 'Banknote', color: '#10B981' },
    { name: 'REJECTED', icon: 'XOctagon', color: '#F43F5E' },
    { name: 'FOLLOWUP', icon: 'PhoneCall', color: '#0284C7' },
    { name: 'DROPPED', icon: 'ArrowDownCircle', color: '#F43F5E' },
    { name: 'PENDING', icon: 'Hourglass', color: '#8B5CF6' },
    { name: 'GIVEN LOGIN', icon: 'KeyRound', color: '#8B5CF6' }
  ];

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

  const leadStatusesToRender = useMemo(() => {
    const map = new Map<string, any>();

    // 1. Initialize fallback stages in order
    fallbackLeadStatuses.forEach(st => {
      map.set(st.name, { ...st });
    });

    // 2. Overlay / add configured statuses from database
    if (Array.isArray(configuredStatuses)) {
      configuredStatuses
        .filter((s: any) => s.dashboardVisibility !== false)
        .forEach((st: any) => {
          const upper = (st.name || '').toUpperCase().trim();
          const canonical = getCanonicalKey(upper);
          const isRawDisp = upper.startsWith('NEW') || upper.startsWith('NO ANSWER') || upper.startsWith('NOT CONNECTED') || upper.startsWith('NOT REACHABLE') || upper.startsWith('SWITCH');
          if (isRawDisp) return;

          if (map.has(canonical)) {
            const existing = map.get(canonical);
            if (st.color) existing.color = st.color;
            if (st.icon) existing.icon = st.icon;
          } else {
            map.set(canonical, {
              name: canonical,
              icon: st.icon || 'Circle',
              color: st.color || '#6366F1'
            });
          }
        });
    }

    return Array.from(map.values());
  }, [configuredStatuses]);

  const handleMarkAsRead = async (id: string, link?: string) => {
    try {
      await api.put(`/notifications/${id}/read`);
      await queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
      await queryClient.invalidateQueries({ queryKey: ['unread-notifications-count'] });
      if (link) {
        setShowNotifications(false);
        navigate(link);
      }
    } catch (e) {
      console.error('Failed to mark notification read', e);
    }
  };

  const handleMarkAllAsRead = async () => {
    try {
      await api.put('/notifications/read-all');
      await queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
      await queryClient.invalidateQueries({ queryKey: ['unread-notifications-count'] });
    } catch (e) {
      console.error('Failed to mark all read', e);
    }
  };

  const handleClearAllNotifications = async () => {
    try {
      await api.delete('/notifications/clear-all');
      await queryClient.invalidateQueries({ queryKey: ['user-notifications'] });
      await queryClient.invalidateQueries({ queryKey: ['unread-notifications-count'] });
    } catch (e) {
      console.error('Failed to clear notifications', e);
    }
  };

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  // Derive Current Page Title & Breadcrumbs for consistent content header
  const pageMeta = (() => {
    const path = location.pathname;
    if (path === '/') return { title: 'Dashboard', breadcrumb: 'DASHBOARD' };
    if (path === '/modules/leads/new') return { title: 'Create Lead', breadcrumb: 'LEADS' };
    if (path === '/modules/leads') return { title: 'Leads Process', breadcrumb: 'LEADS' };
    if (path === '/modules/campaigns') return { title: 'Campaign List', breadcrumb: 'CAMPAIGNS' };
    if (path === '/modules/campaignassignments') return { title: 'Assign Campaign', breadcrumb: 'CAMPAIGNS' };
    if (path === '/my-campaign') return { title: 'My Campaign', breadcrumb: 'CAMPAIGNS' };
    if (path === '/reports/telecaller-reports') return { title: 'Live Caller Status', breadcrumb: 'REPORTS' };
    if (path === '/reports/lead-reports') return { title: 'Lead Reports', breadcrumb: 'REPORTS' };
    if (path === '/reports/campaign-daily') return { title: 'Daily Report', breadcrumb: 'REPORTS' };
    if (path === '/reports/campaign-monthly') return { title: 'Monthly Report', breadcrumb: 'REPORTS' };
    if (path === '/reports/campaign-annual') return { title: 'Annual Report', breadcrumb: 'REPORTS' };
    if (path === '/reports/funnel-daily') return { title: 'Daily Lead Funnel', breadcrumb: 'FUNNEL' };
    if (path === '/reports/funnel-monthly') return { title: 'Monthly Lead Funnel', breadcrumb: 'FUNNEL' };
    if (path === '/reports/funnel-annual') return { title: 'Annual Lead Funnel', breadcrumb: 'FUNNEL' };
    if (path === '/settings') return { title: 'Settings', breadcrumb: 'ADMINISTRATION' };
    if (path === '/access-privilege') return { title: 'Access Privilege', breadcrumb: 'SECURITY' };
    if (path === '/lead-transfer') return { title: 'Lead Transfer', breadcrumb: 'SECURITY' };
    if (path === '/lead-import-delete') return { title: 'Lead Import & Delete', breadcrumb: 'SECURITY' };
    if (path === '/users-management') return { title: 'Users Management', breadcrumb: 'ADMINISTRATION' };
    if (path === '/branches') return { title: 'Branch Management', breadcrumb: 'ADMINISTRATION' };
    if (path === '/workflows') return { title: 'Workflows & Automation', breadcrumb: 'AUTOMATION' };
    if (path === '/status') return { title: 'Status Pipeline Stages', breadcrumb: 'SETTINGS' };
    if (path.startsWith('/modules/')) {
      const parts = path.split('/');
      const mod = modules.find(m => m.apiPath.toLowerCase() === parts[2]?.toLowerCase());
      if (parts[3] === 'new') return { title: `Create ${mod?.name || 'Record'}`, breadcrumb: mod?.name?.toUpperCase() || 'MODULE' };
      if (parts[3]) return { title: `Edit ${mod?.name || 'Record'}`, breadcrumb: mod?.name?.toUpperCase() || 'MODULE' };
      return { title: mod?.pluralLabel || mod?.name || 'Records', breadcrumb: 'MODULE' };
    }
    return { title: 'Workspace', breadcrumb: 'APP' };
  })();

  const renderNavItems = (collapsed: boolean) => (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden custom-scrollbar px-2 py-3 space-y-1">
      {/* Group 1: Quick Actions */}
      {(((!branding || !branding.enabledModules || branding.enabledModules.includes('leads')) && canAccessMenu('leads')) || canAccessMenu('my_campaign')) && (
        <SidebarGroup title="QUICK ACTIONS" isCollapsed={collapsed}>
          {(!branding || !branding.enabledModules || branding.enabledModules.includes('leads')) && canAccessMenu('leads') && (
            <SidebarItem 
              to="/modules/leads/new" 
              label="Create Lead" 
              icon={Icons.UserPlus} 
              colorClass="text-status-info"
              isCollapsed={collapsed}
            />
          )}
          {canAccessMenu('my_campaign') && (
            <SidebarItem 
              to="/my-campaign" 
              label="My Campaign" 
              icon={Icons.Megaphone} 
              colorClass="text-status-warm"
              isCollapsed={collapsed}
            />
          )}
        </SidebarGroup>
      )}

      {/* Group 2: Main Menu */}
      {(canAccessMenu('dashboard') ||
        canAccessMenu('leads') ||
        canAccessMenu('my_campaign') ||
        canAccessMenu('campaigns') ||
        canAccessMenu('campaignassignments') ||
        canAccessMenu('telecaller_reports') ||
        canAccessMenu('lead_reports') ||
        canAccessMenu('campaign_daily') ||
        canAccessMenu('campaign_monthly') ||
        canAccessMenu('campaign_annual') ||
        canAccessMenu('funnel_daily') ||
        canAccessMenu('funnel_monthly') ||
        canAccessMenu('funnel_annual') ||
        modules.some(m => !['departments', 'products', 'bankmasters', 'bankingpartners', 'companies', 'deals', 'campaigns', 'campaignassignments', 'leads'].includes(m.apiPath.toLowerCase()) && canAccessMenu(m.apiPath.toLowerCase()))) && (
        <SidebarGroup title="MAIN MENU" isCollapsed={collapsed}>
          {canAccessMenu('dashboard') && (
            <SidebarItem 
              to="/" 
              label="Dashboard" 
              icon={Icons.LayoutDashboard} 
              isCollapsed={collapsed}
            />
          )}

          {canAccessMenu('leads') && (
            <SidebarAccordion 
              label="Leads Process" 
              icon={Icons.Layers} 
              defaultOpen={location.pathname.startsWith('/modules/leads')}
              isCollapsed={collapsed}
            >
              <SidebarItem 
                to="/modules/leads" 
                label="All Leads" 
                icon={Icons.Layers} 
                indent 
                badge={metricsData?.totalLeads ?? 0} 
                isCollapsed={collapsed}
              />
              <SidebarItem 
                to="/modules/leads?followup=today" 
                label="Today's Followup" 
                icon={Icons.Calendar} 
                indent 
                badge={metricsData?.todayFollowupsCount > 0 ? metricsData.todayFollowupsCount : undefined}
                isCollapsed={collapsed}
              />
              {leadStatusesToRender.map((st: any) => {
                const IconComp = (Icons as any)[st.icon] || Icons.Circle;
                const statusTokens = getStatusTokens(st);
                const upperName = (st.name || '').toUpperCase().trim();
                const canonical = getCanonicalKey(upperName);
                const counts = metricsData?.statusCounts || {};
                let count = Number(counts[canonical] ?? counts[upperName] ?? counts[st.name] ?? 0);
                if (count === 0) {
                  const noS = upperName.endsWith('S') ? upperName.slice(0, -1) : upperName;
                  const withS = upperName.endsWith('S') ? upperName : `${upperName}S`;
                  const stripped = upperName.replace(/\s+LEADS?$/i, '').trim();
                  count = Number(counts[noS] ?? counts[withS] ?? counts[stripped] ?? counts[`${stripped} LEAD`] ?? counts[`${stripped} LEADS`] ?? 0);
                }
                return (
                  <SidebarItem 
                    key={st._id || st.name}
                    to={`/modules/leads?status=${encodeURIComponent(st.name)}`}
                    label={st.name} 
                    icon={IconComp} 
                    colorClass={statusTokens.iconTextClass}
                    indent 
                    badge={count > 0 ? count : undefined}
                    isCollapsed={collapsed}
                  />
                );
              })}
            </SidebarAccordion>
          )}

          {/* Campaigns accordion */}
          {(canAccessMenu('campaigns') || canAccessMenu('campaignassignments')) && (
            <SidebarAccordion 
              label="Campaigns" 
              icon={Icons.Megaphone} 
              defaultOpen={location.pathname.startsWith('/modules/campaign')}
              isCollapsed={collapsed}
            >
              {canAccessMenu('campaigns') && (
                <SidebarItem 
                  to="/modules/campaigns" 
                  label="Campaign List" 
                  icon={Icons.Target} 
                  indent 
                  isCollapsed={collapsed} 
                />
              )}
              {canAccessMenu('campaignassignments') && (
                <SidebarItem 
                  to="/modules/campaignassignments" 
                  label="Assign Campaign" 
                  icon={Icons.UserCheck} 
                  indent 
                  isCollapsed={collapsed} 
                />
              )}
            </SidebarAccordion>
          )}

          {/* Dynamic tenant modules */}
          {modules.filter(m => {
            const hidden = ['departments', 'products', 'bankmasters', 'bankingpartners', 'companies', 'deals', 'campaigns', 'campaignassignments', 'leads'];
            if (hidden.includes(m.apiPath.toLowerCase())) return false;
            if (!canAccessMenu(m.apiPath.toLowerCase())) return false;
            return true;
          }).map(m => (
            <SidebarItem
              key={m._id}
              to={`/modules/${m.apiPath}`}
              label={m.pluralLabel || m.name}
              icon={(Icons as any)[m.icon] || Icons.FileText}
              isCollapsed={collapsed}
            />
          ))}

          {/* Reports Navigation */}
          {(canAccessMenu('telecaller_reports') || canAccessMenu('lead_reports') || canAccessMenu('campaign_daily') || canAccessMenu('campaign_monthly') || canAccessMenu('campaign_annual')) && (
            <SidebarAccordion 
              label="Reports & Analytics" 
              icon={Icons.BarChart3} 
              defaultOpen={location.pathname.startsWith('/reports')}
              isCollapsed={collapsed}
            >
              {canAccessMenu('telecaller_reports') && (
                <SidebarItem to="/reports/telecaller-reports" label="Live Caller Status" icon={Icons.Radio} colorClass="text-status-success" indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('lead_reports') && (
                <SidebarItem to="/reports/lead-reports" label="Lead Reports" icon={Icons.ListFilter} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('campaign_daily') && (
                <SidebarItem to="/reports/campaign-daily" label="Daily Report" icon={Icons.PhoneCall} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('campaign_monthly') && (
                <SidebarItem to="/reports/campaign-monthly" label="Monthly Report" icon={Icons.Calendar} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('campaign_annual') && (
                <SidebarItem to="/reports/campaign-annual" label="Annual Report" icon={Icons.CalendarDays} indent isCollapsed={collapsed} />
              )}
            </SidebarAccordion>
          )}

          {/* Funnel Navigation */}
          {(canAccessMenu('funnel_daily') || canAccessMenu('funnel_monthly') || canAccessMenu('funnel_annual')) && (
            <SidebarAccordion label="Funnel Analysis" icon={Icons.Filter} isCollapsed={collapsed}>
              {canAccessMenu('funnel_daily') && (
                <SidebarItem to="/reports/funnel-daily" label="Daily Funnel" icon={Icons.CalendarRange} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('funnel_monthly') && (
                <SidebarItem to="/reports/funnel-monthly" label="Monthly Funnel" icon={Icons.CalendarDays} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('funnel_annual') && (
                <SidebarItem to="/reports/funnel-annual" label="Annual Funnel" icon={Icons.TrendingUp} indent isCollapsed={collapsed} />
              )}
            </SidebarAccordion>
          )}
        </SidebarGroup>
      )}

      {/* Group 3: Administration */}
      {(canAccessMenu('settings') || canAccessMenu('access_privilege') || canAccessMenu('lead_transfer') || canAccessMenu('lead_import_delete') || canAccessMenu('users_management') || canAccessMenu('branches')) && (
        <SidebarGroup title="ADMINISTRATION" isCollapsed={collapsed}>
          {canAccessMenu('settings') && (
            <SidebarItem to="/settings" label="Settings" icon={Icons.Settings} isCollapsed={collapsed} />
          )}

          {canAccessMenu('branches') && (
            <SidebarItem to="/branches" label="Branches" icon={Icons.GitBranch} isCollapsed={collapsed} />
          )}

          {(canAccessMenu('access_privilege') || canAccessMenu('lead_transfer') || canAccessMenu('lead_import_delete')) && (
            <SidebarAccordion label="Security & Data" icon={Icons.ShieldCheck} colorClass="text-status-danger" isCollapsed={collapsed}>
              {canAccessMenu('access_privilege') && (
                <SidebarItem to="/access-privilege" label="Access Privilege" icon={Icons.ShieldCheck} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('lead_transfer') && (
                <SidebarItem to="/lead-transfer" label="Lead Transfer" icon={Icons.Send} indent isCollapsed={collapsed} />
              )}
              {canAccessMenu('lead_import_delete') && (
                <SidebarItem to="/lead-import-delete" label="Lead Import & Delete" icon={Icons.FileSpreadsheet} indent isCollapsed={collapsed} />
              )}
            </SidebarAccordion>
          )}

          {canAccessMenu('users_management') && (
            <SidebarItem to="/users-management" label="Users Management" icon={Icons.Users} isCollapsed={collapsed} />
          )}
        </SidebarGroup>
      )}
    </div>
  );

  return (
    <div className="flex flex-col h-screen h-[100dvh] w-full overflow-hidden bg-surface-page text-content-primary">
      
      {/* =====================================================================
          1. SOLID BRAND 64PX APP BAR (LINEAR / STRIPE DASHBOARD HEADER)
          ===================================================================== */}
      <header className="h-16 bg-brand-dark text-white border-b border-white/10 px-4 sm:px-6 flex items-center justify-between z-30 select-none flex-shrink-0">
        
        {/* Left: Hamburger (mobile) + Client Logo + Tenant Name */}
        <div className="flex items-center gap-3 min-w-0">
          <button 
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            className="lg:hidden p-1.5 -ml-1 text-white/80 hover:text-white hover:bg-white/10 rounded-control transition-colors cursor-pointer"
            title="Open Mobile Navigation"
          >
            <Icons.Menu className="w-5 h-5 stroke-[1.75]" />
          </button>

          <Link to="/" className="flex items-center gap-3.5 group focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 rounded-control">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-white/15 via-white/[0.08] to-white/[0.02] p-1.5 flex items-center justify-center border border-white/20 flex-shrink-0 overflow-hidden shadow-sm shadow-black/30 group-hover:border-white/40 group-hover:bg-white/15 group-hover:scale-105 transition-all duration-200">
              <img 
                src={resolveFileUrl(branding?.logoUrl) || loginLogo} 
                alt="Logo" 
                className="w-full h-full object-contain filter drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]" 
                onError={(e) => {
                  const target = e.target as HTMLImageElement;
                  target.onerror = null;
                  target.src = loginLogo;
                }}
              />
            </div>
            <div className="hidden sm:flex flex-col text-left min-w-0">
              <span className="text-[15.5px] font-extrabold text-white tracking-[-0.015em] leading-tight line-clamp-1 group-hover:text-white/95 transition-colors">
                {branding?.name || 'novaleadnexa'}
              </span>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)] flex-shrink-0" />
                <span className="text-[10px] font-bold text-sky-300 tracking-[0.06em] uppercase leading-none">
                  Loan & Lending CRM
                </span>
              </div>
            </div>
          </Link>
        </div>

        {/* Center: ONE Global Search Bar with Cmd+K Command Palette Trigger */}
        <div className="flex-1 max-w-md mx-4 hidden md:block">
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="w-full h-9 px-3.5 bg-white/15 hover:bg-white/25 border border-white hover:border-white rounded-control text-xs text-white flex items-center justify-between transition-all duration-200 cursor-pointer shadow-sm hover:shadow-[0_0_15px_rgba(255,255,255,0.3)] group"
          >
            <div className="flex items-center gap-2.5">
              <Icons.Search className="w-4 h-4 text-white/90 group-hover:text-white transition-colors stroke-[2]" />
              <span className="font-medium text-white/90 group-hover:text-white transition-colors">Search leads, deals, contacts, campaigns...</span>
            </div>
            <kbd className="px-1.5 py-0.5 rounded bg-white/20 group-hover:bg-white/30 text-[10px] font-bold text-white border border-white/40 shadow-xs transition-colors">
              ⌘K
            </kbd>
          </button>
        </div>

        {/* Right: Branch Control, Actions, Notifications, Theme Toggle & User Menu */}
        <div className="flex items-center gap-2 sm:gap-3">

          {/* Compact Multi-Branch Selector (Main Admin ONLY) or Read-Only Branch Identity Pill (Branch Admin / Employee) */}
          {branchContext?.canAccessAllBranches && activeBranches.length > 0 && (
            <div
              className="flex items-center gap-1.5 h-8.5 px-2.5 rounded-control bg-white/10 hover:bg-white/15 border border-white/20 text-white transition-colors"
              title="Switch active branch context (Main Admin)"
            >
              <Icons.GitBranch className="w-3.5 h-3.5 text-sky-300 flex-shrink-0" />
              <select
                aria-label="Select Branch"
                value={selectedBranchId}
                onChange={(e) => handleHeaderBranchSwitch(e.target.value)}
                className="bg-transparent text-xs font-semibold text-white focus:outline-none cursor-pointer max-w-[130px] sm:max-w-[170px] truncate"
              >
                <option value="ALL" className="text-slate-900 bg-white">
                  All Branches ({activeBranches.length})
                </option>
                {activeBranches.map((b) => (
                  <option key={b._id} value={b._id} className="text-slate-900 bg-white">
                    {b.name}{b.isMainBranch ? ' (Main)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {branchContext && !branchContext.canAccessAllBranches && branchContext.branchId && (
            <div
              className="hidden sm:flex items-center gap-1.5 h-8.5 px-2.5 rounded-control bg-white/10 border border-white/15 text-white/95"
              title={branchContext.isBranchAdmin ? 'Assigned Branch (Branch Admin)' : 'Assigned Branch'}
            >
              <Icons.GitBranch className="w-3.5 h-3.5 text-emerald-300 flex-shrink-0" />
              <span className="text-xs font-semibold truncate max-w-[140px]">
                {getSelectedBranchName()}
              </span>
              {branchContext.isBranchAdmin && (
                <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-emerald-400/20 text-emerald-200 border border-emerald-300/30">
                  Admin
                </span>
              )}
            </div>
          )}

          {/* Mobile Search Button */}
          <button
            type="button"
            onClick={() => setCommandPaletteOpen(true)}
            className="md:hidden p-2 text-white bg-white/15 hover:bg-white/25 border border-white rounded-control transition-all shadow-xs"
            title="Search"
          >
            <Icons.Search className="w-5 h-5 stroke-[2]" />
          </button>

          {/* Notifications Popover Toggle */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowNotifications(!showNotifications);
                setShowUserDropdown(false);
              }}
              className="w-8.5 h-8.5 rounded-control bg-white/10 hover:bg-white/15 border border-white/15 flex items-center justify-center text-white/80 hover:text-white transition-colors relative cursor-pointer"
              title="Notifications"
            >
              <Icons.Bell className="w-4 h-4 stroke-[1.75]" />
              {(unreadData?.unreadCount || 0) > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 bg-status-hot text-white text-[9px] font-bold rounded-full flex items-center justify-center border-2 border-brand-dark tabular-nums">
                  {unreadData.unreadCount > 9 ? '9+' : unreadData.unreadCount}
                </span>
              )}
            </button>

            {/* Notifications Popover */}
            <AnimatePresence>
              {showNotifications && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowNotifications(false)} />
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 8, scale: 0.98 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 top-11 w-[calc(100vw-32px)] sm:w-88 max-w-sm bg-surface-card border border-border-subtle rounded-card shadow-raised p-4 z-50 text-left text-content-primary"
                  >
                    <div className="flex justify-between items-center pb-2.5 border-b border-border-subtle mb-3">
                      <div className="flex items-center gap-2">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-content-primary flex items-center gap-1.5">
                          <Icons.Bell className="w-3.5 h-3.5 text-status-warm stroke-[1.75]" /> Notifications
                        </h4>
                        {(unreadData?.unreadCount || 0) > 0 && (
                          <span className="text-[10px] bg-status-hot-bg text-status-hot-text px-2 py-0.5 rounded-full font-bold tabular-nums border border-status-hot-border">
                            {unreadData.unreadCount} New
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-[10px]">
                        {(unreadData?.unreadCount || 0) > 0 && (
                          <button
                            type="button"
                            onClick={handleMarkAllAsRead}
                            className="text-brand hover:underline font-semibold cursor-pointer"
                          >
                            Mark all read
                          </button>
                        )}
                        {notificationsData && notificationsData.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearAllNotifications}
                            className="text-content-muted hover:text-status-danger font-medium cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
                      {notificationsData && notificationsData.length > 0 ? (
                        notificationsData.map((item: any) => (
                          <div 
                            key={item._id} 
                            onClick={() => handleMarkAsRead(item._id, item.link)}
                            className={cn(
                              "flex gap-2.5 items-start p-2.5 rounded-control border transition-all cursor-pointer text-left",
                              !item.isRead
                                ? "bg-brand-50/50 dark:bg-slate-800/60 border-brand/20 hover:bg-brand-50 dark:hover:bg-slate-800"
                                : "bg-surface-card border-transparent hover:bg-surface-page"
                            )}
                          >
                            <div className="p-1 rounded bg-brand-500/10 text-brand-500 mt-0.5 flex-shrink-0">
                              <Icons.Sparkles className="w-3.5 h-3.5 stroke-[1.75]" />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2 mb-0.5">
                                <p className={cn("text-xs font-semibold truncate", !item.isRead ? "text-content-primary" : "text-content-secondary")}>
                                  {item.title}
                                </p>
                                <span className="text-[10px] text-content-muted tabular-nums flex-shrink-0">
                                  {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </div>
                              <p className="text-[11px] text-content-muted leading-snug line-clamp-2">
                                {item.message}
                              </p>
                            </div>
                          </div>
                        ))
                      ) : (
                        <div className="text-center py-6 text-content-muted text-xs space-y-2">
                          <Icons.BellOff className="w-6 h-6 mx-auto stroke-[1.5] text-content-muted/60" />
                          <p className="font-medium">No new notifications</p>
                        </div>
                      )}
                    </div>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>

          {/* Theme Toggle (Light / Dark) */}
          <button 
            type="button"
            onClick={() => setDarkMode(!darkMode)}
            className="w-8.5 h-8.5 rounded-control bg-white/10 hover:bg-white/15 border border-white/15 flex items-center justify-center text-white/80 hover:text-white transition-colors cursor-pointer"
            title={darkMode ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            {darkMode ? (
              <Icons.Sun className="w-4 h-4 text-amber-300 stroke-[1.75]" />
            ) : (
              <Icons.Moon className="w-4 h-4 text-white/80 stroke-[1.75]" />
            )}
          </button>

          {/* User Profile Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShowUserDropdown(!showUserDropdown);
                setShowNotifications(false);
              }}
              className="flex items-center gap-2 p-1 pl-1.5 pr-2 rounded-control bg-white/10 hover:bg-white/15 border border-white/15 transition-colors cursor-pointer"
            >
              <div className="w-7 h-7 rounded-full bg-brand-500 text-brand-contrast font-bold text-xs flex items-center justify-center shadow-xs">
                {user ? `${user.firstName?.charAt(0) || ''}${user.lastName?.charAt(0) || ''}`.toUpperCase() || 'AD' : 'AD'}
              </div>
              <span className="hidden sm:inline text-xs font-semibold text-white truncate max-w-[120px]">
                {user?.firstName || 'Admin'}
              </span>
              <Icons.ChevronDown className="w-3.5 h-3.5 text-white/60 stroke-[2]" />
            </button>

            {/* User Dropdown Popover */}
            <AnimatePresence>
              {showUserDropdown && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setShowUserDropdown(false)} />
                  <motion.div
                    initial={{ opacity: 0, y: 8, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 8, scale: 0.98 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 top-11 w-56 bg-surface-card border border-border-subtle rounded-card shadow-raised py-2 z-50 text-left text-content-primary"
                  >
                    <div className="px-3.5 py-2 border-b border-border-subtle mb-1">
                      <p className="text-[10px] font-bold text-content-muted uppercase tracking-wider">Signed in as</p>
                      <p className="text-xs font-semibold text-content-primary truncate mt-0.5">{user?.email || 'admin@crm.com'}</p>
                    </div>

                    <Link
                      to="/settings"
                      onClick={() => setShowUserDropdown(false)}
                      className="w-full px-3.5 py-2 text-xs font-medium text-content-secondary hover:text-content-primary hover:bg-surface-page transition-colors flex items-center gap-2.5"
                    >
                      <Icons.Settings className="w-4 h-4 stroke-[1.75] text-content-muted" />
                      Settings & Preferences
                    </Link>

                    <button
                      type="button"
                      onClick={() => {
                        setShowUserDropdown(false);
                        handleLogout();
                      }}
                      className="w-full px-3.5 py-2 text-xs font-semibold text-status-danger hover:bg-status-danger-bg transition-colors flex items-center gap-2.5 border-t border-border-subtle mt-1 pt-2 cursor-pointer"
                    >
                      <Icons.LogOut className="w-4 h-4 stroke-[1.75]" />
                      Sign Out
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      {/* =====================================================================
          2. APP SHELL BODY: SIDEBAR + CONTENT
          ===================================================================== */}
      <div className="flex flex-1 min-h-0 overflow-hidden relative">
        
        {/* Desktop Sidebar (Collapsible 248px -> 72px) */}
        <aside
          className={cn(
            "hidden lg:flex flex-col bg-surface-card border-r border-border-subtle flex-shrink-0 transition-all duration-200 select-none",
            isCollapsed ? "w-[72px]" : "w-[248px]"
          )}
        >
          {/* Top Collapse Toggle Header */}
          <div className="h-11 px-3 border-b border-border-subtle flex items-center justify-between flex-shrink-0 bg-surface-card">
            {!isCollapsed && (
              <span className="text-[11px] font-bold uppercase tracking-wider text-content-muted">
                Navigation
              </span>
            )}
            <button
              type="button"
              onClick={toggleCollapsed}
              className={cn(
                "p-1.5 text-content-muted hover:text-content-primary hover:bg-surface-page rounded-control transition-colors cursor-pointer",
                isCollapsed && "mx-auto"
              )}
              title={isCollapsed ? "Expand Sidebar (248px)" : "Collapse to Rail (72px)"}
            >
              {isCollapsed ? (
                <Icons.PanelLeftOpen className="w-4 h-4 stroke-[1.75]" />
              ) : (
                <Icons.PanelLeftClose className="w-4 h-4 stroke-[1.75]" />
              )}
            </button>
          </div>

          {/* Navigation Items */}
          {renderNavItems(isCollapsed)}

          {/* Profile Section Footer */}
          <SidebarProfile isCollapsed={isCollapsed} />
        </aside>

        {/* Mobile Slide-Over Drawer */}
        <AnimatePresence>
          {mobileDrawerOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={() => setMobileDrawerOpen(false)}
                className="fixed inset-0 bg-surface-overlay/50 backdrop-blur-xs z-40 lg:hidden"
              />
              <motion.aside
                initial={{ x: '-100%' }}
                animate={{ x: 0 }}
                exit={{ x: '-100%' }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
                className="fixed inset-y-0 left-0 w-72 bg-surface-card border-r border-border-subtle z-50 flex flex-col lg:hidden"
              >
                <div className="h-16 px-4 border-b border-white/10 flex items-center justify-between bg-brand-dark text-white">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-white/15 via-white/[0.08] to-white/[0.02] p-1.5 flex items-center justify-center border border-white/20 flex-shrink-0 overflow-hidden shadow-sm shadow-black/20">
                      <img src={resolveFileUrl(branding?.logoUrl) || loginLogo} alt="Logo" className="w-full h-full object-contain filter drop-shadow-[0_2px_4px_rgba(0,0,0,0.3)]" />
                    </div>
                    <div className="flex flex-col text-left min-w-0">
                      <span className="text-sm font-extrabold truncate text-white leading-tight">{branding?.name || 'novaleadnexa'}</span>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.85)] flex-shrink-0" />
                        <span className="text-[9.5px] font-bold text-sky-300 tracking-wider uppercase">Loan & Lending CRM</span>
                      </div>
                    </div>
                  </div>
                  <button 
                    type="button" 
                    onClick={() => setMobileDrawerOpen(false)}
                    className="p-1.5 text-white/80 hover:text-white rounded-control"
                  >
                    <Icons.X className="w-5 h-5" />
                  </button>
                </div>
                {renderNavItems(false)}
                <SidebarProfile isCollapsed={false} />
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        {/* Main Content Area */}
        <main className="flex-1 min-w-0 min-h-0 overflow-y-auto custom-scrollbar flex flex-col bg-surface-page">
          
          {/* Consistent Page Header Bar (Hidden on Dashboard to eliminate duplicate header and save vertical space) */}
          {location.pathname !== '/' && (
            <div className="sticky top-0 z-20 bg-surface-page/95 backdrop-blur-xs border-b border-border-subtle flex items-center justify-between gap-4 transition-colors px-4 sm:px-6 py-1.5">
              <div className="flex flex-col text-left min-w-0">
                <div className="flex items-center gap-2 text-[10px] font-semibold text-content-muted tracking-wider uppercase">
                  <span>{pageMeta.breadcrumb}</span>
                </div>
                <h1 className="font-bold text-content-primary tracking-tight leading-tight truncate text-sm sm:text-base">
                  {pageMeta.title}
                </h1>
              </div>
            </div>
          )}

          {/* Page Body Viewport Container */}
          <div className={cn(
            "flex-1 max-w-[1600px] w-full mx-auto min-w-0",
            location.pathname === '/' 
              ? "px-3 sm:px-6 pt-2 pb-20 lg:pb-6" 
              : "px-3 sm:px-5 pt-1.5 pb-20 lg:pb-5"
          )}>
            {children}
          </div>
        </main>
      </div>

      {/* Mobile App-Like Bottom Navigation Bar (Visible on < lg viewports) */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-surface-card/95 backdrop-blur-md border-t border-border-subtle px-2 py-1 flex items-center justify-around shadow-[0_-4px_16px_rgba(15,23,42,0.06)]"
      >
        {canAccessMenu('dashboard') && (
          <Link
            to="/"
            className={cn(
              "flex flex-col items-center justify-center gap-0.5 py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors min-w-[56px]",
              location.pathname === '/' ? "text-brand-600 dark:text-brand-400" : "text-content-muted hover:text-content-primary"
            )}
          >
            <Icons.LayoutDashboard className="w-4.5 h-4.5 stroke-[2]" />
            <span>Home</span>
          </Link>
        )}
        {canAccessMenu('leads') && (
          <Link
            to="/modules/leads"
            className={cn(
              "flex flex-col items-center justify-center gap-0.5 py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors min-w-[56px]",
              location.pathname.startsWith('/modules/leads') ? "text-brand-600 dark:text-brand-400" : "text-content-muted hover:text-content-primary"
            )}
          >
            <Icons.Users className="w-4.5 h-4.5 stroke-[2]" />
            <span>Leads</span>
          </Link>
        )}
        {canAccessMenu('my_campaign') && (
          <Link
            to="/my-campaign"
            className={cn(
              "flex flex-col items-center justify-center gap-0.5 py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors min-w-[56px]",
              location.pathname.startsWith('/my-campaign') ? "text-brand-600 dark:text-brand-400" : "text-content-muted hover:text-content-primary"
            )}
          >
            <Icons.PhoneCall className="w-4.5 h-4.5 stroke-[2]" />
            <span>Calls</span>
          </Link>
        )}
        {(canAccessMenu('lead_reports') || canAccessMenu('campaign_daily')) && (
          <Link
            to={canAccessMenu('lead_reports') ? '/reports/lead-reports' : '/reports/campaign-daily'}
            className={cn(
              "flex flex-col items-center justify-center gap-0.5 py-1 px-2.5 rounded-lg text-[10px] font-semibold transition-colors min-w-[56px]",
              location.pathname.startsWith('/reports') ? "text-brand-600 dark:text-brand-400" : "text-content-muted hover:text-content-primary"
            )}
          >
            <Icons.BarChart3 className="w-4.5 h-4.5 stroke-[2]" />
            <span>Reports</span>
          </Link>
        )}
        <button
          type="button"
          onClick={() => setMobileDrawerOpen(true)}
          className="flex flex-col items-center justify-center gap-0.5 py-1 px-2.5 rounded-lg text-[10px] font-semibold text-content-muted hover:text-content-primary transition-colors min-w-[56px] cursor-pointer"
        >
          <Icons.Menu className="w-4.5 h-4.5 stroke-[2]" />
          <span>Menu</span>
        </button>
      </nav>

      {/* =====================================================================
          3. COMMAND PALETTE MODAL (Ctrl/Cmd+K)
          ===================================================================== */}
      <AnimatePresence>
        {commandPaletteOpen && (
          <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => setCommandPaletteOpen(false)}
              className="fixed inset-0 bg-surface-overlay/60 backdrop-blur-xs"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: -10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: -10 }}
              transition={{ duration: 0.15 }}
              className="relative w-full max-w-xl bg-surface-card border border-border-subtle rounded-overlay shadow-overlay overflow-hidden z-50 text-left text-content-primary"
            >
              {/* Search Bar Input */}
              <div className="p-3.5 border-b border-border-subtle flex items-center gap-3">
                <Icons.Search className="w-5 h-5 text-content-muted flex-shrink-0 stroke-[1.75]" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => handleGlobalSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchQuery.trim()) {
                      e.preventDefault();
                      const firstMatch = searchResults[0];
                      const typed = searchQuery.trim();
                      setCommandPaletteOpen(false);
                      setSearchQuery('');
                      setSearchResults([]);
                      if (firstMatch) {
                        const q = firstMatch.leadNo || firstMatch.rawPhone || firstMatch.leadName || typed;
                        navigate(`/modules/${firstMatch.modulePath || 'leads'}?search=${encodeURIComponent(q)}`, {
                          state: firstMatch._id ? { focusLeadId: firstMatch._id } : undefined
                        });
                      } else {
                        navigate(`/modules/leads?search=${encodeURIComponent(typed)}`);
                      }
                    }
                  }}
                  placeholder="Type a lead name, number, phone or command..."
                  className="w-full bg-transparent text-sm font-medium text-content-primary placeholder:text-content-muted focus:outline-none"
                />
                <kbd className="px-2 py-0.5 bg-surface-page text-[10px] font-semibold text-content-muted rounded border border-border-subtle">
                  ESC
                </kbd>
              </div>

              {/* Palette Results or Default Shortcuts */}
              <div className="max-h-80 overflow-y-auto custom-scrollbar p-2 space-y-1">
                {searchQuery.trim() && (
                  <button
                    type="button"
                    onClick={() => {
                      setCommandPaletteOpen(false);
                      navigate(`/modules/leads?search=${encodeURIComponent(searchQuery.trim())}`);
                    }}
                    className="w-full px-3 py-2 rounded-control text-xs font-semibold text-indigo-600 dark:text-indigo-400 bg-indigo-50/80 hover:bg-indigo-100/80 dark:bg-indigo-950/40 dark:hover:bg-indigo-950/70 border border-indigo-200/80 dark:border-indigo-800 flex items-center justify-between transition-colors cursor-pointer mb-1.5"
                  >
                    <div className="flex items-center gap-2 truncate">
                      <Icons.Search className="w-3.5 h-3.5 flex-shrink-0" />
                      <span className="truncate">Search in Leads Process for: <strong>"{searchQuery.trim()}"</strong></span>
                    </div>
                    <span className="text-[10px] font-bold flex items-center gap-1 flex-shrink-0 ml-2">
                      Enter <Icons.ArrowRight className="w-3 h-3" />
                    </span>
                  </button>
                )}

                {isSearching ? (
                  <div className="p-6 text-center text-xs text-content-muted">Searching...</div>
                ) : searchResults.length > 0 ? (
                  searchResults.map((res: any, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => {
                        const typed = searchQuery.trim();
                        setCommandPaletteOpen(false);
                        setSearchQuery('');
                        setSearchResults([]);
                        const q = res.leadNo || res.rawPhone || res.leadName || typed;
                        navigate(`/modules/${res.modulePath || 'leads'}?search=${encodeURIComponent(q)}`, {
                          state: res._id ? { focusLeadId: res._id } : undefined
                        });
                      }}
                      className="w-full px-3 py-2 rounded-control text-xs flex items-center justify-between hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors cursor-pointer border border-transparent hover:border-slate-200 dark:hover:border-slate-700 group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-7 h-7 rounded-lg bg-sky-50 dark:bg-sky-950/60 border border-sky-200 dark:border-sky-800 flex items-center justify-center text-sky-600 dark:text-sky-400 flex-shrink-0">
                          <Icons.User className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-bold text-slate-800 dark:text-slate-100 uppercase text-[12px] truncate">
                              {res.leadName}
                            </span>
                            {res.leadNo && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-mono text-[10px] font-bold border border-slate-200 dark:border-slate-700">
                                #{res.leadNo}
                              </span>
                            )}
                            <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wider bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800">
                              {res.status}
                            </span>
                          </div>
                          {(res.company || res.city || res.phone) && (
                            <p className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {[res.company, res.city, res.phone].filter(Boolean).join(' • ')}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 text-slate-400 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 flex-shrink-0 ml-2">
                        <span className="text-[10px] font-semibold hidden sm:inline">Open Lead</span>
                        <Icons.ArrowRight className="w-3.5 h-3.5" />
                      </div>
                    </button>
                  ))
                ) : (
                  <div className="p-2 space-y-1">
                    <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-content-muted">
                      Quick Shortcuts
                    </p>
                    {[
                      { label: 'Go to Dashboard Overview', to: '/', icon: Icons.LayoutDashboard },
                      { label: 'Create New Lead', to: '/modules/leads/new', icon: Icons.UserPlus },
                      { label: 'View Leads Process', to: '/modules/leads', icon: Icons.Layers },
                      { label: 'Open My Campaign calling desk', to: '/my-campaign', icon: Icons.Megaphone },
                      { label: 'View Live Caller Status', to: '/reports/telecaller-reports', icon: Icons.Radio },
                      { label: 'Open System Settings', to: '/settings', icon: Icons.Settings },
                    ].map((item, idx) => (
                      <button
                        key={idx}
                        type="button"
                        onClick={() => {
                          setCommandPaletteOpen(false);
                          navigate(item.to);
                        }}
                        className="w-full px-3 py-2 rounded-control text-xs flex items-center justify-between hover:bg-brand-50/60 dark:hover:bg-slate-800/60 text-left transition-colors cursor-pointer group"
                      >
                        <div className="flex items-center gap-2.5">
                          <item.icon className="w-4 h-4 text-content-muted group-hover:text-brand-500 transition-colors stroke-[1.75]" />
                          <span className="font-medium text-content-primary">{item.label}</span>
                        </div>
                        <Icons.CornerDownLeft className="w-3.5 h-3.5 text-content-muted/60 group-hover:text-content-primary transition-colors" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
