import { Router, type Request, type Response } from 'express';
import { Prisma } from '@prisma/client';
import { authenticate, requireRole } from '../middleware/auth.js';
import { prisma } from '../lib/prisma.js';
import { publishStaffNotification } from '../services/staffNotificationsSocket';
import { CATEGORY_META, categoriesForRole } from '../services/staffNotifications';

const router = Router();

router.use(authenticate);

type AuthenticatedRequest = Request & {
  user?: { id: string; username?: string; role: string };
};

function getUser(req: Request) {
  return (req as AuthenticatedRequest).user;
}

function getText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

const typeOptions = (allowed: string[]) =>
  allowed.filter((value) => !CATEGORY_META[value]?.legacy).map((value) => ({ value, label: CATEGORY_META[value]?.label ?? value.toLowerCase(), tone: CATEGORY_META[value]?.tone ?? 'slate' }));

// GET /api/staff-notifications?status=all|unread|read&type=CHECK_IN
// (the old ?unreadOnly=true still works)
// Only categories the user's role may see are returned, whatever is stored in the table.
router.get('/', async (req: Request, res: Response) => {
  try {
    const user = getUser(req);
    if (!user) return res.status(401).json({ message: 'Authentication required' });

    const allowed = categoriesForRole(user.role);

    const requestedStatus = req.query.unreadOnly === 'true' ? 'unread' : String(req.query.status ?? 'all');
    const requestedType = typeof req.query.type === 'string' && allowed.includes(req.query.type) ? req.query.type : undefined;
    const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 500);

    // Everything the user can see (ARCHIVED stays hidden).
    const visible: Prisma.StaffNotificationWhereInput = {
      recipientUserId: user.id,
      category: { in: allowed },
      status: { in: ['UNREAD', 'READ'] },
    };
    const visibleForType: Prisma.StaffNotificationWhereInput = requestedType ? { ...visible, category: requestedType } : visible;

    const listWhere: Prisma.StaffNotificationWhereInput =
      requestedStatus === 'unread' ? { ...visibleForType, status: 'UNREAD' }
      : requestedStatus === 'read' ? { ...visibleForType, status: 'READ' }
      : visibleForType;

    const [rows, grouped, unreadCount] = await Promise.all([
      prisma.staffNotification.findMany({
        where: listWhere,
        orderBy: { createdAt: 'desc' },
        take: limit,
        include: { createdBy: { select: { fullName: true, username: true } } },
      }),
      prisma.staffNotification.groupBy({ by: ['status'], where: visibleForType, _count: true }),
      prisma.staffNotification.count({ where: { ...visible, status: 'UNREAD' } }),
    ]);

    const count = (s: 'UNREAD' | 'READ') => grouped.find((g) => g.status === s)?._count ?? 0;

    return res.json({
      notifications: rows.map(({ createdBy, ...n }) => ({
        ...n,
        typeLabel: CATEGORY_META[n.category]?.label ?? n.category.toLowerCase(),
        tone: CATEGORY_META[n.category]?.tone ?? 'slate',
        actorName: createdBy ? createdBy.fullName?.trim() || createdBy.username : 'System',
      })),
      unreadCount, // used by the sidebar bell
      counts: { all: count('UNREAD') + count('READ'), unread: count('UNREAD'), read: count('READ') },
      types: typeOptions(allowed),
    });
  } catch (error) {
    console.error('Failed to load staff notifications:', error);
    return res.status(500).json({ message: 'Unable to load notifications' });
  }
});

// POST /api/staff-notifications/read-all
router.post('/read-all', async (req: Request, res: Response) => {
  try {
    const user = getUser(req);
    if (!user) return res.status(401).json({ message: 'Authentication required' });

    const result = await prisma.staffNotification.updateMany({
      where: { recipientUserId: user.id, status: 'UNREAD', category: { in: categoriesForRole(user.role) } },
      data: { status: 'READ', readAt: new Date() },
    });
    return res.json({ message: 'All notifications marked as read', updated: result.count });
  } catch (error) {
    console.error('Failed to mark all notifications as read:', error);
    return res.status(500).json({ message: 'Unable to update notifications' });
  }
});

// POST /api/staff-notifications/:id/read
router.post('/:id/read', async (req: Request, res: Response) => {
  try {
    const user = getUser(req);
    if (!user) return res.status(401).json({ message: 'Authentication required' });

    const result = await prisma.staffNotification.updateMany({
      where: { id: req.params.id, recipientUserId: user.id },
      data: { status: 'READ', readAt: new Date() },
    });
    if (result.count === 0) return res.status(404).json({ message: 'Notification not found' });

    return res.json({ message: 'Notification marked as read' });
  } catch (error) {
    console.error('Failed to mark notification as read:', error);
    return res.status(500).json({ message: 'Unable to update notification' });
  }
});

// POST /api/staff-notifications/:id/archive
router.post('/:id/archive', async (req: Request, res: Response) => {
  try {
    const user = getUser(req);
    if (!user) return res.status(401).json({ message: 'Authentication required' });

    const result = await prisma.staffNotification.updateMany({
      where: { id: req.params.id, recipientUserId: user.id },
      data: { status: 'ARCHIVED' },
    });
    if (result.count === 0) return res.status(404).json({ message: 'Notification not found' });

    return res.json({ message: 'Notification archived' });
  } catch (error) {
    console.error('Failed to archive notification:', error);
    return res.status(500).json({ message: 'Unable to archive notification' });
  }
});

// DELETE /api/staff-notifications/:id
// Each user has their own copy, so this removes it for this user only.
router.delete('/:id', async (req: Request, res: Response) => {
  try {
    const user = getUser(req);
    if (!user) return res.status(401).json({ message: 'Authentication required' });

    const result = await prisma.staffNotification.deleteMany({
      where: { id: req.params.id, recipientUserId: user.id },
    });
    if (result.count === 0) return res.status(404).json({ message: 'Notification not found' });

    return res.status(204).end();
  } catch (error) {
    console.error('Failed to delete notification:', error);
    return res.status(500).json({ message: 'Unable to delete notification' });
  }
});

// POST /api/staff-notifications
// Only ADMIN and MANAGER may create notifications for other staff.
router.post('/', requireRole('ADMIN', 'MANAGER'), async (req: Request, res: Response) => {
  try {
    const createdByUserId = getUser(req)?.id;
    if (!createdByUserId) return res.status(401).json({ message: 'Authentication required' });

    const recipientUserId = getText(req.body.recipientUserId, 100);
    const title = getText(req.body.title, 150);
    const body = getText(req.body.body, 2000);
    const category = getText(req.body.category ?? 'GENERAL', 50);

    if (!recipientUserId || !title || !body || !category) {
      return res.status(400).json({ message: 'recipientUserId, title and body are required. Check field lengths.' });
    }

    const recipient = await prisma.user.findFirst({
      where: { id: recipientUserId, isActive: true },
      select: { id: true },
    });
    if (!recipient) return res.status(404).json({ message: 'Active recipient not found' });

    const notification = await prisma.staffNotification.create({
      data: {
        recipientUserId,
        createdByUserId,
        title,
        body,
        category,
        entityType: getText(req.body.entityType, 50),
        entityId: getText(req.body.entityId, 100),
      },
    });

    publishStaffNotification(notification.recipientUserId, notification);
    return res.status(201).json(notification);
  } catch (error) {
    console.error('Failed to create staff notification:', error);
    return res.status(500).json({ message: 'Unable to create notification' });
  }
});

export default router;