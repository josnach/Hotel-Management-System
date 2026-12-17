import { UserRole } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { publishStaffNotification } from './staffNotificationsSocket';

/**
 * Role-based notifications.
 *
 * Every notification is stored once per recipient (StaffNotification.recipientUserId),
 * so read / delete state is private to each user. WHO receives a notification is decided
 * here, from the category -> roles map below. ADMIN and MANAGER receive every category.
 */

export type NotificationTone = 'green' | 'red' | 'blue' | 'amber' | 'purple' | 'teal' | 'slate';

interface CategoryMeta {
  /** Badge text and dropdown label (shown lower-case in the badge). */
  label: string;
  tone: NotificationTone;
  /** Roles that receive it, besides ADMIN and MANAGER who always do. */
  roles: UserRole[];
  /** Old category names still written by existing code. Visible, but not listed in the Type dropdown. */
  legacy?: boolean;
}

const EVERYONE: UserRole[] = [
  'RECEPTIONIST', 'HOUSEKEEPING', 'WAITER', 'CHEF', 'ACCOUNTANT', 'STOREKEEPER', 'MAINTENANCE',
];

export const CATEGORY_META: Record<string, CategoryMeta> = {
  // Reception: room activity, reservations, events, guest requests
  CHECK_IN:      { label: 'check in',      tone: 'green',  roles: ['RECEPTIONIST'] },
  CHECK_OUT:     { label: 'check out',     tone: 'red',    roles: ['RECEPTIONIST'] },
  ROOM:          { label: 'room',          tone: 'blue',   roles: ['RECEPTIONIST'] },
  RESERVATION:   { label: 'reservation',   tone: 'purple', roles: ['RECEPTIONIST'] },
  EVENT:         { label: 'event',         tone: 'amber',  roles: ['RECEPTIONIST'] },
  GUEST_REQUEST: { label: 'guest request', tone: 'teal',   roles: ['RECEPTIONIST'] },
  // Waiter: sales and orders
  ORDERS:        { label: 'order',         tone: 'blue',   roles: ['WAITER'] },
  SALES:         { label: 'sale',          tone: 'green',  roles: ['WAITER'] },
  // Chef: orders placed to the kitchen and orders marked ready
  KITCHEN:       { label: 'kitchen',       tone: 'amber',  roles: ['CHEF'] },
  // Housekeeping: checked-out / dirty rooms
  CLEANING:      { label: 'cleaning',      tone: 'teal',   roles: ['HOUSEKEEPING'] },
  // Maintenance: faulty rooms and repairs
  REPAIR:        { label: 'repair',        tone: 'red',    roles: ['MAINTENANCE'] },
  // Accountant: unpaid bills and financial transactions
  FINANCE:       { label: 'finance',       tone: 'purple', roles: ['ACCOUNTANT'] },
  // Storekeeper: low stock
  STOCK:         { label: 'low stock',     tone: 'amber',  roles: ['STOREKEEPER'] },
  // Legacy names used by existing code (services/stays.ts, services/housekeeping.ts). Kept so nothing is hidden.
  FRONT_DESK:    { label: 'front desk',   tone: 'blue',   roles: ['RECEPTIONIST'], legacy: true },
  HOUSEKEEPING:  { label: 'cleaning',      tone: 'teal',   roles: ['HOUSEKEEPING'], legacy: true },
  ACCOUNTS:      { label: 'finance',       tone: 'purple', roles: ['ACCOUNTANT'],   legacy: true },
  // Manual messages from admin / manager (existing POST /api/staff-notifications)
  GENERAL:       { label: 'general',       tone: 'slate',  roles: EVERYONE },
};

const isElevated = (role: string) => role === 'ADMIN' || role === 'MANAGER';

/** Categories a user with this role may see. */
export function categoriesForRole(role: string): string[] {
  const all = Object.keys(CATEGORY_META);
  if (isElevated(role)) return all;
  return all.filter((key) => CATEGORY_META[key].roles.includes(role as UserRole));
}

export interface NotificationPayload {
  title: string;
  body: string;
  category?: string;
  entityType?: string;
  entityId?: string;
  createdByUserId?: string;
}

async function deliver(userIds: string[], payload: NotificationPayload) {
  const unique = [...new Set(userIds)];
  await Promise.all(
    unique.map(async (recipientUserId) => {
      try {
        const notification = await prisma.staffNotification.create({
          data: {
            recipientUserId,
            createdByUserId: payload.createdByUserId ?? null,
            title: payload.title,
            body: payload.body,
            category: payload.category ?? 'GENERAL',
            entityType: payload.entityType ?? null,
            entityId: payload.entityId ?? null,
          },
        });
        publishStaffNotification(recipientUserId, notification);
      } catch (error) {
        console.error('[Notification] delivery failed for', recipientUserId, error);
      }
    }),
  );
}

/**
 * Send a notification to everyone whose role should see this category
 * (plus ADMIN and MANAGER). Never throws, so it can never break the business action.
 */
export async function notifyEvent(
  category: string,
  payload: Omit<NotificationPayload, 'category'>,
  options: { excludeUserId?: string } = {},
) {
  try {
    const meta = CATEGORY_META[category];
    const roles: UserRole[] = [...(meta?.roles ?? []), 'ADMIN', 'MANAGER'];
    const users = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: roles },
        ...(options.excludeUserId ? { id: { not: options.excludeUserId } } : {}),
      },
      select: { id: true },
    });
    await deliver(users.map((u) => u.id), { ...payload, category });
  } catch (error) {
    console.error('[Notification] notifyEvent failed:', error);
  }
}

/** Existing API, unchanged: notify exactly these roles. */
export async function notifyRoles(
  roles: UserRole[] | string[],
  payload: NotificationPayload,
  excludeUserId?: string,
) {
  try {
    const users = await prisma.user.findMany({
      where: {
        isActive: true,
        role: { in: roles as UserRole[] },
        ...(excludeUserId ? { id: { not: excludeUserId } } : {}),
      },
      select: { id: true },
    });
    await deliver(users.map((u) => u.id), payload);
  } catch (error) {
    console.error('[Notification] notifyRoles failed:', error);
  }
}

/** Existing API, unchanged: notify one user. */
export async function notifyStaff(userId: string, payload: NotificationPayload) {
  try {
    await deliver([userId], payload);
  } catch (error) {
    console.error('[Notification] notifyStaff failed:', error);
  }
}