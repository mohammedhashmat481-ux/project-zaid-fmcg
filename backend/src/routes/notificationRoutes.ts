import { Router, Request, Response } from 'express';
import Notification from '../models/Notification';
import { authenticate } from '../middleware/authMiddleware';
import { requireTenant } from '../middleware/tenantMiddleware';
import { getBranchContext, resolveAuthorizedBranchFilter } from '../middleware/branchScope';

const router = Router();

// Protect all notification routes with auth and tenant resolution
router.use(authenticate);
router.use(requireTenant);

const buildNotificationScopeQuery = async (req: Request): Promise<{ ok: boolean; status?: number; error?: string; query?: Record<string, any>; branchId?: string | null }> => {
  const userId = req.user?.id;
  const orgId = req.organizationId || req.user?.organizationId;
  if (!userId || !orgId) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  const branchCtx = await getBranchContext(req);
  if (!branchCtx) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }

  const requestedBranchId = req.query.branchId ? String(req.query.branchId).trim() : undefined;
  const branchFilter = await resolveAuthorizedBranchFilter(req, requestedBranchId);
  if (!branchFilter.allowed) {
    return {
      ok: false,
      status: branchFilter.status || 403,
      error: branchFilter.error || 'Access denied: Cross-branch notification access is forbidden.'
    };
  }

  const query: Record<string, any> = {
    organizationId: orgId,
    userId: String(userId)
  };

  if (branchCtx.canAccessAllBranches) {
    if (branchFilter.branchId) {
      query.branchId = branchFilter.branchId;
    }
  } else if (branchCtx.branchId) {
    // Strictly prevent notifications tagged to another branch from ever appearing
    query.$or = [{ branchId: branchCtx.branchId }, { branchId: null }];
  }

  return { ok: true, query, branchId: branchFilter.branchId || branchCtx.branchId || null };
};

// 1. GET user notifications (branch-aware, strictly own userId)
router.get('/', async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = await buildNotificationScopeQuery(req);
    if (!scope.ok) {
      res.status(scope.status || 403).json({ error: scope.error });
      return;
    }
    const limit = Math.min(Number(req.query.limit) || 20, 50);

    const notifications = await Notification.find(scope.query!)
      .sort({ createdAt: -1 })
      .limit(limit);

    res.status(200).json(notifications);
  } catch (error) {
    console.error('Fetch Notifications Error:', error);
    res.status(500).json({ error: 'Failed to fetch notifications.' });
  }
});

// 2. GET unread count (branch-aware, strictly own userId)
router.get('/unread-count', async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = await buildNotificationScopeQuery(req);
    if (!scope.ok) {
      res.status(scope.status || 403).json({ error: scope.error });
      return;
    }

    const unreadCount = await Notification.countDocuments({
      ...scope.query!,
      isRead: false
    });

    res.status(200).json({ unreadCount });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch unread count.' });
  }
});

// 3. POST send test notification (stamps authoritative branchId)
router.post('/test', async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.id;
    const orgId = req.organizationId || req.user?.organizationId;
    const { title, message, type, link } = req.body;

    if (!userId || !orgId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const branchFilter = await resolveAuthorizedBranchFilter(
      req,
      req.body.branchId ? String(req.body.branchId) : undefined
    );
    if (!branchFilter.allowed) {
      res.status(branchFilter.status || 403).json({ error: branchFilter.error || 'Access denied.' });
      return;
    }

    const notification = await Notification.create({
      organizationId: orgId,
      branchId: branchFilter.branchId || null,
      userId: userId,
      title: title || 'New Lead Assignment & Alert',
      message: message || 'Welcome to Ink CRM Notification Center! Real-time alerts, campaign distributions, and status updates are operational.',
      type: type || 'info',
      isRead: false,
      link: link || '/modules/leads'
    });

    res.status(201).json(notification);
  } catch (error) {
    console.error('Create Test Notification Error:', error);
    res.status(500).json({ error: 'Failed to send test notification.' });
  }
});

// 4. Mark single notification as read (strictly own userId + branch boundary)
router.put('/:id/read', async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = await buildNotificationScopeQuery(req);
    if (!scope.ok) {
      res.status(scope.status || 403).json({ error: scope.error });
      return;
    }
    const { id } = req.params;

    const notification = await Notification.findOneAndUpdate(
      {
        _id: id,
        ...scope.query!
      },
      { isRead: true },
      { new: true }
    );

    if (!notification) {
      res.status(404).json({ error: 'Notification not found.' });
      return;
    }

    res.status(200).json(notification);
  } catch (error) {
    res.status(500).json({ error: 'Failed to update notification.' });
  }
});

// 5. Mark all as read (strictly own userId + branch boundary)
router.put('/read-all', async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = await buildNotificationScopeQuery(req);
    if (!scope.ok) {
      res.status(scope.status || 403).json({ error: scope.error });
      return;
    }

    await Notification.updateMany(
      {
        ...scope.query!,
        isRead: false
      },
      { isRead: true }
    );

    res.status(200).json({ message: 'All notifications marked as read.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to mark all notifications as read.' });
  }
});

// 6. Clear all notifications (strictly own userId + branch boundary)
router.delete('/clear-all', async (req: Request, res: Response): Promise<void> => {
  try {
    const scope = await buildNotificationScopeQuery(req);
    if (!scope.ok) {
      res.status(scope.status || 403).json({ error: scope.error });
      return;
    }

    await Notification.deleteMany(scope.query!);

    res.status(200).json({ message: 'Notifications cleared.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to clear notifications.' });
  }
});

export default router;
