"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const ReportDefinition_1 = __importDefault(require("../models/ReportDefinition"));
const ModuleDefinition_1 = __importDefault(require("../models/ModuleDefinition"));
const reportBuilder_1 = require("../services/reportBuilder");
const authMiddleware_1 = require("../middleware/authMiddleware");
const tenantMiddleware_1 = require("../middleware/tenantMiddleware");
const User_1 = __importDefault(require("../models/User"));
const Status_1 = __importDefault(require("../models/Status"));
const Role_1 = __importDefault(require("../models/Role"));
const cache_1 = require("../utils/cache");
const postgres_1 = require("../config/postgres");
const hierarchy_1 = require("../utils/hierarchy");
const leadStatusHelper_1 = require("../utils/leadStatusHelper");
const router = (0, express_1.Router)();
router.use(authMiddleware_1.authenticate);
router.use(tenantMiddleware_1.requireTenant);
// Campaign Daily, Monthly, Annually Matrix Report API Endpoint (Real Database Aggregation)
router.get('/campaign-matrix', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const nowMs = Date.now();
        const istNow = new Date(nowMs + 5.5 * 60 * 60 * 1000);
        const defaultMonth = String(istNow.getUTCMonth() + 1).padStart(2, '0');
        const defaultYear = String(istNow.getUTCFullYear());
        const istNowStr = `${defaultYear}-${defaultMonth}-${String(istNow.getUTCDate()).padStart(2, '0')}`;
        const { campaignName = 'ALL', month = defaultMonth, year = defaultYear, date, fromDate, toDate, startDate, endDate, period = 'daily', metric = 'callsMade', userId = 'ALL', roleId = 'ALL' } = req.query;
        const rawFromDate = fromDate || startDate || date;
        const rawToDate = toDate || endDate || date;
        const fromDateStr = (typeof rawFromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawFromDate))
            ? rawFromDate
            : (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : istNowStr);
        const toDateStr = (typeof rawToDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawToDate))
            ? rawToDate
            : fromDateStr;
        const [startRangeStr, endRangeStr] = fromDateStr <= toDateStr
            ? [fromDateStr, toDateStr]
            : [toDateStr, fromDateStr];
        const isSingleDay = startRangeStr === endRangeStr;
        const [dYear, dMonth, dDay] = startRangeStr.split('-').map(Number);
        const dailyTargetDay = dDay; // 1 to 31
        const dailyTargetMonthIndex = dMonth - 1; // 0 to 11
        const dailyTargetYear = dYear;
        const selectedDateStr = isSingleDay ? startRangeStr : `${startRangeStr} to ${endRangeStr}`;
        const isManualRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const requestedMetric = String(metric);
        const cacheKey = cache_1.CacheKeys.campaignMatrix(orgId, `${period}:${campaignName}:${month}:${year}:${startRangeStr}:${endRangeStr}:${userId}:${roleId}`);
        const { value: basePayload, hit } = await cache_1.serverCache.getOrSet(cacheKey, 30, // 30s TTL with single-flight coalescing eliminates concurrent full-table scans
        async () => {
            const isAllMonths = String(month).toUpperCase() === 'ALL' || String(month).toLowerCase().includes('all');
            const isAllYears = String(year).toUpperCase() === 'ALL' || String(year).toLowerCase().includes('all');
            const targetMonthIndex = isAllMonths ? -1 : (parseInt(String(month || defaultMonth), 10) - 1); // 0 to 11
            const targetYear = isAllYears ? -1 : (parseInt(String(year || defaultYear), 10) || parseInt(defaultYear, 10));
            // 1. Fetch Registered Campaigns and Modules with fast cached parallel queries
            const [campaignModule, assignmentModule, leadModule, users] = await Promise.all([
                cache_1.serverCache.getOrSet(`meta:module:${orgId}:campaigns`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaigns' }).lean()).then((r) => r.value),
                cache_1.serverCache.getOrSet(`meta:module:${orgId}:campaignassignments`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaignassignments' }).lean()).then((r) => r.value),
                cache_1.serverCache.getOrSet(`meta:module:${orgId}:leads`, 300, async () => ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean()).then((r) => r.value),
                User_1.default.find({ organizationId: orgId })
                    .select('_id firstName lastName name username email roleId')
                    .lean()
            ]);
            // Compute conservative updated_at lower bound (1-day buffer for IST/UTC) so daily/monthly
            // queries read ONLY recently updated dialed rows via idx_cr_org_mod_dialed_updated (<10ms vs 500k scan!)
            let updatedSinceIso = null;
            if (period === 'daily') {
                const d = new Date(`${startRangeStr}T00:00:00Z`);
                if (!isNaN(d.getTime())) {
                    d.setUTCDate(d.getUTCDate() - 1);
                    updatedSinceIso = d.toISOString();
                }
            }
            else if (period === 'monthly' && !isAllYears && targetYear > 1990) {
                const d = !isAllMonths && targetMonthIndex >= 0
                    ? new Date(Date.UTC(targetYear, targetMonthIndex, 1))
                    : new Date(Date.UTC(targetYear, 0, 1));
                d.setUTCDate(d.getUTCDate() - 1);
                updatedSinceIso = d.toISOString();
            }
            else if (period === 'annually' && !isAllYears && targetYear > 1990) {
                const d = new Date(Date.UTC(targetYear, 0, 1));
                d.setUTCDate(d.getUTCDate() - 1);
                updatedSinceIso = d.toISOString();
            }
            const campFilterVal = (campaignName && campaignName !== 'ALL') ? String(campaignName).toLowerCase().trim() : null;
            // Run registered campaigns, campaign assignments, total/uncalled summary counts, and dialed period leads in parallel!
            const [registeredCampaignNames, assignmentDocs, leadSummaryRows, leadDocs] = await Promise.all([
                campaignModule
                    ? cache_1.serverCache.getOrSet(`reports:regcamps:${orgId}`, 60, async () => {
                        const campRows = await (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(data->>'campaignName', data->>'name', '') as name
                   FROM custom_records
                   WHERE organization_id = $1 AND module_id = $2`, [orgId, campaignModule._id || campaignModule.id]);
                        return campRows.map((r) => (r.name || '').trim()).filter(Boolean);
                    }).then((r) => r.value)
                    : Promise.resolve([]),
                assignmentModule
                    ? (async () => {
                        const assignModId = assignmentModule._id || assignmentModule.id;
                        const assignSqlParams = [orgId, assignModId];
                        let assignWhereClause = `WHERE organization_id = $1 AND module_id = $2`;
                        if (campFilterVal) {
                            assignSqlParams.push(campFilterVal);
                            assignWhereClause += ` AND (LOWER(TRIM(data->>'campaign')) = $3 OR LOWER(TRIM(data->>'campaignName')) = $3)`;
                        }
                        const assignRows = await (0, postgres_1.queryPg)(`SELECT id as _id,
                          data->>'campaign' as campaign,
                          data->>'campaignName' as "campaignName",
                          data->>'assignedTo' as "assignedTo",
                          data->>'telecaller' as telecaller,
                          created_at as "createdAt"
                   FROM custom_records
                   ${assignWhereClause}`, assignSqlParams);
                        return assignRows.map((r) => ({
                            _id: r._id,
                            id: r._id,
                            createdAt: r.createdAt,
                            data: {
                                campaign: r.campaign,
                                campaignName: r.campaignName,
                                assignedTo: r.assignedTo,
                                telecaller: r.telecaller
                            }
                        }));
                    })()
                    : Promise.resolve([]),
                // Fast SQL aggregate of total & dialed counts per caller/assignee (cached 60s; avoids fetching 480k uncalled rows!)
                leadModule
                    ? cache_1.serverCache.getOrSet(`reports:matrix-totals:${orgId}:${campFilterVal || 'all'}`, 60, async () => {
                        const leadModId = leadModule._id || leadModule.id;
                        const sumParams = [orgId, leadModId];
                        let sumWhere = `WHERE organization_id = $1 AND module_id = $2`;
                        if (campFilterVal) {
                            sumParams.push(campFilterVal);
                            sumWhere += ` AND (LOWER(TRIM(data->>'campaign')) = $3 OR LOWER(TRIM(data->>'campaignName')) = $3)`;
                        }
                        return (0, postgres_1.queryPg)(`SELECT
                       LOWER(TRIM(COALESCE(
                         NULLIF(data->>'dialedBy', ''),
                         NULLIF(data->>'callerName', ''),
                         NULLIF(data->>'lastDialedBy', ''),
                         NULLIF(data->>'source', ''),
                         NULLIF(data->>'creatorName', ''),
                         NULLIF(data->>'createdByName', ''),
                         NULLIF(created_by, ''),
                         NULLIF(updated_by, ''),
                         NULLIF(data->>'telecaller', ''),
                         NULLIF(data->>'assignedTo', ''),
                         ''
                       ))) AS caller_key,
                       LOWER(TRIM(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))) AS assigned_key,
                       COUNT(*)::int AS total_cnt,
                       COUNT(CASE WHEN (
                         ((data->>'dialedAt') IS NOT NULL AND (data->>'dialedAt') <> '') OR
                         ((CASE WHEN (data->>'callAttempts') ~ '^[0-9]+$' THEN (data->>'callAttempts')::int ELSE 0 END) > 0) OR
                         (data->>'isLeadCreated') IN ('true', 't', '1') OR
                         (data->>'leadCreated') IN ('true', 't', '1') OR
                         LOWER(TRIM(COALESCE(data->>'dialStatus', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined') OR
                         LOWER(TRIM(COALESCE(data->>'status', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined')
                       ) THEN 1 END)::int AS dialed_cnt
                     FROM custom_records
                     ${sumWhere}
                     GROUP BY 1, 2`, sumParams);
                    }, { forceRefresh: isManualRefresh }).then((r) => r.value)
                    : Promise.resolve([]),
                // Fetch ONLY dialed / stage-active leads within the period's updated_at window
                // Matches partial index idx_cr_org_mod_dialed_updated -> reads hundreds of rows in <10ms instead of 500,000 rows!
                leadModule
                    ? (async () => {
                        const leadModId = leadModule._id || leadModule.id;
                        const leadSqlParams = [orgId, leadModId];
                        let leadWhereClause = `WHERE organization_id = $1 AND module_id = $2`;
                        if (campFilterVal) {
                            leadSqlParams.push(campFilterVal);
                            leadWhereClause += ` AND (LOWER(TRIM(data->>'campaign')) = $${leadSqlParams.length} OR LOWER(TRIM(data->>'campaignName')) = $${leadSqlParams.length})`;
                        }
                        // Restrict to leads that are actually dialed or have stage/conversion dates (matches partial index predicate)
                        leadWhereClause += ` AND (
                  ((data->>'dialedAt') IS NOT NULL AND (data->>'dialedAt') <> '')
                  OR ((data->>'hotDate') IS NOT NULL AND (data->>'hotDate') <> '')
                  OR ((data->>'loginDate') IS NOT NULL AND (data->>'loginDate') <> '')
                  OR ((data->>'approvalDate') IS NOT NULL AND (data->>'approvalDate') <> '')
                  OR ((data->>'disbursalDate') IS NOT NULL AND (data->>'disbursalDate') <> '')
                  OR lower(trim(COALESCE(data->>'dialStatus', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined')
                  OR lower(trim(COALESCE(data->>'status', ''))) NOT IN ('', 'new', 'yet to call', 'yet to dial', 'not called', 'not dialed', 'unassigned', 'null', 'undefined')
                )`;
                        if (updatedSinceIso) {
                            leadSqlParams.push(updatedSinceIso);
                            leadWhereClause += ` AND updated_at >= $${leadSqlParams.length}::timestamptz`;
                        }
                        const leadRows = await (0, postgres_1.queryPg)(`SELECT
                     id as _id,
                     created_by as "createdBy",
                     updated_by as "updatedBy",
                     created_at as "createdAt",
                     updated_at as "updatedAt",
                     data->>'campaign' as campaign,
                     data->>'campaignName' as "campaignName",
                     data->>'dialedAt' as "dialedAt",
                     data->'dialHistory' as "dialHistory",
                     data->>'dialStatus' as "dialStatus",
                     data->>'status' as status,
                     data->>'callAttempts' as "callAttempts",
                     data->>'assignedTo' as "assignedTo",
                     data->>'source' as source,
                     data->>'creatorName' as "creatorName",
                     data->>'createdByName' as "createdByName",
                     data->>'telecaller' as telecaller,
                     data->>'isLeadCreated' as "isLeadCreated",
                     data->>'leadCreated' as "leadCreated",
                     data->>'dialedBy' as "dialedBy",
                     data->>'callerName' as "callerName",
                     data->>'lastDialedBy' as "lastDialedBy",
                     data->>'hotDate' as "hotDate",
                     data->>'loginDate' as "loginDate",
                     data->>'approvalDate' as "approvalDate",
                     data->>'disbursalDate' as "disbursalDate",
                     data->>'leadCategory' as "leadCategory"
                   FROM custom_records
                   ${leadWhereClause}`, leadSqlParams);
                        return leadRows.map((r) => ({
                            _id: r._id,
                            id: r._id,
                            createdBy: r.createdBy,
                            updatedBy: r.updatedBy,
                            createdAt: r.createdAt,
                            updatedAt: r.updatedAt,
                            data: {
                                campaign: r.campaign,
                                campaignName: r.campaignName,
                                dialedAt: r.dialedAt,
                                dialHistory: Array.isArray(r.dialHistory) ? r.dialHistory : [],
                                dialStatus: r.dialStatus,
                                status: r.status,
                                callAttempts: r.callAttempts,
                                assignedTo: r.assignedTo,
                                source: r.source,
                                creatorName: r.creatorName,
                                createdByName: r.createdByName,
                                telecaller: r.telecaller,
                                isLeadCreated: r.isLeadCreated === true || r.isLeadCreated === 'true',
                                leadCreated: r.leadCreated === true || r.leadCreated === 'true',
                                dialedBy: r.dialedBy,
                                callerName: r.callerName,
                                lastDialedBy: r.lastDialedBy,
                                hotDate: r.hotDate,
                                loginDate: r.loginDate,
                                approvalDate: r.approvalDate,
                                disbursalDate: r.disbursalDate,
                                leadCategory: r.leadCategory
                            }
                        }));
                    })()
                    : Promise.resolve([])
            ]);
            // Filter by selected campaign if specified and strictly deduplicate leads by _id
            let filteredAssignments = assignmentDocs;
            const seenLeadIds = new Set();
            let filteredLeads = [];
            for (const l of leadDocs) {
                const lid = String(l._id || l.id || '');
                if (!lid || seenLeadIds.has(lid))
                    continue;
                seenLeadIds.add(lid);
                filteredLeads.push(l);
            }
            if (campFilterVal) {
                filteredAssignments = assignmentDocs.filter((a) => {
                    const c = (a.data?.campaign || a.data?.campaignName || '').toString().toLowerCase().trim();
                    return c === campFilterVal;
                });
            }
            // 2. Build strict canonical user lookup
            const callerLookup = new Map();
            const orderedCallersList = [];
            // Filter users if roleId or userId filter is active
            let targetUsers = users;
            if (roleId && roleId !== 'ALL') {
                targetUsers = targetUsers.filter((u) => String(u.roleId || '') === String(roleId));
            }
            if (userId && userId !== 'ALL') {
                targetUsers = targetUsers.filter((u) => String(u._id || '') === String(userId) || String(u.id || '') === String(userId));
            }
            const isFilteredByUserOrRole = (roleId && roleId !== 'ALL') || (userId && userId !== 'ALL');
            const targetUserNames = new Set();
            users.forEach((u) => {
                const full = u.firstName ? `${u.firstName} ${u.lastName || ''}`.trim() : (u.name || u.username || u.email);
                if (full && !orderedCallersList.includes(full)) {
                    orderedCallersList.push(full);
                }
                const lowerFull = full.toLowerCase().trim();
                callerLookup.set(lowerFull, full);
                if (u._id)
                    callerLookup.set(String(u._id).toLowerCase().trim(), full);
                if (u.id)
                    callerLookup.set(String(u.id).toLowerCase().trim(), full);
                if (u.email)
                    callerLookup.set(u.email.toLowerCase().trim(), full);
                if (u.username)
                    callerLookup.set(u.username.toLowerCase().trim(), full);
            });
            targetUsers.forEach((u) => {
                const full = u.firstName ? `${u.firstName} ${u.lastName || ''}`.trim() : (u.name || u.username || u.email);
                if (full) {
                    targetUserNames.add(full);
                }
            });
            const campaignNameSet = new Set(registeredCampaignNames.map((n) => n.toLowerCase().trim()).filter(Boolean));
            // Helper: Strictly resolve a lead/assignment to exactly one canonical real user name
            // Never resolves to campaign names (e.g. KPTCL-DEMO, TEST 90K-29-10) or non-user strings
            const resolveCallerName = (item, metricType) => {
                const d = item.data || {};
                const itemCamp1 = (d.campaign || '').toString().trim().toLowerCase();
                const itemCamp2 = (d.campaignName || '').toString().trim().toLowerCase();
                let candidateList = [];
                if (metricType === 'callsMade' || metricType === 'leadsCalled') {
                    // Person who actually initiated, dialed, or created/updated the lead
                    candidateList = [
                        d.dialedBy,
                        d.callerName,
                        d.lastDialedBy,
                        d.source,
                        d.creatorName,
                        d.createdByName,
                        item.createdBy,
                        item.updatedBy,
                        d.telecaller,
                        d.assignedTo?.name,
                        d.assignedTo?.email,
                        d.assignedTo?._id,
                        d.assignedTo,
                        item.assignedTo?.name,
                        item.assignedTo
                    ];
                }
                else if (metricType === 'hotLeads' ||
                    metricType === 'warmLeads' ||
                    metricType === 'logins' ||
                    metricType === 'approved' ||
                    metricType === 'disbursed') {
                    // Person who created, sourced, or dialed the lead (not overridden by reporting manager / ops assignedTo)
                    candidateList = [
                        d.source,
                        d.creatorName,
                        d.createdByName,
                        d.dialedBy,
                        d.callerName,
                        d.lastDialedBy,
                        item.createdBy,
                        item.updatedBy,
                        d.telecaller,
                        d.assignedTo?.name,
                        d.assignedTo?.email,
                        d.assignedTo?._id,
                        d.assignedTo,
                        item.assignedTo?.name,
                        item.assignedTo
                    ];
                }
                else {
                    // General resolution
                    candidateList = [
                        d.assignedTo?.name,
                        d.assignedTo?.email,
                        d.assignedTo?._id,
                        d.assignedTo,
                        d.telecaller,
                        item.assignedTo?.name,
                        item.assignedTo,
                        d.dialedBy,
                        d.callerName,
                        item.updatedBy,
                        item.createdBy,
                        d.source,
                        d.creatorName,
                        d.createdByName
                    ];
                }
                let superAdminFallback = null;
                for (const cand of candidateList) {
                    if (!cand)
                        continue;
                    const str = String(cand).trim();
                    const lower = str.toLowerCase();
                    if (!str ||
                        ['unassigned', 'n/a', 'null', 'excel import', 'system', 'undefined', 'telecaller', 'ink crm', 'direct'].includes(lower) ||
                        campaignNameSet.has(lower) ||
                        (itemCamp1 && lower === itemCamp1) ||
                        (itemCamp2 && lower === itemCamp2)) {
                        continue;
                    }
                    const resolved = callerLookup.get(lower) || null;
                    if (resolved) {
                        // Prefer actual caller/creator over generic Super Admin CSV-uploader fallback
                        if (resolved.toLowerCase() === 'super admin') {
                            if (!superAdminFallback)
                                superAdminFallback = resolved;
                            continue;
                        }
                        return resolved;
                    }
                }
                return superAdminFallback;
            };
            if (isFilteredByUserOrRole) {
                filteredLeads = filteredLeads.filter(l => {
                    const c1 = resolveCallerName(l, 'callsMade');
                    const c2 = resolveCallerName(l, 'hotLeads');
                    const c3 = resolveCallerName(l, 'logins');
                    return (c1 && targetUserNames.has(c1)) || (c2 && targetUserNames.has(c2)) || (c3 && targetUserNames.has(c3));
                });
                filteredAssignments = filteredAssignments.filter(a => {
                    const caller = resolveCallerName(a, 'callsMade');
                    return caller && targetUserNames.has(caller);
                });
            }
            let callerNames = [];
            if (isFilteredByUserOrRole) {
                callerNames = Array.from(targetUserNames);
            }
            else {
                callerNames = [...orderedCallersList];
            }
            if (callerNames.length === 0) {
                callerNames = isFilteredByUserOrRole ? ['Selected User'] : ['Super Admin', 'Telecaller'];
            }
            // Uncalled status set
            const UNCALLED_STATUSES = new Set([
                '',
                'new',
                'yet to call',
                'yet to dial',
                'not called',
                'not dialed',
                'unassigned',
                'null',
                'undefined'
            ]);
            // Helper: Determine if a lead has ACTUALLY been dialed / called,
            // or has an active dashboard lead status (e.g. Hot Leads, Warm Leads, Cool Lead, Followup, Login, Document Pending, Status Pending, Approved, Disbursed, Rejected, etc.)
            const isLeadDialed = (lead) => {
                const d = lead.data || {};
                if (d.dialedAt)
                    return true;
                const callAttempts = Number(d.callAttempts || 0);
                if (callAttempts > 0)
                    return true;
                if (d.isLeadCreated || d.leadCreated)
                    return true;
                // Campaign dial status check
                const dialSt = (d.dialStatus || '').toString().toLowerCase().trim();
                if (dialSt && !UNCALLED_STATUSES.has(dialSt))
                    return true;
                // Dashboard lead status check (Hot, Warm, Cool, Followup, Login, Document Pending, Status Pending, Approved, Disbursed, Rejected, etc.)
                const st = (d.status || lead.status || '').toString().toLowerCase().trim();
                if (st && !UNCALLED_STATUSES.has(st))
                    return true;
                return false;
            };
            // Helper: Resolve the real date of an event (in Indian Standard Time UTC+05:30)
            // Safely parses ISO timestamps, YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, and Excel serial dates.
            // NEVER uses followUpDate for calls made (followUpDate is a scheduled future date!)
            const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
            const parseDateSafeMs = (rawDate) => {
                if (rawDate === null || rawDate === undefined || rawDate === '')
                    return null;
                if (rawDate instanceof Date) {
                    const ms = rawDate.getTime();
                    return isNaN(ms) ? null : ms;
                }
                if (typeof rawDate === 'number' && Number.isFinite(rawDate)) {
                    // Excel serial date (roughly 1955–2100)
                    if (rawDate > 20000 && rawDate < 75000) {
                        return Math.round((rawDate - 25569) * 86400 * 1000);
                    }
                    return rawDate > 1e11 ? rawDate : rawDate * 1000;
                }
                const str = String(rawDate).replace(/^__raw__/, '').trim();
                if (!str || ['n/a', 'null', 'undefined', '-', '—'].includes(str.toLowerCase()))
                    return null;
                // Numeric string representing Excel serial date
                if (/^\d{5}(\.\d+)?$/.test(str)) {
                    const num = Number(str);
                    if (num > 20000 && num < 75000) {
                        return Math.round((num - 25569) * 86400 * 1000);
                    }
                }
                // Date-only YYYY-MM-DD -> anchor at 12:00 IST so it never drifts across midnight
                if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
                    const ms = Date.parse(`${str}T12:00:00+05:30`);
                    return isNaN(ms) ? null : ms;
                }
                // Indian DD/MM/YYYY or DD-MM-YYYY (with optional time) -> never let JS swap day & month
                const dmyMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i);
                if (dmyMatch) {
                    const day = parseInt(dmyMatch[1], 10);
                    const month = parseInt(dmyMatch[2], 10);
                    let year = parseInt(dmyMatch[3], 10);
                    if (year < 100)
                        year += 2000;
                    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
                        let hour = dmyMatch[4] ? parseInt(dmyMatch[4], 10) : 12;
                        const minute = dmyMatch[5] ? parseInt(dmyMatch[5], 10) : 0;
                        const second = dmyMatch[6] ? parseInt(dmyMatch[6], 10) : 0;
                        const ampm = dmyMatch[7]?.toUpperCase();
                        if (ampm === 'PM' && hour < 12)
                            hour += 12;
                        if (ampm === 'AM' && hour === 12)
                            hour = 0;
                        const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}+05:30`;
                        const ms = Date.parse(iso);
                        if (!isNaN(ms))
                            return ms;
                    }
                }
                const ms = Date.parse(str);
                return isNaN(ms) ? null : ms;
            };
            const toIstDateParts = (rawDate) => {
                const timeMs = parseDateSafeMs(rawDate);
                if (timeMs === null)
                    return null;
                // Cap at current time to never project events into future days beyond today (IST)
                const currentMs = Date.now();
                const validTimeMs = timeMs > currentMs ? currentMs : timeMs;
                const istDate = new Date(validTimeMs + IST_OFFSET_MS);
                const y = istDate.getUTCFullYear();
                const m = String(istDate.getUTCMonth() + 1).padStart(2, '0');
                const dayNumStr = String(istDate.getUTCDate()).padStart(2, '0');
                return {
                    year: y,
                    month: istDate.getUTCMonth(), // 0 to 11
                    day: istDate.getUTCDate(), // 1 to 31
                    hour: istDate.getUTCHours(), // 0 to 23
                    dateStr: `${y}-${m}-${dayNumStr}`,
                    timeMs: validTimeMs
                };
            };
            // IMPORTANT: For stage conversions (hotLeads, logins, approved, disbursed), NEVER fall back to
            // lead.updatedAt — otherwise editing a remark or follow-up on an old lead pulls it into today's Daily Report!
            const getEventDateParts = (lead, metricType) => {
                const d = lead.data || {};
                let rawDate = null;
                if (metricType === 'callsMade' || metricType === 'leadsCalled') {
                    rawDate = d.dialedAt || (isLeadDialed(lead) ? (d.hotDate || d.loginDate || d.approvalDate || d.disbursalDate || lead.createdAt) : null);
                }
                else if (metricType === 'hotLeads') {
                    rawDate = d.hotDate || d.dialedAt || lead.createdAt;
                }
                else if (metricType === 'logins') {
                    rawDate = d.loginDate || d.dialedAt || lead.createdAt;
                }
                else if (metricType === 'approved') {
                    rawDate = d.approvalDate || d.dialedAt || lead.createdAt;
                }
                else if (metricType === 'disbursed') {
                    rawDate = d.disbursalDate || d.dialedAt || lead.createdAt;
                }
                else {
                    rawDate = d.dialedAt || (isLeadDialed(lead) ? (d.hotDate || d.loginDate || d.approvalDate || d.disbursalDate || lead.createdAt) : null);
                }
                return toIstDateParts(rawDate);
            };
            // For callsMade / leadsCalled, return one date-part per distinct day (IST) the lead was genuinely dialed.
            // NEVER push bulk-import lead.createdAt on top of a later dialedAt (which created phantom calls on import day
            // and doubled/tripled counts across date ranges).
            const getEventDatePartsList = (lead, metricType) => {
                if (metricType !== 'callsMade' && metricType !== 'leadsCalled') {
                    const single = getEventDateParts(lead, metricType);
                    return single ? [single] : [];
                }
                if (!isLeadDialed(lead))
                    return [];
                const d = lead.data || {};
                const rawCandidates = [];
                if (Array.isArray(d.dialHistory) && d.dialHistory.length > 0) {
                    rawCandidates.push(...d.dialHistory);
                    if (d.dialedAt)
                        rawCandidates.push(d.dialedAt);
                }
                else if (d.dialedAt) {
                    rawCandidates.push(d.dialedAt);
                }
                else {
                    // Legacy dialed lead without dialedAt/dialHistory: use earliest conversion date or createdAt (single date)
                    const fallback = d.hotDate || d.loginDate || d.approvalDate || d.disbursalDate || lead.createdAt;
                    if (fallback)
                        rawCandidates.push(fallback);
                }
                const byDate = new Map();
                for (const raw of rawCandidates) {
                    const parts = toIstDateParts(raw);
                    if (!parts)
                        continue;
                    const existing = byDate.get(parts.dateStr);
                    if (!existing || parts.timeMs >= existing.timeMs) {
                        byDate.set(parts.dateStr, parts);
                    }
                }
                return Array.from(byDate.values());
            };
            // Helper to check if lead matches a metric (preserves historical hotLeads & logins even after advancing stages)
            const isLeadMetricMatch = (l, m) => {
                const d = l.data || {};
                const st = (d.status || l.status || '').toString().toLowerCase().replace(/\s+/g, ' ').trim();
                const cat = (d.leadCategory || '').toString().toLowerCase().replace(/\s+/g, ' ').trim();
                if (m === 'callsMade')
                    return isLeadDialed(l);
                if (m === 'leadsCalled')
                    return isLeadDialed(l);
                if (m === 'hotLeads')
                    return st.includes('hot') || cat.includes('hot') || Boolean(d.hotDate);
                if (m === 'logins')
                    return st === 'given login' || st === 'login' || st.includes('given login') || Boolean(d.loginDate);
                if (m === 'approved')
                    return (st.includes('approv') && !st.includes('pending')) || st.includes('approved but not disbuse') || st === 'approved' || Boolean(d.approvalDate);
                if (m === 'disbursed')
                    return st.includes('disbus') || st.includes('disburs') || st.includes('closed won') || Boolean(d.disbursalDate);
                if (m === 'yetToCall')
                    return !isLeadDialed(l);
                return true; // assigned, all
            };
            // 4. Generate Columns based on Period
            const HOURLY_COLUMNS = [
                '09:00 AM',
                '10:00 AM',
                '11:00 AM',
                '12:00 PM',
                '01:00 PM',
                '02:00 PM',
                '03:00 PM',
                '04:00 PM',
                '05:00 PM',
                '06:00 PM',
                '07:00 PM',
                '08:00 PM'
            ];
            // Build day range list if multiple days
            const rangeDays = [];
            if (!isSingleDay) {
                const cur = new Date(startRangeStr + 'T00:00:00Z');
                const end = new Date(endRangeStr + 'T00:00:00Z');
                while (cur <= end && rangeDays.length < 90) {
                    const y = cur.getUTCFullYear();
                    const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
                    const d = String(cur.getUTCDate()).padStart(2, '0');
                    const dStr = `${y}-${m}-${d}`;
                    const label = cur.toLocaleDateString('en-GB', { timeZone: 'UTC', day: '2-digit', month: 'short' });
                    rangeDays.push({ dateStr: dStr, label });
                    cur.setUTCDate(cur.getUTCDate() + 1);
                }
            }
            let columns = [];
            if (period === 'daily') {
                columns = isSingleDay ? HOURLY_COLUMNS : rangeDays.map(d => d.label);
            }
            else if (period === 'monthly') {
                const daysInMonth = (isAllMonths || isAllYears) ? 31 : new Date(targetYear, targetMonthIndex + 1, 0).getDate();
                columns = Array.from({ length: daysInMonth }, (_, i) => `Day ${String(i + 1).padStart(2, '0')}`);
            }
            else {
                columns = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            }
            // Compute total & per-caller uncalled lead counts directly from SQL summary rows (zero full-table row loading)
            let summaryTotalLeads = 0;
            const perCallerUncalledMap = new Map();
            (leadSummaryRows || []).forEach((row) => {
                const tot = Number(row.total_cnt || 0);
                const dia = Number(row.dialed_cnt || 0);
                const uncalled = Math.max(0, tot - dia);
                const resolvedCaller = (row.caller_key && callerLookup.get(String(row.caller_key).trim().toLowerCase())) ||
                    (row.assigned_key && callerLookup.get(String(row.assigned_key).trim().toLowerCase())) ||
                    null;
                if (isFilteredByUserOrRole) {
                    if (!resolvedCaller || !targetUserNames.has(resolvedCaller))
                        return;
                }
                summaryTotalLeads += tot;
                if (resolvedCaller && uncalled > 0) {
                    perCallerUncalledMap.set(resolvedCaller, (perCallerUncalledMap.get(resolvedCaller) || 0) + uncalled);
                }
            });
            // Build O(1) rangeDay lookup map
            const rangeDayLabelByDate = new Map();
            rangeDays.forEach((rd) => rangeDayLabelByDate.set(rd.dateStr, rd.label));
            // Helper: Check if lead falls in the active period for a given metric
            const isLeadInPeriod = (l, mKey) => {
                const partsList = getEventDatePartsList(l, mKey);
                return partsList.some((parts) => {
                    if (period === 'daily') {
                        if (isSingleDay) {
                            return parts.year === dailyTargetYear && parts.month === dailyTargetMonthIndex && parts.day === dailyTargetDay;
                        }
                        else {
                            return parts.dateStr >= startRangeStr && parts.dateStr <= endRangeStr;
                        }
                    }
                    const monthMatch = isAllMonths || parts.month === targetMonthIndex;
                    const yearMatch = isAllYears || parts.year === targetYear;
                    if (period === 'monthly')
                        return monthMatch && yearMatch;
                    if (period === 'annually')
                        return yearMatch;
                    return true;
                });
            };
            // 5 & 6. Helper to build caller matrix for any metric using consistent caller bucketing
            // Guarantees 100% reconciliation: KPI card === Matrix Grand Total === Sum of Caller Rows === Exported Lead Count
            const UNASSIGNED_CALLER_LABEL = 'Unassigned / Other';
            const buildMatrixForMetric = (metricKey, targetAchievementOverride) => {
                const callerLeadsMap = new Map();
                const callerAssignsMap = new Map();
                callerNames.forEach(c => {
                    callerLeadsMap.set(c, []);
                    callerAssignsMap.set(c, []);
                });
                const unattributedLeads = [];
                filteredLeads.forEach(l => {
                    const caller = resolveCallerName(l, metricKey);
                    if (caller && callerLeadsMap.has(caller)) {
                        callerLeadsMap.get(caller).push(l);
                    }
                    else if (!isFilteredByUserOrRole) {
                        unattributedLeads.push(l);
                    }
                });
                filteredAssignments.forEach(a => {
                    const caller = resolveCallerName(a, metricKey);
                    if (caller && callerAssignsMap.has(caller)) {
                        callerAssignsMap.get(caller).push(a);
                    }
                });
                const effectiveCallerNames = [...callerNames];
                if (!isFilteredByUserOrRole && unattributedLeads.length > 0) {
                    const hasPeriodUnattributed = unattributedLeads.some((l) => isLeadMetricMatch(l, metricKey) && isLeadInPeriod(l, metricKey));
                    if (hasPeriodUnattributed) {
                        effectiveCallerNames.push(UNASSIGNED_CALLER_LABEL);
                        callerLeadsMap.set(UNASSIGNED_CALLER_LABEL, unattributedLeads);
                        callerAssignsMap.set(UNASSIGNED_CALLER_LABEL, []);
                    }
                }
                const matchedLeadEntries = [];
                const seenMatchedIds = new Set();
                const rows = effectiveCallerNames.map(callerName => {
                    const userLeads = callerLeadsMap.get(callerName) || [];
                    const userAssigns = callerAssignsMap.get(callerName) || [];
                    const userDialed = userLeads.filter(isLeadDialed);
                    const relevantLeads = userLeads.filter(l => isLeadMetricMatch(l, metricKey));
                    // Bucket relevant leads by interval (deduplicated per interval)
                    const leadsByHour = {};
                    const leadsByRangeDay = {};
                    const leadsByDay = {};
                    const leadsByMonth = {};
                    HOURLY_COLUMNS.forEach(col => { leadsByHour[col] = []; });
                    rangeDays.forEach(d => { leadsByRangeDay[d.label] = []; });
                    relevantLeads.forEach(l => {
                        const lid = String(l._id || l.id || '');
                        const partsList = getEventDatePartsList(l, metricKey);
                        // Collect all event timestamps of this lead that fall inside the active period,
                        // then pick the SINGLE latest in-period timestamp so every unique lead is counted
                        // AT MOST ONCE across Daily (single or multi-day), Monthly, and Annual reports.
                        // Guarantees 100% exact 1:1 match: KPI Card === Matrix Grand Total === Exported Lead Rows!
                        let bestInPeriod = null;
                        for (const parts of partsList) {
                            let inPeriod = false;
                            if (period === 'daily') {
                                if (isSingleDay) {
                                    inPeriod = parts.year === dailyTargetYear && parts.month === dailyTargetMonthIndex && parts.day === dailyTargetDay;
                                }
                                else {
                                    inPeriod = parts.dateStr >= startRangeStr && parts.dateStr <= endRangeStr;
                                }
                            }
                            else if (period === 'monthly') {
                                const monthMatch = isAllMonths || parts.month === targetMonthIndex;
                                const yearMatch = isAllYears || parts.year === targetYear;
                                inPeriod = monthMatch && yearMatch;
                            }
                            else {
                                inPeriod = isAllYears || parts.year === targetYear;
                            }
                            if (inPeriod && (!bestInPeriod || parts.timeMs >= bestInPeriod.timeMs)) {
                                bestInPeriod = parts;
                            }
                        }
                        if (!bestInPeriod)
                            return;
                        if (period === 'daily') {
                            if (isSingleDay) {
                                let colName = '09:00 AM';
                                if (bestInPeriod.hour <= 9)
                                    colName = '09:00 AM';
                                else if (bestInPeriod.hour === 10)
                                    colName = '10:00 AM';
                                else if (bestInPeriod.hour === 11)
                                    colName = '11:00 AM';
                                else if (bestInPeriod.hour === 12)
                                    colName = '12:00 PM';
                                else if (bestInPeriod.hour === 13)
                                    colName = '01:00 PM';
                                else if (bestInPeriod.hour === 14)
                                    colName = '02:00 PM';
                                else if (bestInPeriod.hour === 15)
                                    colName = '03:00 PM';
                                else if (bestInPeriod.hour === 16)
                                    colName = '04:00 PM';
                                else if (bestInPeriod.hour === 17)
                                    colName = '05:00 PM';
                                else if (bestInPeriod.hour === 18)
                                    colName = '06:00 PM';
                                else if (bestInPeriod.hour === 19)
                                    colName = '07:00 PM';
                                else
                                    colName = '08:00 PM';
                                leadsByHour[colName].push(l);
                            }
                            else {
                                const matchedLabel = rangeDayLabelByDate.get(bestInPeriod.dateStr);
                                if (matchedLabel && leadsByRangeDay[matchedLabel]) {
                                    leadsByRangeDay[matchedLabel].push(l);
                                }
                            }
                        }
                        else if (period === 'monthly') {
                            if (!leadsByDay[bestInPeriod.day])
                                leadsByDay[bestInPeriod.day] = [];
                            leadsByDay[bestInPeriod.day].push(l);
                        }
                        else {
                            if (!leadsByMonth[bestInPeriod.month])
                                leadsByMonth[bestInPeriod.month] = [];
                            leadsByMonth[bestInPeriod.month].push(l);
                        }
                        if (lid && !seenMatchedIds.has(lid)) {
                            seenMatchedIds.add(lid);
                            matchedLeadEntries.push({
                                leadId: lid,
                                callerName,
                                actionDateStr: bestInPeriod.dateStr,
                                actionTimeMs: bestInPeriod.timeMs
                            });
                        }
                    });
                    const rowData = {};
                    let rowTotal = 0;
                    const callerUncalledCount = perCallerUncalledMap.get(callerName) || 0;
                    const periodUserDialed = userDialed.filter(l => isLeadInPeriod(l, 'callsMade'));
                    const periodUserLeadsCount = periodUserDialed.length + callerUncalledCount;
                    const userPeriodTargetPct = periodUserLeadsCount > 0
                        ? Math.min(100, Math.round((periodUserDialed.length / periodUserLeadsCount) * 100))
                        : 0;
                    columns.forEach((col, cIdx) => {
                        let val = 0;
                        let intervalLeads = [];
                        if (period === 'daily') {
                            intervalLeads = isSingleDay ? (leadsByHour[col] || []) : (leadsByRangeDay[col] || []);
                        }
                        else if (period === 'monthly') {
                            intervalLeads = leadsByDay[cIdx + 1] || [];
                        }
                        else {
                            intervalLeads = leadsByMonth[cIdx] || [];
                        }
                        if (metricKey === 'targetAchievement' || metricKey === 'progressPct') {
                            const intervalDialed = intervalLeads.filter(isLeadDialed).length;
                            val = intervalLeads.length > 0 ? Math.min(100, Math.round((intervalDialed / Math.max(1, periodUserLeadsCount)) * 100)) : 0;
                        }
                        else if (metricKey === 'yetToCall') {
                            val = cIdx === 0 ? callerUncalledCount : 0;
                        }
                        else if (metricKey === 'campaignsAssigned') {
                            val = userAssigns.length > 0 ? 1 : 0;
                        }
                        else {
                            val = intervalLeads.length;
                        }
                        rowData[col] = val;
                        if (metricKey !== 'targetAchievement' && metricKey !== 'progressPct') {
                            rowTotal += val;
                        }
                    });
                    if (metricKey === 'targetAchievement' || metricKey === 'progressPct') {
                        rowTotal = userPeriodTargetPct;
                    }
                    return {
                        callerName,
                        data: rowData,
                        total: rowTotal
                    };
                });
                const totals = {};
                let grandTotal = 0;
                columns.forEach(col => {
                    const sum = rows.reduce((acc, r) => acc + (r.data[col] || 0), 0);
                    if (metricKey === 'targetAchievement' || metricKey === 'progressPct') {
                        totals[col] = rows.length > 0 ? Math.round(sum / rows.length) : 0;
                    }
                    else {
                        totals[col] = sum;
                        grandTotal += sum;
                    }
                });
                if ((metricKey === 'targetAchievement' || metricKey === 'progressPct') && targetAchievementOverride !== undefined) {
                    grandTotal = targetAchievementOverride;
                }
                return { columns, rows, totals, grandTotal, matchedLeadEntries };
            };
            // 8. Compute KPI Hero Summary cards strictly scoped to the active period
            const periodDialedLeads = filteredLeads.filter(l => isLeadDialed(l) && isLeadInPeriod(l, 'callsMade'));
            const totalLeadsAssignedCount = Math.max(filteredAssignments.length, summaryTotalLeads, filteredLeads.length);
            const campaignsAssignedCount = campaignName !== 'ALL'
                ? 1
                : (registeredCampaignNames.length > 0 ? registeredCampaignNames.length : 1);
            const baseMetricKeys = ['callsMade', 'hotLeads', 'logins', 'approved', 'disbursed'];
            if (!baseMetricKeys.includes(requestedMetric) && requestedMetric !== 'targetAchievement' && requestedMetric !== 'progressPct') {
                baseMetricKeys.push(requestedMetric);
            }
            const matrices = {};
            const matchedEntriesByMetric = {};
            for (const mKey of baseMetricKeys) {
                const built = buildMatrixForMetric(mKey);
                matrices[mKey] = {
                    columns: built.columns,
                    rows: built.rows,
                    totals: built.totals,
                    grandTotal: built.grandTotal
                };
                matchedEntriesByMetric[mKey] = built.matchedLeadEntries;
            }
            // Strict 1:1 reconciliation: every KPI summary card ALWAYS equals its Matrix Grand Total
            const periodCallsMade = matrices['callsMade']?.grandTotal ?? 0;
            const periodHotLeads = matrices['hotLeads']?.grandTotal ?? 0;
            const periodLogins = matrices['logins']?.grandTotal ?? 0;
            const periodApproved = matrices['approved']?.grandTotal ?? 0;
            const periodDisbursed = matrices['disbursed']?.grandTotal ?? 0;
            const targetBenchmark = Math.max(1, Math.ceil(totalLeadsAssignedCount * 0.15));
            const targetAchievementValue = periodDisbursed > 0
                ? Math.min(100, Math.round((periodDisbursed / targetBenchmark) * 100))
                : (totalLeadsAssignedCount > 0 ? Math.min(100, Math.round((periodCallsMade / totalLeadsAssignedCount) * 100)) : 0);
            const builtTarget = buildMatrixForMetric('targetAchievement', targetAchievementValue);
            matrices['targetAchievement'] = {
                columns: builtTarget.columns,
                rows: builtTarget.rows,
                totals: builtTarget.totals,
                grandTotal: builtTarget.grandTotal
            };
            const builtProgress = buildMatrixForMetric('progressPct', targetAchievementValue);
            matrices['progressPct'] = {
                columns: builtProgress.columns,
                rows: builtProgress.rows,
                totals: builtProgress.totals,
                grandTotal: builtProgress.grandTotal
            };
            return {
                selectedDate: selectedDateStr,
                fromDate: startRangeStr,
                toDate: endRangeStr,
                summary: {
                    callsMade: periodCallsMade,
                    hotLeads: periodHotLeads,
                    logins: periodLogins,
                    approved: periodApproved,
                    disbursed: periodDisbursed,
                    targetAchievement: targetAchievementValue,
                    campaignsAssigned: campaignsAssignedCount,
                    totalLeadsAssigned: totalLeadsAssignedCount,
                    leadsCalled: periodDialedLeads.length,
                    yetToCall: Math.max(0, totalLeadsAssignedCount - periodDialedLeads.length),
                    progressPct: targetAchievementValue
                },
                matrices,
                matchedEntriesByMetric,
                campaignsList: registeredCampaignNames
            };
        }, { forceRefresh: isManualRefresh });
        const { matchedEntriesByMetric: _internalMatched, ...publicPayload } = basePayload;
        const responsePayload = {
            ...publicPayload,
            matrix: publicPayload.matrices[requestedMetric] || publicPayload.matrices['callsMade']
        };
        res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
        res.status(200).json(responsePayload);
    }
    catch (error) {
        console.error('Campaign matrix aggregation error:', error);
        res.status(500).json({ error: error.message || 'Failed to aggregate campaign report data' });
    }
});
// Exact Lead-Level Export for Daily/Monthly/Annual Campaign Matrix Reports
// Returns the EXACT deduplicated leads that make up any KPI card count (e.g. 50 Hot Leads -> exactly 50 rows).
router.get('/campaign-matrix/export-leads', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const nowMs = Date.now();
        const istNow = new Date(nowMs + 5.5 * 60 * 60 * 1000);
        const defaultMonth = String(istNow.getUTCMonth() + 1).padStart(2, '0');
        const defaultYear = String(istNow.getUTCFullYear());
        const istNowStr = `${defaultYear}-${defaultMonth}-${String(istNow.getUTCDate()).padStart(2, '0')}`;
        const { campaignName = 'ALL', month = defaultMonth, year = defaultYear, date, fromDate, toDate, startDate, endDate, period = 'daily', metric = 'hotLeads', userId = 'ALL', roleId = 'ALL', searchCaller = '' } = req.query;
        const rawFromDate = fromDate || startDate || date;
        const rawToDate = toDate || endDate || date;
        const fromDateStr = (typeof rawFromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawFromDate))
            ? rawFromDate
            : (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : istNowStr);
        const toDateStr = (typeof rawToDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawToDate))
            ? rawToDate
            : fromDateStr;
        const [startRangeStr, endRangeStr] = fromDateStr <= toDateStr
            ? [fromDateStr, toDateStr]
            : [toDateStr, fromDateStr];
        const metricKey = String(metric || 'hotLeads');
        const cacheKey = cache_1.CacheKeys.campaignMatrix(orgId, `${period}:${campaignName}:${month}:${year}:${startRangeStr}:${endRangeStr}:${userId}:${roleId}`);
        const isManualRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        // Ensure the exact same matrix payload is computed (reuses cached payload if fresh, or triggers exact same aggregation)
        let basePayload = isManualRefresh ? null : cache_1.serverCache.get(cacheKey);
        if (!basePayload || !basePayload.matchedEntriesByMetric) {
            // Internally invoke the /campaign-matrix handler logic by calling our own route logic cleanly via a sub-request
            // Fallback: execute identical query directly on the same cache key
            const mockRes = {
                statusCode: 200,
                headers: {},
                body: null,
                setHeader(k, v) { this.headers[k] = v; },
                status(code) { this.statusCode = code; return this; },
                json(data) { this.body = data; return this; }
            };
            const matrixLayer = router.stack.find((l) => l.route?.path === '/campaign-matrix');
            if (matrixLayer?.route?.stack?.[0]?.handle) {
                await matrixLayer.route.stack[0].handle(req, mockRes, () => { });
            }
            basePayload = cache_1.serverCache.get(cacheKey);
        }
        const allEntries = basePayload?.matchedEntriesByMetric?.[metricKey] || [];
        const searchTerm = String(searchCaller || '').trim().toLowerCase();
        const filteredEntries = searchTerm
            ? allEntries.filter((e) => e.callerName.toLowerCase().includes(searchTerm))
            : allEntries;
        // Deduplicate lead IDs preserving order
        const entryById = new Map();
        for (const e of filteredEntries) {
            if (!entryById.has(e.leadId)) {
                entryById.set(e.leadId, e);
            }
        }
        const leadIds = Array.from(entryById.keys());
        if (leadIds.length === 0) {
            res.status(200).json({
                metric: metricKey,
                period,
                selectedDate: basePayload?.selectedDate || (startRangeStr === endRangeStr ? startRangeStr : `${startRangeStr} to ${endRangeStr}`),
                fromDate: startRangeStr,
                toDate: endRangeStr,
                campaignName,
                totalMatched: 0,
                leads: []
            });
            return;
        }
        // Fetch exact full records by PK (fast indexed PK lookup, tenant-scoped)
        const rows = await (0, postgres_1.queryPg)(`SELECT
         r.id AS _id,
         r.created_at AS "createdAt",
         r.updated_at AS "updatedAt",
         r.created_by AS "createdBy",
         r.data,
         u.first_name AS "cbFirstName",
         u.last_name AS "cbLastName",
         u.email AS "cbEmail"
       FROM custom_records r
       LEFT JOIN users u ON u.id = r.created_by
       WHERE r.organization_id = $1 AND r.id = ANY($2::text[])
       ORDER BY r.created_at DESC`, [orgId, leadIds]);
        const seenReturned = new Set();
        const leads = [];
        for (const r of rows) {
            const rid = String(r._id);
            if (seenReturned.has(rid))
                continue;
            seenReturned.add(rid);
            const entry = entryById.get(rid);
            leads.push({
                _id: rid,
                id: rid,
                createdAt: r.createdAt,
                updatedAt: r.updatedAt,
                actionDate: entry?.actionDateStr || '',
                callerName: entry?.callerName || '',
                createdBy: r.createdBy
                    ? {
                        _id: r.createdBy,
                        firstName: r.cbFirstName,
                        lastName: r.cbLastName,
                        name: [r.cbFirstName, r.cbLastName].filter(Boolean).join(' ') || r.cbEmail || ''
                    }
                    : undefined,
                data: r.data || {}
            });
        }
        res.status(200).json({
            metric: metricKey,
            period,
            selectedDate: basePayload?.selectedDate || (startRangeStr === endRangeStr ? startRangeStr : `${startRangeStr} to ${endRangeStr}`),
            fromDate: startRangeStr,
            toDate: endRangeStr,
            campaignName,
            totalMatched: leads.length,
            leads
        });
    }
    catch (error) {
        console.error('Campaign matrix export leads error:', error);
        res.status(500).json({ error: error.message || 'Failed to export campaign matrix leads' });
    }
});
// =========================================================================
// REAL-TIME CRM FUNNEL ANALYTICS API (Comprehensive, Real Database Aggregated)
// =========================================================================
router.get('/funnel-analytics', async (req, res) => {
    try {
        const orgId = req.organizationId;
        if (!orgId) {
            res.status(400).json({ error: 'Organization ID missing' });
            return;
        }
        // 1. Resolve Indian Standard Time (IST UTC+5:30)
        const nowMs = Date.now();
        const istNow = new Date(nowMs + 5.5 * 60 * 60 * 1000);
        const curYear = istNow.getUTCFullYear();
        const curMonth = istNow.getUTCMonth(); // 0 to 11
        const curDate = istNow.getUTCDate();
        const istNowStr = `${curYear}-${String(curMonth + 1).padStart(2, '0')}-${String(curDate).padStart(2, '0')}`;
        const { period = 'daily', datePreset, date, month, year, startDate, endDate, campaign = 'ALL', agent = 'ALL', stage = 'ALL', refresh, search = '', page = '1', limit = '25' } = req.query;
        const funnelCacheKey = `funnel:${orgId}:${req.user?.id || 'anon'}:${req.user?.roleId || 'role'}:${JSON.stringify(req.query)}`;
        if (refresh !== 'true') {
            const cachedFunnel = cache_1.serverCache.get(funnelCacheKey);
            if (cachedFunnel) {
                res.setHeader('X-Cache', 'HIT');
                res.status(200).json(cachedFunnel);
                return;
            }
        }
        const isExport = req.query.export === 'true' || req.query.all === 'true';
        const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
        const limitNum = isExport ? 50000 : Math.max(1, Math.min(500, parseInt(String(limit), 10) || 25));
        // 2. Resolve Active Date Range & Comparison (Previous) Period Range
        let startRangeStr = istNowStr;
        let endRangeStr = istNowStr;
        let prevStartRangeStr = istNowStr;
        let prevEndRangeStr = istNowStr;
        let effectivePreset = String(datePreset || '').toLowerCase().trim();
        const formatDateStr = (d) => {
            return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        };
        if (effectivePreset === 'today' || (period === 'daily' && !effectivePreset && !startDate)) {
            effectivePreset = 'today';
            const targetDate = (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) ? String(date) : istNowStr;
            startRangeStr = targetDate;
            endRangeStr = targetDate;
            const [y, m, d] = targetDate.split('-').map(Number);
            const prevD = new Date(Date.UTC(y, m - 1, d - 1));
            prevStartRangeStr = formatDateStr(prevD);
            prevEndRangeStr = prevStartRangeStr;
        }
        else if (effectivePreset === 'yesterday') {
            const yesterday = new Date(Date.UTC(curYear, curMonth, curDate - 1));
            startRangeStr = formatDateStr(yesterday);
            endRangeStr = startRangeStr;
            const dayBefore = new Date(Date.UTC(curYear, curMonth, curDate - 2));
            prevStartRangeStr = formatDateStr(dayBefore);
            prevEndRangeStr = prevStartRangeStr;
        }
        else if (effectivePreset === 'this_week') {
            const dayOfWeek = istNow.getUTCDay(); // 0 is Sun, 1 is Mon...
            const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
            const monDate = new Date(Date.UTC(curYear, curMonth, curDate + diffToMon));
            startRangeStr = formatDateStr(monDate);
            endRangeStr = istNowStr;
            const prevMon = new Date(Date.UTC(curYear, curMonth, curDate + diffToMon - 7));
            const prevSun = new Date(Date.UTC(curYear, curMonth, curDate + diffToMon - 1));
            prevStartRangeStr = formatDateStr(prevMon);
            prevEndRangeStr = formatDateStr(prevSun);
        }
        else if (effectivePreset === 'this_month' || (period === 'monthly' && !effectivePreset && !startDate)) {
            effectivePreset = 'this_month';
            const targetMonth = month ? (parseInt(String(month), 10) - 1) : curMonth;
            const targetYear = year ? parseInt(String(year), 10) : curYear;
            const firstDay = new Date(Date.UTC(targetYear, targetMonth, 1));
            const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0));
            startRangeStr = formatDateStr(firstDay);
            endRangeStr = formatDateStr(lastDay);
            const prevMonthFirst = new Date(Date.UTC(targetYear, targetMonth - 1, 1));
            const prevMonthLast = new Date(Date.UTC(targetYear, targetMonth, 0));
            prevStartRangeStr = formatDateStr(prevMonthFirst);
            prevEndRangeStr = formatDateStr(prevMonthLast);
        }
        else if (effectivePreset === 'last_month') {
            const prevMonthFirst = new Date(Date.UTC(curYear, curMonth - 1, 1));
            const prevMonthLast = new Date(Date.UTC(curYear, curMonth, 0));
            startRangeStr = formatDateStr(prevMonthFirst);
            endRangeStr = formatDateStr(prevMonthLast);
            const monthBeforeFirst = new Date(Date.UTC(curYear, curMonth - 2, 1));
            const monthBeforeLast = new Date(Date.UTC(curYear, curMonth - 1, 0));
            prevStartRangeStr = formatDateStr(monthBeforeFirst);
            prevEndRangeStr = formatDateStr(monthBeforeLast);
        }
        else if (effectivePreset === 'this_year' || (period === 'annual' && !effectivePreset && !startDate)) {
            effectivePreset = 'this_year';
            const targetYear = year ? parseInt(String(year), 10) : curYear;
            startRangeStr = `${targetYear}-01-01`;
            endRangeStr = `${targetYear}-12-31`;
            prevStartRangeStr = `${targetYear - 1}-01-01`;
            prevEndRangeStr = `${targetYear - 1}-12-31`;
        }
        else if (effectivePreset === 'last_year') {
            const prevYear = curYear - 1;
            startRangeStr = `${prevYear}-01-01`;
            endRangeStr = `${prevYear}-12-31`;
            prevStartRangeStr = `${prevYear - 1}-01-01`;
            prevEndRangeStr = `${prevYear - 1}-12-31`;
        }
        else if (startDate && endDate) {
            effectivePreset = 'custom';
            startRangeStr = String(startDate);
            endRangeStr = String(endDate);
            const diffDays = Math.max(1, Math.round((new Date(endRangeStr).getTime() - new Date(startRangeStr).getTime()) / (24 * 3600 * 1000))) + 1;
            const s = new Date(startRangeStr);
            const prevEnd = new Date(s.getTime() - 24 * 3600 * 1000);
            const prevStart = new Date(prevEnd.getTime() - (diffDays - 1) * 24 * 3600 * 1000);
            prevStartRangeStr = formatDateStr(new Date(Date.UTC(prevStart.getUTCFullYear(), prevStart.getUTCMonth(), prevStart.getUTCDate())));
            prevEndRangeStr = formatDateStr(new Date(Date.UTC(prevEnd.getUTCFullYear(), prevEnd.getUTCMonth(), prevEnd.getUTCDate())));
        }
        // 3. Fetch Lead Module & Statuses from DB
        const [leadModule, campaignModule, dbStatusesRaw] = await Promise.all([
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaigns' }).lean(),
            Status_1.default.find({ organizationId: orgId }).sort({ order: 1 }).lean()
        ]);
        if (!leadModule) {
            res.status(404).json({ error: 'Leads module not found' });
            return;
        }
        const leadModId = leadModule._id || leadModule.id;
        const defaultStatusesFallback = [
            { name: 'HOT LEADS', color: '#EF4444', icon: 'Flame', isSuccess: false, isFinal: false, order: 1 },
            { name: 'WARM LEADS', color: '#F59E0B', icon: 'Sun', isSuccess: false, isFinal: false, order: 2 },
            { name: 'COOL LEAD', color: '#06B6D4', icon: 'Snowflake', isSuccess: false, isFinal: false, order: 3 },
            { name: 'DOCUMENT PENDING', color: '#14B8A6', icon: 'FileText', isSuccess: false, isFinal: false, order: 4 },
            { name: 'STATUS PENDING', color: '#F97316', icon: 'Clock', isSuccess: false, isFinal: false, order: 5 },
            { name: 'APPROVED', color: '#10B981', icon: 'CheckCircle', isSuccess: true, isFinal: false, order: 6 },
            { name: 'DISBUSED', color: '#059669', icon: 'Banknote', isSuccess: true, isFinal: true, order: 7 },
            { name: 'REJECTED', color: '#DC2626', icon: 'XOctagon', isSuccess: false, isFinal: true, order: 8 },
            { name: 'FOLLOWUP', color: '#3B82F6', icon: 'PhoneCall', isSuccess: false, isFinal: false, order: 9 },
            { name: 'DROPPED', color: '#E11D48', icon: 'ArrowDownCircle', isSuccess: false, isFinal: true, order: 10 }
        ];
        const dbStatuses = (dbStatusesRaw && dbStatusesRaw.length > 0) ? dbStatusesRaw : defaultStatusesFallback;
        const statusMap = new Map();
        dbStatuses.forEach((s) => {
            statusMap.set(s.name.toUpperCase().trim(), s);
        });
        const isLeadWon = (st) => {
            const clean = (st || '').toUpperCase().trim();
            const obj = statusMap.get(clean);
            if (obj && obj.isSuccess)
                return true;
            return /(APPROVED|DISBUSED|DISBURSED|WON|CLOSED WON)/i.test(clean);
        };
        const isLeadLost = (st) => {
            const clean = (st || '').toUpperCase().trim();
            const obj = statusMap.get(clean);
            if (obj && obj.isFinal && !obj.isSuccess)
                return true;
            return /(REJECTED|DROPPED|LOST|DEAD|CLOSED FINAL|CLOSED LOST|NOT INTERESTED)/i.test(clean);
        };
        // 4. Query Registered Campaigns for Filter Dropdown
        let registeredCampaigns = [];
        if (campaignModule) {
            const campRows = await (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(data->>'campaignName', data->>'name', '') as name 
         FROM custom_records 
         WHERE organization_id = $1 AND module_id = $2`, [orgId, campaignModule._id || campaignModule.id]);
            registeredCampaigns = campRows.map((r) => (r.name || '').trim()).filter(Boolean);
        }
        // 5. Query Leads for Current Selected Date Range using index-scanable TIMESTAMPTZ bounds (uses idx_cr_org_mod_created!)
        const istRangeToUtcBounds = (startStr, endStr) => {
            const startIso = `${startStr}T00:00:00+05:30`;
            const endDateObj = new Date(`${endStr}T00:00:00Z`);
            endDateObj.setUTCDate(endDateObj.getUTCDate() + 1);
            const nextDayStr = endDateObj.toISOString().slice(0, 10);
            const endExclusiveIso = `${nextDayStr}T00:00:00+05:30`;
            return [startIso, endExclusiveIso];
        };
        const [curStartBound, curEndBound] = istRangeToUtcBounds(startRangeStr, endRangeStr);
        let whereClause = `WHERE organization_id = $1 AND module_id = $2`;
        const params = [orgId, leadModId, curStartBound, curEndBound];
        whereClause += ` AND created_at >= $3::timestamptz AND created_at < $4::timestamptz`;
        let pIdx = 5;
        if (campaign && campaign !== 'ALL') {
            params.push(String(campaign).toLowerCase().trim());
            whereClause += ` AND (lower(COALESCE(data->>'campaign', data->>'campaignName', '')) = $${pIdx})`;
            pIdx++;
        }
        if (agent && agent !== 'ALL') {
            params.push(String(agent).toLowerCase().trim());
            whereClause += ` AND (
        lower(COALESCE(data->>'assignedTo', '')) = $${pIdx} OR 
        lower(COALESCE(data->>'assignedToName', '')) = $${pIdx} OR 
        lower(COALESCE(data->>'source', '')) = $${pIdx} OR 
        lower(COALESCE(data->>'creatorName', '')) = $${pIdx} OR 
        lower(COALESCE(data->>'telecaller', '')) = $${pIdx}
      )`;
            pIdx++;
        }
        // Non-admin user RBAC isolation
        const authUser = req.user;
        if (authUser) {
            let roleName = '';
            if (authUser.role?.name) {
                roleName = authUser.role.name;
            }
            else if (authUser.roleId) {
                const rDoc = await Role_1.default.findById(authUser.roleId).lean();
                if (rDoc)
                    roleName = rDoc.name || '';
            }
            if (roleName && !['super admin', 'admin', 'administrator', 'director', 'general manager'].includes(roleName.toLowerCase())) {
                const userFullName = [authUser.firstName, authUser.lastName].filter(Boolean).join(' ') || authUser.name || authUser.email?.split('@')[0] || '';
                params.push(String(authUser.id));
                params.push(userFullName.toLowerCase());
                whereClause += ` AND (
          data->>'assignedTo' = $${pIdx} OR 
          lower(COALESCE(data->>'assignedToName', '')) = $${pIdx + 1} OR 
          lower(COALESCE(data->>'source', '')) = $${pIdx + 1} OR 
          lower(COALESCE(data->>'creatorName', '')) = $${pIdx + 1} OR 
          created_by = $${pIdx}
        )`;
                pIdx += 2;
            }
        }
        const leadRows = await (0, postgres_1.queryPg)(`SELECT 
         id as _id,
         created_at as "createdAt",
         updated_at as "updatedAt",
         (created_at AT TIME ZONE 'Asia/Kolkata')::date as "leadDate",
         to_char(created_at AT TIME ZONE 'Asia/Kolkata', 'HH24:00') as "leadHour",
         data->>'leadNo' as "leadNo",
         COALESCE(data->>'customerName', data->>'fullName', trim(concat(COALESCE(data->>'firstName',''), ' ', COALESCE(data->>'lastName','')))) as "customerName",
         COALESCE(data->>'company', data->>'companyName', data->>'firmName') as "companyName",
         COALESCE(data->>'phone', data->>'mobile', data->>'contactNumber') as "mobile",
         COALESCE(data->>'email', data->>'eMail') as "email",
         COALESCE(data->>'status', data->>'dialStatus', 'HOT LEADS') as "status",
         COALESCE(data->>'loanType', data->>'product', '') as "loanType",
         COALESCE(data->>'loanAmount', data->>'budget', data->>'amount', '') as "loanAmount",
         COALESCE(data->>'businessPartner', data->>'bankPartner', data->>'bank', '') as "bankPartner",
         COALESCE(data->>'assignedToName', data->>'assignedTo', data->>'telecaller', '') as "assignedTo",
         COALESCE(data->>'source', data->>'creatorName', data->>'createdByName', '') as "source",
         COALESCE(data->>'followUpDate', data->>'followupDate', '') as "followUpDate",
         COALESCE(data->>'campaign', data->>'campaignName', '') as "campaignName"
       FROM custom_records
       ${whereClause}
       ORDER BY created_at DESC`, params);
        // 6. Query Previous Period for Real Historical Comparisons using index-scanable TIMESTAMPTZ bounds
        const [prevStartBound, prevEndBound] = istRangeToUtcBounds(prevStartRangeStr, prevEndRangeStr);
        let prevWhereClause = `WHERE organization_id = $1 AND module_id = $2`;
        const prevParams = [orgId, leadModId, prevStartBound, prevEndBound];
        prevWhereClause += ` AND created_at >= $3::timestamptz AND created_at < $4::timestamptz`;
        let prevPIdx = 5;
        if (campaign && campaign !== 'ALL') {
            prevParams.push(String(campaign).toLowerCase().trim());
            prevWhereClause += ` AND (lower(COALESCE(data->>'campaign', data->>'campaignName', '')) = $${prevPIdx})`;
            prevPIdx++;
        }
        if (agent && agent !== 'ALL') {
            prevParams.push(String(agent).toLowerCase().trim());
            prevWhereClause += ` AND (
        lower(COALESCE(data->>'assignedTo', '')) = $${prevPIdx} OR 
        lower(COALESCE(data->>'assignedToName', '')) = $${prevPIdx} OR 
        lower(COALESCE(data->>'source', '')) = $${prevPIdx} OR 
        lower(COALESCE(data->>'creatorName', '')) = $${prevPIdx} OR 
        lower(COALESCE(data->>'telecaller', '')) = $${prevPIdx}
      )`;
            prevPIdx++;
        }
        const prevRows = await (0, postgres_1.queryPg)(`SELECT id, COALESCE(data->>'status', data->>'dialStatus', '') as status 
       FROM custom_records 
       ${prevWhereClause}`, prevParams);
        // 7. Aggregate Summary Metrics
        const totalLeads = leadRows.length;
        let convertedLeads = 0;
        let lostLeads = 0;
        const stageCountMap = {};
        leadRows.forEach((r) => {
            const st = (r.status || 'HOT LEADS').toUpperCase().trim();
            stageCountMap[st] = (stageCountMap[st] || 0) + 1;
            if (isLeadWon(st)) {
                convertedLeads++;
            }
            else if (isLeadLost(st)) {
                lostLeads++;
            }
        });
        const activeLeads = Math.max(0, totalLeads - convertedLeads - lostLeads);
        const overallConversionRate = totalLeads > 0 ? Number(((convertedLeads / totalLeads) * 100).toFixed(1)) : 0;
        const prevTotalLeads = prevRows.length;
        let prevConvertedLeads = 0;
        prevRows.forEach((r) => {
            if (isLeadWon(r.status))
                prevConvertedLeads++;
        });
        const prevConversionRate = prevTotalLeads > 0 ? Number(((prevConvertedLeads / prevTotalLeads) * 100).toFixed(1)) : 0;
        const leadGrowthPct = prevTotalLeads > 0
            ? Number((((totalLeads - prevTotalLeads) / prevTotalLeads) * 100).toFixed(1))
            : (totalLeads > 0 ? 100 : 0);
        const conversionRateDiff = Number((overallConversionRate - prevConversionRate).toFixed(1));
        // 8. Pipeline Stages Computation (Funnel)
        const funnelStages = dbStatuses.map((stObj, idx) => {
            const stName = stObj.name.toUpperCase().trim();
            const count = stageCountMap[stName] || 0;
            const pctOfTotal = totalLeads > 0 ? Number(((count / totalLeads) * 100).toFixed(1)) : 0;
            let progressionRate = 100;
            if (idx > 0) {
                const prevCount = stageCountMap[dbStatuses[idx - 1].name.toUpperCase().trim()] || 0;
                progressionRate = prevCount > 0 ? Number(Math.min(100, (count / prevCount) * 100).toFixed(1)) : (count > 0 ? 100 : 0);
            }
            const dropOffRate = Number((100 - progressionRate).toFixed(1));
            return {
                id: stObj._id || stObj.id || `stage-${idx}`,
                name: stObj.name,
                color: stObj.color || '#3B82F6',
                icon: stObj.icon || 'Filter',
                order: stObj.order || idx + 1,
                count,
                percentage: pctOfTotal,
                progressionRate,
                dropOffRate,
                isSuccess: Boolean(stObj.isSuccess),
                isFinal: Boolean(stObj.isFinal)
            };
        });
        // 9. Stage Distribution Breakdown (for Charts)
        const stageDistribution = funnelStages
            .filter((s) => s.count > 0)
            .map((s) => ({
            name: s.name,
            count: s.count,
            color: s.color,
            percentage: s.percentage
        }));
        // 10. Time-Series Trends Data
        let trends = [];
        if (period === 'daily' || effectivePreset === 'today' || effectivePreset === 'yesterday') {
            const hours = ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00'];
            const hourMap = {};
            hours.forEach(h => { hourMap[h] = { leads: 0, converted: 0, lost: 0 }; });
            leadRows.forEach((r) => {
                const h = r.leadHour || '10:00';
                if (!hourMap[h]) {
                    hourMap[h] = { leads: 0, converted: 0, lost: 0 };
                }
                hourMap[h].leads++;
                if (isLeadWon(r.status))
                    hourMap[h].converted++;
                if (isLeadLost(r.status))
                    hourMap[h].lost++;
            });
            trends = Object.keys(hourMap).sort().map(h => ({
                label: h,
                Total: hourMap[h].leads,
                Converted: hourMap[h].converted,
                Lost: hourMap[h].lost
            }));
        }
        else if (period === 'annual' || effectivePreset === 'this_year' || effectivePreset === 'last_year') {
            const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
            const monthMap = {};
            for (let i = 0; i < 12; i++)
                monthMap[i] = { leads: 0, converted: 0, lost: 0 };
            leadRows.forEach((r) => {
                const d = new Date(r.createdAt);
                const istD = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
                const m = istD.getUTCMonth();
                monthMap[m].leads++;
                if (isLeadWon(r.status))
                    monthMap[m].converted++;
                if (isLeadLost(r.status))
                    monthMap[m].lost++;
            });
            trends = monthNames.map((name, idx) => ({
                label: name,
                Total: monthMap[idx].leads,
                Converted: monthMap[idx].converted,
                Lost: monthMap[idx].lost
            }));
        }
        else {
            const dateMap = {};
            leadRows.forEach((r) => {
                const d = r.leadDate || formatDateStr(new Date(r.createdAt));
                if (!dateMap[d]) {
                    dateMap[d] = { leads: 0, converted: 0, lost: 0 };
                }
                dateMap[d].leads++;
                if (isLeadWon(r.status))
                    dateMap[d].converted++;
                if (isLeadLost(r.status))
                    dateMap[d].lost++;
            });
            trends = Object.keys(dateMap).sort().map(d => {
                const parts = String(d).split('-');
                const shortLabel = parts.length === 3 ? `${parts[2]}/${parts[1]}` : String(d);
                return {
                    label: shortLabel,
                    date: d,
                    Total: dateMap[d].leads,
                    Converted: dateMap[d].converted,
                    Lost: dateMap[d].lost
                };
            });
        }
        // 11. Drill-down Stage Leads Filtering & Pagination
        let filteredDrilldown = leadRows;
        if (stage && stage !== 'ALL') {
            const stageClean = String(stage).toUpperCase().trim();
            filteredDrilldown = filteredDrilldown.filter((r) => (r.status || '').toUpperCase().trim() === stageClean);
        }
        if (search && String(search).trim()) {
            const q = String(search).toLowerCase().trim();
            filteredDrilldown = filteredDrilldown.filter((r) => {
                return ((r.customerName || '').toLowerCase().includes(q) ||
                    (r.companyName || '').toLowerCase().includes(q) ||
                    (r.mobile || '').toLowerCase().includes(q) ||
                    (r.email || '').toLowerCase().includes(q) ||
                    (r.leadNo || '').toLowerCase().includes(q) ||
                    (r.assignedTo || '').toLowerCase().includes(q) ||
                    (r.bankPartner || '').toLowerCase().includes(q) ||
                    (r.loanType || '').toLowerCase().includes(q));
            });
        }
        const totalDrilldownCount = filteredDrilldown.length;
        const totalPages = Math.ceil(totalDrilldownCount / limitNum) || 1;
        const pagedLeads = filteredDrilldown.slice((pageNum - 1) * limitNum, pageNum * limitNum);
        const responsePayload = {
            period,
            datePreset: effectivePreset,
            dateRange: {
                startDate: startRangeStr,
                endDate: endRangeStr,
                formatted: startRangeStr === endRangeStr ? startRangeStr : `${startRangeStr} to ${endRangeStr}`
            },
            previousDateRange: {
                startDate: prevStartRangeStr,
                endDate: prevEndRangeStr,
                formatted: prevStartRangeStr === prevEndRangeStr ? prevStartRangeStr : `${prevStartRangeStr} to ${prevEndRangeStr}`
            },
            summary: {
                totalLeads,
                newLeads: totalLeads,
                activeLeads,
                convertedLeads,
                lostLeads,
                overallConversionRate,
                comparison: {
                    previousTotalLeads: prevTotalLeads,
                    previousConvertedLeads: prevConvertedLeads,
                    previousConversionRate: prevConversionRate,
                    leadGrowthPct,
                    conversionRateDiff
                }
            },
            funnelStages,
            stageDistribution,
            trends,
            campaignsList: registeredCampaigns,
            drilldown: {
                total: totalDrilldownCount,
                page: pageNum,
                limit: limitNum,
                totalPages,
                selectedStage: stage,
                leads: pagedLeads
            }
        };
        cache_1.serverCache.set(funnelCacheKey, responsePayload, 60);
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json(responsePayload);
    }
    catch (error) {
        console.error('Funnel analytics aggregation error:', error);
        res.status(500).json({ error: error.message || 'Failed to aggregate funnel analytics data' });
    }
});
// Live Telecaller Performance Report (Real Database Aggregation across Leads, Assignments & Dialing Statuses)
router.get('/telecaller-performance', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const { month = 'ALL', year = '2026', campaign = 'ALL', role = 'ALL', agent = 'ALL', refresh } = req.query;
        const telePerfCacheKey = `teleperf:${orgId}:${req.user?.id || 'anon'}:${req.user?.roleId || 'role'}:${JSON.stringify(req.query)}`;
        if (refresh !== 'true') {
            const cachedPerf = cache_1.serverCache.get(telePerfCacheKey);
            if (cachedPerf) {
                res.setHeader('X-Cache', 'HIT');
                res.status(200).json(cachedPerf);
                return;
            }
        }
        // 1. Fetch Users, Roles, and Modules in Parallel
        const [users, roles, leadModule, assignModule, campModule] = await Promise.all([
            User_1.default.find({ organizationId: orgId }).select('_id id firstName lastName name email roleId').lean(),
            Role_1.default.find({ organizationId: orgId }).select('_id id name').lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaignassignments' }).lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaigns' }).lean()
        ]);
        const roleMap = new Map();
        roles.forEach((r) => {
            roleMap.set(String(r._id || r.id), r.name);
        });
        // 2. Fetch distinct campaigns from campaigns module
        let registeredCampaigns = [];
        if (campModule) {
            const campRows = await (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(data->>'campaignName', data->>'name', '') as name 
         FROM custom_records 
         WHERE organization_id = $1 AND module_id = $2`, [orgId, campModule._id || campModule.id]);
            registeredCampaigns = campRows.map((r) => (r.name || '').trim()).filter(Boolean);
        }
        if (!leadModule) {
            res.status(200).json({
                summary: { totalActiveTelecallers: 0, totalCallsConnected: 0, totalAssignedLeads: 0, totalFollowups: 0, connectionRate: 0 },
                agents: [],
                campaignsList: registeredCampaigns,
                rolesList: roles.map((r) => r.name)
            });
            return;
        }
        const leadModId = leadModule._id || leadModule.id;
        // 3. Build Leads SQL Query with Month, Year, and Campaign filters
        let leadWhere = `WHERE organization_id = $1 AND module_id = $2`;
        const leadParams = [orgId, leadModId];
        let pIdx = 3;
        if (campaign && campaign !== 'ALL') {
            const camps = Array.isArray(campaign) ? campaign : [campaign];
            const validCamps = camps.map(c => String(c).toLowerCase().trim()).filter(c => c && c !== 'all');
            if (validCamps.length > 0) {
                leadParams.push(validCamps);
                leadWhere += ` AND lower(COALESCE(data->>'campaign', data->>'campaignName', '')) = ANY($${pIdx}::text[])`;
                pIdx++;
            }
        }
        if (year && year !== 'ALL') {
            const targetYear = parseInt(String(year), 10);
            if (!isNaN(targetYear)) {
                leadParams.push(targetYear);
                leadWhere += ` AND (EXTRACT(YEAR FROM (created_at AT TIME ZONE 'Asia/Kolkata')) = $${pIdx} OR EXTRACT(YEAR FROM (updated_at AT TIME ZONE 'Asia/Kolkata')) = $${pIdx})`;
                pIdx++;
            }
        }
        if (month && month !== 'ALL') {
            const monthNames = [
                'january', 'february', 'march', 'april', 'may', 'june',
                'july', 'august', 'september', 'october', 'november', 'december'
            ];
            const monthsArr = Array.isArray(month) ? month : [month];
            const monthIndices = [];
            monthsArr.forEach(m => {
                const str = String(m).toLowerCase().trim();
                const num = parseInt(str, 10);
                if (!isNaN(num) && num >= 1 && num <= 12) {
                    monthIndices.push(num);
                }
                else {
                    const idx = monthNames.indexOf(str);
                    if (idx !== -1)
                        monthIndices.push(idx + 1);
                }
            });
            if (monthIndices.length > 0) {
                leadParams.push(monthIndices);
                leadWhere += ` AND (EXTRACT(MONTH FROM (created_at AT TIME ZONE 'Asia/Kolkata')) = ANY($${pIdx}::int[]) OR EXTRACT(MONTH FROM (updated_at AT TIME ZONE 'Asia/Kolkata')) = ANY($${pIdx}::int[]))`;
                pIdx++;
            }
        }
        // Fast indexed query
        const leadRows = await (0, postgres_1.queryPg)(`SELECT 
         id,
         created_by as "createdBy",
         COALESCE(data->>'status', data->>'dialStatus', '') as status,
         COALESCE(data->>'dialStatus', '') as "dialStatus",
         COALESCE(data->>'dialedAt', '') as "dialedAt",
         COALESCE(data->>'callAttempts', '0') as "callAttempts",
         COALESCE(data->>'isLeadCreated', 'false') as "isLeadCreated",
         COALESCE(data->>'leadCreated', 'false') as "leadCreated",
         COALESCE(data->>'assignedTo', '') as "assignedTo",
         COALESCE(data->>'assignedToName', '') as "assignedToName",
         COALESCE(data->>'telecaller', '') as telecaller,
         COALESCE(data->>'source', '') as source,
         COALESCE(data->>'creatorName', '') as "creatorName",
         COALESCE(data->>'createdByName', '') as "createdByName",
         COALESCE(data->>'dialedBy', '') as "dialedBy",
         COALESCE(data->>'callerName', '') as "callerName",
         COALESCE(data->>'followUpDate', data->>'followupDate', data->>'followup_date', '') as "followupDate",
         COALESCE(data->>'campaign', data->>'campaignName', '') as campaign
       FROM custom_records 
       ${leadWhere}`, leadParams);
        // 4. Query Assignments
        let assignRows = [];
        if (assignModule) {
            const assignModId = assignModule._id || assignModule.id;
            let assignWhere = `WHERE organization_id = $1 AND module_id = $2`;
            const assignParams = [orgId, assignModId];
            if (campaign && campaign !== 'ALL') {
                const camps = Array.isArray(campaign) ? campaign : [campaign];
                const validCamps = camps.map(c => String(c).toLowerCase().trim()).filter(c => c && c !== 'all');
                if (validCamps.length > 0) {
                    assignParams.push(validCamps);
                    assignWhere += ` AND lower(COALESCE(data->>'campaign', data->>'campaignName', '')) = ANY($3::text[])`;
                }
            }
            assignRows = await (0, postgres_1.queryPg)(`SELECT 
           id,
           COALESCE(data->>'assignedTo', '') as "assignedTo",
           COALESCE(data->>'telecaller', '') as telecaller,
           COALESCE(data->>'campaign', data->>'campaignName', '') as campaign
         FROM custom_records
         ${assignWhere}`, assignParams);
        }
        // 5. Build Aggregation Map for each User
        const UNCALLED_PERF_STATUSES = new Set([
            '', 'NEW', 'YET TO CALL', 'YET TO DIAL', 'NOT CALLED', 'NOT DIALED', 'UNASSIGNED', 'NULL', 'UNDEFINED'
        ]);
        const isConnectedLead = (r) => {
            if (r.dialedAt)
                return true;
            if (Number(r.callAttempts || 0) > 0)
                return true;
            if (r.isLeadCreated === true || r.isLeadCreated === 'true' || r.leadCreated === true || r.leadCreated === 'true')
                return true;
            const s = (r.status || '').toUpperCase().trim();
            const ds = (r.dialStatus || '').toUpperCase().trim();
            if (s && !UNCALLED_PERF_STATUSES.has(s))
                return true;
            if (ds && !UNCALLED_PERF_STATUSES.has(ds))
                return true;
            return false;
        };
        // Build canonical token lookup so each dialed/created lead credits its primary creator/dialer once
        const perfUserLookup = new Map();
        const perfCampaignSet = new Set(registeredCampaigns.map((c) => c.toLowerCase().trim()).filter(Boolean));
        users.forEach((u) => {
            const uId = String(u._id || u.id);
            const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.name || u.email?.split('@')[0] || 'Agent';
            perfUserLookup.set(uId.toLowerCase(), uId);
            if (u.email)
                perfUserLookup.set(u.email.toLowerCase().trim(), uId);
            if (fullName)
                perfUserLookup.set(fullName.toLowerCase().trim(), uId);
        });
        const resolvePerfOwnerId = (r) => {
            const campLower = String(r.campaign || '').toLowerCase().trim();
            const cands = [r.dialedBy, r.callerName, r.source, r.creatorName, r.createdByName, r.createdBy, r.telecaller, r.assignedToName, r.assignedTo];
            let superAdminFallback = null;
            for (const c of cands) {
                if (!c)
                    continue;
                const lower = String(c).toLowerCase().trim();
                if (!lower || ['unassigned', 'n/a', 'null', 'excel import', 'system', 'undefined', 'telecaller', 'ink crm', 'direct'].includes(lower))
                    continue;
                if (perfCampaignSet.has(lower) || (campLower && lower === campLower))
                    continue;
                const matchedId = perfUserLookup.get(lower);
                if (matchedId) {
                    const matchedUser = users.find((u) => String(u._id || u.id) === matchedId);
                    const matchedName = matchedUser ? [matchedUser.firstName, matchedUser.lastName].filter(Boolean).join(' ').trim().toLowerCase() : '';
                    if (matchedName === 'super admin') {
                        if (!superAdminFallback)
                            superAdminFallback = matchedId;
                        continue;
                    }
                    return matchedId;
                }
            }
            return superAdminFallback;
        };
        const leadsByOwnerId = new Map();
        users.forEach((u) => leadsByOwnerId.set(String(u._id || u.id), []));
        leadRows.forEach((r) => {
            const ownerId = resolvePerfOwnerId(r);
            if (ownerId && leadsByOwnerId.has(ownerId)) {
                leadsByOwnerId.get(ownerId).push(r);
            }
        });
        // Prepare User List
        const agentStatsList = users.map((u) => {
            const uId = String(u._id || u.id);
            const fullName = [u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.name || u.email?.split('@')[0] || 'Agent';
            const uEmail = (u.email || '').toLowerCase().trim();
            const roleName = (u.roleId ? roleMap.get(String(u.roleId)) : '') || u.role?.name || u.role || 'Telecaller';
            const userLeads = leadsByOwnerId.get(uId) || [];
            // Match assignments to user
            const userAssignments = assignRows.filter((r) => {
                const assId = String(r.assignedTo || '').trim();
                const telName = String(r.telecaller || '').toLowerCase().trim();
                const nameLower = fullName.toLowerCase();
                return assId === uId || (uEmail && assId.toLowerCase() === uEmail) || telName === nameLower;
            });
            const assignedLeadsCount = Math.max(userLeads.length, userAssignments.length);
            const callsConnectedCount = userLeads.filter((r) => isConnectedLead(r)).length;
            const followupsScheduledCount = userLeads.filter((r) => {
                const f = String(r.followupDate || '').trim();
                return f && f !== 'null' && f !== 'undefined' && f !== '-' && f !== '—' && f !== 'N/A';
            }).length;
            const connectionRate = assignedLeadsCount > 0
                ? Math.round((callsConnectedCount / assignedLeadsCount) * 100)
                : (callsConnectedCount > 0 ? 100 : 0);
            return {
                id: uId,
                _id: uId,
                name: fullName,
                email: u.email || `${fullName.toLowerCase().replace(/\s+/g, '')}@inkcrm.com`,
                role: roleName,
                assigned: assignedLeadsCount,
                connected: callsConnectedCount,
                followups: followupsScheduledCount,
                connectionRate
            };
        });
        // Filter by Role or Agent if requested
        let filteredAgents = agentStatsList;
        if (role && role !== 'ALL') {
            const rolesArr = Array.isArray(role) ? role : [role];
            const validRoles = rolesArr.map((r) => String(r).toLowerCase().trim()).filter((r) => r && r !== 'all');
            if (validRoles.length > 0) {
                filteredAgents = filteredAgents.filter((ag) => validRoles.includes(ag.role.toLowerCase()));
            }
        }
        if (agent && agent !== 'ALL') {
            const agentsArr = Array.isArray(agent) ? agent : [agent];
            const validAgents = agentsArr.map((a) => String(a).toLowerCase().trim()).filter((a) => a && a !== 'all');
            if (validAgents.length > 0) {
                filteredAgents = filteredAgents.filter((ag) => validAgents.includes(ag.name.toLowerCase()));
            }
        }
        // Sort by connected desc, then assigned desc
        filteredAgents.sort((a, b) => b.connected - a.connected || b.assigned - a.assigned);
        // Compute Summary KPIs
        const totalActiveTelecallers = filteredAgents.length;
        const totalAssignedLeads = filteredAgents.reduce((sum, a) => sum + a.assigned, 0);
        const totalCallsConnected = filteredAgents.reduce((sum, a) => sum + a.connected, 0);
        const totalFollowups = filteredAgents.reduce((sum, a) => sum + a.followups, 0);
        const avgConnectionRate = totalAssignedLeads > 0
            ? Math.round((totalCallsConnected / totalAssignedLeads) * 100)
            : 0;
        const telePerfPayload = {
            summary: {
                totalActiveTelecallers,
                totalCallsConnected,
                totalAssignedLeads,
                totalFollowups,
                connectionRate: avgConnectionRate
            },
            agents: filteredAgents,
            allAgentNames: agentStatsList.map((a) => a.name).filter(Boolean),
            campaignsList: registeredCampaigns,
            rolesList: Array.from(new Set(roles.map((r) => r.name).filter(Boolean)))
        };
        cache_1.serverCache.set(telePerfCacheKey, telePerfPayload, 60);
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json(telePerfPayload);
    }
    catch (error) {
        console.error('Telecaller performance aggregation error:', error);
        res.status(500).json({ error: error.message || 'Failed to aggregate telecaller performance' });
    }
});
// High-Scale Lead Reports API (Full SQL Aggregation across all leads + Paginated Table + On-demand Full Export)
router.get('/lead-reports', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const isExport = String(req.query.export || '').toLowerCase() === 'true';
        const isManualRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const pageNum = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
        const limitNum = Math.max(10, Math.min(500, parseInt(String(req.query.limit || '100'), 10) || 100));
        const kpiCard = String(req.query.kpiCard || 'ALL LEADS').trim().toUpperCase();
        const parseMultiParam = (val) => {
            if (!val)
                return [];
            const arr = Array.isArray(val) ? val : String(val).split(',');
            return arr.map((s) => String(s).trim()).filter(Boolean);
        };
        const selectedMonths = parseMultiParam(req.query.months);
        const selectedYears = parseMultiParam(req.query.years);
        const selectedCampaigns = parseMultiParam(req.query.campaigns);
        const selectedStatuses = parseMultiParam(req.query.statuses);
        const selectedLoanTypes = parseMultiParam(req.query.loanTypes);
        const rawFromDate = typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate.trim()) ? req.query.fromDate.trim() : '';
        const rawToDate = typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate.trim()) ? req.query.toDate.trim() : '';
        const [fromDateStr, toDateStr] = (rawFromDate && rawToDate && rawFromDate > rawToDate)
            ? [rawToDate, rawFromDate]
            : [rawFromDate, rawToDate];
        const userScopeKey = req.user?.id ? `${req.user.id}:${req.user.roleId || 'role'}` : 'anon';
        const cacheKey = cache_1.CacheKeys.leadReports(orgId, JSON.stringify({ userScopeKey, pageNum, limitNum, kpiCard, selectedMonths, selectedYears, selectedCampaigns, selectedStatuses, selectedLoanTypes, fromDateStr, toDateStr }));
        if (!isExport && !isManualRefresh) {
            const cached = cache_1.serverCache.get(cacheKey);
            if (cached) {
                res.setHeader('X-Cache', 'HIT');
                res.status(200).json(cached);
                return;
            }
        }
        const [leadModule, campModule, prodModule, statusDocs, realLeadStatuses, visibility] = await Promise.all([
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' }).lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaigns' }).lean(),
            ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'products' }).lean(),
            Status_1.default.find({ organizationId: orgId }).sort({ order: 1 }).select('name').lean(),
            (0, leadStatusHelper_1.getRealLeadStatuses)(orgId),
            hierarchy_1.HierarchyService.getVisibilityScope(req.user, orgId)
        ]);
        const statusesList = Array.from(new Set((statusDocs || []).map((s) => String(s.name || '').trim().toUpperCase()).filter(Boolean)));
        if (!leadModule) {
            res.status(200).json({
                summary: { totalLeads: 0, filteredTotal: 0, pipelineValue: 0, cardCounts: { 'ALL LEADS': 0 } },
                pagination: { page: 1, limit: limitNum, total: 0, totalPages: 1 },
                leads: [],
                campaignsList: [],
                statusesList,
                loanTypesList: []
            });
            return;
        }
        const leadModId = String(leadModule._id || leadModule.id);
        // Allowed lowercase statuses matching Dashboard's getRealLeadStatuses minus RAW_CAMPAIGN_DISPOSITIONS
        const allowedStatusLowerSet = new Set();
        realLeadStatuses.forEach((s) => {
            const upper = String(s || '').trim().toUpperCase();
            const stripped = upper.replace(/\s+LEADS?$/i, '').trim();
            if (!upper || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(upper) || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(stripped) || upper === 'NEW' || upper === 'NEWS') {
                return;
            }
            allowedStatusLowerSet.add(upper.toLowerCase());
        });
        const allowedStatusLowerArr = Array.from(allowedStatusLowerSet);
        // Canonicalize status identically to dashboardRoutes.ts so card counts match Dashboard 1:1
        const canonicalizeLeadStatus = (raw) => {
            const upper = raw.trim().toUpperCase();
            if (upper === 'HOT' || upper === 'HOT LEAD' || upper === 'HOT LEADS')
                return 'HOT LEADS';
            if (upper === 'WARM' || upper === 'WARM LEAD' || upper === 'WARM LEADS' || upper === 'DEMO')
                return 'WARM LEADS';
            if (upper === 'DEMO LEAD' || upper === 'DEMO LEADS')
                return 'DEMO LEADS';
            if (upper === 'COOL' || upper === 'COOL LEAD' || upper === 'COOL LEADS')
                return 'COOL LEAD';
            if (upper === 'CEDIL PENDING' || upper === 'CEBIL PENDING' || upper === 'CIBIL PENDING' || upper === 'CEDIL' || upper === 'CEBIL' || upper === 'CIBIL')
                return 'CEBIL PENDING';
            if (upper === 'DOCUMENT PENDING' || upper === 'DOCUMENTS PENDING' || upper === 'DOCS PENDING')
                return 'DOCUMENT PENDING';
            if (upper === 'STATUS PENDING' || upper === 'APPROVAL PENDING' || upper === 'APPROVALS PENDING')
                return 'STATUS PENDING';
            if (upper === 'APPROVED' || upper === 'APPROVED BUT NOT DISBUSE' || upper === 'APPROVED BUT NOT DISBURSED' || upper === 'APPROVED BUT NOT DISBURSE')
                return 'APPROVED';
            if (upper === 'DISBUSED' || upper === 'DISBURSED' || upper === 'DISBURSED PENDING')
                return 'DISBUSED';
            if (upper === 'REJECTED' || upper === 'REJECT' || upper === 'REJECT PENDING')
                return 'REJECTED';
            if (upper === 'FOLLOWUP' || upper === 'FOLLOW-UP' || upper === 'FOLLOW UP')
                return 'FOLLOWUP';
            if (upper === 'DROPPED' || upper === 'DROP' || upper === 'DEAD LEADS' || upper === 'CLOSED')
                return 'DROPPED';
            if (upper === 'PENDING')
                return 'PENDING';
            if (upper === 'GIVEN LOGIN' || upper === 'LOGIN' || upper === 'LOGIN PENDING')
                return 'GIVEN LOGIN';
            if (upper === 'CALL BACK' || upper === 'CALLBACK')
                return 'CALL BACK';
            return upper;
        };
        const canonicalToCardLabel = (canonical) => {
            if (canonical === 'HOT LEADS')
                return 'HOT LEAD';
            if (canonical === 'WARM LEADS')
                return 'WARM LEAD';
            if (canonical === 'COOL LEAD')
                return 'COOL LEAD';
            if (canonical === 'CALL BACK')
                return 'CALL BACK';
            if (canonical === 'GIVEN LOGIN')
                return 'GIVEN LOGIN';
            if (canonical === 'CEBIL PENDING')
                return 'CIBIL PENDING';
            if (canonical === 'DOCUMENT PENDING')
                return 'DOCCUMENT PENDING';
            if (canonical === 'STATUS PENDING')
                return 'STATUS PENDING';
            if (canonical === 'APPROVED')
                return 'APPROVED';
            if (canonical === 'DISBUSED')
                return 'DISBURSED';
            if (canonical === 'REJECTED')
                return 'REJECT';
            if (canonical === 'FOLLOWUP')
                return 'FOLLOW-UP';
            if (canonical === 'DROPPED')
                return 'DROPPED';
            if (canonical === 'PENDING')
                return 'PENDING';
            if (canonical === 'DEMO LEADS')
                return 'DEMO LEADS';
            return canonical;
        };
        // Build shared SQL WHERE clause (uses idx_cr_org_mod_lower_trim_status + idx_cr_org_mod_created)
        const whereClauses = [
            `r.organization_id = $1`,
            `r.module_id = $2`,
            `LOWER(TRIM(r.data->>'status')) = ANY($3::text[])`
        ];
        const sqlParams = [orgId, leadModId, allowedStatusLowerArr];
        let pIdx = 4;
        if (fromDateStr) {
            whereClauses.push(`r.created_at >= $${pIdx}::timestamptz`);
            sqlParams.push(`${fromDateStr}T00:00:00+05:30`);
            pIdx++;
        }
        if (toDateStr) {
            const endObj = new Date(`${toDateStr}T00:00:00Z`);
            endObj.setUTCDate(endObj.getUTCDate() + 1);
            const nextDayIso = `${endObj.toISOString().slice(0, 10)}T00:00:00+05:30`;
            whereClauses.push(`r.created_at < $${pIdx}::timestamptz`);
            sqlParams.push(nextDayIso);
            pIdx++;
        }
        if (!visibility.isSuper) {
            whereClauses.push(`(
        r.created_by = ANY($${pIdx}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'assignedTo', ''))) = ANY($${pIdx + 1}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'telecaller', ''))) = ANY($${pIdx + 1}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'source', ''))) = ANY($${pIdx + 1}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'creatorName', ''))) = ANY($${pIdx + 1}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'createdByName', ''))) = ANY($${pIdx + 1}::text[]) OR
        LOWER(TRIM(COALESCE(r.data->>'dialedBy', ''))) = ANY($${pIdx + 1}::text[])
      )`);
            sqlParams.push(visibility.allowedUserIds, visibility.tokenArray);
            pIdx += 2;
        }
        if (selectedYears.length > 0) {
            const yearInts = selectedYears.map((y) => parseInt(y, 10)).filter((n) => !isNaN(n));
            if (yearInts.length > 0) {
                whereClauses.push(`EXTRACT(YEAR FROM (r.created_at AT TIME ZONE 'Asia/Kolkata')) = ANY($${pIdx}::int[])`);
                sqlParams.push(yearInts);
                pIdx++;
            }
        }
        if (selectedMonths.length > 0) {
            const monthNames = [
                'january', 'february', 'march', 'april', 'may', 'june',
                'july', 'august', 'september', 'october', 'november', 'december'
            ];
            const monthInts = [];
            selectedMonths.forEach((m) => {
                const idx = monthNames.indexOf(m.toLowerCase().trim());
                if (idx !== -1)
                    monthInts.push(idx + 1);
            });
            if (monthInts.length > 0) {
                whereClauses.push(`EXTRACT(MONTH FROM (r.created_at AT TIME ZONE 'Asia/Kolkata')) = ANY($${pIdx}::int[])`);
                sqlParams.push(monthInts);
                pIdx++;
            }
        }
        if (selectedCampaigns.length > 0) {
            // Exact case-insensitive campaign match so "B2B-G5" never accidentally matches "B2B-G5-23K" & triples counts!
            const exactCamps = selectedCampaigns.map((c) => c.toLowerCase().trim()).filter(Boolean);
            if (exactCamps.length > 0) {
                whereClauses.push(`LOWER(TRIM(COALESCE(NULLIF(TRIM(r.data->>'campaign'), ''), NULLIF(TRIM(r.data->>'campaignName'), ''), ''))) = ANY($${pIdx}::text[])`);
                sqlParams.push(exactCamps);
                pIdx++;
            }
        }
        if (selectedStatuses.length > 0) {
            // Exact canonical status expansion (never loose LIKE '%pending%' which falsely matched CIBIL/DOCUMENT/STATUS PENDING!)
            const expandedStatuses = new Set();
            const CANONICAL_SYNONYMS = {
                'HOT LEADS': ['hot', 'hot lead', 'hot leads'],
                'WARM LEADS': ['warm', 'warm lead', 'warm leads', 'demo'],
                'DEMO LEADS': ['demo lead', 'demo leads'],
                'COOL LEAD': ['cool', 'cool lead', 'cool leads'],
                'CEBIL PENDING': ['cedil pending', 'cebil pending', 'cibil pending', 'cedil', 'cebil', 'cibil'],
                'DOCUMENT PENDING': ['document pending', 'documents pending', 'docs pending', 'doccument pending'],
                'STATUS PENDING': ['status pending', 'approval pending', 'approvals pending'],
                'APPROVED': ['approved', 'approved but not disbuse', 'approved but not disbursed'],
                'DISBUSED': ['disbused', 'disbursed', 'disbursed pending'],
                'REJECTED': ['rejected', 'reject', 'reject pending'],
                'FOLLOWUP': ['followup', 'follow-up', 'follow up'],
                'DROPPED': ['dropped', 'drop', 'dead leads', 'closed'],
                'PENDING': ['pending'],
                'GIVEN LOGIN': ['given login', 'login', 'login pending'],
                'CALL BACK': ['call back', 'callback']
            };
            selectedStatuses.forEach((raw) => {
                const cleanLower = raw.toLowerCase().trim();
                if (!cleanLower)
                    return;
                expandedStatuses.add(cleanLower);
                const canonical = canonicalizeLeadStatus(raw);
                expandedStatuses.add(canonical.toLowerCase());
                const syns = CANONICAL_SYNONYMS[canonical];
                if (syns)
                    syns.forEach((s) => expandedStatuses.add(s));
            });
            if (expandedStatuses.size > 0) {
                whereClauses.push(`LOWER(TRIM(COALESCE(r.data->>'status', ''))) = ANY($${pIdx}::text[])`);
                sqlParams.push(Array.from(expandedStatuses));
                pIdx++;
            }
        }
        if (selectedLoanTypes.length > 0) {
            const loanPatterns = [];
            selectedLoanTypes.forEach((lt) => {
                const clean = lt.toLowerCase().trim();
                loanPatterns.push(`%${clean}%`);
                if (clean.includes('personal') || clean.includes('salaried')) {
                    loanPatterns.push('%personal%', '%salaried%');
                }
                if (clean.includes('lap') || clean.includes('property')) {
                    loanPatterns.push('%lap%', '%property%');
                }
            });
            whereClauses.push(`LOWER(TRIM(COALESCE(NULLIF(TRIM(r.data->>'loanType'), ''), NULLIF(TRIM(r.data->>'serviceType'), ''), NULLIF(TRIM(r.data->>'product'), ''), ''))) LIKE ANY($${pIdx}::text[])`);
            sqlParams.push(Array.from(new Set(loanPatterns)));
            pIdx++;
        }
        const baseWhereSql = `WHERE ${whereClauses.join(' AND ')}`;
        const amtTextExpr = `COALESCE(NULLIF(TRIM(r.data->>'amount'), ''), NULLIF(TRIM(r.data->>'loanAmount'), ''), NULLIF(TRIM(r.data->>'budget'), ''), '')`;
        const cleanAmtExpr = `NULLIF(REGEXP_REPLACE(${amtTextExpr}, '[^0-9.-]', '', 'g'), '')`;
        // 1. Run fast SQL GROUP BY aggregation + metadata queries in parallel
        const [groupRows, campRows, prodRows, leadCampRows] = await Promise.all([
            (0, postgres_1.queryPg)(`SELECT
           LOWER(TRIM(r.data->>'status')) AS raw_lower,
           COUNT(*)::bigint AS cnt,
           COALESCE(SUM(
             CASE
               WHEN ${cleanAmtExpr} ~ '^-?[0-9]+(\\.[0-9]+)?$'
               THEN ${cleanAmtExpr}::numeric
               ELSE 0
             END
           ), 0) AS total_amt
         FROM custom_records r
         ${baseWhereSql}
         GROUP BY LOWER(TRIM(r.data->>'status'))`, sqlParams),
            campModule
                ? (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(data->>'campaignName', data->>'name', '') AS name
             FROM custom_records
             WHERE organization_id = $1 AND module_id = $2`, [orgId, String(campModule._id || campModule.id)])
                : Promise.resolve([]),
            prodModule
                ? (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(data->>'productName', data->>'name', data->>'loanType', '') AS name
             FROM custom_records
             WHERE organization_id = $1 AND module_id = $2`, [orgId, String(prodModule._id || prodModule.id)])
                : Promise.resolve([]),
            (0, postgres_1.queryPg)(`SELECT DISTINCT COALESCE(NULLIF(TRIM(r.data->>'campaign'), ''), NULLIF(TRIM(r.data->>'campaignName'), '')) AS name
         FROM custom_records r
         WHERE r.organization_id = $1 AND r.module_id = $2 AND LOWER(TRIM(r.data->>'status')) = ANY($3::text[])
           AND COALESCE(NULLIF(TRIM(r.data->>'campaign'), ''), NULLIF(TRIM(r.data->>'campaignName'), '')) IS NOT NULL
         LIMIT 200`, [orgId, leadModId, allowedStatusLowerArr])
        ]);
        let totalPipelineLeads = 0;
        let totalPipelineValue = 0;
        const cardCounts = {};
        const cardAmounts = {};
        const cardRawLowerMap = {};
        groupRows.forEach((gr) => {
            const rawLower = String(gr.raw_lower || '');
            const upper = rawLower.trim().toUpperCase();
            const stripped = upper.replace(/\s+LEADS?$/i, '').trim();
            if (!upper || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(upper) || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(stripped) || upper === 'NEW' || upper === 'NEWS') {
                return;
            }
            const canonical = canonicalizeLeadStatus(upper);
            const cardLabel = canonicalToCardLabel(canonical);
            const cnt = Number(gr.cnt || 0);
            const amt = Number(gr.total_amt || 0);
            totalPipelineLeads += cnt;
            totalPipelineValue += amt;
            cardCounts[cardLabel] = (cardCounts[cardLabel] || 0) + cnt;
            cardAmounts[cardLabel] = (cardAmounts[cardLabel] || 0) + amt;
            if (!cardRawLowerMap[cardLabel])
                cardRawLowerMap[cardLabel] = [];
            cardRawLowerMap[cardLabel].push(rawLower);
        });
        cardCounts['ALL LEADS'] = totalPipelineLeads;
        // Determine active table filter from clicked KPI card
        const isAllOrValueCard = !kpiCard || kpiCard === 'ALL LEADS' || kpiCard === 'PIPELINE VALUE';
        const activeCardTotal = isAllOrValueCard ? totalPipelineLeads : (cardCounts[kpiCard] || 0);
        const activePipelineValue = isAllOrValueCard ? totalPipelineValue : (cardAmounts[kpiCard] || 0);
        let tableWhereSql = baseWhereSql;
        const tableParams = [...sqlParams];
        if (!isAllOrValueCard) {
            const matchingRawLowers = cardRawLowerMap[kpiCard] || [];
            if (matchingRawLowers.length === 0) {
                // Fast short-circuit: 0 records match this KPI card
                const campaignsList = Array.from(new Set([
                    ...campRows.map((c) => String(c.name || '').trim()),
                    ...leadCampRows.map((c) => String(c.name || '').trim())
                ].filter(Boolean)));
                const loanTypesList = prodRows.map((p) => String(p.name || '').trim()).filter(Boolean);
                const emptyPayload = {
                    summary: {
                        totalLeads: totalPipelineLeads,
                        filteredTotal: 0,
                        pipelineValue: 0,
                        cardCounts
                    },
                    pagination: { page: pageNum, limit: limitNum, total: 0, totalPages: 1 },
                    leads: [],
                    campaignsList,
                    statusesList,
                    loanTypesList
                };
                if (!isExport) {
                    cache_1.serverCache.set(cacheKey, emptyPayload, 60);
                    res.setHeader('X-Cache', 'MISS');
                }
                res.status(200).json(emptyPayload);
                return;
            }
            tableWhereSql += ` AND LOWER(TRIM(r.data->>'status')) = ANY($${pIdx}::text[])`;
            tableParams.push(matchingRawLowers);
            pIdx++;
        }
        const offsetNum = (pageNum - 1) * limitNum;
        const limitClause = isExport ? '' : `LIMIT $${pIdx} OFFSET $${pIdx + 1}`;
        const finalTableParams = isExport ? tableParams : [...tableParams, limitNum, offsetNum];
        const recordRows = await (0, postgres_1.queryPg)(`SELECT
         r.id AS _id,
         r.created_at AS "createdAt",
         r.updated_at AS "updatedAt",
         r.created_by AS "createdBy",
         r.data,
         u.first_name AS "cbFirstName",
         u.last_name AS "cbLastName",
         u.email AS "cbEmail"
       FROM custom_records r
       LEFT JOIN users u ON u.id = r.created_by
       ${tableWhereSql}
       ORDER BY r.created_at DESC, r.id DESC
       ${limitClause}`, finalTableParams);
        const seenReportIds = new Set();
        const formattedLeads = [];
        for (const r of recordRows) {
            const rid = String(r._id);
            if (seenReportIds.has(rid))
                continue;
            seenReportIds.add(rid);
            formattedLeads.push({
                _id: rid,
                id: rid,
                createdAt: r.createdAt,
                updatedAt: r.updatedAt,
                createdBy: r.createdBy
                    ? {
                        _id: r.createdBy,
                        firstName: r.cbFirstName,
                        lastName: r.cbLastName,
                        name: [r.cbFirstName, r.cbLastName].filter(Boolean).join(' ') || r.cbEmail || ''
                    }
                    : undefined,
                data: r.data || {}
            });
        }
        const campaignsList = Array.from(new Set([
            ...campRows.map((c) => String(c.name || '').trim()),
            ...leadCampRows.map((c) => String(c.name || '').trim())
        ].filter(Boolean)));
        const loanTypesList = prodRows.map((p) => String(p.name || '').trim()).filter(Boolean);
        const payload = {
            summary: {
                totalLeads: totalPipelineLeads,
                filteredTotal: activeCardTotal,
                pipelineValue: activePipelineValue,
                cardCounts
            },
            pagination: {
                page: pageNum,
                limit: limitNum,
                total: activeCardTotal,
                totalPages: Math.max(1, Math.ceil(activeCardTotal / limitNum))
            },
            leads: formattedLeads,
            campaignsList,
            statusesList,
            loanTypesList
        };
        if (!isExport) {
            cache_1.serverCache.set(cacheKey, payload, 60);
            res.setHeader('X-Cache', 'MISS');
        }
        res.status(200).json(payload);
    }
    catch (error) {
        console.error('Lead reports aggregation error:', error);
        res.status(500).json({ error: error.message || 'Failed to load lead report dataset' });
    }
});
// 1. Get all report definitions
router.get('/', async (req, res) => {
    try {
        const reports = await ReportDefinition_1.default.find({ organizationId: req.organizationId });
        const moduleIds = [...new Set(reports.map((r) => r.moduleId).filter(Boolean))];
        let moduleMap = new Map();
        if (moduleIds.length > 0) {
            const modules = await ModuleDefinition_1.default.find({ _id: { $in: moduleIds } });
            moduleMap = new Map(modules.map((m) => [m._id || m.id, m]));
        }
        const populated = reports.map((r) => {
            const doc = { ...r };
            const mod = moduleMap.get(r.moduleId);
            if (mod) {
                doc.moduleId = {
                    _id: mod._id || mod.id,
                    id: mod._id || mod.id,
                    name: mod.name,
                    pluralLabel: mod.pluralLabel,
                    singularLabel: mod.singularLabel
                };
            }
            return doc;
        });
        res.status(200).json(populated);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to retrieve reports.' });
    }
});
// 2. Create/Save a report definition
router.post('/', async (req, res) => {
    try {
        const { name, description, moduleId, chartType, groupByField, metricField, aggregation, filters, columns } = req.body;
        if (!name || !moduleId || !chartType) {
            res.status(400).json({ error: 'Name, moduleId, and chartType are required.' });
            return;
        }
        const report = await ReportDefinition_1.default.create({
            organizationId: req.organizationId,
            moduleId,
            name,
            description,
            chartType,
            groupByField,
            metricField,
            aggregation,
            filters: filters || [],
            columns: columns || [],
            createdBy: req.user?.id
        });
        res.status(201).json(report);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to save report definition.' });
    }
});
// 3. Execute/Run a report (aggregating metrics & generating details)
router.get('/:id/run', async (req, res) => {
    try {
        const report = await ReportDefinition_1.default.findOne({
            _id: req.params.id,
            organizationId: req.organizationId
        });
        if (!report) {
            res.status(404).json({ error: 'Report definition not found.' });
            return;
        }
        if (report.moduleId) {
            const mod = await ModuleDefinition_1.default.findById(report.moduleId);
            if (mod) {
                report.module = {
                    _id: mod._id || mod.id,
                    id: mod._id || mod.id,
                    name: mod.name,
                    pluralLabel: mod.pluralLabel,
                    singularLabel: mod.singularLabel
                };
            }
        }
        // Generate chart aggregation data
        const chartData = await reportBuilder_1.ReportBuilderService.generateReport(report, req.user);
        // Generate detailed table rows
        const details = await reportBuilder_1.ReportBuilderService.getReportDetails(report, req.user);
        res.status(200).json({
            report,
            chartData,
            details
        });
    }
    catch (error) {
        console.error('Run Report Error:', error);
        res.status(500).json({ error: 'Failed to execute report aggregations.' });
    }
});
// 4. Delete report definition
router.delete('/:id', async (req, res) => {
    try {
        const report = await ReportDefinition_1.default.findOneAndDelete({
            _id: req.params.id,
            organizationId: req.organizationId
        });
        if (!report) {
            res.status(404).json({ error: 'Report not found.' });
            return;
        }
        res.status(200).json({ message: 'Report definition deleted successfully.' });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to delete report.' });
    }
});
exports.default = router;
