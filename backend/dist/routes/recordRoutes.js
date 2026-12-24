"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PIPELINE_LEAD_STATUS_REGEX = void 0;
exports.getStatusSynonyms = getStatusSynonyms;
const express_1 = require("express");
const ModuleDefinition_1 = __importDefault(require("../models/ModuleDefinition"));
const CustomRecord_1 = __importDefault(require("../models/CustomRecord"));
const Role_1 = __importDefault(require("../models/Role"));
const User_1 = __importDefault(require("../models/User"));
const Organization_1 = __importDefault(require("../models/Organization"));
const Activity_1 = __importDefault(require("../models/Activity"));
const AuditLog_1 = __importDefault(require("../models/AuditLog"));
const Status_1 = __importDefault(require("../models/Status"));
const leadStatusHelper_1 = require("../utils/leadStatusHelper");
const formulaEvaluator_1 = require("../services/formulaEvaluator");
const workflowEngine_1 = require("../services/workflowEngine");
const notificationHelper_1 = require("../utils/notificationHelper");
const authMiddleware_1 = require("../middleware/authMiddleware");
const tenantMiddleware_1 = require("../middleware/tenantMiddleware");
const hierarchy_1 = require("../utils/hierarchy");
const cache_1 = require("../utils/cache");
const postgres_1 = require("../config/postgres");
const router = (0, express_1.Router)();
// Apply security middlewares
router.use(authMiddleware_1.authenticate);
router.use(tenantMiddleware_1.requireTenant);
// Helper: Check Role Permission dynamically
const matchModuleName = (permName, targetName) => {
    const p = permName.toLowerCase();
    const t = targetName.toLowerCase();
    if (p === t)
        return true;
    if (p === t + 's' || t === p + 's')
        return true;
    if (p === t.replace(/y$/, 'ies') || t === p.replace(/y$/, 'ies'))
        return true;
    return false;
};
// Cached helper for ModuleDefinition lookup (avoids repeated DB queries on every request)
const getCachedModuleDef = async (orgId, apiPath) => {
    const cleanPath = apiPath.toLowerCase();
    const cacheKey = `meta:module:${orgId}:${cleanPath}`;
    const { value } = await cache_1.serverCache.getOrSet(cacheKey, 300, async () => {
        return ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: cleanPath });
    });
    return value;
};
// Cached helper for registered campaigns in an organization
const getCachedRegisteredCampaigns = async (orgId) => {
    const cacheKey = `campaigns:registered:${orgId}`;
    const { value } = await cache_1.serverCache.getOrSet(cacheKey, 60, async () => {
        const campaignModule = await getCachedModuleDef(orgId, 'campaigns');
        if (!campaignModule)
            return [];
        return CustomRecord_1.default.find({
            organizationId: orgId,
            moduleId: campaignModule._id
        }).select('_id data.campaignName data.name data.source createdAt').lean();
    });
    return value || [];
};
// Helper: Check Role Permission dynamically (with 60s Role lookup cache)
const authorizeModuleAction = async (req, res, moduleName, action) => {
    try {
        const roleId = req.user?.roleId;
        if (!roleId)
            return { allowed: false, scope: 'none' };
        const { value: role } = await cache_1.serverCache.getOrSet(`meta:role:doc:${roleId}`, 60, async () => {
            return Role_1.default.findById(roleId);
        });
        if (!role)
            return { allowed: false, scope: 'none' };
        // Main Admin & Super Admin bypass
        if ((role.name === 'Main Admin' || role.name === 'Super Admin') && (role.isSystem || role.name === 'Main Admin')) {
            return { allowed: true, scope: 'all' };
        }
        // Allow reading & managing settings/metadata modules (Departments, Bank Masters, Products, etc.)
        const settingsModules = ['departments', 'department', 'bankmasters', 'bankmaster', 'bankingpartners', 'bankingpartner', 'products', 'product'];
        if (settingsModules.includes(moduleName.toLowerCase())) {
            if (action === 'read' ||
                role.permissions?.menus?.includes('settings') ||
                role.name === 'Main Admin' ||
                role.name === 'Super Admin' ||
                role.name?.toLowerCase().includes('admin')) {
                return { allowed: true, scope: 'all' };
            }
        }
        const permission = role.permissions.modules.find((m) => matchModuleName(m.moduleName, moduleName));
        if (!permission)
            return { allowed: false, scope: 'none' };
        if (action === 'create') {
            return { allowed: permission.create, scope: 'all' };
        }
        const scope = permission[action]; // 'all' | 'own' | 'none'
        return {
            allowed: scope !== 'none',
            scope: scope === 'none' ? 'none' : scope
        };
    }
    catch (err) {
        return { allowed: false, scope: 'none' };
    }
};
// Helper: Validate dynamic record fields
const validateFields = (fields, data, oldValues) => {
    const errors = [];
    fields.forEach((field) => {
        const val = data[field.name];
        // Check required fields
        if (field.required && (val === undefined || val === null || val === '')) {
            const wasAlreadyEmpty = oldValues && (oldValues[field.name] === undefined || oldValues[field.name] === null || oldValues[field.name] === '');
            if (!wasAlreadyEmpty) {
                errors.push(`Field '${field.label}' is required.`);
                return;
            }
        }
        if (val !== undefined && val !== null && val !== '') {
            // Check data types
            if (field.type === 'number' || field.type === 'currency') {
                if (isNaN(Number(val))) {
                    errors.push(`Field '${field.label}' must be a valid number.`);
                }
            }
            if (field.type === 'email') {
                const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
                if (!emailRegex.test(String(val))) {
                    errors.push(`Field '${field.label}' must be a valid email address.`);
                }
            }
            if (field.regexValidation) {
                try {
                    const rx = new RegExp(field.regexValidation);
                    if (!rx.test(String(val))) {
                        errors.push(`Field '${field.label}' does not match validation pattern.`);
                    }
                }
                catch (e) {
                    // ignore invalid regex configuration on database side
                }
            }
        }
    });
    return errors;
};
// ── Special Campaign Assignment Aggregations ─────────────────────────────────
router.get('/campaigns/allocation-stats', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const targetCampaign = (req.query.campaign || req.query.campaignName || '').toString().trim().toLowerCase();
        const cacheKey = `campaigns:alloc-stats:${orgId}:${targetCampaign || '__all__'}`;
        const cached = cache_1.serverCache.get(cacheKey);
        if (cached) {
            res.setHeader('X-Cache', 'HIT');
            res.status(200).json(cached);
            return;
        }
        // Find Lead Module Definition
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            cache_1.serverCache.set(cacheKey, { stats: {}, dialedStats: {}, campaignAllocatedStats: {}, campaignDialedStats: {}, campaignAgentStats: {} }, 60);
            res.status(200).json({ stats: {}, dialedStats: {}, campaignAllocatedStats: {}, campaignDialedStats: {}, campaignAgentStats: {} });
            return;
        }
        const moduleId = leadModule._id || leadModule.id;
        // Fast Single-Pass PostgreSQL Direct Query (<25ms)
        try {
            const statsSql = `
        SELECT 
          LOWER(TRIM(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), ''))) as camp_name,
          COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), '') as assigned_to,
          COUNT(*)::int as total_allocated,
          COUNT(CASE WHEN 
            (LOWER(COALESCE(data->>'dialStatus', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR
            (LOWER(COALESCE(data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial'))
          THEN 1 END)::int as dialed
        FROM custom_records
        WHERE organization_id = $1 AND module_id = $2
        GROUP BY 1, 2
      `;
            const rows = await (0, postgres_1.queryPg)(statsSql, [orgId, moduleId]);
            const campaignAllocatedStats = {};
            const campaignDialedStats = {};
            const campaignAgentStats = {};
            const statsMap = {};
            const dialedMap = {};
            const genericSources = new Set(['website', 'referral', 'cold call', 'social media', 'google ads', 'facebook ads', 'walk-in', 'direct']);
            rows.forEach((r) => {
                const camp = (r.camp_name || '').trim().toLowerCase();
                const agent = (r.assigned_to || '').trim();
                const alloc = parseInt(r.total_allocated, 10) || 0;
                const d = parseInt(r.dialed, 10) || 0;
                if (camp && !genericSources.has(camp)) {
                    campaignAllocatedStats[camp] = (campaignAllocatedStats[camp] || 0) + alloc;
                    campaignDialedStats[camp] = (campaignDialedStats[camp] || 0) + d;
                    if (agent) {
                        if (!campaignAgentStats[camp])
                            campaignAgentStats[camp] = {};
                        campaignAgentStats[camp][agent] = (campaignAgentStats[camp][agent] || 0) + alloc;
                    }
                }
                if (agent) {
                    statsMap[agent] = (statsMap[agent] || 0) + alloc;
                    dialedMap[agent] = (dialedMap[agent] || 0) + d;
                }
            });
            const effectiveStatsMap = targetCampaign
                ? (campaignAgentStats[targetCampaign] || {})
                : {};
            const payload = {
                stats: effectiveStatsMap,
                globalStats: statsMap,
                dialedStats: dialedMap,
                campaignAllocatedStats,
                campaignDialedStats,
                campaignAgentStats
            };
            cache_1.serverCache.set(cacheKey, payload, 30);
            res.setHeader('X-Cache', 'MISS');
            res.status(200).json(payload);
            return;
        }
        catch (pgErr) {
            console.warn('[allocation-stats] Fast PG aggregation failed, falling back:', pgErr);
        }
        const stats = await CustomRecord_1.default.aggregate([
            { $match: { organizationId: orgId, moduleId: leadModule._id } },
            { $group: { _id: '$data.assignedTo', count: { $sum: 1 } } }
        ]);
        // Aggregate count of dialed leads
        const dialedStats = await CustomRecord_1.default.aggregate([
            {
                $match: {
                    organizationId: orgId,
                    moduleId: leadModule._id,
                    $or: [
                        { 'data.dialStatus': { $exists: true, $nin: ['Yet To Call', ''] } },
                        { 'data.status': { $nin: ['New', 'Yet To Call', ''] } },
                        { 'data.callAttempts': { $gt: 0 } }
                    ]
                }
            },
            { $group: { _id: '$data.assignedTo', count: { $sum: 1 } } }
        ]);
        const statsMap = {};
        stats.forEach((item) => {
            if (item._id) {
                statsMap[item._id.toString()] = item.count;
            }
        });
        const dialedMap = {};
        dialedStats.forEach((item) => {
            if (item._id) {
                dialedMap[item._id.toString()] = item.count;
            }
        });
        // Campaign-level stats (by campaign name) - only include registered campaigns in org
        const campaignModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'campaigns' });
        let campaignRecords = [];
        if (campaignModule) {
            campaignRecords = await CustomRecord_1.default.find({
                organizationId: orgId,
                moduleId: campaignModule._id
            }).select('_id data.campaignName data.name data.source').lean();
        }
        const registeredCampaignNames = new Set(campaignRecords.map((c) => {
            const d = c.data || {};
            return (d.campaignName || d.name || d.source || '').toString().trim().toLowerCase();
        }).filter(Boolean));
        const LEAD_CAMPAIGN_PROJECTION = '_id data.assignedTo data.source data.campaignName data.campaign data.campaign_name data.dialStatus data.status data.callAttempts data.dialedAt';
        const allLeads = await CustomRecord_1.default.find({
            organizationId: orgId,
            moduleId: leadModule._id,
            $or: [
                { 'data.source': { $exists: true, $ne: '' } },
                { 'data.campaignName': { $exists: true, $ne: '' } },
                { 'data.campaign': { $exists: true, $ne: '' } },
                { 'data.campaign_name': { $exists: true, $ne: '' } }
            ]
        }).select(LEAD_CAMPAIGN_PROJECTION).lean();
        const campaignAllocatedStats = {};
        const campaignDialedStats = {};
        const campaignAgentStats = {};
        allLeads.forEach((lead) => {
            const d = lead.data || {};
            const campName = (d.campaignName ||
                d.campaign ||
                d.campaign_name ||
                d.source)?.toString().trim();
            const assigned = (d.assignedTo || '').toString().trim();
            if (campName) {
                const lower = campName.toLowerCase();
                const genericSources = ['website', 'referral', 'cold call', 'social media', 'google ads', 'facebook ads', 'walk-in', 'direct'];
                const isRegistered = registeredCampaignNames.size === 0 || registeredCampaignNames.has(lower);
                if (isRegistered && (registeredCampaignNames.has(lower) || !genericSources.includes(lower))) {
                    campaignAllocatedStats[lower] = (campaignAllocatedStats[lower] || 0) + 1;
                    if (assigned) {
                        if (!campaignAgentStats[lower]) {
                            campaignAgentStats[lower] = {};
                        }
                        campaignAgentStats[lower][assigned] = (campaignAgentStats[lower][assigned] || 0) + 1;
                    }
                    const dialSt = (d.dialStatus || '').toString().trim().toLowerCase();
                    const st = (d.status || '').toString().trim().toLowerCase();
                    const hasDialStatus = dialSt && dialSt !== 'yet to call' && dialSt !== 'not called' && dialSt !== 'new';
                    const hasDialedStatus = st && st !== 'new' && st !== 'yet to call' && st !== 'not called';
                    const hasCalls = (d.callAttempts && Number(d.callAttempts) > 0) || !!d.dialedAt;
                    if (hasDialedStatus || (hasCalls && hasDialStatus)) {
                        campaignDialedStats[lower] = (campaignDialedStats[lower] || 0) + 1;
                    }
                }
            }
        });
        // If a specific campaign was queried, stats reflects ONLY that specific campaign's agent allocations!
        const effectiveStatsMap = targetCampaign
            ? (campaignAgentStats[targetCampaign] || {})
            : {};
        const payload = {
            stats: effectiveStatsMap,
            globalStats: statsMap,
            dialedStats: dialedMap,
            campaignAllocatedStats,
            campaignDialedStats,
            campaignAgentStats
        };
        cache_1.serverCache.set(cacheKey, payload, 30);
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json(payload);
    }
    catch (error) {
        console.error('Failed to get allocation stats:', error);
        res.status(500).json({ error: 'Failed to get allocation stats.' });
    }
});
// ── Emergency Recovery Endpoint: Scan Audit Logs for Deleted Leads ──
router.post('/leads/recover-deleted', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(404).json({ error: 'Leads module not found.' });
            return;
        }
        // Query audit logs for any past lead creation or update snapshots
        const auditLogs = await (0, postgres_1.queryPg)(`SELECT resource_id, action, old_value, new_value, created_at 
       FROM audit_logs 
       WHERE organization_id = $1 
         AND LOWER(resource) IN ('lead', 'leads')
       ORDER BY created_at ASC`, [orgId]);
        if (!auditLogs || auditLogs.length === 0) {
            res.status(200).json({
                success: true,
                recoveredCount: 0,
                message: 'No lead creation/update snapshots found in audit logs. Please restore from Render database backup or re-import the source Excel sheet.'
            });
            return;
        }
        // Reconstruct latest known data for each unique lead
        const latestDataMap = new Map();
        for (const log of auditLogs) {
            const recId = log.resource_id;
            if (!recId)
                continue;
            let rawData = log.new_value || log.old_value;
            if (typeof rawData === 'string') {
                try {
                    rawData = JSON.parse(rawData);
                }
                catch (_) { }
            }
            if (rawData && typeof rawData === 'object' && Object.keys(rawData).length > 0) {
                latestDataMap.set(recId, rawData);
            }
        }
        let recoveredCount = 0;
        const recoveredLeads = [];
        for (const [recId, data] of latestDataMap.entries()) {
            const existing = await CustomRecord_1.default.findOne({
                organizationId: orgId,
                moduleId: leadModule._id,
                _id: recId
            });
            if (!existing) {
                // Also check if a lead with same phone already exists
                let phoneMatch = null;
                if (data.phone) {
                    phoneMatch = await CustomRecord_1.default.findOne({
                        organizationId: orgId,
                        moduleId: leadModule._id,
                        'data.phone': data.phone
                    });
                }
                if (!phoneMatch) {
                    await CustomRecord_1.default.create({
                        _id: recId,
                        organizationId: orgId,
                        moduleId: leadModule._id,
                        createdBy: userId,
                        data
                    });
                    recoveredCount++;
                    recoveredLeads.push({
                        id: recId,
                        name: data.firstName || data.name || data.customer || 'Customer',
                        phone: data.phone || ''
                    });
                }
            }
        }
        cache_1.CacheInvalidators.invalidateDashboard(orgId);
        cache_1.CacheInvalidators.invalidateCampaigns(orgId);
        res.status(200).json({
            success: true,
            recoveredCount,
            leads: recoveredLeads,
            message: recoveredCount > 0
                ? `Successfully recovered ${recoveredCount} deleted lead(s) from audit trail!`
                : 'All logged leads are already active in your database.'
        });
    }
    catch (error) {
        console.error('Lead recovery error:', error);
        res.status(500).json({ error: error.message || 'Failed to recover deleted leads.' });
    }
});
// ── Lead Bulk Import Endpoint ──────────────────────────────────────────
router.post('/leads/bulk-import', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        const { leads, campaignName, defaultStatus, assignedTo, columnMapping } = req.body;
        if (!Array.isArray(leads) || leads.length === 0) {
            res.status(400).json({ error: 'Leads array is required and cannot be empty.' });
            return;
        }
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(404).json({ error: 'Leads module definition not found.' });
            return;
        }
        const agentsList = Array.isArray(assignedTo) ? assignedTo : (assignedTo ? [assignedTo] : []);
        let creatorName = 'Super Admin';
        try {
            if (userId) {
                const u = await User_1.default.findById(userId);
                if (u) {
                    creatorName = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.name || u.email?.split('@')[0] || 'Super Admin';
                }
            }
        }
        catch (_) { }
        const recordsToCreate = [];
        leads.forEach((row, idx) => {
            const dataObj = {};
            if (columnMapping && typeof columnMapping === 'object') {
                Object.keys(columnMapping).forEach((rawCol) => {
                    const targetField = columnMapping[rawCol];
                    if (targetField && targetField !== 'ignore' && row[rawCol] !== undefined) {
                        dataObj[targetField] = row[rawCol];
                    }
                });
            }
            else {
                Object.assign(dataObj, row);
            }
            let fName = dataObj.firstName || dataObj.name || dataObj.customer || dataObj.costomer || dataObj.customer_name || 'Unnamed';
            let lName = dataObj.lastName || '';
            if (!dataObj.lastName && fName && String(fName).trim().includes(' ')) {
                const parts = String(fName).trim().split(' ');
                fName = parts[0];
                lName = parts.slice(1).join(' ');
            }
            let assignedAgent = dataObj.assignedTo || '';
            if (agentsList.length > 0) {
                assignedAgent = agentsList[idx % agentsList.length];
            }
            const camp = campaignName || dataObj.campaignName || dataObj.campaign || dataObj.campaign_name || '';
            recordsToCreate.push({
                organizationId: orgId,
                moduleId: leadModule._id,
                createdBy: userId,
                updatedBy: userId,
                data: {
                    ...dataObj,
                    firstName: String(fName).trim(),
                    lastName: String(lName).trim(),
                    phone: String(dataObj.phone || dataObj.mobile || dataObj.contact || dataObj.contact_num || dataObj.phone_number || '').trim(),
                    email: String(dataObj.email || dataObj.mail || '').trim(),
                    company: String(dataObj.company || dataObj.firm_name || dataObj.firmName || dataObj.firm || '').trim(),
                    status: dataObj.status || defaultStatus || 'Yet To Call',
                    dialStatus: dataObj.dialStatus || dataObj.status || 'Yet To Call',
                    source: assignedAgent || camp,
                    creatorName: assignedAgent || '',
                    createdByName: assignedAgent || '',
                    isLeadCreated: false,
                    leadCreated: false,
                    campaignName: camp,
                    campaign: camp,
                    campaign_name: camp,
                    assignedTo: assignedAgent,
                    budget: dataObj.budget || dataObj.amount || '',
                    amount: dataObj.amount || dataObj.budget || '',
                    loanType: dataObj.loanType || dataObj.category || '',
                    city: dataObj.city || dataObj.location || '',
                    location: dataObj.location || dataObj.city || '',
                    state: dataObj.state || '',
                    notes: dataObj.notes || dataObj.remarks || '',
                    remarks: dataObj.remarks || dataObj.notes || ''
                }
            });
        });
        const inserted = await CustomRecord_1.default.insertMany(recordsToCreate);
        await AuditLog_1.default.create({
            organizationId: orgId,
            userId: String(userId),
            action: 'lead.bulk_import',
            resource: 'Leads',
            resourceId: String(leadModule._id),
            newValue: { count: inserted.length, campaignName }
        });
        cache_1.CacheInvalidators.invalidateDashboard(orgId);
        cache_1.CacheInvalidators.invalidateCampaigns(orgId);
        res.status(201).json({
            success: true,
            count: inserted.length,
            message: `Successfully imported ${inserted.length} lead(s).`
        });
    }
    catch (error) {
        console.error('Failed to bulk import leads:', error);
        res.status(500).json({ error: error.message || 'Failed to bulk import leads.' });
    }
});
// ── Lead Delete Preview Endpoint ──────────────────────────────────────
router.get('/leads/delete-preview', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(200).json({ records: [], totalMatching: 0, totalLeads: 0 });
            return;
        }
        const { campaignName, creator, source, status, assignedTo, startDate, endDate, searchQuery, limit = '500' } = req.query;
        // Fetch configured dashboard statuses from database
        const dbStatuses = await Status_1.default.find({ organizationId: orgId, dashboardVisibility: { $ne: false } }).sort({ order: 1 }).lean();
        let dashboardStatusNames = dbStatuses.map((s) => (s.name || '').trim().toUpperCase()).filter(Boolean);
        if (dashboardStatusNames.length === 0) {
            dashboardStatusNames = [
                'HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'CEBIL PENDING', 'DOCUMENT PENDING',
                'STATUS PENDING', 'APPROVED', 'DISBUSED', 'REJECTED', 'FOLLOWUP', 'DROPPED',
                'PENDING', 'GIVEN LOGIN'
            ];
        }
        // In Lead Import & Delete, ONLY actual created leads must be shown and deleted (never uncreated raw campaign lists)
        const actualLeadFilter = {
            $and: [
                { 'data.isLeadCreated': { $ne: false } },
                {
                    $or: [
                        { 'data.isLeadCreated': true },
                        { 'data.leadCreated': true },
                        { 'data.pipelineLeadId': { $exists: true, $ne: null } },
                        { 'data.assignToTeam': { $exists: true, $ne: '' } },
                        { 'data.status': { $in: dashboardStatusNames } },
                        {
                            $and: [
                                { 'data.campaignName': { $in: [null, '', undefined] } },
                                { 'data.campaign': { $in: [null, '', undefined] } },
                                { 'data.campaign_name': { $in: [null, '', undefined] } }
                            ]
                        }
                    ]
                }
            ]
        };
        const query = {
            organizationId: orgId,
            moduleId: leadModule._id
        };
        const conditions = [actualLeadFilter];
        if (campaignName) {
            const campStr = String(campaignName).trim();
            const campRegex = new RegExp(`^\\s*${campStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
            conditions.push({
                $or: [
                    { 'data.campaignName': campRegex },
                    { 'data.campaign': campRegex },
                    { 'data.campaign_name': campRegex },
                    { 'data.source': campRegex }
                ]
            });
        }
        const srcVal = String(source || creator || '').trim();
        if (srcVal && srcVal.toLowerCase() !== 'all') {
            const srcRegex = new RegExp(`^\\s*${srcVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
            const matchedUsers = await User_1.default.find({
                organizationId: orgId,
                $or: [
                    { firstName: new RegExp(srcVal, 'i') },
                    { lastName: new RegExp(srcVal, 'i') },
                    { email: new RegExp(srcVal, 'i') }
                ]
            }).select('_id').lean();
            const matchedIds = matchedUsers.map((u) => u._id);
            const srcOrs = [
                { 'data.source': srcRegex },
                { 'data.creatorName': srcRegex },
                { 'data.createdByName': srcRegex }
            ];
            if (matchedIds.length > 0) {
                srcOrs.push({ createdBy: { $in: matchedIds } });
            }
            if (srcVal.toLowerCase().includes('super') || srcVal.toLowerCase().includes('admin')) {
                srcOrs.push({ createdBy: null });
                srcOrs.push({ 'data.source': 'Super Admin' });
            }
            conditions.push({ $or: srcOrs });
        }
        if (status && String(status).toLowerCase() !== 'all') {
            query['data.status'] = status;
        }
        if (assignedTo && String(assignedTo).toLowerCase() !== 'all') {
            const assStr = String(assignedTo).trim();
            conditions.push({
                $or: [
                    { 'data.assignedTo': new RegExp(assStr, 'i') },
                    { 'data.assignedToName': new RegExp(assStr, 'i') }
                ]
            });
        }
        if (startDate || endDate) {
            query.createdAt = {};
            if (startDate)
                query.createdAt.$gte = new Date(startDate);
            if (endDate) {
                const end = new Date(endDate);
                end.setHours(23, 59, 59, 999);
                query.createdAt.$lte = end;
            }
        }
        if (searchQuery) {
            const rx = new RegExp(String(searchQuery).trim(), 'i');
            conditions.push({
                $or: [
                    { 'data.firstName': rx },
                    { 'data.lastName': rx },
                    { 'data.phone': rx },
                    { 'data.email': rx },
                    { 'data.company': rx },
                    { 'data.customerName': rx }
                ]
            });
        }
        if (conditions.length > 0) {
            query.$and = conditions;
        }
        const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || 500), 1000);
        const [records, totalMatching, totalLeads] = await Promise.all([
            CustomRecord_1.default.find(query)
                .populate('createdBy', 'firstName lastName name email')
                .sort({ createdAt: -1 })
                .limit(limitNum)
                .lean(),
            CustomRecord_1.default.countDocuments(query),
            CustomRecord_1.default.countDocuments({ organizationId: orgId, moduleId: leadModule._id, ...actualLeadFilter })
        ]);
        records.forEach((r) => {
            const d = r.data || (r.data = {});
            const creatorName = (typeof r.createdBy === 'object' && r.createdBy && (`${r.createdBy.firstName || ''} ${r.createdBy.lastName || ''}`.trim() || r.createdBy.name || r.createdBy.email)) ||
                d.creatorName ||
                d.createdByName ||
                d.source ||
                'Super Admin';
            d.creatorName = creatorName;
            d.createdByName = creatorName;
            r.creatorName = creatorName;
            r.createdByName = creatorName;
        });
        res.status(200).json({
            records,
            totalMatching,
            totalLeads
        });
    }
    catch (error) {
        console.error('Delete preview error:', error);
        res.status(500).json({ error: error.message || 'Failed to fetch leads delete preview.' });
    }
});
// ── Lead Bulk Delete Endpoint ──────────────────────────────────────────
router.post('/leads/bulk-delete', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        const { leadIds, filters, deleteAllMatching } = req.body;
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(404).json({ error: 'Leads module definition not found.' });
            return;
        }
        const { allowed } = await authorizeModuleAction(req, res, leadModule.name, 'delete');
        if (!allowed) {
            res.status(403).json({ error: 'Access denied: You do not have permission to delete leads.' });
            return;
        }
        const query = {
            organizationId: orgId,
            moduleId: leadModule._id
        };
        if (Array.isArray(leadIds) && leadIds.length > 0) {
            query._id = { $in: leadIds };
        }
        else if (deleteAllMatching && filters) {
            // In Lead Import & Delete, ONLY actual created leads must be deleted
            const dbStatuses = await Status_1.default.find({ organizationId: orgId, dashboardVisibility: { $ne: false } }).sort({ order: 1 }).lean();
            let dashboardStatusNames = dbStatuses.map((s) => (s.name || '').trim().toUpperCase()).filter(Boolean);
            if (dashboardStatusNames.length === 0) {
                dashboardStatusNames = [
                    'HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'CEBIL PENDING', 'DOCUMENT PENDING',
                    'STATUS PENDING', 'APPROVED', 'DISBUSED', 'REJECTED', 'FOLLOWUP', 'DROPPED',
                    'PENDING', 'GIVEN LOGIN'
                ];
            }
            const actualLeadFilter = {
                $and: [
                    { 'data.isLeadCreated': { $ne: false } },
                    {
                        $or: [
                            { 'data.isLeadCreated': true },
                            { 'data.leadCreated': true },
                            { 'data.pipelineLeadId': { $exists: true, $ne: null } },
                            { 'data.assignToTeam': { $exists: true, $ne: '' } },
                            { 'data.status': { $in: dashboardStatusNames } },
                            {
                                $and: [
                                    { 'data.campaignName': { $in: [null, '', undefined] } },
                                    { 'data.campaign': { $in: [null, '', undefined] } },
                                    { 'data.campaign_name': { $in: [null, '', undefined] } }
                                ]
                            }
                        ]
                    }
                ]
            };
            const conditions = [actualLeadFilter];
            if (filters.campaignName) {
                const campStr = String(filters.campaignName).trim();
                const campRegex = new RegExp(`^\\s*${campStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
                conditions.push({
                    $or: [
                        { 'data.campaignName': campRegex },
                        { 'data.campaign': campRegex },
                        { 'data.campaign_name': campRegex },
                        { 'data.source': campRegex }
                    ]
                });
            }
            if (filters.status) {
                query['data.status'] = filters.status;
            }
            if (filters.assignedTo) {
                query['data.assignedTo'] = filters.assignedTo;
            }
            if (filters.source) {
                const srcVal = String(filters.source).trim();
                const srcRegex = new RegExp(`^\\s*${srcVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
                // Find matching users if source corresponds to a user's name or email
                const matchedUsers = await User_1.default.find({
                    organizationId: orgId,
                    $or: [
                        { firstName: new RegExp(srcVal, 'i') },
                        { lastName: new RegExp(srcVal, 'i') },
                        { email: new RegExp(srcVal, 'i') }
                    ]
                }).select('_id').lean();
                const matchedIds = matchedUsers.map((u) => u._id);
                const srcOrs = [
                    { 'data.source': srcRegex },
                    { 'data.creatorName': srcRegex },
                    { 'data.createdByName': srcRegex }
                ];
                if (matchedIds.length > 0) {
                    srcOrs.push({ createdBy: { $in: matchedIds } });
                }
                if (srcVal.toLowerCase().includes('super') || srcVal.toLowerCase().includes('admin')) {
                    srcOrs.push({ createdBy: null });
                    srcOrs.push({ 'data.source': 'Super Admin' });
                }
                conditions.push({ $or: srcOrs });
            }
            if (filters.startDate || filters.endDate) {
                query.createdAt = {};
                if (filters.startDate)
                    query.createdAt.$gte = new Date(filters.startDate);
                if (filters.endDate) {
                    const end = new Date(filters.endDate);
                    end.setHours(23, 59, 59, 999);
                    query.createdAt.$lte = end;
                }
            }
            if (filters.searchQuery) {
                const rx = new RegExp(filters.searchQuery, 'i');
                conditions.push({
                    $or: [
                        { 'data.firstName': rx },
                        { 'data.lastName': rx },
                        { 'data.phone': rx },
                        { 'data.email': rx },
                        { 'data.company': rx }
                    ]
                });
            }
            if (conditions.length > 0) {
                query.$and = conditions;
            }
        }
        else {
            res.status(400).json({ error: 'Please specify leadIds array or set deleteAllMatching to true with filters.' });
            return;
        }
        const result = await CustomRecord_1.default.deleteMany(query);
        await AuditLog_1.default.create({
            organizationId: orgId,
            userId: String(userId),
            action: 'lead.bulk_delete',
            resource: 'Leads',
            resourceId: String(leadModule._id),
            oldValue: { deletedCount: result.deletedCount, filters, leadIdsCount: leadIds?.length }
        });
        cache_1.CacheInvalidators.invalidateDashboard(orgId);
        cache_1.CacheInvalidators.invalidateCampaigns(orgId);
        res.status(200).json({
            success: true,
            count: result.deletedCount,
            message: `Successfully deleted ${result.deletedCount} lead(s).`
        });
    }
    catch (error) {
        console.error('Failed to bulk delete leads:', error);
        res.status(500).json({ error: error.message || 'Failed to bulk delete leads.' });
    }
});
// ── Lead Filters Metadata Endpoint ──────────────────────────────────────────
router.get('/leads/filters-meta', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(200).json({ campaigns: [], statuses: [], sources: [], totalLeads: 0 });
            return;
        }
        // Fetch dashboard configured statuses from database
        const dbStatuses = await Status_1.default.find({ organizationId: orgId, dashboardVisibility: { $ne: false } }).sort({ order: 1 }).lean();
        let statusNames = dbStatuses.map((s) => (s.name || '').trim().toUpperCase()).filter(Boolean);
        if (statusNames.length === 0) {
            statusNames = [
                'HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'CEBIL PENDING', 'DOCUMENT PENDING',
                'STATUS PENDING', 'APPROVED', 'DISBUSED', 'REJECTED', 'FOLLOWUP', 'DROPPED',
                'PENDING', 'GIVEN LOGIN'
            ];
        }
        // In Lead Import & Delete, ONLY actual created leads are counted and filtered
        const actualLeadFilter = {
            $and: [
                { 'data.isLeadCreated': { $ne: false } },
                {
                    $or: [
                        { 'data.isLeadCreated': true },
                        { 'data.leadCreated': true },
                        { 'data.pipelineLeadId': { $exists: true, $ne: null } },
                        { 'data.assignToTeam': { $exists: true, $ne: '' } },
                        { 'data.status': { $in: statusNames } },
                        {
                            $and: [
                                { 'data.campaignName': { $in: [null, '', undefined] } },
                                { 'data.campaign': { $in: [null, '', undefined] } },
                                { 'data.campaign_name': { $in: [null, '', undefined] } }
                            ]
                        }
                    ]
                }
            ]
        };
        const records = await CustomRecord_1.default.find({
            organizationId: orgId,
            moduleId: leadModule._id,
            ...actualLeadFilter
        })
            .populate('createdBy', 'firstName lastName name email')
            .select('data createdBy')
            .lean();
        const campaignsSet = new Set();
        const sourcesSet = new Set();
        sourcesSet.add('Super Admin');
        // Also include all organization users so the user can filter by any creator
        try {
            const orgUsers = await User_1.default.find({ organizationId: orgId }).select('firstName lastName name email').lean();
            orgUsers.forEach((u) => {
                const uName = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.name;
                if (uName)
                    sourcesSet.add(uName);
            });
        }
        catch (_) { }
        records.forEach((r) => {
            const d = r.data || {};
            const camp = String(d.campaignName || d.campaign || d.campaign_name || '').trim();
            if (camp)
                campaignsSet.add(camp);
            const src = String(d.source || '').trim();
            if (src) {
                if ((camp && src.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(src)) {
                    campaignsSet.add(src);
                }
                else {
                    sourcesSet.add(src);
                }
            }
            const crName = String(d.creatorName || d.createdByName || '').trim();
            if (crName && !/^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(crName)) {
                sourcesSet.add(crName);
            }
            if (r.createdBy && typeof r.createdBy === 'object') {
                const byName = `${r.createdBy.firstName || ''} ${r.createdBy.lastName || ''}`.trim() || r.createdBy.name;
                if (byName)
                    sourcesSet.add(byName);
            }
        });
        res.status(200).json({
            campaigns: Array.from(campaignsSet).filter(Boolean).sort(),
            statuses: statusNames,
            sources: Array.from(sourcesSet).filter(Boolean).sort(),
            totalLeads: records.length
        });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to fetch lead filter metadata.' });
    }
});
router.post('/campaigns/bulk-assign', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        const { campaignName, agentNames, leads, startIndex = 0 } = req.body;
        if (!campaignName || !agentNames || !Array.isArray(agentNames) || agentNames.length === 0 || !Array.isArray(leads) || leads.length === 0) {
            res.status(400).json({ error: 'campaignName, agentNames, and leads array are required.' });
            return;
        }
        // Clean and validate agent names
        const cleanAgents = agentNames
            .map((a) => String(a || '').trim())
            .filter(Boolean);
        if (cleanAgents.length === 0) {
            res.status(400).json({ error: 'At least one valid agent name is required.' });
            return;
        }
        const leadModule = await ModuleDefinition_1.default.findOne({ organizationId: orgId, apiPath: 'leads' });
        if (!leadModule) {
            res.status(404).json({ error: 'Leads module definition not found.' });
            return;
        }
        // Strict equal distribution calculation
        const totalLeads = leads.length;
        const numAgents = cleanAgents.length;
        const basePerAgent = Math.floor(totalLeads / numAgents);
        const remainder = totalLeads % numAgents;
        let creatorName = 'Super Admin';
        try {
            if (userId) {
                const u = await User_1.default.findById(userId);
                if (u) {
                    creatorName = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.name || u.email?.split('@')[0] || 'Super Admin';
                }
            }
        }
        catch (_) { }
        // Track assigned counts per agent
        const agentCounts = {};
        cleanAgents.forEach(a => { agentCounts[a] = 0; });
        // Distribute leads among agents
        const recordsToCreate = [];
        const globalOffset = Number(startIndex || 0);
        leads.forEach((lead, idx) => {
            // Balanced round-robin with offset
            const assignedAgent = cleanAgents[(globalOffset + idx) % numAgents];
            agentCounts[assignedAgent] = (agentCounts[assignedAgent] || 0) + 1;
            // Parse names — robustly support all possible Excel/CSV column naming variations
            let extractedName = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('bank') || cleanK.includes('psm') || cleanK.includes('campaign') || cleanK.includes('source') || cleanK.includes('assignedto') || cleanK.includes('agent')) {
                    continue;
                }
                if (cleanK.includes('customer') ||
                    cleanK.includes('client') ||
                    cleanK.includes('leadname') ||
                    cleanK.includes('applicant') ||
                    cleanK.includes('borrower') ||
                    cleanK.includes('party') ||
                    cleanK.includes('contactperson') ||
                    cleanK.includes('custname') ||
                    cleanK === 'name' ||
                    cleanK === 'fullname' ||
                    cleanK === 'firstname' ||
                    cleanK === 'first' ||
                    cleanK === 'lead') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && !['N/A', 'UNNAMED', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                        extractedName = String(v).trim();
                        break;
                    }
                }
            }
            if (!extractedName) {
                extractedName = String(lead.firstName ||
                    lead.customerName ||
                    lead.customer ||
                    lead.name ||
                    lead.leadName ||
                    lead.fullName ||
                    '').trim();
            }
            // Do NOT default to "Unnamed"! If empty or "Unnamed", leave as blank ""
            if (extractedName.toUpperCase() === 'UNNAMED' || extractedName.toUpperCase() === 'N/A') {
                extractedName = '';
            }
            let fName = extractedName;
            let lName = lead.lastName || '';
            if (!lName && fName && fName.includes(' ')) {
                const parts = fName.split(' ');
                fName = parts[0];
                lName = parts.slice(1).join(' ');
            }
            // Extract dataCode from any possible column naming variation in Excel
            let rawDataCode = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('datacode') ||
                    cleanK.includes('leadcode') ||
                    cleanK.includes('customercode') ||
                    cleanK.includes('datano') ||
                    cleanK === 'code' ||
                    cleanK === 'dcode') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toUpperCase() !== 'N/A') {
                        rawDataCode = String(v).trim();
                        break;
                    }
                }
            }
            if (!rawDataCode) {
                rawDataCode = (lead.dataCode ||
                    lead.data_code ||
                    lead['Data Code'] ||
                    lead['data code'] ||
                    lead['DATA CODE'] ||
                    lead.datacode ||
                    lead.DataCode ||
                    lead.DATA_CODE ||
                    lead.leadCode ||
                    lead.lead_code ||
                    lead.code ||
                    '')?.toString().trim();
            }
            const finalDataCode = rawDataCode || '';
            // Universal phone / mobile extractor from any possible column name in Excel
            let phoneVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('psm') || cleanK.includes('datacode') || cleanK.includes('leadno') || cleanK.includes('slno')) {
                    continue;
                }
                if (cleanK.includes('phone') ||
                    cleanK.includes('mobile') ||
                    cleanK.includes('contact') ||
                    cleanK.includes('cell') ||
                    cleanK.includes('mob') ||
                    cleanK.includes('tel') ||
                    cleanK.includes('calling') ||
                    cleanK.includes('dial') ||
                    cleanK === 'number' ||
                    cleanK === 'no') {
                    if (v !== undefined && v !== null) {
                        let strV = String(v).trim().replace(/\.0+$/, '');
                        if (strV !== '' && !['N/A', 'UNDEFINED', 'NULL'].includes(strV.toUpperCase())) {
                            phoneVal = strV;
                            break;
                        }
                    }
                }
            }
            if (!phoneVal) {
                // Fallback: check if any value looks like a 10-12 digit phone number
                for (const [k, v] of Object.entries(lead)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('sl') || cleanK.includes('id') || cleanK.includes('code') || cleanK.includes('amount') || cleanK.includes('budget'))
                        continue;
                    if (v !== undefined && v !== null) {
                        const numStr = String(v).trim().replace(/[^0-9]/g, '');
                        if (numStr.length === 10 || (numStr.length === 12 && numStr.startsWith('91'))) {
                            phoneVal = String(v).trim().replace(/\.0+$/, '');
                            break;
                        }
                    }
                }
            }
            if (!phoneVal) {
                phoneVal = String(lead.phone || lead.mobile || lead.contactNumber || lead.name_contact_num || lead.contact_num || lead.contact || lead.mobileNo || '').trim().replace(/\.0+$/, '');
            }
            // Universal location / city / place extractor from Excel
            let locationVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('location') ||
                    cleanK.includes('city') ||
                    cleanK.includes('place') ||
                    cleanK.includes('area') ||
                    cleanK.includes('district') ||
                    cleanK.includes('branch') ||
                    cleanK.includes('address') ||
                    cleanK.includes('state') ||
                    cleanK.includes('town') ||
                    cleanK.includes('zone') ||
                    cleanK.includes('region') ||
                    cleanK.includes('territory')) {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                        locationVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!locationVal) {
                locationVal = (lead.city || lead.location || lead.Location || lead.LOCATION || lead.place || lead.address || '')?.toString().trim();
            }
            // Universal firm / company extractor from Excel
            let firmVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('company') ||
                    cleanK.includes('firm') ||
                    cleanK.includes('firmname') ||
                    cleanK.includes('companyname') ||
                    cleanK.includes('organization') ||
                    cleanK.includes('employer') ||
                    cleanK.includes('business')) {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                        firmVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!firmVal) {
                firmVal = (lead.company || lead.firm_name || lead.firmName || lead.firm || '')?.toString().trim();
            }
            // Extract loanType / product separately from Excel
            let rawLoanType = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('loantype') ||
                    cleanK.includes('product') ||
                    cleanK.includes('producttype') ||
                    cleanK.includes('facility') ||
                    cleanK.includes('scheme')) {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN', 'PERSONAL DETAILS'].includes(String(v).trim().toUpperCase())) {
                        rawLoanType = String(v).trim();
                        break;
                    }
                }
            }
            if (!rawLoanType) {
                rawLoanType = (lead.loanType || lead.product || lead['Loan Type'] || '')?.toString().trim();
            }
            // Lead category strictly what is in Excel, never defaulted
            let rawCategory = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK.includes('leadcat') ||
                    cleanK.includes('category') ||
                    cleanK.includes('leadtype') ||
                    cleanK.includes('cattype')) {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN'].includes(String(v).trim().toUpperCase())) {
                        rawCategory = String(v).trim();
                        break;
                    }
                }
            }
            if (!rawCategory) {
                rawCategory = (lead.leadCategory || lead.lead_category || lead['Lead Category'] || lead.category || '')?.toString().trim();
            }
            // Bank partner extractor from Excel
            let bankPartnerVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK === 'bank' ||
                    cleanK === 'bankpartner' ||
                    cleanK === 'bankingpartner' ||
                    cleanK === 'bankname') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toUpperCase() !== 'N/A') {
                        bankPartnerVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!bankPartnerVal) {
                bankPartnerVal = (lead.bankPartner || lead.bank || lead.bankName || '')?.toString().trim();
            }
            // Case details extractor from Excel
            let caseDetailsVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK === 'casedetails' || cleanK === 'casestatus' || cleanK === 'case') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toUpperCase() !== 'N/A') {
                        caseDetailsVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!caseDetailsVal) {
                caseDetailsVal = (lead.caseDetails || lead.case_details || lead.case_status || '')?.toString().trim();
            }
            // PSM extractor from Excel
            let psmVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK === 'psm' || cleanK === 'psmname') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toUpperCase() !== 'N/A') {
                        psmVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!psmVal) {
                psmVal = (lead.psm || lead.psmName || '')?.toString().trim();
            }
            // Amount / Budget extractor from Excel
            let budgetVal = '';
            for (const [k, v] of Object.entries(lead)) {
                const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                if (cleanK === 'amount' || cleanK === 'loanamount' || cleanK === 'budget' || cleanK === 'reqamount') {
                    if (v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim().toUpperCase() !== 'N/A') {
                        budgetVal = String(v).trim();
                        break;
                    }
                }
            }
            if (!budgetVal) {
                budgetVal = (lead.budget || lead.amount || lead.loanAmount || '')?.toString().trim();
            }
            recordsToCreate.push({
                organizationId: orgId,
                moduleId: leadModule._id,
                createdBy: userId,
                updatedBy: userId,
                data: {
                    ...lead,
                    firstName: fName,
                    lastName: lName,
                    phone: phoneVal,
                    mobile: phoneVal,
                    contactNumber: phoneVal,
                    name_contact_num: phoneVal,
                    mobileNo: phoneVal,
                    email: lead.email || '',
                    loanType: rawLoanType,
                    product: rawLoanType,
                    leadCategory: rawCategory,
                    lead_category: rawCategory,
                    budget: budgetVal,
                    amount: budgetVal,
                    loanAmount: budgetVal,
                    company: firmVal,
                    firmName: firmVal,
                    firm_name: firmVal,
                    salary: lead.salary || '',
                    city: locationVal,
                    location: locationVal,
                    presentAddress: locationVal,
                    dataCode: finalDataCode,
                    data_code: finalDataCode,
                    bankPartner: bankPartnerVal,
                    bank: bankPartnerVal,
                    caseDetails: caseDetailsVal,
                    psm: psmVal,
                    notes: lead.notes || lead.remarks || lead.remark || lead['Remarks'] || lead['remarks'] || '',
                    remarks: lead.notes || lead.remarks || lead.remark || lead['Remarks'] || lead['remarks'] || '',
                    status: (lead.status && String(lead.status).trim().toUpperCase() !== 'NEW') ? lead.status : 'Yet To Call',
                    dialStatus: 'Yet To Call',
                    source: creatorName,
                    creatorName: creatorName,
                    createdByName: creatorName,
                    campaign: campaignName,
                    campaignName: campaignName,
                    campaign_name: campaignName,
                    assignedTo: assignedAgent, // campaign telecaller
                    telecaller: assignedAgent,
                    pendingAt: '', // empty until user creates lead via Create Lead
                    assignToTeam: '',
                    isLeadCreated: false,
                    leadCreated: false,
                    fullName: `${fName} ${lName}`.trim(),
                    customerName: `${fName} ${lName}`.trim()
                }
            });
        });
        // Bulk insert custom records
        const result = await CustomRecord_1.default.insertMany(recordsToCreate);
        // Invalidate allocation stats cache, campaign caches, and dashboard/leads caches so counts refresh instantly
        cache_1.serverCache.invalidatePattern(`campaigns:alloc-stats:${orgId}`);
        cache_1.CacheInvalidators.invalidateCampaigns(orgId);
        cache_1.CacheInvalidators.invalidateDashboard(orgId);
        // Create Audit Log
        await AuditLog_1.default.create({
            organizationId: orgId,
            userId: userId,
            action: 'campaign.bulk_assign',
            resource: 'leads',
            details: {
                campaignName,
                agentCount: numAgents,
                assignedCount: result.length,
                breakdown: agentCounts
            }
        });
        // Generate notifications for assigned agents
        for (const [agentName, count] of Object.entries(agentCounts)) {
            if (count > 0) {
                await (0, notificationHelper_1.createNotification)({
                    organizationId: orgId,
                    recipient: agentName,
                    title: 'Campaign Leads Allocated',
                    message: `${count} lead(s) from campaign '${campaignName}' were allocated to you.`,
                    type: 'info',
                    link: '/my-campaign'
                });
            }
        }
        const equalText = remainder === 0
            ? `equally (${basePerAgent} leads each)`
            : `(${basePerAgent} leads each, with ${remainder} remainder distributed)`;
        const message = `Successfully assigned ${result.length} leads to ${numAgents} agents ${equalText}.`;
        res.status(201).json({
            message,
            totalAssigned: result.length,
            agentCount: numAgents,
            basePerAgent,
            remainder,
            breakdown: agentCounts
        });
    }
    catch (error) {
        console.error('Failed to bulk assign leads:', error);
        res.status(500).json({ error: error.message || 'Failed to bulk assign leads.' });
    }
});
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
const DEFAULT_CAMPAIGN_STATUSES = [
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
const DEFAULT_TRIGGER_STATUSES = ['HOT LEADS', 'WARM LEADS', 'COOL LEAD'];
const DEFAULT_DASHBOARD_STATUSES = ['HOT LEADS', 'WARM LEADS', 'COOL LEAD', 'FOLLOWUP'];
// GET campaign statuses, trigger statuses (Opens Create Lead), and dashboard statuses (Show in Dashboard)
router.get('/campaigns/statuses', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const org = await Organization_1.default.findById(orgId);
        const config = org?.themeSettings?.campaignStatusConfig;
        let statuses = Array.isArray(config?.statuses) && config.statuses.length > 0
            ? config.statuses
            : [...DEFAULT_CAMPAIGN_STATUSES];
        // Opens Create Lead triggers (default: HOT LEADS, WARM LEADS, COOL LEAD)
        let triggerStatuses = Array.isArray(config?.triggerStatuses) && config.triggerStatuses.length > 0
            ? config.triggerStatuses
            : [...DEFAULT_TRIGGER_STATUSES];
        // Show in Dashboard statuses
        let dashboardStatuses = Array.isArray(config?.dashboardStatuses) && config.dashboardStatuses.length > 0
            ? config.dashboardStatuses
            : [...DEFAULT_DASHBOARD_STATUSES];
        res.status(200).json({
            statuses,
            triggerStatuses,
            dashboardStatuses
        });
    }
    catch (error) {
        console.error('Failed to get campaign statuses:', error);
        res.status(500).json({ error: error.message || 'Failed to get campaign statuses' });
    }
});
// PUT update campaign statuses, triggers (Opens Create Lead), and dashboard visibility (Show in Dashboard)
router.put('/campaigns/statuses', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const { statuses, triggerStatuses, dashboardStatuses } = req.body;
        if (!Array.isArray(statuses)) {
            res.status(400).json({ error: 'Statuses must be an array of status names.' });
            return;
        }
        const org = await Organization_1.default.findById(orgId);
        if (!org) {
            res.status(404).json({ error: 'Organization not found.' });
            return;
        }
        const cleanedStatuses = Array.from(new Set(statuses
            .map((s) => String(s || '').trim())
            .filter(Boolean)));
        const cleanedTrigger = Array.from(new Set((triggerStatuses || [])
            .map((s) => String(s || '').trim().toUpperCase())
            .filter(Boolean)));
        const cleanedDashboard = Array.from(new Set((dashboardStatuses || [])
            .map((s) => String(s || '').trim().toUpperCase())
            .filter(Boolean)));
        const campaignStatusConfig = {
            statuses: cleanedStatuses.length > 0 ? cleanedStatuses : DEFAULT_CAMPAIGN_STATUSES,
            triggerStatuses: cleanedTrigger,
            dashboardStatuses: cleanedDashboard
        };
        org.themeSettings = {
            ...(org.themeSettings || {}),
            campaignStatusConfig
        };
        await org.save();
        // Synchronization with PostgreSQL 'statuses' table
        try {
            const existingDbStatuses = await Status_1.default.find({ organizationId: orgId });
            const existingMap = new Map();
            existingDbStatuses.forEach((st) => {
                existingMap.set(String(st.name || '').trim().toUpperCase(), st);
            });
            // Campaign statuses that are explicitly marked for Dashboard
            for (const dashStatusName of cleanedDashboard) {
                const upper = dashStatusName.toUpperCase();
                const strippedUpper = upper.replace(/\s+LEADS?$/i, '').trim();
                // Do not insert raw dialing queue dispositions into pipeline statuses table
                if (leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(upper) || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(strippedUpper) || upper === 'NEW' || upper === 'NEWS') {
                    continue;
                }
                let existing = existingMap.get(upper);
                if (!existing && strippedUpper) {
                    existing = existingMap.get(strippedUpper) || existingMap.get(`${strippedUpper} LEAD`) || existingMap.get(`${strippedUpper} LEADS`);
                }
                if (existing) {
                    if (existing.dashboardVisibility !== true) {
                        existing.dashboardVisibility = true;
                        await existing.save();
                    }
                }
                else {
                    // Create new status in statuses table ONLY if legitimate pipeline status
                    let color = '#06B6D4';
                    let icon = 'Snowflake';
                    if (upper.includes('HOT')) {
                        color = '#EF4444';
                        icon = 'Flame';
                    }
                    else if (upper.includes('WARM')) {
                        color = '#F59E0B';
                        icon = 'Sun';
                    }
                    else if (upper.includes('FOLLOW')) {
                        color = '#0284C7';
                        icon = 'PhoneCall';
                    }
                    await Status_1.default.create({
                        organizationId: orgId,
                        name: dashStatusName,
                        color,
                        icon,
                        pipelinePosition: existingDbStatuses.length + 1,
                        dashboardVisibility: true,
                        isFinal: false,
                        isSuccess: false,
                        order: existingDbStatuses.length + 1
                    });
                }
            }
            // Purge any accidental raw call dispositions from statuses table (NEVER purge real pipeline stages!)
            for (const st of existingDbStatuses) {
                const u = String(st.name || '').trim().toUpperCase();
                const stripped = u.replace(/\s+LEADS?$/i, '').trim();
                const isRawCallDisp = leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(u) || leadStatusHelper_1.RAW_CAMPAIGN_DISPOSITIONS.has(stripped) || u === 'NEW' || u === 'NEWS';
                if (isRawCallDisp) {
                    await (0, postgres_1.queryPg)('DELETE FROM statuses WHERE id = $1', [st._id || st.id]);
                }
            }
        }
        catch (syncErr) {
            console.warn('Error syncing campaign statuses with Status table:', syncErr);
        }
        cache_1.CacheInvalidators.invalidateStatuses(orgId);
        cache_1.CacheInvalidators.invalidateDashboard(orgId);
        cache_1.serverCache.clear();
        res.status(200).json({
            success: true,
            statuses: campaignStatusConfig.statuses,
            triggerStatuses: campaignStatusConfig.triggerStatuses,
            dashboardStatuses: campaignStatusConfig.dashboardStatuses
        });
    }
    catch (error) {
        console.error('Failed to update campaign statuses:', error);
        res.status(500).json({ error: error.message || 'Failed to update campaign statuses' });
    }
});
// GET my campaigns (assigned to logged in user)
router.get('/campaigns/my-campaigns', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        if (!userId) {
            res.status(401).json({ error: 'Unauthorized.' });
            return;
        }
        const userScopeKey = `${userId}:${req.user?.roleId || 'role'}`;
        const cacheKey = cache_1.CacheKeys.campaigns(orgId, userScopeKey);
        const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const { value: result, hit } = await cache_1.serverCache.getOrSet(cacheKey, 45, async () => {
            // 1. Get registered campaigns (cached) & leads module in parallel
            const [campaignRecords, leadModule] = await Promise.all([
                getCachedRegisteredCampaigns(orgId),
                getCachedModuleDef(orgId, 'leads')
            ]);
            const registeredCampaignNames = new Set(campaignRecords.map((c) => {
                const d = c.data || {};
                return (d.campaignName || d.name || d.source || '').toString().trim().toLowerCase();
            }).filter(Boolean));
            if (registeredCampaignNames.size === 0 || !leadModule) {
                return [];
            }
            // Hierarchy-aware scoping:
            const subIds = await hierarchy_1.HierarchyService.getSubordinateUserIds(String(userId), String(orgId));
            const scopeUserIds = Array.from(new Set([String(userId), ...subIds]));
            const scopeUsers = await User_1.default.find({ _id: { $in: scopeUserIds }, organizationId: orgId }).select('_id firstName lastName email userCode');
            const userTokens = new Set();
            const tokenToOwner = new Map();
            const registerToken = (tok, owner) => {
                if (!tok)
                    return;
                const clean = String(tok).toLowerCase().trim();
                if (!clean)
                    return;
                userTokens.add(clean);
                if (!tokenToOwner.has(clean)) {
                    tokenToOwner.set(clean, owner);
                }
            };
            scopeUsers.forEach((u) => {
                const uid = String(u._id || u.id);
                const isSelf = uid === String(userId);
                const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email || 'User';
                const owner = { userId: uid, name: fullName, isSelf };
                registerToken(u._id, owner);
                registerToken(u.id, owner);
                registerToken(fullName, owner);
                registerToken(u.email, owner);
                registerToken(u.userCode, owner);
            });
            const tokenArray = Array.from(userTokens);
            if (tokenArray.length === 0) {
                return [];
            }
            // Direct Index-Only Scan via covering index idx_cr_org_mod_mycamp_cover
            // (Zero heap fetches / zero JSONB parsing: 1,065ms-1,811ms -> <30ms)
            const aggSql = `
          SELECT
            lower(trim(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), ''))) as raw_camp,
            lower(trim(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))) as owner_token,
            COUNT(*)::int as total_assigned,
            COUNT(CASE WHEN (
              (LOWER(COALESCE(data->>'dialStatus', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR
              (LOWER(COALESCE(data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial')) OR
              ((CASE WHEN (data->>'callAttempts') ~ '^[0-9]+$' THEN (data->>'callAttempts')::int ELSE 0 END) > 0) OR
              (data->>'dialedAt' IS NOT NULL AND data->>'dialedAt' != '')
            ) THEN 1 END)::int as dialed,
            MIN(created_at) as earliest_lead_created_at
          FROM custom_records
          WHERE organization_id = $1
            AND module_id = $2
            AND lower(trim(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))) = ANY($3::text[])
          GROUP BY 1, 2
        `;
            const rows = await (0, postgres_1.queryPg)(aggSql, [orgId, leadModule._id || leadModule.id, tokenArray]);
            const canonicalCampByLower = new Map();
            campaignRecords.forEach((c) => {
                const cd = c.data || {};
                const key = (cd.campaignName || cd.name || cd.source || '').toString().trim().toLowerCase();
                if (key && !canonicalCampByLower.has(key)) {
                    canonicalCampByLower.set(key, c);
                }
            });
            const campMap = new Map();
            (rows || []).forEach((r) => {
                const lower = (r.raw_camp || '').trim().toLowerCase();
                if (!lower || !registeredCampaignNames.has(lower))
                    return;
                const canonical = canonicalCampByLower.get(lower);
                const campName = canonical ? (canonical.data?.campaignName || canonical.data?.name || r.raw_camp) : r.raw_camp;
                const totalAssigned = parseInt(r.total_assigned, 10) || 0;
                const dialed = parseInt(r.dialed, 10) || 0;
                const createdAt = canonical?.createdAt || r.earliest_lead_created_at || new Date();
                if (!campMap.has(lower)) {
                    campMap.set(lower, {
                        campaignName: campName,
                        totalAssigned: 0,
                        dialed: 0,
                        myTotalAssigned: 0,
                        myDialed: 0,
                        teamTotalAssigned: 0,
                        teamDialed: 0,
                        createdAt,
                        ownersMap: new Map()
                    });
                }
                const entry = campMap.get(lower);
                entry.totalAssigned += totalAssigned;
                entry.dialed += dialed;
                const ownerInfo = tokenToOwner.get((r.owner_token || '').trim().toLowerCase());
                if (ownerInfo) {
                    if (ownerInfo.isSelf) {
                        entry.myTotalAssigned += totalAssigned;
                        entry.myDialed += dialed;
                    }
                    else {
                        entry.teamTotalAssigned += totalAssigned;
                        entry.teamDialed += dialed;
                    }
                    const existingOwner = entry.ownersMap.get(ownerInfo.userId);
                    if (existingOwner) {
                        existingOwner.count += totalAssigned;
                        existingOwner.dialed += dialed;
                    }
                    else {
                        entry.ownersMap.set(ownerInfo.userId, { ...ownerInfo, count: totalAssigned, dialed });
                    }
                }
            });
            return Array.from(campMap.values())
                .map((entry) => {
                const assignedToUsers = Array.from(entry.ownersMap.values()).sort((a, b) => {
                    if (a.isSelf !== b.isSelf)
                        return a.isSelf ? -1 : 1;
                    return a.name.localeCompare(b.name);
                });
                const isMine = assignedToUsers.some((u) => u.isSelf);
                const yetToDial = Math.max(0, entry.totalAssigned - entry.dialed);
                const myYetToDial = Math.max(0, entry.myTotalAssigned - entry.myDialed);
                const teamYetToDial = Math.max(0, entry.teamTotalAssigned - entry.teamDialed);
                return {
                    campaignName: entry.campaignName,
                    totalAssigned: entry.totalAssigned,
                    dialed: entry.dialed,
                    yetToDial,
                    myTotalAssigned: entry.myTotalAssigned,
                    myDialed: entry.myDialed,
                    myYetToDial,
                    teamTotalAssigned: entry.teamTotalAssigned,
                    teamDialed: entry.teamDialed,
                    teamYetToDial,
                    createdAt: entry.createdAt,
                    dailyTarget: 200,
                    isMine,
                    hasSubordinates: subIds.length > 0,
                    assignedToUsers
                };
            })
                .filter((c) => c && c.totalAssigned > 0);
        }, { forceRefresh });
        res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
        res.status(200).json({ campaigns: result });
    }
    catch (error) {
        console.error('Failed to get my campaigns:', error);
        res.status(500).json({ error: 'Failed to retrieve campaigns.' });
    }
});
// GET my campaign details (assigned leads under campaignName with instant pagination & background prefetching support)
router.get('/campaigns/my-campaigns/details/:campaignName', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const userId = req.user?.id;
        const { campaignName } = req.params;
        if (!userId) {
            res.status(401).json({ error: 'Unauthorized.' });
            return;
        }
        const decodedCampaignName = decodeURIComponent(campaignName).trim();
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const isAll = req.query.all === 'true';
        const limit = isAll ? 0 : Math.max(1, parseInt(req.query.limit) || 10);
        const tab = (req.query.tab || req.query.filter || 'all').trim();
        const tabLower = tab.toLowerCase();
        const search = (req.query.search || '').trim();
        const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const rawOwnerScope = String(req.query.ownerScope || 'all').trim().toLowerCase();
        const ownerScope = rawOwnerScope === 'mine' ? 'mine' : (rawOwnerScope === 'team' ? 'team' : 'all');
        const detailsCacheKey = cache_1.CacheKeys.campaignDetails(orgId, `${userId}:${ownerScope}:${decodedCampaignName}:${page}:${limit}:${tabLower}:${search}:${isAll}`);
        // Cached lookups for leads module & registered campaigns (avoids repeated regex scans)
        const [leadModule, registeredCampaignRecords] = await Promise.all([
            getCachedModuleDef(orgId, 'leads'),
            getCachedRegisteredCampaigns(orgId)
        ]);
        const moduleId = leadModule?._id || leadModule?.id;
        const escName = decodedCampaignName.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const campLowerTarget = decodedCampaignName.toLowerCase().trim();
        if (registeredCampaignRecords.length > 0) {
            const exists = registeredCampaignRecords.some((c) => {
                const d = c.data || {};
                return (String(d.campaignName || '').trim().toLowerCase() === campLowerTarget ||
                    String(d.name || '').trim().toLowerCase() === campLowerTarget ||
                    String(d.source || '').trim().toLowerCase() === campLowerTarget);
            });
            if (!exists) {
                res.status(200).json({
                    leads: [],
                    stats: { totalAllocated: 0, dialed: 0, yetToDial: 0, overallRate: 0 },
                    pagination: { total: 0, page: 1, limit, totalPages: 1 }
                });
                return;
            }
        }
        // 1. Ultra-fast indexed PostgreSQL direct execution with single-flight caching (<20ms)
        try {
            const { value: payload, hit } = await cache_1.serverCache.getOrSet(detailsCacheKey, 30, async () => {
                const baseParams = [orgId];
                const baseConds = ['organization_id = $1'];
                if (moduleId) {
                    baseParams.push(moduleId);
                    baseConds.push(`module_id = $${baseParams.length}`);
                }
                // Apply owner scoping whenever not doing an unscoped full export (?all=true without mine/team filter)
                const applyOwnerFilter = !isAll || ownerScope === 'mine' || ownerScope === 'team';
                // For scoped campaign views, align 1:1 with /my-campaigns so PG uses idx_cr_org_mod_mycamp_cover directly.
                // For unscoped ?all=true export, use the 4 existing individual campaign indexes.
                baseParams.push(campLowerTarget);
                const campParamIdx = baseParams.length;
                if (applyOwnerFilter) {
                    baseConds.push(`lower(trim(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), ''))) = $${campParamIdx}`);
                }
                else {
                    baseConds.push(`(
          LOWER(TRIM(data->>'campaignName')) = $${campParamIdx} OR
          LOWER(TRIM(data->>'campaign')) = $${campParamIdx} OR
          LOWER(TRIM(data->>'source')) = $${campParamIdx} OR
          LOWER(TRIM(data->>'campaign_name')) = $${campParamIdx}
        )`);
                }
                // Hierarchy-aware scoping using exact expression from idx_cr_org_mod_mycamp_cover
                // Respects ownerScope: 'mine' = strictly self, 'team' = strictly subordinates, 'all' = self + subordinates
                if (applyOwnerFilter) {
                    let scopeUserIds = [];
                    if (ownerScope === 'mine') {
                        scopeUserIds = [String(userId)];
                    }
                    else {
                        const subIds = await hierarchy_1.HierarchyService.getSubordinateUserIds(String(userId), String(orgId));
                        if (ownerScope === 'team') {
                            scopeUserIds = Array.from(new Set(subIds.filter((id) => String(id) !== String(userId))));
                        }
                        else {
                            scopeUserIds = Array.from(new Set([String(userId), ...subIds]));
                        }
                    }
                    const scopeUsers = scopeUserIds.length > 0
                        ? await User_1.default.find({ _id: { $in: scopeUserIds }, organizationId: orgId }).select('_id firstName lastName email userCode')
                        : [];
                    const userTermsSet = new Set();
                    scopeUsers.forEach((u) => {
                        if (u._id)
                            userTermsSet.add(String(u._id).trim().toLowerCase());
                        if (u.id)
                            userTermsSet.add(String(u.id).trim().toLowerCase());
                        if (u.userCode)
                            userTermsSet.add(String(u.userCode).trim().toLowerCase());
                        if (u.email)
                            userTermsSet.add(String(u.email).trim().toLowerCase());
                        const full = `${u.firstName || ''} ${u.lastName || ''}`.trim().toLowerCase();
                        if (full)
                            userTermsSet.add(full);
                    });
                    const userTerms = Array.from(userTermsSet);
                    if (userTerms.length > 0) {
                        baseParams.push(userTerms);
                        const uIdx = baseParams.length;
                        baseConds.push(`lower(trim(COALESCE(NULLIF(data->>'assignedTo', ''), NULLIF(data->>'telecaller', ''), ''))) = ANY($${uIdx}::text[])`);
                    }
                    else {
                        baseConds.push('1=0');
                    }
                }
                const baseWhere = baseConds.join(' AND ');
                // Query total overall stats for this campaign (<5ms)
                const statsSql = `
        SELECT
          COUNT(*)::int as total_allocated,
          COUNT(CASE WHEN
            (LOWER(COALESCE(data->>'dialStatus', data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial'))
          THEN 1 END)::int as dialed
        FROM custom_records
        WHERE ${baseWhere}
      `;
                // Now build current filtered query
                const filterParams = [...baseParams];
                const filterConds = [...baseConds];
                if (tabLower === 'dialed') {
                    filterConds.push(`(
          (LOWER(COALESCE(data->>'dialStatus', data->>'status', '')) NOT IN ('', 'yet to call', 'not called', 'new', 'yet to dial'))
        )`);
                }
                else if (tabLower === 'yettodial') {
                    filterConds.push(`(
          (LOWER(COALESCE(data->>'dialStatus', data->>'status', '')) IN ('', 'yet to call', 'not called', 'new', 'yet to dial'))
        )`);
                }
                if (search) {
                    filterParams.push(`%${search}%`);
                    const searchIdx = filterParams.length;
                    filterConds.push(`(
          (data->>'firstName') ILIKE $${searchIdx} OR
          (data->>'lastName') ILIKE $${searchIdx} OR
          (data->>'customerName') ILIKE $${searchIdx} OR
          (data->>'customer') ILIKE $${searchIdx} OR
          (data->>'company') ILIKE $${searchIdx} OR
          (data->>'firmName') ILIKE $${searchIdx} OR
          (data->>'firm_name') ILIKE $${searchIdx} OR
          (data->>'phone') ILIKE $${searchIdx} OR
          (data->>'mobile') ILIKE $${searchIdx} OR
          (data->>'contactNumber') ILIKE $${searchIdx} OR
          (data->>'name_contact_num') ILIKE $${searchIdx} OR
          (data->>'dataCode') ILIKE $${searchIdx} OR
          (data->>'data_code') ILIKE $${searchIdx} OR
          (data->>'city') ILIKE $${searchIdx} OR
          (data->>'location') ILIKE $${searchIdx} OR
          (data->>'notes') ILIKE $${searchIdx} OR
          (data->>'remarks') ILIKE $${searchIdx} OR
          (data->>'caseDetails') ILIKE $${searchIdx} OR
          (data->>'leadCategory') ILIKE $${searchIdx} OR
          (data->>'loanType') ILIKE $${searchIdx}
        )`);
                }
                const filteredWhere = filterConds.join(' AND ');
                // Only compute count(*) OVER() when search is active — otherwise statsSql already provides exact counts
                // For !isAll, MATERIALIZED CTE prevents PG from gambling on global idx_cr_created_at and forces idx_cr_org_mod_mycamp_cover.
                // For isAll, prefixing ORDER BY with constant (org, mod, camp_expr) forces idx_cr_org_mod_camp_norm_created.
                const needWindowCount = limit > 0 && Boolean(search);
                const campNormExpr = `lower(trim(COALESCE(NULLIF(data->>'campaignName', ''), NULLIF(data->>'campaign', ''), NULLIF(data->>'source', ''), NULLIF(data->>'campaign_name', ''), '')))`;
                const fetchParams = [...filterParams];
                let limitOffsetClause = '';
                if (limit > 0) {
                    const skip = (page - 1) * limit;
                    fetchParams.push(limit);
                    limitOffsetClause += ` LIMIT $${fetchParams.length}`;
                    fetchParams.push(skip);
                    limitOffsetClause += ` OFFSET $${fetchParams.length}`;
                }
                else {
                    // Safe upper bound for full export (?all=true) to prevent Node.js OOM
                    const maxExportLimit = 25000;
                    fetchParams.push(maxExportLimit);
                    limitOffsetClause += ` LIMIT $${fetchParams.length}`;
                }
                const fetchSql = applyOwnerFilter
                    ? `
          WITH scoped AS MATERIALIZED (
            SELECT id, data, created_at, updated_at, created_by
            FROM custom_records
            WHERE ${filteredWhere}
          )
          SELECT id, data, created_at, updated_at, created_by ${needWindowCount ? ', count(*) OVER() as full_count' : ''}
          FROM scoped
          ORDER BY created_at ASC, id ASC
          ${limitOffsetClause}
        `
                    : `
          SELECT id, data, created_at, updated_at, created_by ${needWindowCount ? ', count(*) OVER() as full_count' : ''}
          FROM custom_records
          WHERE ${filteredWhere}
          ORDER BY created_at ASC, id ASC
          ${limitOffsetClause}
        `;
                // Execute stats and fetch simultaneously in parallel for instant response (<25ms)
                const [statsRes, rows] = await Promise.all([
                    (0, postgres_1.queryPg)(statsSql, baseParams),
                    (0, postgres_1.queryPg)(fetchSql, fetchParams)
                ]);
                const creatorIds = Array.from(new Set(rows.map((r) => r.created_by).filter(Boolean)));
                const userMap = {};
                if (creatorIds.length > 0) {
                    try {
                        const matchedUsers = await User_1.default.find({ _id: { $in: creatorIds } }).select('_id firstName lastName name email').lean();
                        matchedUsers.forEach((u) => {
                            const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.name || u.email?.split('@')[0] || '';
                            if (fullName) {
                                userMap[u._id.toString()] = fullName;
                            }
                        });
                    }
                    catch (uErr) {
                        console.warn('Could not populate user creators:', uErr);
                    }
                }
                const totalAllocated = statsRes[0]?.total_allocated || 0;
                const dialed = statsRes[0]?.dialed || 0;
                const yetToDial = Math.max(0, totalAllocated - dialed);
                let filteredTotal = 0;
                if (limit === 0) {
                    filteredTotal = rows.length;
                }
                else if (needWindowCount && rows.length > 0) {
                    filteredTotal = parseInt(rows[0].full_count, 10) || rows.length;
                }
                else if (tabLower === 'all' && !search) {
                    filteredTotal = totalAllocated;
                }
                else if (tabLower === 'dialed' && !search) {
                    filteredTotal = dialed;
                }
                else if (tabLower === 'yettodial' && !search) {
                    filteredTotal = yetToDial;
                }
                else {
                    filteredTotal = rows.length;
                }
                const leads = rows.map((r) => {
                    const d = { ...(r.data || {}) };
                    // Normalize legacy bulk-upload placeholder status 'New' to 'Yet To Call' so UI badge & dropdown stay consistent
                    const rawStUpper = String(d.status || '').trim().toUpperCase();
                    if (!rawStUpper || rawStUpper === 'NEW' || rawStUpper === 'NOT CALLED' || rawStUpper === 'YET TO DIAL') {
                        d.status = 'Yet To Call';
                    }
                    // Resolve assigned telecaller or caller
                    const assignedPerson = String((d.assignedTo && typeof d.assignedTo === 'object' ? `${d.assignedTo.firstName || ''} ${d.assignedTo.lastName || ''}`.trim() : d.assignedTo) ||
                        d.dialedBy ||
                        d.callerName ||
                        d.telecaller ||
                        '').trim();
                    const existingCreator = String(d.creatorName || d.createdByName || '').trim();
                    const dbCreator = (r.created_by && userMap[r.created_by.toString()]) || '';
                    let realCreator = '';
                    if (existingCreator && existingCreator.toLowerCase() !== 'super admin') {
                        realCreator = existingCreator;
                    }
                    else if (assignedPerson && assignedPerson.toLowerCase() !== 'super admin') {
                        realCreator = assignedPerson;
                    }
                    else if (dbCreator && dbCreator.toLowerCase() !== 'super admin') {
                        realCreator = dbCreator;
                    }
                    else {
                        realCreator = assignedPerson || dbCreator || 'Telecaller';
                    }
                    d.creatorName = realCreator;
                    d.createdByName = realCreator;
                    const s = String(d.source || '').trim();
                    const camp = String(d.campaignName || d.campaign || d.campaign_name || decodedCampaignName || '').trim();
                    const isCampSource = !s || (camp && s.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s);
                    if (isCampSource || s.toLowerCase() === 'super admin') {
                        d.source = (realCreator && realCreator.toLowerCase() !== 'super admin') ? realCreator : (assignedPerson || 'Telecaller');
                    }
                    // 1. Ensure customerName / leadName is populated from any available column
                    let rawCust = String(d.customerName || d.firstName || '').trim();
                    if (!rawCust || ['UNNAMED', 'N/A', 'UNDEFINED', 'NULL'].includes(rawCust.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('bank') || cleanK.includes('psm') || cleanK.includes('campaign') || cleanK.includes('source') || cleanK.includes('assignedto') || cleanK.includes('agent'))
                                continue;
                            if (cleanK.includes('customer') || cleanK.includes('client') || cleanK.includes('leadname') ||
                                cleanK.includes('applicant') || cleanK.includes('borrower') || cleanK.includes('party') ||
                                cleanK.includes('contactperson') || cleanK.includes('custname') || cleanK === 'name' || cleanK === 'fullname' || cleanK === 'firstname' || cleanK === 'lead') {
                                if (v && String(v).trim() && !['UNNAMED', 'N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                                    d.customerName = String(v).trim();
                                    d.firstName = String(v).trim();
                                    d.fullName = String(v).trim();
                                    break;
                                }
                            }
                        }
                    }
                    // 2. Ensure phone / mobile is populated from any available column
                    let rawPhone = String(d.phone || d.mobile || d.contactNumber || d.mobileNo || '').trim();
                    if (!rawPhone || ['N/A', 'UNDEFINED', 'NULL', 'XXXXXXXXXX'].includes(rawPhone.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('psm') || cleanK.includes('datacode') || cleanK.includes('leadno') || cleanK.includes('slno'))
                                continue;
                            if (cleanK.includes('phone') || cleanK.includes('mobile') || cleanK.includes('contact') ||
                                cleanK.includes('cell') || cleanK.includes('mob') || cleanK.includes('tel') ||
                                cleanK.includes('calling') || cleanK.includes('dial') || cleanK === 'number' || cleanK === 'no') {
                                if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                                    const cleanP = String(v).trim().replace(/\.0+$/, '');
                                    d.phone = cleanP;
                                    d.mobile = cleanP;
                                    d.contactNumber = cleanP;
                                    break;
                                }
                            }
                        }
                    }
                    // 3. Ensure city / location is populated from any available column
                    let rawLoc = String(d.city || d.location || d.place || '').trim();
                    if (!rawLoc || ['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(rawLoc.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('location') || cleanK.includes('city') || cleanK.includes('place') ||
                                cleanK.includes('area') || cleanK.includes('district') || cleanK.includes('branch') ||
                                cleanK.includes('address') || cleanK.includes('state') || cleanK.includes('town') ||
                                cleanK.includes('zone') || cleanK.includes('region')) {
                                if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                                    d.city = String(v).trim();
                                    d.location = String(v).trim();
                                    break;
                                }
                            }
                        }
                    }
                    // 4. Ensure dataCode is populated from any available column
                    let rawCode = String(d.dataCode || d.data_code || d.code || '').trim();
                    if (!rawCode || ['N/A', 'UNDEFINED', 'NULL'].includes(rawCode.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('datacode') || cleanK.includes('leadcode') || cleanK.includes('customercode') || cleanK.includes('datano') || cleanK === 'code' || cleanK === 'dcode') {
                                if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                                    d.dataCode = String(v).trim();
                                    d.data_code = String(v).trim();
                                    break;
                                }
                            }
                        }
                    }
                    // 5. Ensure company / firm is populated from any available column
                    let rawFirm = String(d.company || d.firm || d.firmName || d.firm_name || '').trim();
                    if (!rawFirm || ['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(rawFirm.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('employer') || cleanK.includes('organization') || cleanK.includes('business')) {
                                if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                                    d.company = String(v).trim();
                                    d.firmName = String(v).trim();
                                    break;
                                }
                            }
                        }
                    }
                    // 6. Ensure leadCategory is populated from any available column
                    let rawCat = String(d.leadCategory || d.lead_category || d.category || '').trim();
                    if (!rawCat || ['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN'].includes(rawCat.toUpperCase())) {
                        for (const [k, v] of Object.entries(d)) {
                            const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                            if (cleanK.includes('leadcat') || cleanK.includes('category') || cleanK.includes('leadtype') || cleanK.includes('cattype')) {
                                if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL', 'PERSONAL LOAN'].includes(String(v).trim().toUpperCase())) {
                                    d.leadCategory = String(v).trim();
                                    d.lead_category = String(v).trim();
                                    break;
                                }
                            }
                        }
                    }
                    // 7. Ensure loanAmount / amount / budget
                    const rawAmt = d.loanAmount || d.amount || d.budget || d['Loan Amount'] || d['Loan amount'] || d['loan amount'] || d['Amount'] || d['amount'] || d.loan_amount || d.requiredLoan;
                    if (rawAmt !== undefined && rawAmt !== null && String(rawAmt).trim() !== '') {
                        d.loanAmount = rawAmt;
                        d.amount = rawAmt;
                    }
                    // 8. Ensure loanType / product
                    const rawLt = d.loanType || d.product || d['Loan type'] || d['Loan Type'] || d['loan type'] || d.loan_type || d.productType || d.serviceType || d.loanProduct;
                    if (rawLt && String(rawLt).trim() !== '') {
                        d.loanType = String(rawLt).trim();
                        d.product = String(rawLt).trim();
                    }
                    // 9. Ensure bankNames / bankPartner
                    const rawBank = d.bankNames || d.bank || d.bankPartner || d.businessPartner || d['Bank Names'] || d['Bank Name'] || d['bank name'] || d.bankName || d.bank_partner;
                    if (rawBank && String(rawBank).trim() !== '') {
                        d.bankNames = String(rawBank).trim();
                        d.bankPartner = String(rawBank).trim();
                        d.bank = String(rawBank).trim();
                        d.businessPartner = String(rawBank).trim();
                    }
                    // 10. Ensure psm
                    const rawPsm = d.psm || d.psmName || d.psm_name || d['PSM'] || d['psm'] || d.manager;
                    if (rawPsm && String(rawPsm).trim() !== '') {
                        d.psm = String(rawPsm).trim();
                        d.psmName = String(rawPsm).trim();
                    }
                    // 11. Ensure caseDetails
                    const rawCd = d.caseDetails || d.case_details || d['CASE DEATAILS'] || d['CASE DETAILS'] || d['Case Details'] || d.caseStatus;
                    if (rawCd && String(rawCd).trim() !== '') {
                        d.caseDetails = String(rawCd).trim();
                    }
                    // 12. Ensure remarks
                    const rawRem = d.remarks || d.notes || d.remark || d['Remarks'] || d['remarks'];
                    if (rawRem && String(rawRem).trim() !== '') {
                        d.remarks = String(rawRem).trim();
                    }
                    const isDialed = d.dialedAt || d.lastCallDate || (d.callAttempts && Number(d.callAttempts) > 0) ||
                        (d.status && !['YET TO CALL', 'NOT CALLED', 'NEW', 'YET TO DIAL'].includes(String(d.status).trim().toUpperCase()));
                    if (!isDialed) {
                        if (d.psm && (d.psm === decodedCampaignName || String(d.psm).toUpperCase() === 'N/A' || String(d.psm).includes('DEMO'))) {
                            delete d.psm;
                            delete d.psmName;
                        }
                    }
                    return {
                        _id: r.id,
                        id: r.id,
                        data: d,
                        createdBy: r.created_by,
                        createdByName: d.creatorName,
                        createdAt: r.created_at,
                        updatedAt: r.updated_at
                    };
                });
                return {
                    leads,
                    total: filteredTotal,
                    page,
                    limit: limit || filteredTotal,
                    totalPages: limit > 0 ? Math.ceil(filteredTotal / limit) : 1,
                    totalAllocated,
                    dialed,
                    yetToDial
                };
            }, { forceRefresh });
            res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
            res.status(200).json(payload);
            return;
        }
        catch (pgErr) {
            console.warn('Fast PG query failed, falling back to model query:', pgErr);
        }
        // 2. Graceful Fallback via CustomRecord Model
        const currentUser = await User_1.default.findOne({ _id: userId, organizationId: orgId }).select('_id firstName lastName email userCode');
        const campaignRegex = new RegExp('^\\s*' + escName + '\\s*$', 'i');
        const matchFilter = {
            $or: [
                { 'data.source': campaignRegex },
                { 'data.campaignName': campaignRegex },
                { 'data.campaign': campaignRegex },
                { 'data.campaign_name': campaignRegex }
            ]
        };
        const query = {
            organizationId: orgId,
            ...(moduleId ? { moduleId } : {}),
            ...matchFilter
        };
        if (!isAll) {
            const userFilters = [
                { createdBy: userId },
                { 'data.assignedTo': userId.toString() }
            ];
            if (currentUser) {
                const fullName = `${currentUser.firstName || ''} ${currentUser.lastName || ''}`.trim();
                if (fullName) {
                    const escName = fullName.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                    userFilters.push({ 'data.assignedTo': new RegExp('^\\s*' + escName + '\\s*$', 'i') });
                }
                if (currentUser.firstName) {
                    const escFirst = currentUser.firstName.trim().replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                    userFilters.push({ 'data.assignedTo': new RegExp('^\\s*' + escFirst + '\\s*$', 'i') });
                }
                if (currentUser.email) {
                    const escEmail = currentUser.email.trim().replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                    userFilters.push({ 'data.assignedTo': new RegExp('^\\s*' + escEmail + '\\s*$', 'i') });
                }
                if (currentUser.userCode) {
                    const escCode = currentUser.userCode.trim().replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                    userFilters.push({ 'data.assignedTo': new RegExp('^\\s*' + escCode + '\\s*$', 'i') });
                }
            }
            query.$and = [{ $or: userFilters }];
        }
        const LEAD_PROJECTION = '_id data.firstName data.lastName data.customerName data.customer data.company data.firmName data.firm_name data.phone data.mobile data.mobileNo data.contactNumber data.name_contact_num data.contactNum data.contact_num data.phoneNumber data.phone_number data.contact data.city data.location data.dataCode data.data_code data.status data.dialStatus data.notes data.remarks data.caseDetails data.leadCategory data.lead_category data.loanType data.businessPartner data.bank data.bankName data.budget data.amount data.assignedTo data.callAttempts data.dialedAt data.source data.campaignName data.createdDate createdAt';
        const totalCount = await CustomRecord_1.default.countDocuments(query);
        const queryChain = CustomRecord_1.default.find(query)
            .populate('createdBy', 'firstName lastName name email')
            .select('_id data createdBy updatedBy createdAt updatedAt')
            .sort({ createdAt: -1 });
        if (limit > 0) {
            queryChain.skip((page - 1) * limit).limit(limit);
        }
        const rawLeads = await queryChain.lean();
        const leads = rawLeads.map((l) => {
            const d = { ...(l.data || {}) };
            const creatorName = l.createdBy && typeof l.createdBy === 'object'
                ? (`${l.createdBy.firstName || ''} ${l.createdBy.lastName || ''}`.trim() || l.createdBy.name || l.createdBy.email?.split('@')[0] || 'Super Admin')
                : (d.creatorName || d.createdByName || 'Super Admin');
            d.creatorName = creatorName;
            d.createdByName = creatorName;
            const s = String(d.source || '').trim();
            const camp = String(d.campaignName || d.campaign || d.campaign_name || '').trim();
            if (!s || (camp && s.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s)) {
                d.source = creatorName;
            }
            const rawCust = String(d.customerName || d.firstName || '').trim();
            if (!rawCust || rawCust.toUpperCase() === 'UNNAMED' || rawCust.toUpperCase() === 'N/A') {
                let altName = '';
                for (const [k, v] of Object.entries(d)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('bank') || cleanK.includes('psm') || cleanK.includes('campaign') || cleanK.includes('source') || cleanK.includes('assignedto') || cleanK.includes('agent'))
                        continue;
                    if (cleanK.includes('customer') || cleanK.includes('client') || cleanK.includes('leadname') ||
                        cleanK.includes('applicant') || cleanK.includes('borrower') || cleanK.includes('party') ||
                        cleanK.includes('contactperson') || cleanK.includes('custname') || cleanK === 'name' || cleanK === 'fullname' || cleanK === 'firstname' || cleanK === 'lead') {
                        if (v && String(v).trim() && !['UNNAMED', 'N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                            altName = String(v).trim();
                            break;
                        }
                    }
                }
                if (altName) {
                    d.customerName = altName;
                    d.firstName = altName;
                    d.fullName = altName;
                }
            }
            // Universal phone extractor fallback
            if (!d.phone && !d.mobile) {
                for (const [k, v] of Object.entries(d)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('psm') || cleanK.includes('datacode') || cleanK.includes('leadno') || cleanK.includes('slno'))
                        continue;
                    if (cleanK.includes('phone') || cleanK.includes('mobile') ||
                        cleanK.includes('contact') || cleanK.includes('cell') ||
                        cleanK.includes('mob') || cleanK.includes('tel') || cleanK.includes('calling') || cleanK.includes('dial') || cleanK === 'number' || cleanK === 'no') {
                        if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                            const cleanP = String(v).trim().replace(/\.0+$/, '');
                            d.phone = cleanP;
                            d.mobile = cleanP;
                            d.mobileNo = cleanP;
                            break;
                        }
                    }
                }
            }
            // Universal city / location fallback
            if (!d.city && !d.location) {
                for (const [k, v] of Object.entries(d)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('location') || cleanK.includes('city') || cleanK.includes('place') ||
                        cleanK.includes('area') || cleanK.includes('district') || cleanK.includes('branch') ||
                        cleanK.includes('address') || cleanK.includes('state') || cleanK.includes('town')) {
                        if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                            d.city = String(v).trim();
                            d.location = String(v).trim();
                            break;
                        }
                    }
                }
            }
            // Universal dataCode fallback
            if (!d.dataCode && !d.data_code) {
                for (const [k, v] of Object.entries(d)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('datacode') || cleanK.includes('leadcode') || cleanK.includes('customercode') || cleanK.includes('datano') || cleanK === 'code' || cleanK === 'dcode') {
                        if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL'].includes(String(v).trim().toUpperCase())) {
                            d.dataCode = String(v).trim();
                            d.data_code = String(v).trim();
                            break;
                        }
                    }
                }
            }
            // Universal company / firm fallback
            if (!d.company && !d.firm) {
                for (const [k, v] of Object.entries(d)) {
                    const cleanK = k.toLowerCase().replace(/[^a-z0-9]/g, '');
                    if (cleanK.includes('company') || cleanK.includes('firm') || cleanK.includes('employer') || cleanK.includes('organization') || cleanK.includes('business')) {
                        if (v && String(v).trim() && !['N/A', 'UNDEFINED', 'NULL', '—', '-'].includes(String(v).trim().toUpperCase())) {
                            d.company = String(v).trim();
                            d.firmName = String(v).trim();
                            break;
                        }
                    }
                }
            }
            const isDialed = d.dialedAt || d.lastCallDate || (d.callAttempts && Number(d.callAttempts) > 0) ||
                (d.status && !['YET TO CALL', 'NOT CALLED', 'NEW', 'YET TO DIAL'].includes(String(d.status).trim().toUpperCase()));
            if (!isDialed) {
                if (d.psm && (d.psm === d.assignedTo || d.psm === decodedCampaignName || String(d.psm).toUpperCase() === 'N/A' || String(d.psm).includes('DEMO'))) {
                    delete d.psm;
                    delete d.psmName;
                }
                if (d.loanType === 'PERSONAL LOAN' || d.loanType === 'PERSONAL DETAILS') {
                    delete d.loanType;
                }
                if (d.leadCategory === 'PERSONAL LOAN') {
                    delete d.leadCategory;
                    delete d.lead_category;
                }
            }
            return { ...l, data: d, createdByName: creatorName };
        });
        const payload = {
            leads,
            total: totalCount,
            page,
            limit: limit || totalCount,
            totalPages: limit > 0 ? Math.ceil(totalCount / limit) : 1,
            totalAllocated: totalCount,
            dialed: 0,
            yetToDial: totalCount
        };
        cache_1.serverCache.set(detailsCacheKey, payload, 30);
        res.setHeader('X-Cache', 'MISS');
        res.status(200).json(payload);
    }
    catch (error) {
        console.error('Failed to get my campaign details:', error);
        res.status(500).json({ error: 'Failed to retrieve campaign details.' });
    }
});
// Helper to resolve canonical synonyms across dashboard and lead statuses
function getStatusSynonyms(statusVal) {
    if (!statusVal || typeof statusVal !== 'string')
        return [];
    const clean = statusVal.trim();
    const upper = clean.toUpperCase();
    const noLeads = upper.replace(/\s+LEADS?$/i, '').trim();
    const withLeads = noLeads ? `${noLeads} LEADS` : upper;
    const synonyms = new Set([clean, upper, noLeads, withLeads]);
    // HOT
    if (upper.includes('HOT')) {
        synonyms.add('HOT');
        synonyms.add('HOT LEADS');
        synonyms.add('HOT LEAD');
        synonyms.add('Hot');
        synonyms.add('Hot Leads');
    }
    // WARM
    if (upper.includes('WARM')) {
        synonyms.add('WARM');
        synonyms.add('WARM LEADS');
        synonyms.add('WARM LEAD');
        synonyms.add('Warm');
        synonyms.add('Warm Leads');
    }
    // CEBIL / CEDIL
    if (upper.includes('CEBIL') || upper.includes('CEDIL')) {
        synonyms.add('CEBIL PENDING');
        synonyms.add('CEDIL PENDING');
        synonyms.add('CEBIL');
        synonyms.add('CEDIL');
        synonyms.add('Cebil Pending');
        synonyms.add('Cedil Pending');
    }
    // DOCUMENT
    if (upper.includes('DOCUMENT') || upper.includes('DOC PENDING')) {
        synonyms.add('DOCUMENT PENDING');
        synonyms.add('DOCUMENTS PENDING');
        synonyms.add('DOC PENDING');
        synonyms.add('Document Pending');
        synonyms.add('Documents Pending');
        synonyms.add('PROPOSAL');
    }
    // STATUS PENDING / APPROVAL
    if (upper.includes('STATUS PENDING') || upper.includes('APPROVAL') || upper === 'NEGOTIATION') {
        synonyms.add('STATUS PENDING');
        synonyms.add('Status Pending');
        synonyms.add('APPROVAL PENDING');
        synonyms.add('APPROVALS PENDING');
        synonyms.add('Approval Pending');
        synonyms.add('NEGOTIATION');
    }
    // APPROVED / APPROVED BUT NOT DISBUSE
    if (upper === 'APPROVED' || upper.includes('APPROVED')) {
        synonyms.add('APPROVED');
        synonyms.add('Approved');
        synonyms.add('APPROVED BUT NOT DISBUSE');
        synonyms.add('APPROVED BUT NOT DISBURSED');
        synonyms.add('Approved But Not Disbuse');
        synonyms.add('Approved But Not Disbursed');
    }
    // DISBUSED / DISBURSED
    if ((upper.includes('DISBUSED') || upper.includes('DISBURSED')) && !upper.includes('NOT')) {
        synonyms.add('DISBUSED');
        synonyms.add('DISBURSED');
        synonyms.add('Disbused');
        synonyms.add('Disbursed');
    }
    // REJECTED
    if (upper.includes('REJECT')) {
        synonyms.add('REJECTED');
        synonyms.add('REJECT');
        synonyms.add('Rejected');
    }
    // FOLLOWUP - strictly pipeline stage, not campaign telecalling statuses
    if (upper.includes('FOLLOW')) {
        synonyms.add('FOLLOWUP');
        synonyms.add('FOLLOW UP');
        synonyms.add('FOLLOW-UP');
        synonyms.add('Followup');
        synonyms.add('Follow Up');
    }
    // DROPPED - strictly pipeline stage, not campaign telecalling statuses
    if (upper.includes('DROP')) {
        synonyms.add('DROPPED');
        synonyms.add('DROP');
        synonyms.add('Dropped');
    }
    // PENDING
    if (upper === 'PENDING' || upper.includes('INKWORLDWIDE') || upper.includes('INK WORLDWIDE')) {
        synonyms.add('PENDING');
        synonyms.add('Pending');
        synonyms.add('INKWORLDWIDE');
        synonyms.add('Ink Worldwide');
    }
    // COOL
    if (upper.includes('COOL')) {
        synonyms.add('COOL');
        synonyms.add('COOL LEAD');
        synonyms.add('COOL LEADS');
        synonyms.add('Cool');
        synonyms.add('Cool Lead');
        synonyms.add('Cool Leads');
    }
    // GIVEN LOGIN / LOGIN
    if (upper.includes('LOGIN')) {
        synonyms.add('GIVEN LOGIN');
        synonyms.add('Given Login');
        synonyms.add('LOGIN');
        synonyms.add('Login');
    }
    return Array.from(synonyms).filter(Boolean);
}
// Regex matching official Lead Pipeline Stages (strictly excludes Campaign telecalling contacts)
exports.PIPELINE_LEAD_STATUS_REGEX = '^(HOT(\\s+LEADS?)?|WARM(\\s+LEADS?)?|COOL(\\s+LEADS?)?|GIVEN\\s+LOGIN|LOGIN|CE[BD]IL(\\s+PENDING)?|DOC(UMENT)?S?(\\s+PENDING)?|PROPOSAL|APPROVALS?(\\s+PENDING)?|NEGOTIATION|APPROVED(\\s+BUT\\s+NOT\\s+DISBU(RS|S)E?D?)?|DISBU(RS|S)E?D?|REJECT(ED)?|FOLLOW[- ]?UP|DROP(PED)?|PENDING|INK\\s*WORLDWIDE)$';
// Get accurate per-agent lead counts across all leads (bypasses pagination limit — must be registered before /:apiPath/:id)
router.get('/transfer/lead-counts', async (req, res) => {
    try {
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: 'leads'
        });
        if (!moduleDef) {
            res.status(404).json({ error: 'Leads module not found.' });
            return;
        }
        const allowedStatusesLower = await (0, leadStatusHelper_1.getRealLeadStatusesLower)(req.organizationId);
        const [users, rows] = await Promise.all([
            User_1.default.find({ organizationId: req.organizationId })
                .select('_id firstName lastName name email')
                .lean(),
            (0, postgres_1.queryPg)(`SELECT
           LOWER(TRIM(COALESCE(data->>'assignedTo', ''))) AS assigned_to,
           LOWER(TRIM(COALESCE(data->>'assignedToName', ''))) AS assigned_to_name,
           COUNT(*)::int AS cnt
         FROM custom_records
         WHERE organization_id = $1
           AND module_id = $2
           AND (
             LOWER(TRIM(data->>'status')) = ANY($3::text[])
             OR ((data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> '' AND LOWER(TRIM(data->>'leadStatus')) = ANY($3::text[]))
           )
         GROUP BY 1, 2`, [req.organizationId, moduleDef._id, allowedStatusesLower])
        ]);
        const keyToUserId = new Map();
        const agentCounts = {};
        users.forEach((u) => {
            const uid = String(u._id || u.id);
            agentCounts[uid] = 0;
            keyToUserId.set(uid.toLowerCase(), uid);
            const fullName = `${u.firstName || ''} ${u.lastName || ''}`.trim().toLowerCase();
            if (fullName)
                keyToUserId.set(fullName, uid);
            if (u.name)
                keyToUserId.set(String(u.name).trim().toLowerCase(), uid);
            if (u.email)
                keyToUserId.set(String(u.email).trim().toLowerCase(), uid);
        });
        let totalLeads = 0;
        for (const r of rows) {
            const cnt = Number(r.cnt || 0);
            totalLeads += cnt;
            const uid = (r.assigned_to && keyToUserId.get(r.assigned_to)) ||
                (r.assigned_to_name && keyToUserId.get(r.assigned_to_name));
            if (uid) {
                agentCounts[uid] = (agentCounts[uid] || 0) + cnt;
            }
        }
        res.status(200).json({ totalLeads, agentCounts });
    }
    catch (error) {
        console.error('Failed to get lead counts for transfer:', error);
        res.status(500).json({ error: 'Failed to load lead counts.' });
    }
});
// Transfer leads between agents
router.post('/transfer/leads', async (req, res) => {
    try {
        const { fromAgentId, fromAgentName, fromAgentEmail, toAgentId, toAgentName } = req.body;
        if (!fromAgentId || !toAgentId || !fromAgentName || !toAgentName) {
            res.status(400).json({ error: 'fromAgentId, fromAgentName, toAgentId, and toAgentName are required.' });
            return;
        }
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: 'leads'
        });
        if (!moduleDef) {
            res.status(404).json({ error: 'Leads module not found.' });
            return;
        }
        const sourceKeys = Array.from(new Set([fromAgentId, fromAgentName, fromAgentEmail]
            .filter(Boolean)
            .map((s) => String(s).trim().toLowerCase())
            .filter(Boolean)));
        const allowedStatusesLower = await (0, leadStatusHelper_1.getRealLeadStatusesLower)(req.organizationId);
        const patchJson = JSON.stringify({
            assignedTo: toAgentName,
            assignedToName: toAgentName
        });
        const updatedRows = await (0, postgres_1.queryPg)(`UPDATE custom_records
       SET data = data || $1::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE organization_id = $2
         AND module_id = $3
         AND (
           LOWER(TRIM(COALESCE(data->>'assignedTo', ''))) = ANY($4::text[])
           OR LOWER(TRIM(COALESCE(data->>'assignedToName', ''))) = ANY($4::text[])
         )
         AND (
           LOWER(TRIM(data->>'status')) = ANY($5::text[])
           OR ((data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> '' AND LOWER(TRIM(data->>'leadStatus')) = ANY($5::text[]))
         )
       RETURNING id`, [patchJson, req.organizationId, moduleDef._id, sourceKeys, allowedStatusesLower]);
        const modifiedCount = updatedRows ? updatedRows.length : 0;
        // Create Audit Log
        await AuditLog_1.default.create({
            organizationId: req.organizationId,
            userId: String(req.user?.id),
            action: 'leads.transfer',
            resource: 'leads',
            details: {
                fromAgentId,
                fromAgentName,
                toAgentId,
                toAgentName,
                modifiedCount
            }
        });
        // Generate Notification for target agent
        if (modifiedCount > 0 && toAgentId !== 'unassigned') {
            await (0, notificationHelper_1.createNotification)({
                organizationId: req.organizationId,
                recipient: toAgentId || toAgentName,
                title: 'Leads Transferred to You',
                message: `${modifiedCount} lead(s) were transferred to you from ${fromAgentName}.`,
                type: 'info',
                link: '/modules/leads'
            });
        }
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId);
        cache_1.CacheInvalidators.invalidateCampaigns(req.organizationId);
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, 'leads');
        res.status(200).json({ message: 'Leads transferred successfully.', modifiedCount });
    }
    catch (error) {
        console.error('Failed to transfer leads:', error);
        res.status(500).json({ error: 'Failed to transfer leads.' });
    }
});
// 1. LIST RECORDS FOR A DYNAMIC MODULE
router.get('/:apiPath', async (req, res) => {
    try {
        const { apiPath } = req.params;
        const isMasterModule = ['bankmasters', 'bankingpartners', 'departments', 'products'].includes(apiPath.toLowerCase());
        const defaultLimit = apiPath.toLowerCase() === 'leads' ? '10' : (isMasterModule ? '100' : '50');
        const { search, page = '1', limit = defaultLimit, sort } = req.query;
        const isLeadsPath = apiPath.toLowerCase() === 'leads';
        const forceRefresh = String(req.query.refresh || '').toLowerCase() === 'true';
        const isDefaultList = !search && page === '1';
        const masterCacheKey = isMasterModule && isDefaultList ? cache_1.CacheKeys.masterRecords(req.organizationId, apiPath.toLowerCase()) : null;
        if (masterCacheKey && !forceRefresh) {
            const cached = cache_1.serverCache.get(masterCacheKey);
            if (cached) {
                res.setHeader('X-Cache', 'HIT');
                res.status(200).json(cached);
                return;
            }
        }
        const moduleDef = await getCachedModuleDef(req.organizationId, apiPath);
        if (!moduleDef) {
            res.status(404).json({ error: `Module path not found: ${apiPath}` });
            return;
        }
        // RBAC validation
        const { allowed, scope } = await authorizeModuleAction(req, res, moduleDef.name, 'read');
        if (!allowed) {
            res.status(403).json({ error: `Access Denied: Read permission absent for module ${moduleDef.name}` });
            return;
        }
        // Build normalized single-flight cache key for unfiltered /records/leads (strip refresh param so refresh warms the canonical key)
        let leadsListCacheKey = null;
        let leadsVisibility = null;
        if (isLeadsPath && !search) {
            leadsVisibility = await hierarchy_1.HierarchyService.getVisibilityScope(req.user, req.organizationId);
            const scopeKey = leadsVisibility.isSuper ? 'super' : `${req.user?.id || 'anon'}:${req.user?.roleId || 'role'}`;
            const normParams = new URLSearchParams();
            Object.keys(req.query)
                .filter((k) => k.toLowerCase() !== 'refresh')
                .sort()
                .forEach((k) => {
                const v = req.query[k];
                if (v !== undefined && v !== null) {
                    normParams.set(k, Array.isArray(v) ? v.join(',') : String(v));
                }
            });
            leadsListCacheKey = cache_1.CacheKeys.leadsList(req.organizationId, scopeKey, normParams.toString());
        }
        const executeListQuery = async () => {
            // Construct Query Filters
            const query = {
                organizationId: req.organizationId,
                moduleId: moduleDef._id
            };
            if (scope === 'own') {
                query.createdBy = req.user?.id;
            }
            // Direct status, leadStatus, or followup query params support
            if (req.query.status && !req.query['data.status']) {
                req.query['data.status'] = req.query.status;
            }
            if (req.query.leadStatus && !req.query['data.leadStatus']) {
                req.query['data.leadStatus'] = req.query.leadStatus;
            }
            // Differentiate Campaign Contacts vs Real Leads using exact partial-index predicates ($nonEmpty: true)
            // Never allow raw contacts into Leads page (even if stale data.pipelineStage matches a pipeline status)
            const explicitStatusParam = String(req.query['data.status'] || req.query['data.leadStatus'] || '').trim();
            let allowedStatusesLower = [];
            let allowedStatusSet = new Set();
            let explicitAllowedSynonyms = [];
            let realLeadFilterForLeads = null;
            let explicitAlreadyReal = false;
            if (isLeadsPath) {
                allowedStatusesLower = await (0, leadStatusHelper_1.getRealLeadStatusesLower)(req.organizationId);
                allowedStatusSet = new Set(allowedStatusesLower);
                const explicitSynonyms = explicitStatusParam
                    ? getStatusSynonyms(explicitStatusParam).map((s) => s.toLowerCase().trim()).filter(Boolean)
                    : [];
                explicitAllowedSynonyms = Array.from(new Set(explicitSynonyms.filter((s) => allowedStatusSet.has(s))));
                explicitAlreadyReal = explicitAllowedSynonyms.length > 0;
                realLeadFilterForLeads = {
                    $or: [
                        { 'lower(trim(data.status))': { $in: allowedStatusesLower } },
                        {
                            $and: [
                                { 'data.leadStatus': { $nonEmpty: true } },
                                { 'lower(trim(data.leadStatus))': { $in: allowedStatusesLower } }
                            ]
                        }
                    ]
                };
                if (!explicitAlreadyReal) {
                    if (query.$and) {
                        query.$and.push(realLeadFilterForLeads);
                    }
                    else {
                        query.$and = [realLeadFilterForLeads];
                    }
                }
            }
            if (req.query.followup === 'today' || req.query['data.followup'] === 'today') {
                const istTodayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
                const closedFinalLower = ['rejected', 'dropped', 'disbused', 'disbursed', 'dead leads', 'closed'];
                const timeFilter = {
                    $and: [
                        { 'data.followUpDate': { $nonEmpty: true } },
                        { 'data.followUpDate': { $gte: '2000-01-01', $lte: `${istTodayStr}~` } },
                        { 'data.followUpDate': { $regex: '^20\\d{2}-\\d{2}-\\d{2}' } },
                        { 'lower(trim(data.status))': { $nin: closedFinalLower } }
                    ]
                };
                if (query.$and) {
                    query.$and.push(timeFilter);
                }
                else {
                    query.$and = [timeFilter];
                }
            }
            // Parse other fields for inline filters, e.g. ?data.status=HOT LEADS
            Object.keys(req.query).forEach((q) => {
                if (q.startsWith('data.')) {
                    const val = req.query[q];
                    if (typeof val === 'string' && val.trim()) {
                        const cleanVal = val.trim();
                        if (q === 'data.status' || q === 'data.leadStatus') {
                            const synonyms = getStatusSynonyms(cleanVal);
                            const rawLowerSynonyms = Array.from(new Set(synonyms.map((s) => s.toLowerCase().trim()).filter(Boolean)));
                            const filteredAllowed = isLeadsPath ? rawLowerSynonyms.filter((s) => allowedStatusSet.has(s)) : rawLowerSynonyms;
                            const lowerSynonyms = isLeadsPath && filteredAllowed.length > 0 ? filteredAllowed : rawLowerSynonyms;
                            const pipelineStageBranch = {
                                $and: [
                                    { 'data.pipelineStage': { $nonEmpty: true } },
                                    { 'lower(trim(data.pipelineStage))': { $in: lowerSynonyms } },
                                    // Guard pipelineStage match with realLeadFilter when top-level realLeadFilter was elided
                                    ...(isLeadsPath && explicitAlreadyReal && realLeadFilterForLeads ? [realLeadFilterForLeads] : [])
                                ]
                            };
                            const statusFilter = {
                                $or: [
                                    { 'lower(trim(data.status))': { $in: lowerSynonyms } },
                                    {
                                        $and: [
                                            { 'data.leadStatus': { $nonEmpty: true } },
                                            { 'lower(trim(data.leadStatus))': { $in: lowerSynonyms } }
                                        ]
                                    },
                                    pipelineStageBranch
                                ]
                            };
                            if (query.$and) {
                                query.$and.push(statusFilter);
                            }
                            else {
                                query.$and = [statusFilter];
                            }
                        }
                        else {
                            const escVal = cleanVal.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                            query[q] = { $regex: new RegExp(`^${escVal}$`, 'i') };
                        }
                    }
                    else {
                        query[q] = val;
                    }
                }
            });
            // Fast & accurate search across numeric (leadNo/phone) or text (fullName/name/company/email) fields
            if (search && typeof search === 'string' && search.trim()) {
                const trimmedSearch = search.trim().replace(/^(lnd-|#)/i, '').trim();
                const escSearch = trimmedSearch.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                const searchRegex = { $regex: escSearch, $options: 'i' };
                const isNumericSearch = /^\d+$/.test(trimmedSearch);
                let searchConditions = [];
                if (isNumericSearch) {
                    searchConditions = [
                        { 'data.leadNo': trimmedSearch },
                        { 'data.leadNumber': trimmedSearch },
                        { 'data.leadNo': searchRegex },
                        { 'data.leadNumber': searchRegex },
                        { 'data.lead_no': searchRegex },
                        { 'data.dataCode': searchRegex },
                        { 'data.data_code': searchRegex },
                        { 'data.phone': searchRegex },
                        { 'data.phoneNumber': searchRegex },
                        { 'data.mobile': searchRegex },
                        { 'data.mobileNumber': searchRegex },
                        { 'data.contactNumber': searchRegex }
                    ];
                }
                else {
                    let matchedUserIds = [];
                    try {
                        const matchedUsers = await User_1.default.find({
                            organizationId: req.organizationId,
                            $or: [
                                { firstName: searchRegex },
                                { lastName: searchRegex },
                                { email: searchRegex }
                            ]
                        }).select('_id');
                        matchedUserIds = (matchedUsers || []).map((u) => u._id);
                    }
                    catch (err) {
                        console.warn('User matching skipped in record search:', err);
                    }
                    const uniqueFieldKeys = new Set([
                        'name', 'firstName', 'lastName', 'fullName', 'customerName', 'leadName',
                        'leadNo', 'leadNumber', 'dataCode', 'firmName', 'company', 'companyName',
                        'phone', 'mobile', 'contactNumber', 'email', 'source',
                        'campaign', 'campaignName', 'status', 'psm', 'assignedTo', 'city', 'location'
                    ]);
                    (moduleDef?.fields || []).forEach((f) => {
                        if (['text', 'email', 'phone', 'select', 'number'].includes(f.type) && f.name) {
                            uniqueFieldKeys.add(f.name);
                        }
                    });
                    searchConditions = Array.from(uniqueFieldKeys).map((k) => ({ [`data.${k}`]: searchRegex }));
                    const searchWords = trimmedSearch.split(/\s+/).filter(Boolean);
                    if (searchWords.length >= 2) {
                        const w1 = { $regex: searchWords[0].replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'), $options: 'i' };
                        const w2 = { $regex: searchWords.slice(1).join(' ').replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&'), $options: 'i' };
                        searchConditions.push({
                            $and: [{ 'data.firstName': w1 }, { 'data.lastName': w2 }]
                        });
                    }
                    if (matchedUserIds.length > 0) {
                        searchConditions.push({ createdBy: { $in: matchedUserIds } });
                        searchConditions.push({ updatedBy: { $in: matchedUserIds } });
                    }
                }
                // If search query is a valid 24-character ID
                if (/^[0-9a-fA-F]{24}$/.test(trimmedSearch)) {
                    searchConditions.push({ _id: trimmedSearch });
                }
                if (searchConditions.length > 0) {
                    query.$or = searchConditions;
                }
            }
            // Apply Dynamic Reporting Manager Hierarchy filtering
            await hierarchy_1.HierarchyService.modifyRecordQuery(query, req.user, req.organizationId);
            // Pagination
            const pageNum = Math.max(1, parseInt(page, 10) || 1);
            const maxLimit = apiPath.toLowerCase() === 'campaigns' ? 500 : 100;
            const limitNum = Math.min(Math.max(1, parseInt(limit, 10) || (isMasterModule ? 100 : 10)), maxLimit);
            const skipNum = (pageNum - 1) * limitNum;
            // Sorting
            let sortOption = { createdAt: -1 };
            if (sort && typeof sort === 'string') {
                const isDesc = sort.startsWith('-');
                const sortField = isDesc ? sort.substring(1) : sort;
                sortOption = { [sortField.startsWith('data.') ? sortField : `data.${sortField}`]: isDesc ? -1 : 1 };
            }
            // Parallel execution of record query and count for lightning fast loading
            // Fast-path for /records/leads on default createdAt DESC sort: uses CROSS JOIN LATERAL + UNION
            // on idx_cr_org_mod_status_created / partial leadStatus / partial pipelineStage so rare statuses
            // (e.g. GIVEN LOGIN) or limit=100 NEVER scan backward across 100k+ recent raw 'Yet To Call' rows.
            const extraDataFilterKeys = Object.keys(req.query).filter((q) => q.startsWith('data.') && q !== 'data.status' && q !== 'data.leadStatus' && q !== 'data.followup');
            const bothDistinctStatusParams = Boolean(String(req.query['data.status'] || '').trim()) &&
                Boolean(String(req.query['data.leadStatus'] || '').trim()) &&
                String(req.query['data.status']).trim().toLowerCase() !== String(req.query['data.leadStatus']).trim().toLowerCase();
            const canUseIndexedLeadsFastPath = isLeadsPath &&
                (!search || !String(search).trim()) &&
                !sort &&
                req.query.followup !== 'today' &&
                req.query['data.followup'] !== 'today' &&
                extraDataFilterKeys.length === 0 &&
                !bothDistinctStatusParams &&
                (!explicitStatusParam || explicitAlreadyReal);
            let records = [];
            let total = 0;
            if (canUseIndexedLeadsFastPath) {
                const targetStatuses = explicitAlreadyReal ? explicitAllowedSynonyms : allowedStatusesLower;
                const vis = leadsVisibility || (await hierarchy_1.HierarchyService.getVisibilityScope(req.user, req.organizationId));
                const fastParams = [req.organizationId, String(moduleDef._id || moduleDef.id), targetStatuses];
                let allowedParamIdx = 3;
                if (explicitAlreadyReal) {
                    fastParams.push(allowedStatusesLower);
                    allowedParamIdx = fastParams.length;
                }
                const extraConds = [];
                if (scope === 'own' && req.user?.id) {
                    fastParams.push(String(req.user.id));
                    extraConds.push(`created_by = $${fastParams.length}`);
                }
                const hierSql = hierarchy_1.HierarchyService.buildSqlFilter(vis, fastParams);
                if (hierSql) {
                    extraConds.push(hierSql);
                }
                const extraWhere = extraConds.length > 0 ? ` AND ${extraConds.join(' AND ')}` : '';
                const branchCap = skipNum + limitNum;
                // Note: Branch 2 (leadStatus) and Branch 3 (pipelineStage) intentionally omit inner ORDER BY/LIMIT
                // so PostgreSQL MUST use partial indexes idx_cr_org_mod_lower_trim_leadstatus / pipelinestage (<0.1ms)
                // instead of scanning global idx_cr_created_at across 100k+ raw rows.
                const pipeStageBranch = explicitAlreadyReal
                    ? `
          UNION
          (
            SELECT id, created_at
            FROM custom_records
            WHERE organization_id = $1
              AND module_id = $2
              AND (data->>'pipelineStage') IS NOT NULL
              AND (data->>'pipelineStage') <> ''
              AND LOWER(TRIM(data->>'pipelineStage')) = ANY($3::text[])
              AND (
                LOWER(TRIM(data->>'status')) = ANY($${allowedParamIdx}::text[])
                OR ((data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> '' AND LOWER(TRIM(data->>'leadStatus')) = ANY($${allowedParamIdx}::text[]))
              )
              ${extraWhere}
          )`
                    : '';
                const fetchFastSql = `
        WITH matched AS (
          (
            SELECT t.id, t.created_at
            FROM unnest($3::text[]) AS st(val)
            CROSS JOIN LATERAL (
              SELECT id, created_at
              FROM custom_records
              WHERE organization_id = $1
                AND module_id = $2
                AND LOWER(TRIM(data->>'status')) = st.val
                ${extraWhere}
              ORDER BY created_at DESC
              LIMIT ${branchCap}
            ) t
          )
          UNION
          (
            SELECT id, created_at
            FROM custom_records
            WHERE organization_id = $1
              AND module_id = $2
              AND (data->>'leadStatus') IS NOT NULL
              AND (data->>'leadStatus') <> ''
              AND LOWER(TRIM(data->>'leadStatus')) = ANY($3::text[])
              ${extraWhere}
          )
          ${pipeStageBranch}
        )
        SELECT r.id, r.organization_id, r.module_id, r.data, r.created_by, r.updated_by, r.created_at, r.updated_at
        FROM (
          SELECT id, created_at
          FROM matched
          ORDER BY created_at DESC, id DESC
          LIMIT ${limitNum} OFFSET ${skipNum}
        ) page_ids
        JOIN custom_records r ON r.id = page_ids.id
        ORDER BY r.created_at DESC, r.id DESC
      `;
                const countPipeBranch = explicitAlreadyReal
                    ? `
          UNION
          SELECT id
          FROM custom_records
          WHERE organization_id = $1
            AND module_id = $2
            AND (data->>'pipelineStage') IS NOT NULL
            AND (data->>'pipelineStage') <> ''
            AND LOWER(TRIM(data->>'pipelineStage')) = ANY($3::text[])
            AND (
              LOWER(TRIM(data->>'status')) = ANY($${allowedParamIdx}::text[])
              OR ((data->>'leadStatus') IS NOT NULL AND (data->>'leadStatus') <> '' AND LOWER(TRIM(data->>'leadStatus')) = ANY($${allowedParamIdx}::text[]))
            )
            ${extraWhere}`
                    : '';
                const countFastSql = `
        SELECT COUNT(*)::int AS count
        FROM (
          SELECT id
          FROM custom_records
          WHERE organization_id = $1
            AND module_id = $2
            AND LOWER(TRIM(data->>'status')) = ANY($3::text[])
            ${extraWhere}
          UNION
          SELECT id
          FROM custom_records
          WHERE organization_id = $1
            AND module_id = $2
            AND (data->>'leadStatus') IS NOT NULL
            AND (data->>'leadStatus') <> ''
            AND LOWER(TRIM(data->>'leadStatus')) = ANY($3::text[])
            ${extraWhere}
          ${countPipeBranch}
        ) u
      `;
                const [fastRows, countRows] = await Promise.all([
                    (0, postgres_1.queryPg)(fetchFastSql, fastParams),
                    (0, postgres_1.queryPg)(countFastSql, fastParams)
                ]);
                total = parseInt(countRows?.[0]?.count, 10) || 0;
                // Batch populate createdBy and updatedBy to match CustomRecord.find().populate(...)
                const popUserIds = new Set();
                (fastRows || []).forEach((r) => {
                    if (r.created_by)
                        popUserIds.add(String(r.created_by));
                    if (r.updated_by)
                        popUserIds.add(String(r.updated_by));
                });
                const popUserMap = new Map();
                if (popUserIds.size > 0) {
                    const popUsers = await User_1.default.find({ _id: { $in: Array.from(popUserIds) } })
                        .select('_id firstName lastName name email')
                        .lean();
                    (popUsers || []).forEach((u) => {
                        popUserMap.set(String(u._id || u.id), {
                            _id: u._id || u.id,
                            firstName: u.firstName,
                            lastName: u.lastName,
                            name: u.name,
                            email: u.email
                        });
                    });
                }
                records = (fastRows || []).map((r) => ({
                    _id: r.id,
                    id: r.id,
                    organizationId: r.organization_id,
                    moduleId: r.module_id,
                    data: r.data ? { ...r.data } : {},
                    createdBy: (r.created_by && popUserMap.get(String(r.created_by))) || r.created_by,
                    updatedBy: (r.updated_by && popUserMap.get(String(r.updated_by))) || r.updated_by,
                    createdAt: r.created_at,
                    updatedAt: r.updated_at
                }));
            }
            else {
                [records, total] = await Promise.all([
                    CustomRecord_1.default.find(query)
                        .populate('createdBy', 'firstName lastName name email')
                        .populate('updatedBy', 'firstName lastName name email')
                        .sort(sortOption)
                        .skip(skipNum)
                        .limit(limitNum),
                    CustomRecord_1.default.countDocuments(query)
                ]);
            }
            // Resolve any User ObjectIds/hashes in data.assignedTo, data.assignedBy, data.psm to real names
            const userIdsToFetch = new Set();
            records.forEach((r) => {
                if (r.data?.assignedTo && /^[0-9a-fA-F]{24}$/.test(String(r.data.assignedTo))) {
                    userIdsToFetch.add(String(r.data.assignedTo));
                }
                if (r.data?.assignedBy && /^[0-9a-fA-F]{24}$/.test(String(r.data.assignedBy))) {
                    userIdsToFetch.add(String(r.data.assignedBy));
                }
                if (r.data?.psm && /^[0-9a-fA-F]{24}$/.test(String(r.data.psm))) {
                    userIdsToFetch.add(String(r.data.psm));
                }
            });
            if (userIdsToFetch.size > 0) {
                const userDocs = await User_1.default.find({ _id: { $in: Array.from(userIdsToFetch) } }).select('firstName lastName name email');
                const userMap = new Map(userDocs.map((u) => [u._id.toString(), `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email]));
                records.forEach((r) => {
                    if (r.data) {
                        if (r.data.assignedTo && userMap.has(String(r.data.assignedTo))) {
                            r.data.assignedToName = userMap.get(String(r.data.assignedTo));
                            r.data.assignedTo = userMap.get(String(r.data.assignedTo));
                        }
                        if (r.data.assignedBy && userMap.has(String(r.data.assignedBy))) {
                            r.data.assignedByName = userMap.get(String(r.data.assignedBy));
                            r.data.assignedBy = userMap.get(String(r.data.assignedBy));
                        }
                        if (r.data.psm && userMap.has(String(r.data.psm))) {
                            r.data.psmName = userMap.get(String(r.data.psm));
                            r.data.psm = userMap.get(String(r.data.psm));
                        }
                    }
                });
            }
            // Lead Creator & Source normalization for list responses
            if (apiPath.toLowerCase() === 'leads') {
                records.forEach((r) => {
                    if (r.data) {
                        const d = r.data;
                        const s = String(d.source || '').trim();
                        const camp = String(d.campaignName || d.campaign || d.campaign_name || '').trim();
                        const isCamp = (s && camp && s.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s);
                        const assignedPerson = String((d.assignedTo && typeof d.assignedTo === 'object' ? `${d.assignedTo.firstName || ''} ${d.assignedTo.lastName || ''}`.trim() : d.assignedTo) ||
                            d.dialedBy ||
                            d.callerName ||
                            d.telecaller ||
                            '').trim();
                        let creator = '';
                        if (r.createdBy && typeof r.createdBy === 'object' && (r.createdBy.firstName || r.createdBy.lastName || r.createdBy.name)) {
                            creator = [r.createdBy.firstName, r.createdBy.lastName].filter(Boolean).join(' ') || r.createdBy.name || '';
                        }
                        if (d.creatorName && !isCamp && String(d.creatorName).toLowerCase() !== 'ink crm' && String(d.creatorName).toLowerCase() !== 'direct') {
                            creator = String(d.creatorName).trim();
                        }
                        else if (d.createdByName && !isCamp && String(d.createdByName).toLowerCase() !== 'ink crm' && String(d.createdByName).toLowerCase() !== 'direct') {
                            creator = String(d.createdByName).trim();
                        }
                        else if (s && !isCamp && s.toLowerCase() !== 'ink crm' && s.toLowerCase() !== 'direct') {
                            creator = s;
                        }
                        else if (!creator) {
                            if (d.dialedBy) {
                                creator = String(d.dialedBy).trim();
                            }
                            else if (assignedPerson) {
                                creator = assignedPerson;
                            }
                            else {
                                creator = d.creatorName || d.source || 'Telecaller';
                            }
                        }
                        if (!s || isCamp || s.toLowerCase() === 'ink crm' || s.toLowerCase() === 'direct') {
                            d.source = creator;
                        }
                        d.creatorName = creator;
                        d.createdByName = creator;
                    }
                });
            }
            return {
                records,
                pagination: {
                    total,
                    totalRecords: total,
                    page: pageNum,
                    limit: limitNum,
                    totalPages: Math.max(1, Math.ceil(total / limitNum))
                }
            };
        }; // end executeListQuery
        if (leadsListCacheKey) {
            const { value: responsePayload, hit } = await cache_1.serverCache.getOrSet(leadsListCacheKey, 15, // 15s short TTL with single-flight coalescing (invalidated on any lead mutation)
            executeListQuery, { forceRefresh });
            res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
            res.status(200).json(responsePayload);
            return;
        }
        const responsePayload = await executeListQuery();
        if (masterCacheKey) {
            cache_1.serverCache.set(masterCacheKey, responsePayload, 600); // 10 minutes cache
            res.setHeader('X-Cache', 'MISS');
        }
        res.status(200).json(responsePayload);
    }
    catch (error) {
        console.error('List Records Error:', error);
        res.status(500).json({ error: 'Failed to retrieve records.' });
    }
});
// Helper: generate guaranteed collision-free unique lead number (01, 02, 03... or max+1)
// Uses partial index idx_cr_org_mod_leadno_num (0.5ms) instead of scanning all 500k+ rows with regexp_replace + COUNT(*)!
const leadNoSequenceCache = new Map();
const generateUniqueLeadNo = async (organizationId, moduleId) => {
    const seqKey = `${organizationId}:${moduleId}`;
    let maxNum = leadNoSequenceCache.get(seqKey) || 0;
    if (maxNum === 0) {
        try {
            // Fast O(1) index scan on numeric leadNo values
            const numRow = await (0, postgres_1.queryPg)(`SELECT ((data->>'leadNo')::bigint) AS max_no
         FROM custom_records
         WHERE organization_id = $1
           AND module_id = $2
           AND (data->>'leadNo') ~ '^[0-9]{1,18}$'
         ORDER BY ((data->>'leadNo')::bigint) DESC
         LIMIT 1`, [organizationId, moduleId]);
            if (numRow && numRow[0] && numRow[0].max_no) {
                maxNum = Number(numRow[0].max_no) || 0;
            }
        }
        catch (_) { }
        if (maxNum === 0) {
            // Fallback only across rows that actually have a non-empty leadNo (uses idx_cr_org_mod_leadno)
            try {
                const maxRow = await (0, postgres_1.queryPg)(`SELECT COALESCE(MAX(NULLIF(regexp_replace(data->>'leadNo', '\\D', '', 'g'), '')::bigint), 0) AS max_no
           FROM custom_records
           WHERE organization_id = $1
             AND module_id = $2
             AND (data->>'leadNo') IS NOT NULL
             AND (data->>'leadNo') <> ''`, [organizationId, moduleId]);
                if (maxRow && maxRow[0] && maxRow[0].max_no) {
                    maxNum = Number(maxRow[0].max_no) || 0;
                }
            }
            catch (_) { }
        }
    }
    let nextNum = maxNum + 1;
    while (await CustomRecord_1.default.findOne({
        organizationId,
        moduleId,
        'data.leadNo': String(nextNum).padStart(2, '0')
    })) {
        nextNum++;
    }
    leadNoSequenceCache.set(seqKey, nextNum);
    return String(nextNum).padStart(2, '0');
};
// 2. CREATE A RECORD
router.post('/:apiPath', async (req, res) => {
    try {
        const { apiPath } = req.params;
        const recordData = req.body.data ? req.body.data : req.body;
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: apiPath.toLowerCase()
        });
        if (!moduleDef) {
            res.status(404).json({ error: `Module definition not found: ${apiPath}` });
            return;
        }
        // Auto-populate partnerName for bankingpartners if omitted
        if (apiPath.toLowerCase() === 'bankingpartners') {
            if (!recordData.partnerName && (recordData.bank || recordData.loanType || recordData.psm)) {
                recordData.partnerName = `${recordData.bank || ''} - ${recordData.loanType || ''} - ${recordData.psm || ''}`.trim() || 'Banking Partner';
            }
        }
        // Lead Creator & Permanent Source enforcement
        if (apiPath.toLowerCase() === 'leads') {
            let creatorName = '';
            try {
                if (req.user?.id) {
                    const u = await User_1.default.findById(req.user.id);
                    if (u) {
                        creatorName = [u.firstName, u.lastName].filter(Boolean).join(' ') || u.name || u.email?.split('@')[0] || '';
                    }
                }
            }
            catch (_) { }
            // Source is permanently locked to who is creating the lead (never replaced with assignedTo)
            const s = String(recordData.source || '').trim();
            const camp = String(recordData.campaignName || recordData.campaign || recordData.campaign_name || '').trim();
            const isCamp = (s && camp && s.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s);
            let permanentCreator = '';
            if (creatorName) {
                permanentCreator = creatorName;
            }
            else if (s && !isCamp && s.toLowerCase() !== 'ink crm' && s.toLowerCase() !== 'direct') {
                permanentCreator = s;
            }
            else if (recordData.assignedTo && typeof recordData.assignedTo === 'string') {
                permanentCreator = recordData.assignedTo;
            }
            else {
                permanentCreator = s || 'Telecaller';
            }
            recordData.source = permanentCreator;
            recordData.creatorName = permanentCreator;
            recordData.createdByName = permanentCreator;
            recordData.isLeadCreated = true;
            recordData.leadCreated = true;
            // Brand new raw campaign contacts start with 0 calls; pipeline leads created with an active status record dial timestamp & attempt
            const createStatusCheck = String(recordData.status || '').trim().toUpperCase();
            const isRawYetToCallCreate = !createStatusCheck || createStatusCheck === 'NEW' || createStatusCheck === 'YET TO CALL' || createStatusCheck === 'NOT CALLED';
            if (isRawYetToCallCreate && (recordData.callAttempts === undefined || !recordData.dialedAt)) {
                recordData.callAttempts = 0;
                delete recordData.dialedAt;
                if (!recordData.dialStatus) {
                    recordData.dialStatus = 'Yet To Call';
                }
            }
            else {
                if (!recordData.dialedAt) {
                    recordData.dialedAt = new Date().toISOString();
                }
                if (!recordData.callAttempts || Number(recordData.callAttempts) < 1) {
                    recordData.callAttempts = 1;
                }
                if (!recordData.dialStatus) {
                    recordData.dialStatus = recordData.status || 'HOT LEADS';
                }
                if (!recordData.dialedBy) {
                    recordData.dialedBy = permanentCreator;
                }
                if (!recordData.callerName) {
                    recordData.callerName = permanentCreator;
                }
            }
            // Auto-generate serial unique Lead Number: 01, 02, 03... (distinct from Data Code)
            if (!recordData.leadNo && !recordData.leadNumber) {
                const formattedLeadNo = await generateUniqueLeadNo(req.organizationId, moduleDef._id);
                recordData.leadNo = formattedLeadNo;
                recordData.leadNumber = formattedLeadNo;
            }
            const createStatusUpper = String(recordData.status || '').trim().toUpperCase();
            const createNowIso = new Date().toISOString();
            if (createStatusUpper.includes('HOT') && !recordData.hotDate) {
                recordData.hotDate = createNowIso;
            }
            if (createStatusUpper === 'GIVEN LOGIN' && !recordData.loginDate) {
                recordData.loginDate = createNowIso;
            }
            if (createStatusUpper.includes('APPROV') && !createStatusUpper.includes('PENDING') && !recordData.approvalDate) {
                recordData.approvalDate = createNowIso;
            }
            if ((createStatusUpper.includes('DISBUS') || createStatusUpper.includes('DISBURS')) && !recordData.disbursalDate) {
                recordData.disbursalDate = createNowIso;
            }
            if (recordData.dialedAt && !Array.isArray(recordData.dialHistory)) {
                recordData.dialHistory = [typeof recordData.dialedAt === 'string' ? recordData.dialedAt : new Date(recordData.dialedAt).toISOString()];
            }
            // Data Code is strictly from campaign assignment, completely separate from Lead Number
            const incomingDataCode = (recordData.dataCode || recordData.data_code || recordData.code || '').toString().trim();
            if (incomingDataCode && !incomingDataCode.startsWith('LND-') && !incomingDataCode.startsWith('DC-')) {
                recordData.dataCode = incomingDataCode;
                recordData.data_code = incomingDataCode;
            }
            else if (recordData.campaignName || recordData.campaign) {
                const camp = String(recordData.campaignName || recordData.campaign).trim().toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
                recordData.dataCode = `${camp}-DATA-${recordData.leadNo || '01'}`;
                recordData.data_code = recordData.dataCode;
            }
            else {
                recordData.dataCode = 'N/A';
                recordData.data_code = 'N/A';
            }
        }
        // Check RBAC permissions
        const { allowed } = await authorizeModuleAction(req, res, moduleDef.name, 'create');
        if (!allowed) {
            res.status(403).json({ error: `Access Denied: Create permission absent for module ${moduleDef.name}` });
            return;
        }
        // Populate default values for missing fields
        moduleDef.fields.forEach((field) => {
            if (field.defaultValue && (recordData[field.name] === undefined || recordData[field.name] === null || recordData[field.name] === '')) {
                recordData[field.name] = field.defaultValue;
            }
        });
        // Validate inputs
        const validationErrors = validateFields(moduleDef.fields, recordData);
        if (validationErrors.length > 0) {
            res.status(400).json({ error: 'Validation failed', details: validationErrors });
            return;
        }
        // Unique field validation
        for (const field of moduleDef.fields) {
            if (field.unique && recordData[field.name]) {
                const duplicate = await CustomRecord_1.default.findOne({
                    organizationId: req.organizationId,
                    moduleId: moduleDef._id,
                    [`data.${field.name}`]: recordData[field.name]
                });
                if (duplicate) {
                    res.status(400).json({ error: `Duplicate error: Value for '${field.label}' must be unique.` });
                    return;
                }
            }
        }
        // Evaluate Calculated / Formula fields
        moduleDef.fields.forEach((field) => {
            if (field.type === 'formula' && field.formulaExpression) {
                const computed = formulaEvaluator_1.FormulaEvaluator.evaluate(field.formulaExpression, recordData);
                if (computed !== null) {
                    recordData[field.name] = computed;
                }
            }
        });
        const creatorId = String(req.user?.id);
        // Multi-partner handling for Leads: If multiple business partners were selected, create separate lead records with unique lead numbers for each
        const rawPartners = recordData.businessPartner || recordData.bankPartner || recordData.bank || recordData.bankNames || '';
        let partnerList = [];
        if (Array.isArray(rawPartners)) {
            partnerList = rawPartners.map((s) => String(s).trim()).filter(Boolean);
        }
        else if (typeof rawPartners === 'string') {
            partnerList = rawPartners.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
        }
        else if (rawPartners) {
            partnerList = [String(rawPartners).trim()].filter(Boolean);
        }
        if (apiPath.toLowerCase() === 'leads' && partnerList.length > 1) {
            const createdRecords = [];
            for (let i = 0; i < partnerList.length; i++) {
                const partner = partnerList[i];
                const singleLeadData = { ...recordData };
                singleLeadData.businessPartner = partner;
                singleLeadData.bankPartner = partner;
                singleLeadData.bank = partner;
                singleLeadData.bankName = partner;
                singleLeadData.bankNames = partner;
                // Auto-generate strictly unique Lead Number for each partner lead
                const formattedLeadNo = await generateUniqueLeadNo(req.organizationId, moduleDef._id);
                singleLeadData.leadNo = formattedLeadNo;
                singleLeadData.leadNumber = formattedLeadNo;
                if (singleLeadData.campaignName || singleLeadData.campaign) {
                    const camp = String(singleLeadData.campaignName || singleLeadData.campaign).trim().toUpperCase().replace(/[^A-Z0-9]/g, '-').replace(/-+/g, '-');
                    singleLeadData.dataCode = `${camp}-DATA-${formattedLeadNo}`;
                    singleLeadData.data_code = singleLeadData.dataCode;
                }
                const newRec = await CustomRecord_1.default.create({
                    organizationId: req.organizationId,
                    moduleId: moduleDef._id,
                    data: singleLeadData,
                    createdBy: creatorId,
                    updatedBy: creatorId
                });
                createdRecords.push(newRec);
                // Timeline Logging (Activity)
                await Activity_1.default.create({
                    organizationId: req.organizationId,
                    recordId: newRec._id,
                    userId: creatorId,
                    type: 'create',
                    details: { partner }
                });
                // System Auditing
                await AuditLog_1.default.create({
                    organizationId: req.organizationId,
                    userId: creatorId,
                    action: 'record.create',
                    resource: moduleDef.name,
                    resourceId: String(newRec._id),
                    newValue: singleLeadData
                });
                // Generate Notification if assignedTo is set
                if (singleLeadData.assignedTo) {
                    const name = `${singleLeadData.firstName || ''} ${singleLeadData.lastName || ''}`.trim() || moduleDef.singularLabel || 'Record';
                    await (0, notificationHelper_1.createNotification)({
                        organizationId: req.organizationId,
                        recipient: singleLeadData.assignedTo,
                        title: `${moduleDef.singularLabel || 'Lead'} Assigned`,
                        message: `${moduleDef.singularLabel || 'Lead'} '${name}' (${partner}) has been assigned to you.`,
                        type: 'info',
                        link: `/modules/${apiPath.toLowerCase()}/${newRec._id}`
                    });
                }
                // Execute Workflows
                workflowEngine_1.WorkflowEngine.trigger(req.organizationId, moduleDef._id, 'create', newRec);
            }
            const createdCampName = String(recordData.campaignName || recordData.campaign || '').trim() || undefined;
            cache_1.CacheInvalidators.invalidateDashboard(req.organizationId, creatorId);
            cache_1.CacheInvalidators.invalidateCampaigns(req.organizationId, createdCampName, creatorId);
            cache_1.CacheInvalidators.invalidateMaster(req.organizationId, apiPath.toLowerCase());
            res.status(201).json(createdRecords[0] || { success: true, count: createdRecords.length });
            return;
        }
        const newRecord = await CustomRecord_1.default.create({
            organizationId: req.organizationId,
            moduleId: moduleDef._id,
            data: recordData,
            createdBy: creatorId,
            updatedBy: creatorId
        });
        // Timeline Logging (Activity)
        await Activity_1.default.create({
            organizationId: req.organizationId,
            recordId: newRecord._id,
            userId: creatorId,
            type: 'create',
            details: {}
        });
        // System Auditing
        await AuditLog_1.default.create({
            organizationId: req.organizationId,
            userId: creatorId,
            action: 'record.create',
            resource: moduleDef.name,
            resourceId: String(newRecord._id),
            newValue: recordData
        });
        // Generate Notification if assignedTo is set
        if (recordData.assignedTo) {
            const name = `${recordData.firstName || ''} ${recordData.lastName || ''}`.trim() || moduleDef.singularLabel || 'Record';
            await (0, notificationHelper_1.createNotification)({
                organizationId: req.organizationId,
                recipient: recordData.assignedTo,
                title: `${moduleDef.singularLabel || 'Lead'} Assigned`,
                message: `${moduleDef.singularLabel || 'Lead'} '${name}' has been assigned to you.`,
                type: 'info',
                link: `/modules/${apiPath.toLowerCase()}/${newRecord._id}`
            });
        }
        // Execute Workflows
        workflowEngine_1.WorkflowEngine.trigger(req.organizationId, moduleDef._id, 'create', newRecord);
        const isCampaignCreate = apiPath.toLowerCase() === 'campaigns';
        if (isCampaignCreate) {
            cache_1.serverCache.delete(`campaigns:registered:${req.organizationId}`);
        }
        const createdCampName = String(recordData.campaignName || recordData.campaign || '').trim() || undefined;
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId, isCampaignCreate ? undefined : creatorId);
        cache_1.CacheInvalidators.invalidateCampaigns(req.organizationId, createdCampName, isCampaignCreate ? undefined : creatorId);
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, apiPath.toLowerCase());
        res.status(201).json(newRecord);
    }
    catch (error) {
        console.error('Create Record Error:', error);
        res.status(500).json({ error: 'Failed to create record.' });
    }
});
// 3. READ SINGLE RECORD
router.get('/:apiPath/:id', async (req, res) => {
    try {
        const { apiPath, id } = req.params;
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: apiPath.toLowerCase()
        });
        if (!moduleDef) {
            res.status(404).json({ error: 'Module not found.' });
            return;
        }
        const { allowed, scope } = await authorizeModuleAction(req, res, moduleDef.name, 'read');
        if (!allowed) {
            res.status(403).json({ error: 'Access denied.' });
            return;
        }
        const query = {
            _id: id,
            organizationId: req.organizationId
        };
        if (scope === 'own') {
            query.createdBy = req.user?.id;
        }
        // Apply Dynamic Reporting Manager Hierarchy filtering
        await hierarchy_1.HierarchyService.modifyRecordQuery(query, req.user, req.organizationId);
        const record = await CustomRecord_1.default.findOne(query)
            .populate('createdBy', 'firstName lastName name email')
            .populate('updatedBy', 'firstName lastName name email');
        if (!record) {
            res.status(404).json({ error: 'Record not found.' });
            return;
        }
        if (record.data) {
            const ids = [record.data.assignedTo, record.data.assignedBy, record.data.psm]
                .filter(id => id && /^[0-9a-fA-F]{24}$/.test(String(id)));
            if (ids.length > 0) {
                const users = await User_1.default.find({ _id: { $in: ids } }).select('firstName lastName name email');
                const userMap = new Map(users.map((u) => [u._id.toString(), `${u.firstName || ''} ${u.lastName || ''}`.trim() || u.email]));
                if (record.data.assignedTo && userMap.has(String(record.data.assignedTo))) {
                    record.data.assignedToName = userMap.get(String(record.data.assignedTo));
                    record.data.assignedTo = userMap.get(String(record.data.assignedTo));
                }
                if (record.data.assignedBy && userMap.has(String(record.data.assignedBy))) {
                    record.data.assignedByName = userMap.get(String(record.data.assignedBy));
                    record.data.assignedBy = userMap.get(String(record.data.assignedBy));
                }
                if (record.data.psm && userMap.has(String(record.data.psm))) {
                    record.data.psmName = userMap.get(String(record.data.psm));
                    record.data.psm = userMap.get(String(record.data.psm));
                }
            }
        }
        res.status(200).json(record);
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to retrieve record.' });
    }
});
// 4. UPDATE A RECORD
router.put('/:apiPath/:id', async (req, res) => {
    try {
        const { apiPath, id } = req.params;
        const updateData = req.body.data ? req.body.data : req.body;
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: apiPath.toLowerCase()
        });
        if (!moduleDef) {
            res.status(404).json({ error: 'Module not found.' });
            return;
        }
        // Check RBAC permissions
        const { allowed, scope } = await authorizeModuleAction(req, res, moduleDef.name, 'update');
        if (!allowed) {
            res.status(403).json({ error: `Access Denied: Update permission absent for module ${moduleDef.name}` });
            return;
        }
        const recordQuery = {
            _id: id,
            organizationId: req.organizationId
        };
        if (scope === 'own') {
            recordQuery.createdBy = req.user?.id;
        }
        // Apply Dynamic Reporting Manager Hierarchy filtering
        await hierarchy_1.HierarchyService.modifyRecordQuery(recordQuery, req.user, req.organizationId);
        const record = await CustomRecord_1.default.findOne(recordQuery);
        if (!record) {
            res.status(404).json({ error: 'Record not found.' });
            return;
        }
        const oldValues = record.data instanceof Map ? Object.fromEntries(record.data) : record.data;
        // Auto-populate partnerName for bankingpartners if omitted
        if (apiPath.toLowerCase() === 'bankingpartners') {
            if (!updateData.partnerName && (updateData.bank || updateData.loanType || updateData.psm)) {
                updateData.partnerName = `${updateData.bank || oldValues.bank || ''} - ${updateData.loanType || oldValues.loanType || ''} - ${updateData.psm || oldValues.psm || ''}`.trim() || 'Banking Partner';
            }
        }
        // Lead Source is permanently immutable: never overwrite original creator when lead is edited or reassigned
        if (apiPath.toLowerCase() === 'leads') {
            const camp = String(oldValues.campaignName || oldValues.campaign || oldValues.campaign_name || '').trim();
            const s = String(oldValues.source || '').trim();
            const isRawCampSource = !s || (camp && s.toLowerCase() === camp.toLowerCase()) || /^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(s) || s.toLowerCase() === 'ink crm' || s.toLowerCase() === 'direct';
            const assignedPerson = String(updateData.dialedBy ||
                updateData.callerName ||
                updateData.assignedTo ||
                oldValues.dialedBy ||
                oldValues.callerName ||
                oldValues.assignedTo ||
                oldValues.telecaller ||
                '').trim();
            let permanentSource = '';
            if (!isRawCampSource && s) {
                permanentSource = s;
            }
            else if (oldValues.creatorName && String(oldValues.creatorName).toLowerCase() !== 'ink crm' && String(oldValues.creatorName).toLowerCase() !== 'direct') {
                permanentSource = String(oldValues.creatorName).trim();
            }
            else if (oldValues.createdByName && String(oldValues.createdByName).toLowerCase() !== 'ink crm' && String(oldValues.createdByName).toLowerCase() !== 'direct') {
                permanentSource = String(oldValues.createdByName).trim();
            }
            else if (updateData.source && !/^[A-Z0-9]+-[A-Z0-9]+-[\w-]+/i.test(String(updateData.source).trim())) {
                permanentSource = String(updateData.source).trim();
            }
            else {
                permanentSource = assignedPerson || s || 'Telecaller';
            }
            updateData.source = permanentSource;
            updateData.creatorName = permanentSource;
            updateData.createdByName = permanentSource;
            // Record stage conversion dates & dialHistory when status/follow-up is updated
            const prevStatusUpper = String(oldValues.status || '').trim().toUpperCase();
            const nextStatusUpper = String(updateData.status ?? oldValues.status ?? '').trim().toUpperCase();
            const updateNowIso = new Date().toISOString();
            const legacyFallbackIso = oldValues.dialedAt || record.updatedAt || record.createdAt || updateNowIso;
            if (nextStatusUpper.includes('HOT') && !updateData.hotDate) {
                if (!prevStatusUpper.includes('HOT')) {
                    updateData.hotDate = updateNowIso;
                }
                else if (!oldValues.hotDate) {
                    updateData.hotDate = legacyFallbackIso;
                }
            }
            if (nextStatusUpper === 'GIVEN LOGIN' && !updateData.loginDate) {
                if (prevStatusUpper !== 'GIVEN LOGIN') {
                    updateData.loginDate = updateNowIso;
                }
                else if (!oldValues.loginDate) {
                    updateData.loginDate = legacyFallbackIso;
                }
            }
            if (nextStatusUpper.includes('APPROV') && !nextStatusUpper.includes('PENDING') && !updateData.approvalDate) {
                if (!prevStatusUpper.includes('APPROV') || prevStatusUpper.includes('PENDING')) {
                    updateData.approvalDate = updateNowIso;
                }
                else if (!oldValues.approvalDate) {
                    updateData.approvalDate = legacyFallbackIso;
                }
            }
            if ((nextStatusUpper.includes('DISBUS') || nextStatusUpper.includes('DISBURS')) && !updateData.disbursalDate) {
                if (!prevStatusUpper.includes('DISBUS') && !prevStatusUpper.includes('DISBURS')) {
                    updateData.disbursalDate = updateNowIso;
                }
                else if (!oldValues.disbursalDate) {
                    updateData.disbursalDate = legacyFallbackIso;
                }
            }
            // Whenever a user works/updates a lead (status, dialStatus, followUpDate, remarks/notes, or explicit dial),
            // keep dialedAt current AND preserve prior dial timestamps in dialHistory so today's follow-up calls count today
            const isCallOrFollowupUpdate = updateData.dialedAt !== undefined ||
                (updateData.status !== undefined && String(updateData.status).trim().toUpperCase() !== prevStatusUpper) ||
                (updateData.dialStatus !== undefined && String(updateData.dialStatus).trim().toUpperCase() !== String(oldValues.dialStatus || '').trim().toUpperCase()) ||
                (updateData.followUpDate !== undefined && String(updateData.followUpDate || '') !== String(oldValues.followUpDate || '')) ||
                (updateData.notes !== undefined && String(updateData.notes || '') !== String(oldValues.notes || '')) ||
                (updateData.remarks !== undefined && String(updateData.remarks || '') !== String(oldValues.remarks || ''));
            if (isCallOrFollowupUpdate) {
                const effectiveDialIso = updateData.dialedAt
                    ? new Date(updateData.dialedAt).toISOString()
                    : updateNowIso;
                updateData.dialedAt = effectiveDialIso;
                const existingHistory = Array.isArray(oldValues.dialHistory)
                    ? [...oldValues.dialHistory]
                    : (oldValues.dialedAt ? [new Date(oldValues.dialedAt).toISOString()] : []);
                const effectiveMs = new Date(effectiveDialIso).getTime();
                const alreadyLoggedRecently = existingHistory.some((ts) => {
                    const t = new Date(ts).getTime();
                    return !isNaN(t) && Math.abs(t - effectiveMs) < 60000;
                });
                if (!alreadyLoggedRecently) {
                    existingHistory.push(effectiveDialIso);
                }
                updateData.dialHistory = existingHistory.slice(-30);
            }
            // Sync aliases on update
            if (updateData.loanAmount || updateData.budget || updateData.amount) {
                const amt = updateData.loanAmount || updateData.budget || updateData.amount;
                updateData.loanAmount = amt;
                updateData.budget = amt;
                updateData.amount = amt;
            }
            if (updateData.loanType || updateData.product) {
                const lt = updateData.loanType || updateData.product;
                updateData.loanType = lt;
                updateData.product = lt;
            }
            if (updateData.businessPartner || updateData.bankPartner || updateData.bank || updateData.bankNames) {
                const b = updateData.businessPartner || updateData.bankPartner || updateData.bank || updateData.bankNames;
                updateData.businessPartner = b;
                updateData.bankPartner = b;
                updateData.bank = b;
                updateData.bankNames = b;
            }
            if (updateData.psm || updateData.psmName) {
                const p = updateData.psm || updateData.psmName;
                updateData.psm = p;
                updateData.psmName = p;
            }
        }
        // Validate inputs against the merged data
        const mergedData = {
            ...oldValues,
            ...updateData
        };
        const validationErrors = validateFields(moduleDef.fields, mergedData, oldValues);
        if (validationErrors.length > 0) {
            res.status(400).json({ error: 'Validation failed', details: validationErrors });
            return;
        }
        // Unique field validation (excluding self)
        for (const field of moduleDef.fields) {
            if (field.unique && updateData[field.name]) {
                const duplicate = await CustomRecord_1.default.findOne({
                    organizationId: req.organizationId,
                    moduleId: moduleDef._id,
                    _id: { $ne: record._id },
                    [`data.${field.name}`]: updateData[field.name]
                });
                if (duplicate) {
                    res.status(400).json({ error: `Value for '${field.label}' must be unique.` });
                    return;
                }
            }
        }
        // Capture changed fields
        const changedFields = [];
        Object.keys(updateData).forEach((key) => {
            if (String(oldValues[key]) !== String(updateData[key])) {
                changedFields.push(key);
            }
        });
        // Evaluate Calculated / Formula fields based on updated data values
        moduleDef.fields.forEach((field) => {
            if (field.type === 'formula' && field.formulaExpression) {
                const computed = formulaEvaluator_1.FormulaEvaluator.evaluate(field.formulaExpression, {
                    ...oldValues,
                    ...updateData
                });
                if (computed !== null) {
                    updateData[field.name] = computed;
                }
            }
        });
        // Perform Update
        const updaterId = String(req.user?.id);
        record.data = {
            ...oldValues,
            ...updateData
        };
        record.updatedBy = updaterId;
        await record.save();
        // Log Activity logs for status updates or assignments in a single batch INSERT
        if (changedFields.length > 0) {
            const activityDocs = changedFields.map((fieldName) => ({
                organizationId: req.organizationId,
                recordId: record._id,
                userId: updaterId,
                type: fieldName === 'status' ? 'status_change' : 'edit',
                details: {
                    fieldName,
                    oldValue: oldValues[fieldName],
                    newValue: updateData[fieldName]
                }
            }));
            await Activity_1.default.insertMany(activityDocs);
        }
        // System Audit Log
        await AuditLog_1.default.create({
            organizationId: req.organizationId,
            userId: updaterId,
            action: 'record.update',
            resource: moduleDef.name,
            resourceId: String(record._id),
            oldValue: oldValues,
            newValue: updateData
        });
        // Generate Notifications for assignedTo or status changes
        const recName = `${record.data?.firstName || ''} ${record.data?.lastName || ''}`.trim() || moduleDef.singularLabel || 'Record';
        const userObj = req.user;
        const updaterName = userObj?.firstName ? `${userObj.firstName} ${userObj.lastName || ''}`.trim() : (userObj?.email || 'System');
        if (changedFields.includes('assignedTo') && updateData.assignedTo) {
            await (0, notificationHelper_1.createNotification)({
                organizationId: req.organizationId,
                recipient: updateData.assignedTo,
                title: `${moduleDef.singularLabel || 'Lead'} Assigned`,
                message: `${moduleDef.singularLabel || 'Lead'} '${recName}' was assigned to you by ${updaterName}.`,
                type: 'info',
                link: `/modules/${apiPath.toLowerCase()}/${record._id}`
            });
        }
        if (changedFields.includes('status') && record.data?.assignedTo) {
            await (0, notificationHelper_1.createNotification)({
                organizationId: req.organizationId,
                recipient: record.data.assignedTo,
                title: `${moduleDef.singularLabel || 'Lead'} Status Updated`,
                message: `Status of '${recName}' was updated to '${updateData.status}' by ${updaterName}.`,
                type: 'info',
                link: `/modules/${apiPath.toLowerCase()}/${record._id}`
            });
        }
        // Execute Workflows
        workflowEngine_1.WorkflowEngine.trigger(req.organizationId, moduleDef._id, 'update', record, changedFields);
        const updatedCampName = String(record.data?.campaignName || record.data?.campaign || '').trim() || undefined;
        const isCampaignMod = apiPath.toLowerCase() === 'campaigns';
        if (isCampaignMod) {
            cache_1.serverCache.delete(`campaigns:registered:${req.organizationId}`);
        }
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId, updaterId);
        cache_1.CacheInvalidators.invalidateCampaigns(req.organizationId, updatedCampName, isCampaignMod ? undefined : updaterId);
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, apiPath.toLowerCase());
        res.status(200).json(record);
    }
    catch (error) {
        console.error('Update Record Error:', error);
        res.status(500).json({ error: 'Failed to update record.' });
    }
});
// 5. DELETE A RECORD
router.delete('/:apiPath/:id', async (req, res) => {
    try {
        const { apiPath, id } = req.params;
        const moduleDef = await ModuleDefinition_1.default.findOne({
            organizationId: req.organizationId,
            apiPath: apiPath.toLowerCase()
        });
        if (!moduleDef) {
            res.status(404).json({ error: 'Module not found.' });
            return;
        }
        const { allowed, scope } = await authorizeModuleAction(req, res, moduleDef.name, 'delete');
        if (!allowed) {
            res.status(403).json({ error: 'Access denied.' });
            return;
        }
        const query = {
            _id: id,
            organizationId: req.organizationId
        };
        if (scope === 'own') {
            query.createdBy = req.user?.id;
        }
        // Apply Dynamic Reporting Manager Hierarchy filtering
        await hierarchy_1.HierarchyService.modifyRecordQuery(query, req.user, req.organizationId);
        const record = await CustomRecord_1.default.findOne(query);
        if (!record) {
            res.status(404).json({ error: 'Record not found.' });
            return;
        }
        await CustomRecord_1.default.findByIdAndDelete(record._id);
        // If deleting a campaign record from the Campaigns module:
        // IMPORTANT: NEVER delete leads! Only unassign or clean up campaign assignment records if needed,
        // while keeping all created leads, contacts, status, and telecaller customer data 100% intact.
        if (apiPath.toLowerCase() === 'campaigns') {
            const campData = record.data || {};
            const deletedCampName = (campData.campaignName || campData.name || campData.source || '').toString().trim();
            if (deletedCampName) {
                const escCampName = deletedCampName.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
                const campRegex = new RegExp(`^\\s*${escCampName}\\s*$`, 'i');
                // Delete only campaign assignment quota records for this campaign, NEVER touch leads!
                const assignModule = await ModuleDefinition_1.default.findOne({ organizationId: req.organizationId, apiPath: 'campaignassignments' });
                if (assignModule) {
                    await CustomRecord_1.default.deleteMany({
                        organizationId: req.organizationId,
                        moduleId: assignModule._id,
                        $or: [
                            { 'data.campaignName': campRegex },
                            { 'data.campaign': campRegex }
                        ]
                    });
                }
            }
        }
        // Audit logs
        await AuditLog_1.default.create({
            organizationId: req.organizationId,
            userId: String(req.user?.id),
            action: 'record.delete',
            resource: moduleDef.name,
            resourceId: String(record._id),
            oldValue: record.data
        });
        // Execute delete workflow triggers
        workflowEngine_1.WorkflowEngine.trigger(req.organizationId, moduleDef._id, 'delete', record);
        if (apiPath.toLowerCase() === 'campaigns') {
            cache_1.serverCache.delete(`campaigns:registered:${req.organizationId}`);
        }
        cache_1.CacheInvalidators.invalidateDashboard(req.organizationId);
        cache_1.CacheInvalidators.invalidateCampaigns(req.organizationId);
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, apiPath.toLowerCase());
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, 'leads');
        cache_1.CacheInvalidators.invalidateMaster(req.organizationId, 'campaignassignments');
        res.status(200).json({ message: 'Record deleted successfully.' });
    }
    catch (error) {
        res.status(500).json({ error: 'Failed to delete record.' });
    }
});
// GET record activity history
router.get('/:apiPath/:id/activities', async (req, res) => {
    try {
        const recordQuery = {
            _id: req.params.id,
            organizationId: req.organizationId
        };
        await hierarchy_1.HierarchyService.modifyRecordQuery(recordQuery, req.user, req.organizationId);
        const record = await CustomRecord_1.default.findOne(recordQuery);
        if (!record) {
            res.status(403).json({ error: 'Access denied.' });
            return;
        }
        const activities = await Activity_1.default.find({
            organizationId: req.organizationId,
            recordId: req.params.id
        })
            .populate('userId', 'firstName lastName email')
            .sort({ createdAt: -1 });
        res.status(200).json(activities);
    }
    catch (err) {
        res.status(500).json({ error: 'Failed to retrieve record activities.' });
    }
});
exports.default = router;
