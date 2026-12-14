"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const PgModel_1 = require("../models/PgModel");
const ModuleDefinition_1 = __importDefault(require("../models/ModuleDefinition"));
const CustomRecord_1 = __importDefault(require("../models/CustomRecord"));
const authMiddleware_1 = require("../middleware/authMiddleware");
const tenantMiddleware_1 = require("../middleware/tenantMiddleware");
const hierarchy_1 = require("../utils/hierarchy");
const cache_1 = require("../utils/cache");
const router = (0, express_1.Router)();
router.use(authMiddleware_1.authenticate);
router.use(tenantMiddleware_1.requireTenant);
// Global Search endpoint
router.get('/', async (req, res) => {
    try {
        const orgId = req.organizationId;
        const rawQ = String(req.query.q || '').trim();
        if (!rawQ || rawQ.length < 1) {
            res.status(200).json([]);
            return;
        }
        // Strip prefix like "LND-" or "#" or "lnd-"
        const cleanQ = rawQ.replace(/^(lnd-|#)/i, '').trim();
        if (!cleanQ) {
            res.status(200).json([]);
            return;
        }
        const searchCacheKey = `gsearch:${orgId}:${req.user?.id || 'anon'}:${cleanQ.toLowerCase()}`;
        const cachedSearch = cache_1.serverCache.get(searchCacheKey);
        if (cachedSearch) {
            res.setHeader('X-Cache', 'HIT');
            res.status(200).json(cachedSearch);
            return;
        }
        // Only search primary entity modules (skip internal master/config modules for speed)
        const allModules = await ModuleDefinition_1.default.find({ organizationId: orgId }).lean();
        const searchablePaths = new Set(['leads', 'deals', 'campaigns']);
        const modules = allModules.filter((m) => searchablePaths.has(String(m.apiPath || '').toLowerCase()));
        const escapedQ = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escapedQ, 'i');
        const isNumericOnly = /^\d+$/.test(cleanQ);
        const isEmailLike = cleanQ.includes('@');
        const words = cleanQ.split(/\s+/).filter(Boolean);
        // Fast exact-match path for Lead Number or Data Code (uses idx_cr_org_mod_leadno / idx_cr_org_mod_datacode in <3ms)
        const isCodeLike = !/\s/.test(cleanQ) && /\d/.test(cleanQ);
        if (isNumericOnly || isCodeLike) {
            const leadMod = modules.find((m) => String(m.apiPath || '').toLowerCase() === 'leads');
            if (leadMod) {
                const exactQuery = {
                    organizationId: orgId,
                    moduleId: leadMod._id || leadMod.id,
                    $or: isNumericOnly
                        ? [{ 'data.leadNo': cleanQ }, { 'data.leadNumber': cleanQ }]
                        : [{ 'lower(data.dataCode)': cleanQ.toLowerCase() }, { 'data.dataCode': cleanQ }, { 'data.leadNo': cleanQ }]
                };
                await hierarchy_1.HierarchyService.modifyRecordQuery(exactQuery, req.user, orgId);
                const exactRecords = await CustomRecord_1.default.find(exactQuery).limit(5).lean();
                if (exactRecords && exactRecords.length > 0) {
                    const fastResult = [{
                            module: {
                                _id: leadMod._id || leadMod.id,
                                apiPath: leadMod.apiPath,
                                pluralLabel: leadMod.pluralLabel,
                                singularLabel: leadMod.singularLabel,
                                icon: leadMod.icon || 'Layers'
                            },
                            records: exactRecords
                        }];
                    cache_1.serverCache.set(searchCacheKey, fastResult, 15);
                    res.status(200).json(fastResult);
                    return;
                }
            }
        }
        // Run module searches in parallel for fast multi-module search response
        const searchPromises = modules.map(async (moduleDef) => {
            let matchConditions = [];
            if (isEmailLike) {
                matchConditions = [
                    { 'data.email': regex },
                    { 'data.mail': regex }
                ];
            }
            else if (isNumericOnly) {
                matchConditions = [
                    { 'data.leadNo': cleanQ },
                    { 'data.leadNumber': cleanQ },
                    { 'data.leadNo': regex },
                    { 'data.phone': regex },
                    { 'data.mobile': regex },
                    { 'data.contactNumber': regex },
                    { 'data.dataCode': regex }
                ];
            }
            else {
                matchConditions = [
                    { 'data.fullName': regex },
                    { 'data.firstName': regex },
                    { 'data.lastName': regex },
                    { 'data.customerName': regex },
                    { 'data.leadName': regex },
                    { 'data.name': regex },
                    { 'data.campaignName': regex },
                    { 'data.phone': regex },
                    { 'data.mobile': regex },
                    { 'data.dataCode': regex },
                    { 'data.leadNo': regex },
                    { 'data.company': regex },
                    { 'data.firmName': regex },
                    { 'data.email': regex }
                ];
                if (words.length >= 2) {
                    const w1 = new RegExp(words[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
                    const w2 = new RegExp(words.slice(1).join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
                    matchConditions.push({
                        $and: [{ 'data.firstName': w1 }, { 'data.lastName': w2 }]
                    });
                }
            }
            // If cleanQ is valid ID, match exact _id
            if (PgModel_1.PgObjectId.isValid(cleanQ)) {
                matchConditions.push({ _id: cleanQ });
            }
            const searchQuery = {
                organizationId: orgId,
                moduleId: moduleDef._id || moduleDef.id,
                $or: matchConditions
            };
            if (String(moduleDef.apiPath || '').toLowerCase() === 'leads') {
                searchQuery['data.isLeadCreated'] = { $ne: false };
            }
            await hierarchy_1.HierarchyService.modifyRecordQuery(searchQuery, req.user, orgId);
            const records = await CustomRecord_1.default.find(searchQuery)
                .limit(12)
                .lean();
            if (records && records.length > 0 && isNumericOnly) {
                records.sort((a, b) => {
                    const aExact = String(a.data?.leadNo || a.data?.leadNumber || '') === cleanQ ? 0 : 1;
                    const bExact = String(b.data?.leadNo || b.data?.leadNumber || '') === cleanQ ? 0 : 1;
                    return aExact - bExact;
                });
            }
            if (records && records.length > 0) {
                return {
                    module: {
                        _id: moduleDef._id || moduleDef.id,
                        apiPath: moduleDef.apiPath,
                        pluralLabel: moduleDef.pluralLabel,
                        singularLabel: moduleDef.singularLabel,
                        icon: moduleDef.icon || 'Layers'
                    },
                    records
                };
            }
            return null;
        });
        const settledResults = await Promise.all(searchPromises);
        const searchResults = settledResults.filter(Boolean);
        cache_1.serverCache.set(searchCacheKey, searchResults, 15);
        res.status(200).json(searchResults);
    }
    catch (error) {
        console.error('Global Search Error:', error);
        res.status(500).json({ error: 'Failed to perform search.' });
    }
});
exports.default = router;
