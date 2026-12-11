"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const DashboardLayout_1 = __importDefault(require("../models/DashboardLayout"));
const ModuleDefinition_1 = __importDefault(require("../models/ModuleDefinition"));
const CustomRecord_1 = __importDefault(require("../models/CustomRecord"));
const Activity_1 = __importDefault(require("../models/Activity"));
const leadStatusHelper_1 = require("../utils/leadStatusHelper");
const authMiddleware_1 = require("../middleware/authMiddleware");
const tenantMiddleware_1 = require("../middleware/tenantMiddleware");
const hierarchy_1 = require("../utils/hierarchy");
const cache_1 = require("../utils/cache");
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
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId);
        res.status(200).json(layout);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to update dashboard widgets.' });
    }
});
// 3. Fetch Real-time Metadata KPI Counts
router.get('/metrics', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userScopeKey = req.user?.id ? `${req.user.id}:${req.user.roleId || 'role'}` : 'anon';
        const cacheKey = cache_1.CacheKeys.dashboardMetrics(orgId, userScopeKey);
        const cachedData = cache_1.serverCache.get(cacheKey);
        if (cachedData) {
            res.setHeader('X-Cache', 'HIT');
            res.status(200).json(cachedData);
            return;
        }
        // Find Lead and Deal Module Definitions
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        const dealModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'deals' });
        const leadQuery = {
            organizationId: orgId
        };
        if (leadModule) {
            leadQuery.moduleId = leadModule._id;
        }
        const dealQuery = {
            organizationId: orgId
        };
        if (dealModule) {
            dealQuery.moduleId = dealModule._id;
        }
        // Apply Dynamic Reporting Manager Hierarchy filtering
        await hierarchy_1.HierarchyService.modifyRecordQuery(leadQuery, req.user, orgId);
        await hierarchy_1.HierarchyService.modifyRecordQuery(dealQuery, req.user, orgId);
        const statusCounts = {};
        const pipelineData = {
            'Prospecting': 0,
            'Qualification': 0,
            'Proposal': 0,
            'Negotiation': 0,
            'Closed Won': 0,
            'Closed Lost': 0
        };
        let dealStatus = { open: 0, won: 0, lost: 0, pending: 0 };
        let todayFollowupsCount = 0;
        let todayFollowupsList = [];
        const now = new Date();
        const istNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
        const istTodayStr = istNow.toISOString().slice(0, 10);
        const CLOSED_FINAL_STATUSES = [
            'REJECTED', 'rejected', 'Rejected',
            'DROPPED', 'dropped', 'Dropped',
            'DISBUSED', 'disbused', 'Disbused',
            'DISBURSED', 'disbursed', 'Disbursed',
            'DEAD LEADS', 'dead leads', 'Dead Leads',
            'CLOSED', 'closed', 'Closed'
        ];
        if (leadModule) {
            // Include today's follow-ups plus any missed/overdue past follow-ups on open leads
            const followUpQuery = {
                organizationId: orgId,
                moduleId: leadModule._id,
                $and: [
                    { 'data.followUpDate': { $gte: '2000-01-01', $lte: `${istTodayStr}~` } },
                    { 'data.followUpDate': { $regex: '^20\\d{2}-\\d{2}-\\d{2}' } }
                ],
                'data.status': { $nin: CLOSED_FINAL_STATUSES }
            };
            await hierarchy_1.HierarchyService.modifyRecordQuery(followUpQuery, req.user, orgId);
            const upcomingQuery = {
                organizationId: orgId,
                moduleId: leadModule._id,
                $and: [
                    { 'data.followUpDate': { $gt: `${istTodayStr}~` } },
                    { 'data.followUpDate': { $regex: '^20\\d{2}-\\d{2}-\\d{2}' } }
                ]
            };
            await hierarchy_1.HierarchyService.modifyRecordQuery(upcomingQuery, req.user, orgId);
            const activityQuery = { organizationId: orgId };
            const isSuper = await hierarchy_1.HierarchyService.isSuperAdmin(req.user?.roleId);
            if (!isSuper) {
                const descendants = await hierarchy_1.HierarchyService.getSubordinateUserIds(req.user?.id, orgId);
                const allowedUserIds = [String(req.user?.id), ...descendants];
                activityQuery.userId = { $in: allowedUserIds };
            }
            // Execute all independent queries in parallel using indexed columns (<30ms)
            const [leadAgg, todayFollowupsCountRes, todayFollowupsListRes, upcomingFollowupsListRes, dealAggRes, recentActivitiesRes] = await Promise.all([
                CustomRecord_1.default.aggregate([
                    { $match: leadQuery },
                    { $group: { _id: '$data.status', count: { $sum: 1 } } }
                ]).catch((err) => {
                    console.warn('[Dashboard] Lead status aggregation warning:', err.message);
                    return [];
                }),
                CustomRecord_1.default.countDocuments(followUpQuery).catch((err) => {
                    console.warn('[Dashboard] Followup count warning:', err.message);
                    return 0;
                }),
                CustomRecord_1.default.find(followUpQuery)
                    .select('_id data.firstName data.lastName data.company data.phone data.budget data.followUpDate data.status data.caseDetails createdBy')
                    .populate('createdBy', 'firstName lastName name email')
                    .sort({ 'data.followUpDate': 1 })
                    .limit(10)
                    .exec()
                    .catch((err) => {
                    console.warn('[Dashboard] Today followups list warning:', err.message);
                    return [];
                }),
                CustomRecord_1.default.find(upcomingQuery)
                    .select('_id data.firstName data.lastName data.company data.phone data.budget data.followUpDate data.status data.caseDetails createdBy')
                    .populate('createdBy', 'firstName lastName name email')
                    .sort({ 'data.followUpDate': 1 })
                    .limit(10)
                    .exec()
                    .catch((err) => {
                    console.warn('[Dashboard] Upcoming followups list warning:', err.message);
                    return [];
                }),
                dealModule
                    ? CustomRecord_1.default.aggregate([
                        { $match: dealQuery },
                        { $group: { _id: '$data.stage', total: { $sum: { $toDouble: '$data.amount' } } } }
                    ]).catch((err) => {
                        console.warn('[Dashboard] Deal stage aggregation warning:', err.message);
                        return [];
                    })
                    : Promise.resolve([]),
                Activity_1.default.find(activityQuery)
                    .populate('userId', 'firstName lastName')
                    .sort({ createdAt: -1 })
                    .limit(10)
                    .exec()
                    .catch((err) => {
                    console.warn('[Dashboard] Activity list warning:', err.message);
                    return [];
                })
            ]);
            // Retrieve real lead statuses (configured statuses from DB + standard pipeline statuses, excluding raw call dispositions)
            const realLeadStatuses = await (0, leadStatusHelper_1.getRealLeadStatuses)(orgId);
            // Group into canonical status buckets without double-counting
            const canonicalMap = {};
            let totalPipelineLeads = 0;
            leadAgg.forEach((item) => {
                if (item._id) {
                    const rawName = item._id.toString().trim();
                    const upper = rawName.toUpperCase();
                    const count = Number(item.count || 0);
                    // Canonicalize status to match standard dashboard cards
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
                    else if (upper === 'APPROVED' || upper === 'APPROVED BUT NOT DISBUSE' || upper === 'APPROVED BUT NOT DISBURSED' || upper === 'APPROVED BUT NOT DISBURSE') {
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
                    // Strictly exclude raw campaign dialing dispositions (e.g. NEW, NOT CONNECTED, NO ANSWER) from pipeline counts
                    const strippedUpper = upper.replace(/\s+LEADS?$/i, '').trim();
                    const isDisposition = leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(upper) || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(strippedUpper) || upper === 'NEW' || upper === 'NEWS';
                    if (isDisposition) {
                        return;
                    }
                    const isReal = realLeadStatuses.has(upper) || realLeadStatuses.has(rawName) || realLeadStatuses.has(strippedUpper) || realLeadStatuses.has(canonical);
                    if (!isReal) {
                        return;
                    }
                    totalPipelineLeads += count;
                    canonicalMap[canonical] = (canonicalMap[canonical] || 0) + count;
                }
            });
            // Populate statusCounts from canonical buckets: each bucket distributes to its synonyms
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
            todayFollowupsCount = todayFollowupsCountRes;
            todayFollowupsList = todayFollowupsListRes;
            const upcomingFollowupsList = upcomingFollowupsListRes;
            const upcomingFollowupsCount = upcomingFollowupsList.length;
            let isUpcoming = false;
            if (todayFollowupsCount === 0 && upcomingFollowupsCount > 0) {
                isUpcoming = true;
            }
            if (dealModule && Array.isArray(dealAggRes)) {
                dealAggRes.forEach((item) => {
                    if (item._id && pipelineData[item._id] !== undefined) {
                        pipelineData[item._id] = item.total;
                    }
                });
            }
            const resultData = {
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
            cache_1.serverCache.set(cacheKey, resultData, 60); // 60s cache TTL (automatically invalidated on any record mutation/dial/status update)
            res.setHeader('X-Cache', 'MISS');
            res.status(200).json(resultData);
            return;
        }
        const fallbackData = {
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
        cache_1.serverCache.set(cacheKey, fallbackData, 45);
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json(fallbackData);
    }
    catch (error) {
        console.error('Metrics Error:', error);
        res.status(500).json({ error: 'Failed to retrieve dashboard KPI metrics.' });
    }
});
exports.default = router;
