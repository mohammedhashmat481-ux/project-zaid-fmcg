import { Router, Request, Response } from 'express';
import { PgObjectId } from '../models/PgModel';
import ModuleDefinition from '../models/ModuleDefinition';
import CustomRecord from '../models/CustomRecord';
import { authenticate } from '../middleware/authMiddleware';
import { requireTenant } from '../middleware/tenantMiddleware';
import { HierarchyService } from '../utils/hierarchy';

const router = Router();

router.use(authenticate);
router.use(requireTenant);

// Global Search endpoint
router.get('/', async (req: Request, res: Response): Promise<void> => {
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

    // Only search primary entity modules (skip internal master/config modules for speed)
    const allModules = await ModuleDefinition.find({ organizationId: orgId }).lean();
    const searchablePaths = new Set(['leads', 'deals', 'campaigns']);
    const modules = allModules.filter((m: any) => searchablePaths.has(String(m.apiPath || '').toLowerCase()));

    const escapedQ = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escapedQ, 'i');

    const isNumericOnly = /^\d+$/.test(cleanQ);
    const isEmailLike = cleanQ.includes('@');
    const words = cleanQ.split(/\s+/).filter(Boolean);

    // Run module searches in parallel for fast multi-module search response
    const searchPromises = modules.map(async (moduleDef: any) => {
      let matchConditions: any[] = [];

      if (isEmailLike) {
        matchConditions = [
          { 'data.email': regex },
          { 'data.mail': regex }
        ];
      } else if (isNumericOnly) {
        matchConditions = [
          { 'data.leadNo': cleanQ },
          { 'data.leadNumber': cleanQ },
          { 'data.leadNo': regex },
          { 'data.phone': regex },
          { 'data.mobile': regex },
          { 'data.contactNumber': regex },
          { 'data.dataCode': regex }
        ];
      } else {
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
      if (PgObjectId.isValid(cleanQ)) {
        matchConditions.push({ _id: cleanQ });
      }

      const searchQuery: Record<string, any> = {
        organizationId: orgId,
        moduleId: moduleDef._id || moduleDef.id,
        $or: matchConditions
      };
      if (String(moduleDef.apiPath || '').toLowerCase() === 'leads') {
        searchQuery['data.isLeadCreated'] = { $ne: false };
      }
      await HierarchyService.modifyRecordQuery(searchQuery, req.user as any, orgId!);

      const records = await CustomRecord.find(searchQuery)
        .sort({ updatedAt: -1 })
        .limit(12)
        .lean();

      if (records && records.length > 0 && isNumericOnly) {
        records.sort((a: any, b: any) => {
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

    res.status(200).json(searchResults);
  } catch (error) {
    console.error('Global Search Error:', error);
    res.status(500).json({ error: 'Failed to perform search.' });
  }
});

export default router;
