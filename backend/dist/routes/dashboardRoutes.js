"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const DashboardLayout_1 = __importDefault(require("../models/DashboardLayout"));
const ModuleDefinition_1 = __importDefault(require("../models/ModuleDefinition"));
const User_1 = __importDefault(require("../models/User"));
const leadStatusHelper_1 = require("../utils/leadStatusHelper");
const authMiddleware_1 = require("../middleware/authMiddleware");
const tenantMiddleware_1 = require("../middleware/tenantMiddleware");
const hierarchy_1 = require("../utils/hierarchy");
const cache_1 = require("../utils/cache");
const postgres_1 = require("../config/postgres");
const router = (0, express_1.Router)();
router.use(authMiddleware_1.authenticate);
router.use(tenantMiddleware_1.requireTenant);
// 1. Get Dashboard Layout for User
router.get('/layout', async (req, res) => {
    try {
        // Attempt to locate a user-specific dashboard layout
        let layout = await DashboardLayout_1.default.findOne({
            organizationId: req.organizationId,
            userId: req.user?.id
        });
        // Fallback: locate the organization's default dashboard layout
        if (!layout) {
            layout = await DashboardLayout_1.default.findOne({
                organizationId: req.organizationId,
                isDefault: true
            });
        }
        res.status(200).json(layout || { widgets: [] });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to retrieve dashboard configuration.' });
    }
});
// 2. Save/Update Dashboard Layout
router.put('/layout', async (req, res) => {
    try {
        const { widgets } = req.body;
        let layout = await DashboardLayout_1.default.findOne({
            organizationId: req.organizationId,
            userId: req.user?.id
        });
        if (layout) {
            layout.widgets = widgets;
            await layout.save();
        }
        else {
            layout = await DashboardLayout_1.default.create({
                organizationId: req.organizationId,
                userId: req.user?.id,
                name: 'My Dashboard',
                widgets
            });
        }
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId, req.user?.id);
        res.status(200).json(layout);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to update dashboard widgets.' });
    }
});
// 3. Fetch Real-time Metadata KPI Counts (Indexed SQL + Single-Flight Cache)
router.get('/metrics', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const visibility = await hierarchy_1.HierarchyService.getVisibilityScope(req.user, orgId);
        const userScopeKey = visibility.isSuper
            ? 'all:super'
            : (req.user?.id ? `${req.user.id}:${req.user.roleId || 'role'}` : 'anon');
        const cacheKey = cache_1.CacheKeys.dashboardMetrics(orgId, userScopeKey);
        const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const { value: resultData, hit } = await cache_1.serverCache.getOrSet(cacheKey, 45, // 45s TTL with single-flight coalescing prevents stampedes on 2-vCPU VPS
        async () => {
            // Cached module lookups in parallel
            const [leadModule, dealModule, realLeadStatuses, allowedStatusesLower] = await Promise.all([
                cache_1.serverCache.getOrSet(`meta:module:${orgId}:leads`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean()).then((r) => r.value),
                cache_1.serverCache.getOrSet(`meta:module:${orgId}:deals`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'deals' }).lean()).then((r) => r.value),
                (0, leadStatusHelper_1.getRealLeadStatuses)(orgId),
                (0, leadStatusHelper_1.getRealLeadStatusesLower)(orgId)
            ]);
            const statusCounts = {};
            const pipelineData = {
                'Prospecting': 0,
                'Qualification': 0,
                'Proposal': 0,
                'Negotiation': 0,
                'Closed Won': 0,
                'Closed Lost': 0
            };
            const dealStatus = { open: 0, won: 0, lost: 0, pending: 0 };
            if (!leadModule) {
                return {
                    statusCounts,
                    pipelineData,
                    dealStatus,
                    todayFollowupsCount: 0,
                    todayFollowupsList: [],
                    upcomingFollowupsList: [],
                    upcomingFollowupsCount: 0,
                    isUpcoming: false,
                    totalLeads: 0,
                    recentActivities: []
                };
            }
            const leadModId = String(leadModule._id || leadModule.id);
            const dealModId = dealModule ? String(dealModule._id || dealModule.id) : null;
            const now = new Date();
            const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
            const istTodayStr = istNow.toISOString().slice(0, 10);
            const todayUpperBound = `${istTodayStr}~`;
            const CLOSED_FINAL_LOWER = [
                'rejected', 'dropped', 'disbused', 'disbursed', 'dead leads', 'closed'
            ];
            // 1) Lead status counts — uses idx_cr_org_mod_lower_trim_status (+ indexed hierarchy BitmapOr)
            //    Skips 480k+ raw 'Yet To Call' / 'New' campaign rows completely!
            const leadAggParams = [orgId, leadModId, allowedStatusesLower];
            const leadHierSql = hierarchy_1.HierarchyService.buildSqlFilter(visibility, leadAggParams, 'r');
            const leadAggSql = `
          SELECT LOWER(TRIM(r.data->>'status')) AS status_lower, COUNT(*)::int AS cnt
          FROM custom_records r
          WHERE r.organization_id = $1
            AND r.module_id = $2
            AND LOWER(TRIM(r.data->>'status')) = ANY($3::text[])
            ${leadHierSql ? `AND ${leadHierSql}` : ''}
          GROUP BY LOWER(TRIM(r.data->>'status'))
        `;
            // 2) Today + Overdue Follow-ups — single-pass query (count + top 10) via partial index idx_cr_org_mod_followup_active
            const fuParams = [orgId, leadModId, todayUpperBound, CLOSED_FINAL_LOWER];
            const fuHierSql = hierarchy_1.HierarchyService.buildSqlFilter(visibility, fuParams, 'r');
            const fuListSql = `
          SELECT
            r.id,
            r.created_by,
            r.data->>'firstName' AS first_name,
            r.data->>'lastName' AS last_name,
            r.data->>'company' AS company,
            r.data->>'phone' AS phone,
            r.data->>'budget' AS budget,
            r.data->>'followUpDate' AS follow_up_date,
            r.data->>'status' AS status,
            r.data->>'caseDetails' AS case_details,
            u.first_name AS cb_first_name,
            u.last_name AS cb_last_name,
            u.email AS cb_email,
            COUNT(*) OVER()::int AS total_cnt
          FROM custom_records r
          LEFT JOIN users u ON u.id = r.created_by
          WHERE r.organization_id = $1
            AND r.module_id = $2
            AND (r.data->>'followUpDate') IS NOT NULL
            AND (r.data->>'followUpDate') <> ''
            AND (r.data->>'followUpDate') >= '2000-01-01'
            AND (r.data->>'followUpDate') <= $3
            AND (r.data->>'followUpDate') ~ '^20\\d{2}-\\d{2}-\\d{2}'
            AND (r.data->>'status' IS NULL OR LOWER(TRIM(r.data->>'status')) <> ALL($4::text[]))
            ${fuHierSql ? `AND ${fuHierSql}` : ''}
          ORDER BY (r.data->>'followUpDate') ASC
          LIMIT 10
        `;
            // 3) Upcoming Follow-ups — uses partial index idx_cr_org_mod_followup_active
            const upParams = [orgId, leadModId, todayUpperBound];
            const upHierSql = hierarchy_1.HierarchyService.buildSqlFilter(visibility, upParams, 'r');
            const upListSql = `
          SELECT
            r.id,
            r.created_by,
            r.data->>'firstName' AS first_name,
            r.data->>'lastName' AS last_name,
            r.data->>'company' AS company,
            r.data->>'phone' AS phone,
            r.data->>'budget' AS budget,
            r.data->>'followUpDate' AS follow_up_date,
            r.data->>'status' AS status,
            r.data->>'caseDetails' AS case_details,
            u.first_name AS cb_first_name,
            u.last_name AS cb_last_name,
            u.email AS cb_email
          FROM custom_records r
          LEFT JOIN users u ON u.id = r.created_by
          WHERE r.organization_id = $1
            AND r.module_id = $2
            AND (r.data->>'followUpDate') IS NOT NULL
            AND (r.data->>'followUpDate') <> ''
            AND (r.data->>'followUpDate') > $3
            AND (r.data->>'followUpDate') ~ '^20\\d{2}-\\d{2}-\\d{2}'
            ${upHierSql ? `AND ${upHierSql}` : ''}
          ORDER BY (r.data->>'followUpDate') ASC
          LIMIT 10
        `;
            // 4) Deals stage aggregation
            let dealAggPromise = Promise.resolve([]);
            if (dealModId) {
                const dealParams = [orgId, dealModId];
                const dealHierSql = hierarchy_1.HierarchyService.buildSqlFilter(visibility, dealParams, 'r');
                const dealAggSql = `
            SELECT
              r.data->>'stage' AS _id,
              COALESCE(SUM(NULLIF(regexp_replace(COALESCE(r.data->>'amount', ''), '[^0-9.]', '', 'g'), '')::numeric), 0) AS total
            FROM custom_records r
            WHERE r.organization_id = $1
              AND r.module_id = $2
              ${dealHierSql ? `AND ${dealHierSql}` : ''}
            GROUP BY r.data->>'stage'
          `;
                dealAggPromise = (0, postgres_1.queryPg)(dealAggSql, dealParams).catch((err) => {
                    console.warn('[Dashboard] Deal stage aggregation warning:', err.message);
                    return [];
                });
            }
            // 5) Recent activities — single SQL query with LEFT JOIN users (eliminates sequential populate round-trip)
            const actParams = [orgId];
            const actUserWhere = !visibility.isSuper
                ? (actParams.push(visibility.allowedUserIds), `AND a.user_id = ANY($${actParams.length}::text[])`)
                : '';
            const recentActivitiesSql = `
          SELECT
            a.id,
            a.organization_id,
            a.record_id,
            a.user_id,
            a.type,
            a.details,
            a.created_at,
            u.first_name AS u_first_name,
            u.last_name AS u_last_name
          FROM activities a
          LEFT JOIN users u ON u.id = a.user_id
          WHERE a.organization_id = $1
            ${actUserWhere}
          ORDER BY a.created_at DESC
          LIMIT 10
        `;
            const [leadAgg, todayFollowupsRaw, upcomingFollowupsRaw, dealAggRes, recentActivitiesRaw] = await Promise.all([
                (0, postgres_1.queryPg)(leadAggSql, leadAggParams).catch((err) => {
                    console.warn('[Dashboard] Lead status aggregation warning:', err.message);
                    return [];
                }),
                (0, postgres_1.queryPg)(fuListSql, fuParams).catch((err) => {
                    console.warn('[Dashboard] Today followups list warning:', err.message);
                    return [];
                }),
                (0, postgres_1.queryPg)(upListSql, upParams).catch((err) => {
                    console.warn('[Dashboard] Upcoming followups list warning:', err.message);
                    return [];
                }),
                dealAggPromise,
                (0, postgres_1.queryPg)(recentActivitiesSql, actParams).catch((err) => {
                    console.warn('[Dashboard] Activity list warning:', err.message);
                    return [];
                })
            ]);
            const recentActivitiesRes = (recentActivitiesRaw || []).map((a) => ({
                _id: a.id,
                id: a.id,
                organizationId: a.organization_id,
                recordId: a.record_id,
                type: a.type,
                details: a.details,
                createdAt: a.created_at,
                userId: a.user_id
                    ? {
                        _id: a.user_id,
                        id: a.user_id,
                        firstName: a.u_first_name,
                        lastName: a.u_last_name
                    }
                    : null
            }));
            const mapFollowupRow = (row) => ({
                _id: row.id,
                id: row.id,
                createdBy: row.created_by
                    ? {
                        _id: row.created_by,
                        id: row.created_by,
                        firstName: row.cb_first_name,
                        lastName: row.cb_last_name,
                        email: row.cb_email
                    }
                    : null,
                data: {
                    firstName: row.first_name,
                    lastName: row.last_name,
                    company: row.company,
                    phone: row.phone,
                    budget: row.budget,
                    followUpDate: row.follow_up_date,
                    status: row.status,
                    caseDetails: row.case_details
                }
            });
            // Group into canonical status buckets without double-counting
            const canonicalMap = {};
            let totalPipelineLeads = 0;
            (leadAgg || []).forEach((item) => {
                const rawName = String(item.status_lower || '').trim();
                if (!rawName)
                    return;
                const upper = rawName.toUpperCase();
                const count = Number(item.cnt || 0);
                let canonical = upper;
                if (upper === 'HOT' || upper === 'HOT LEAD' || upper === 'HOT LEADS') {
                    canonical = 'HOT LEADS';
                }
                else if (upper === 'WARM' || upper === 'WARM LEAD' || upper === 'WARM LEADS' || upper === 'DEMO') {
                    canonical = 'WARM LEADS';
                }
                else if (upper === 'COOL' || upper === 'COOL LEAD' || upper === 'COOL LEADS') {
                    canonical = 'COOL LEAD';
                }
                else if (upper === 'CEDIL PENDING' || upper === 'CEBIL PENDING' || upper === 'CEDIL' || upper === 'CEBIL') {
                    canonical = 'CEBIL PENDING';
                }
                else if (upper === 'DOCUMENT PENDING' || upper === 'DOCUMENTS PENDING' || upper === 'DOCS PENDING') {
                    canonical = 'DOCUMENT PENDING';
                }
                else if (upper === 'STATUS PENDING' || upper === 'APPROVAL PENDING' || upper === 'APPROVALS PENDING') {
                    canonical = 'STATUS PENDING';
                }
                else if (upper === 'APPROVED' || upper === 'APPROVED BUT NOT DISBUSE' || upper === 'APPROVED BUT NOT DISBURSED' || upper === 'APPROVE BUT NOT DISBUSE') {
                    canonical = 'APPROVED';
                }
                else if (upper === 'DISBUSED' || upper === 'DISBURSED' || upper === 'DISBURSED PENDING') {
                    canonical = 'DISBUSED';
                }
                else if (upper === 'REJECTED' || upper === 'REJECT' || upper === 'REJECT PENDING') {
                    canonical = 'REJECTED';
                }
                else if (upper === 'FOLLOWUP' || upper === 'FOLLOW-UP' || upper === 'FOLLOW UP') {
                    canonical = 'FOLLOWUP';
                }
                else if (upper === 'DROPPED' || upper === 'DROP' || upper === 'DEAD LEADS' || upper === 'CLOSED') {
                    canonical = 'DROPPED';
                }
                else if (upper === 'PENDING') {
                    canonical = 'PENDING';
                }
                else if (upper === 'GIVEN LOGIN' || upper === 'LOGIN' || upper === 'LOGIN PENDING') {
                    canonical = 'GIVEN LOGIN';
                }
                const strippedUpper = upper.replace(/\s+LEADS?$/i, '').trim();
                const isDisposition = leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(upper) ||
                    leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(strippedUpper) ||
                    upper === 'NEW' ||
                    upper === 'NEWS';
                if (isDisposition)
                    return;
                const isReal = realLeadStatuses.has(upper) ||
                    realLeadStatuses.has(rawName) ||
                    realLeadStatuses.has(strippedUpper) ||
                    realLeadStatuses.has(canonical);
                if (!isReal)
                    return;
                totalPipelineLeads += count;
                canonicalMap[canonical] = (canonicalMap[canonical] || 0) + count;
            });
            Object.entries(canonicalMap).forEach(([canonical, count]) => {
                statusCounts[canonical] = count;
                const stripped = canonical.replace(/\s+LEADS?$/i, '').trim();
                if (stripped) {
                    if (statusCounts[stripped] === undefined)
                        statusCounts[stripped] = count;
                    if (statusCounts[`${stripped} LEAD`] === undefined)
                        statusCounts[`${stripped} LEAD`] = count;
                    if (statusCounts[`${stripped} LEADS`] === undefined)
                        statusCounts[`${stripped} LEADS`] = count;
                }
                const noS = canonical.endsWith('S') ? canonical.slice(0, -1) : canonical;
                const withS = canonical.endsWith('S') ? canonical : `${canonical}S`;
                if (statusCounts[noS] === undefined)
                    statusCounts[noS] = count;
                if (statusCounts[withS] === undefined)
                    statusCounts[withS] = count;
            });
            const todayFollowupsCount = Number(todayFollowupsRaw?.[0]?.total_cnt || 0);
            const todayFollowupsList = (todayFollowupsRaw || []).map(mapFollowupRow);
            const upcomingFollowupsList = (upcomingFollowupsRaw || []).map(mapFollowupRow);
            const upcomingFollowupsCount = upcomingFollowupsList.length;
            const isUpcoming = todayFollowupsCount === 0 && upcomingFollowupsCount > 0;
            if (dealModId && Array.isArray(dealAggRes)) {
                dealAggRes.forEach((item) => {
                    if (item._id && pipelineData[item._id] !== undefined) {
                        pipelineData[item._id] = Number(item.total || 0);
                    }
                });
            }
            return {
                statusCounts,
                pipelineData,
                dealStatus,
                todayFollowupsCount,
                todayFollowupsList,
                upcomingFollowupsList,
                upcomingFollowupsCount,
                isUpcoming,
                totalLeads: totalPipelineLeads,
                recentActivities: recentActivitiesRes
            };
        }, { forceRefresh });
        res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
        res.status(200).json(resultData);
    }
    catch (error) {
        console.error('Metrics Error:', error);
        res.status(500).json({ error: 'Failed to retrieve dashboard KPI metrics.' });
    }
});
// 4. Export Today's Follow-ups ONLY (strictly org + hierarchy scoped, uses partial index idx_cr_org_mod_followup_active)
router.get('/today-followups/export', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const visibility = await hierarchy_1.HierarchyService.getVisibilityScope(req.user, orgId);
        const leadModule = await cache_1.serverCache.getOrSet(`meta:module:${orgId}:leads`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean()).then((r) => r.value);
        const istNow = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
        const istTodayStr = istNow.toISOString().slice(0, 10);
        if (!leadModule) {
            res.status(200).json({ date: istTodayStr, total: 0, userSummary: [] });
            return;
        }
        const leadModId = String(leadModule._id || leadModule.id);
        const todayUpperBound = `${istTodayStr}~`;
        const CLOSED_FINAL_LOWER = [
            'rejected', 'dropped', 'disbused', 'disbursed', 'dead leads', 'closed'
        ];
        const params = [orgId, leadModId, todayUpperBound, CLOSED_FINAL_LOWER];
        const hierSql = hierarchy_1.HierarchyService.buildSqlFilter(visibility, params, 'r');
        // Lightweight query matching the EXACT same WHERE clause as /dashboard/metrics todayFollowupsCount
        // so the user-wise summary total ALWAYS reconciles 1:1 with the Dashboard card count.
        const sql = `
      SELECT
        r.id,
        r.created_by,
        r.data->>'assignedToName' AS assigned_to_name,
        r.data->>'assignedTo' AS assigned_to,
        r.data->>'assignTo' AS assign_to,
        r.data->>'pipelineAssignedTo' AS pipeline_assigned_to,
        r.data->>'telecaller' AS telecaller,
        r.data->>'dialedBy' AS dialed_by,
        r.data->>'callerName' AS caller_name,
        r.data->>'creatorName' AS creator_name,
        r.data->>'createdByName' AS created_by_name,
        r.data->>'source' AS source,
        u.first_name AS cb_first_name,
        u.last_name AS cb_last_name,
        u.email AS cb_email
      FROM custom_records r
      LEFT JOIN users u ON u.id = r.created_by
      WHERE r.organization_id = $1
        AND r.module_id = $2
        AND (r.data->>'followUpDate') IS NOT NULL
        AND (r.data->>'followUpDate') <> ''
        AND (r.data->>'followUpDate') >= '2000-01-01'
        AND (r.data->>'followUpDate') <= $3
        AND (r.data->>'followUpDate') ~ '^20\\d{2}-\\d{2}-\\d{2}'
        AND (r.data->>'status' IS NULL OR LOWER(TRIM(r.data->>'status')) <> ALL($4::text[]))
        ${hierSql ? `AND ${hierSql}` : ''}
    `;
        const [rows, orgUsers] = await Promise.all([
            (0, postgres_1.queryPg)(sql, params),
            User_1.default.find({ organizationId: orgId })
                .select('_id firstName lastName name email')
                .lean()
        ]);
        // Canonical user lookup so IDs, emails, and casing variants merge into ONE user row
        const canonicalUserMap = new Map();
        (orgUsers || []).forEach((u) => {
            const full = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.name || u.email || '';
            if (!full)
                return;
            const uid = String(u._id || u.id || '').trim().toLowerCase();
            if (uid)
                canonicalUserMap.set(uid, full);
            if (u.email)
                canonicalUserMap.set(String(u.email).trim().toLowerCase(), full);
            canonicalUserMap.set(full.toLowerCase(), full);
        });
        const NOISE_VALUES = new Set(['', 'unassigned', 'n/a', 'null', 'undefined', '-', '—', 'system', 'excel import', 'csv import', 'bulk import']);
        const resolveOwnerName = (r) => {
            const cbFull = `${r.cb_first_name || ''} ${r.cb_last_name || ''}`.trim() || r.cb_email || '';
            const candidates = [
                r.assigned_to_name,
                r.assigned_to,
                r.assign_to,
                r.pipeline_assigned_to,
                r.telecaller,
                r.dialed_by,
                r.caller_name,
                r.creator_name,
                r.created_by_name,
                r.source,
                cbFull,
                r.created_by
            ];
            // First pass: prefer exact canonical user match
            for (const cand of candidates) {
                if (!cand)
                    continue;
                const s = String(cand).trim();
                const lower = s.toLowerCase();
                if (NOISE_VALUES.has(lower))
                    continue;
                const canonical = canonicalUserMap.get(lower);
                if (canonical)
                    return canonical;
            }
            // Second pass: readable non-ID string fallback (e.g. legacy user name no longer in users table)
            for (const cand of candidates) {
                if (!cand)
                    continue;
                const s = String(cand).trim();
                const lower = s.toLowerCase();
                if (NOISE_VALUES.has(lower))
                    continue;
                if (/^[0-9a-fA-F]{24}$/.test(s) || /^[0-9a-fA-F-]{36}$/.test(s))
                    continue;
                return s;
            }
            return 'Unassigned';
        };
        const seenIds = new Set();
        const countsByUser = new Map();
        for (const r of rows || []) {
            const rid = String(r.id || '').trim();
            if (rid) {
                if (seenIds.has(rid))
                    continue;
                seenIds.add(rid);
            }
            const owner = resolveOwnerName(r);
            countsByUser.set(owner, (countsByUser.get(owner) || 0) + 1);
        }
        const userSummary = Array.from(countsByUser.entries())
            .map(([userName, count]) => ({ userName, count }))
            .sort((a, b) => {
            if (a.userName === 'Unassigned' && b.userName !== 'Unassigned')
                return 1;
            if (b.userName === 'Unassigned' && a.userName !== 'Unassigned')
                return -1;
            return b.count - a.count || a.userName.localeCompare(b.userName);
        });
        const total = userSummary.reduce((sum, item) => sum + item.count, 0);
        res.status(200).json({
            date: istTodayStr,
            total,
            userSummary
        });
    }
    catch (error) {
        console.error('Today Followups Export Error:', error);
        res.status(500).json({ error: "Failed to export today's follow-ups." });
    }
});
exports.default = router;
