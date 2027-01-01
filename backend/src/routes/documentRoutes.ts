import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import Document from '../models/Document';
import CustomRecord from '../models/CustomRecord';
import { authenticate } from '../middleware/authMiddleware';
import { requireTenant } from '../middleware/tenantMiddleware';
import { isRequesterAdmin } from '../middleware/authorization';
import { HierarchyService } from '../utils/hierarchy';
import { getUploadDir } from '../utils/uploadPaths';

const router = Router();

// Configure local file uploads storage folder
const uploadDir = getUploadDir();

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB limit
});

/**
 * Safely resolve an uploaded file path within candidate upload directories.
 * Prevents path traversal attacks.
 */
const resolveSafeUploadFile = (filePath: string): string | null => {
  if (!filePath || typeof filePath !== 'string') return null;
  const filename = path.basename(filePath);
  if (!filename || filename === '.' || filename === '..' || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  const candidateDirs = [
    getUploadDir(),
    path.resolve(process.cwd(), 'uploads'),
    path.resolve(process.cwd(), '../uploads'),
    path.resolve(__dirname, '../../uploads'),
    path.resolve(__dirname, '../../../uploads')
  ];
  for (const dir of candidateDirs) {
    const resolvedDir = path.resolve(dir);
    const full = path.resolve(resolvedDir, filename);
    if (full.startsWith(resolvedDir + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      return full;
    }
  }
  return null;
};

/**
 * Authorizes access to a document strictly within req.organizationId:
 * - Organization Admin: allowed
 * - Document uploader or their Reporting Manager: allowed
 * - User with verified HierarchyService access to the linked recordId: allowed
 * Otherwise fails closed (false).
 */
const canAccessDocument = async (req: Request, doc: any): Promise<boolean> => {
  if (!doc || !req.user?.id || !req.organizationId) return false;
  if (String(doc.organizationId) !== String(req.organizationId)) return false;

  if (await isRequesterAdmin(req)) return true;

  const scope = await HierarchyService.getVisibilityScope(req.user as any, req.organizationId);
  if (scope.isSuper) return true;

  if (doc.uploadedBy && scope.allowedUserIds.includes(String(doc.uploadedBy))) {
    return true;
  }

  if (doc.recordId) {
    const record = await CustomRecord.findOne({
      _id: doc.recordId,
      organizationId: req.organizationId
    });
    if (record) {
      return HierarchyService.checkRecordAccess(record, req.user as any, req.organizationId);
    }
  }

  return false;
};

router.use(authenticate);
router.use(requireTenant);

// 1. Upload file (validates target record ownership & access when recordId is provided)
router.post('/upload', upload.single('file'), async (req: Request, res: Response): Promise<void> => {
  try {
    if (!req.file) {
      res.status(400).json({ error: 'No file uploaded.' });
      return;
    }

    const { recordId } = req.body;

    if (recordId) {
      const record = await CustomRecord.findOne({
        _id: recordId,
        organizationId: req.organizationId
      });
      if (!record) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        res.status(404).json({ error: 'Target record not found in your organization.' });
        return;
      }
      const allowed = await HierarchyService.checkRecordAccess(record, req.user as any, req.organizationId!);
      if (!allowed) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        res.status(403).json({ error: 'Access denied: You do not have permission to attach files to this record.' });
        return;
      }
    }

    const doc = await Document.create({
      organizationId: req.organizationId,
      name: req.file.originalname,
      filePath: `/uploads/${req.file.filename}`, // relative static URL path
      mimeType: req.file.mimetype,
      size: req.file.size,
      version: 1,
      uploadedBy: req.user?.id,
      recordId: recordId || undefined
    });

    res.status(201).json(doc);
  } catch (error) {
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }
    res.status(500).json({ error: 'Failed to upload document.' });
  }
});

// 2. List documents (enforces tenant + record/hierarchy ownership)
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const query: Record<string, any> = { organizationId: req.organizationId };

    if (req.query.recordId) {
      const record = await CustomRecord.findOne({
        _id: String(req.query.recordId),
        organizationId: req.organizationId
      });
      if (!record) {
        res.status(200).json([]);
        return;
      }
      const allowed = await HierarchyService.checkRecordAccess(record, req.user as any, req.organizationId!);
      if (!allowed) {
        res.status(403).json({ error: 'Access denied: You do not have permission to view documents for this record.' });
        return;
      }
      query.recordId = String(req.query.recordId);
    } else {
      await HierarchyService.modifyDocumentQuery(query, req.user as any, req.organizationId!);
    }

    const docs = await Document.find(query)
      .populate('uploadedBy', 'firstName lastName')
      .sort({ createdAt: -1 });

    res.status(200).json(docs);
  } catch (error) {
    res.status(500).json({ error: 'Failed to list documents.' });
  }
});

// 2b. Authenticated Document Download (strictly enforces tenant & record/uploader access)
router.get('/:id/download', async (req: Request, res: Response): Promise<void> => {
  try {
    const doc = await Document.findOne({
      _id: req.params.id,
      organizationId: req.organizationId
    });

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const allowed = await canAccessDocument(req, doc);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied: You do not have permission to access this document.' });
      return;
    }

    const resolvedPath = resolveSafeUploadFile(doc.filePath);
    if (!resolvedPath) {
      res.status(404).json({ error: 'Document file not found on storage.' });
      return;
    }

    const safeFileName = String(doc.name || path.basename(resolvedPath)).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', doc.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(resolvedPath);
  } catch (error) {
    res.status(500).json({ error: 'Failed to download document.' });
  }
});

// 3. Delete document (enforces tenant & ownership/admin authorization)
router.delete('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const doc = await Document.findOne({
      _id: req.params.id,
      organizationId: req.organizationId
    });

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const allowed = await canAccessDocument(req, doc);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied: You do not have permission to delete this document.' });
      return;
    }

    const resolvedPath = resolveSafeUploadFile(doc.filePath);
    if (resolvedPath) {
      try { fs.unlinkSync(resolvedPath); } catch (_) {}
    }

    await Document.findByIdAndDelete(doc._id);
    res.status(200).json({ message: 'Document deleted successfully.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete document.' });
  }
});

// 4. Update/Rename document (enforces tenant & ownership/admin authorization)
router.put('/:id', async (req: Request, res: Response): Promise<void> => {
  try {
    const { name } = req.body;
    if (!name || !name.trim()) {
      res.status(400).json({ error: 'Document name is required.' });
      return;
    }

    const doc = await Document.findOne({
      _id: req.params.id,
      organizationId: req.organizationId
    });

    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const allowed = await canAccessDocument(req, doc);
    if (!allowed) {
      res.status(403).json({ error: 'Access denied: You do not have permission to rename this document.' });
      return;
    }

    doc.name = name.trim();
    await doc.save();

    res.status(200).json(doc);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update document.' });
  }
});

export default router;
