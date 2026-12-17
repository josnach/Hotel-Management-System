import { prisma } from '../lib/prisma';
import { notifyEvent, notifyStaff } from './staffNotifications';

/**
 * One small function per business event. Call them with `void`, e.g.
 *   void notifyCheckIn({ guestName, roomNumber, stayId, userId });
 * They never throw.
 */

const naira = (n: unknown) => `₦${Number(n).toLocaleString('en-NG')}`;
const day = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

/* ───────── Reception ───────── */

export const notifyCheckIn = (p: { guestName: string; roomNumber: string; stayId?: string; userId?: string }) =>
  notifyEvent('CHECK_IN', {
    title: 'Guest Checked In',
    body: `Guest ${p.guestName} has checked into Room ${p.roomNumber}`,
    entityType: 'Stay', entityId: p.stayId, createdByUserId: p.userId,
  });

export const notifyCheckOut = (p: { guestName: string; roomNumber: string; stayId?: string; userId?: string }) =>
  notifyEvent('CHECK_OUT', {
    title: 'Guest Checked Out',
    body: `Guest ${p.guestName} has checked out from Room ${p.roomNumber}`,
    entityType: 'Stay', entityId: p.stayId, createdByUserId: p.userId,
  });

export const notifyRoomStatus = (p: { roomNumber: string; status: string; roomId?: string; userId?: string }) =>
  notifyEvent('ROOM', {
    title: 'Room Status Changed',
    body: `Room ${p.roomNumber} is now ${p.status.toLowerCase()}`,
    entityType: 'Room', entityId: p.roomId, createdByUserId: p.userId,
  });

export const notifyRoomRepaired = (p: { roomNumber: string; roomId?: string; userId?: string }) =>
  notifyEvent('ROOM', {
    title: 'Room Repaired',
    body: `Maintenance on Room ${p.roomNumber} is complete`,
    entityType: 'Room', entityId: p.roomId, createdByUserId: p.userId,
  });

export const notifyCleaningFinished = (p: { roomNumber: string; taskId?: string; userId?: string }) =>
  notifyEvent('ROOM', {
    title: 'Cleaning Finished',
    body: `Room ${p.roomNumber} has been cleaned and is waiting for inspection`,
    entityType: 'HousekeepingTask', entityId: p.taskId, createdByUserId: p.userId,
  });

export const notifyRoomReleased = (p: { roomNumber: string; taskId?: string; userId?: string }) =>
  notifyEvent('ROOM', {
    title: 'Room Ready',
    body: `Room ${p.roomNumber} passed inspection and is available`,
    entityType: 'HousekeepingTask', entityId: p.taskId, createdByUserId: p.userId,
  });

type ReservationKind = 'created' | 'confirmed' | 'cancelled' | 'no_show' | 'deposit' | 'edited';
const RES_TITLES: Record<ReservationKind, string> = {
  created: 'New Reservation', confirmed: 'Reservation Confirmed', cancelled: 'Reservation Cancelled',
  no_show: 'Reservation No-Show', deposit: 'Reservation Deposit Received', edited: 'Reservation Updated',
};

export async function notifyReservation(p: { reservationId: string; kind: ReservationKind; amount?: number; userId?: string }) {
  try {
    const r = await prisma.reservation.findUnique({
      where: { id: p.reservationId },
      include: { guest: true, room: { select: { number: true } } },
    });
    if (!r) return;
    const guest = `${r.guest.firstName} ${r.guest.lastName}`.trim();
    const base = `${r.reservationNumber} for ${guest}, Room ${r.room.number} (${day(r.arrival)} to ${day(r.departure)})`;
    await notifyEvent('RESERVATION', {
      title: RES_TITLES[p.kind],
      body: p.kind === 'deposit' && p.amount ? `${naira(p.amount)} deposit received on ${base}` : base,
      entityType: 'Reservation', entityId: r.id, createdByUserId: p.userId,
    });
    if (p.kind === 'deposit' && p.amount) {
      await notifyEvent('FINANCE', {
        title: 'Reservation Deposit Received',
        body: `${naira(p.amount)} deposit on ${r.reservationNumber} (${guest})`,
        entityType: 'Reservation', entityId: r.id, createdByUserId: p.userId,
      });
    }
  } catch (e) { console.error('[Notification] notifyReservation failed:', e); }
}

type EventKind = 'created' | 'status' | 'payment' | 'refund';
export async function notifyEventBooking(p: { eventId: string; kind: EventKind; amount?: number; userId?: string }) {
  try {
    const e = await prisma.eventBooking.findUnique({ where: { id: p.eventId }, select: { id: true, title: true, clientName: true, status: true, startsAt: true } });
    if (!e) return;
    const base = `${e.title} (${e.clientName}) on ${day(e.startsAt)}`;
    const title = { created: 'New Event Booking', status: `Event ${e.status.replace('_', ' ').toLowerCase()}`, payment: 'Event Payment Received', refund: 'Event Refund Issued' }[p.kind];
    const body = p.amount ? `${naira(p.amount)} - ${base}` : base;
    await notifyEvent('EVENT', { title, body, entityType: 'EventBooking', entityId: e.id, createdByUserId: p.userId });
    if (p.kind === 'payment' || p.kind === 'refund') {
      await notifyEvent('FINANCE', { title, body, entityType: 'EventBooking', entityId: e.id, createdByUserId: p.userId });
    }
  } catch (err) { console.error('[Notification] notifyEventBooking failed:', err); }
}

export const notifyGuestRequest = (p: { roomNumber: string; kind: string; requestId?: string }) =>
  notifyEvent('GUEST_REQUEST', {
    title: 'New Guest Request',
    body: `Room ${p.roomNumber} sent a ${p.kind.toLowerCase()} request`,
    entityType: 'GuestRequest', entityId: p.requestId,
  });

/* ───────── Housekeeping and maintenance ───────── */

/** Call from createTask() when a NEW task was created. Covers checkout, manual and "mark for cleaning". */
export async function notifyRoomNeedsCleaning(p: { roomId: string; taskId?: string; type?: string; userId?: string }) {
  try {
    const room = await prisma.room.findUnique({ where: { id: p.roomId }, select: { number: true } });
    if (!room) return;
    await notifyEvent('CLEANING', {
      title: p.type === 'CHECKOUT_CLEAN' ? 'Room Needs Cleaning' : 'Cleaning Requested',
      body: p.type === 'CHECKOUT_CLEAN'
        ? `Room ${room.number} was checked out and needs cleaning`
        : `Room ${room.number} needs cleaning`,
      entityType: 'HousekeepingTask', entityId: p.taskId, createdByUserId: p.userId,
    });
  } catch (e) { console.error('[Notification] notifyRoomNeedsCleaning failed:', e); }
}

export const notifyRoomFaulty = (p: { roomNumber: string; title?: string; priority?: string; ticketId?: string; userId?: string }) =>
  notifyEvent('REPAIR', {
    title: p.priority === 'EMERGENCY' ? 'Emergency Repair Needed' : 'Room Needs Repair',
    body: `Room ${p.roomNumber}${p.title ? `: ${p.title}` : ' has been marked faulty'}`,
    entityType: 'MaintenanceTicket', entityId: p.ticketId, createdByUserId: p.userId,
  });

/* ───────── Kitchen, waiters, sales ───────── */

export const notifyOrderPlaced = (p: { orderNo: string; orderId: string; salesPointName?: string; userId?: string }) =>
  notifyEvent('KITCHEN', {
    title: 'New Kitchen Order',
    body: `Order ${p.orderNo} was placed at ${p.salesPointName ?? 'a sales point'}`,
    entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId,
  });

export async function notifyOrderReady(p: { orderNo: string; orderId: string; waiterId: string; userId?: string }) {
  await notifyEvent('KITCHEN', {
    title: 'Order Ready',
    body: `Order ${p.orderNo} has been marked ready`,
    entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId,
  });
  // The waiter who took the order is told directly (visible under "order").
  await notifyStaff(p.waiterId, {
    title: 'Order Ready', body: `Order ${p.orderNo} is ready for pickup.`,
    category: 'ORDERS', entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId,
  });
}

export async function notifyOrderPaid(p: { orderNo: string; orderId: string; total: unknown; method: string; userId?: string }) {
  const body = `Order ${p.orderNo} (${naira(p.total)}) was paid by ${p.method.toLowerCase()}`;
  await notifyEvent('SALES', { title: 'Sale Recorded', body, entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId });
  await notifyEvent('FINANCE', { title: 'Payment Received', body, entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId });
}

export const notifyUnpaidOrder = (p: { orderNo: string; orderId: string; total: unknown; userId?: string }) =>
  notifyEvent('FINANCE', {
    title: 'Unpaid Bill',
    body: `Order ${p.orderNo} (${naira(p.total)}) was placed on credit and is unpaid`,
    entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId,
  });

export const notifyOrderVoided = (p: { orderNo: string; orderId: string; total: unknown; reason: string; userId?: string }) =>
  notifyEvent('FINANCE', {
    title: 'Order Voided',
    body: `Order ${p.orderNo} (${naira(p.total)}) was voided: ${p.reason}`,
    entityType: 'Order', entityId: p.orderId, createdByUserId: p.userId,
  });

/* ───────── Finance ───────── */

export const notifyOutstandingBalance = (p: { guestName: string; roomNumber: string; amount: unknown; folioId?: string; userId?: string }) =>
  notifyEvent('FINANCE', {
    title: 'Unpaid Bill at Checkout',
    body: `${p.guestName} (Room ${p.roomNumber}) checked out with ${naira(p.amount)} outstanding`,
    entityType: 'Folio', entityId: p.folioId, createdByUserId: p.userId,
  });

/** Generic: vouchers, purchase orders, city ledger, payroll, anything financial. */
export const notifyFinance = (p: { title: string; body: string; entityType?: string; entityId?: string; userId?: string }) =>
  notifyEvent('FINANCE', { title: p.title, body: p.body, entityType: p.entityType, entityId: p.entityId, createdByUserId: p.userId });

/* ───────── Stock ───────── */

/** At most one low-stock notification per item per 24 hours, so a busy night does not spam the storekeeper. */
export async function notifyLowStock(p: { itemId: string; itemName: string; quantity: unknown; minLevel: unknown }) {
  try {
    const since = new Date(Date.now() - 24 * 3_600_000);
    const recent = await prisma.staffNotification.findFirst({
      where: { category: 'STOCK', entityId: p.itemId, createdAt: { gte: since } },
      select: { id: true },
    });
    if (recent) return;
    const out = Number(p.quantity) <= 0;
    await notifyEvent('STOCK', {
      title: out ? 'Out of Stock' : 'Low Stock',
      body: out
        ? `${p.itemName} is out of stock`
        : `${p.itemName} is low: ${Number(p.quantity)} left (minimum ${Number(p.minLevel)})`,
      entityType: 'InventoryItem', entityId: p.itemId,
    });
  } catch (e) { console.error('[Notification] notifyLowStock failed:', e); }
}

/** After a sale, void or issue: check every item that moved under this reference. */
export async function checkLowStockForReference(reference: string) {
  try {
    const moves = await prisma.stockMovement.findMany({
      where: { reference, storeId: null, quantity: { lt: 0 } }, // item-level stock only; store stock uses checkStoreLowStock
      include: { item: { select: { id: true, name: true, minLevel: true } } },
    });
    const seen = new Set<string>();
    for (const m of moves) {
      if (seen.has(m.itemId)) continue;
      seen.add(m.itemId);
      if (m.balance.lte(m.item.minLevel)) {
        await notifyLowStock({ itemId: m.item.id, itemName: m.item.name, quantity: m.balance, minLevel: m.item.minLevel });
      }
    }
  } catch (e) { console.error('[Notification] checkLowStockForReference failed:', e); }
}

/** Store stock (issues, transfers, store adjustments): compares the store's own balance with the store's minimum. */
export async function checkStoreLowStock(storeId: string, itemId: string) {
  try {
    const row = await prisma.storeItem.findUnique({
      where: { storeId_itemId: { storeId, itemId } },
      include: { store: { select: { name: true } }, item: { select: { name: true } } },
    });
    if (!row || row.quantity.gt(row.minLevel)) return;
    await notifyLowStock({
      itemId: `${storeId}:${itemId}`,
      itemName: `${row.item.name} (${row.store.name})`,
      quantity: row.quantity,
      minLevel: row.minLevel,
    });
  } catch (e) { console.error('[Notification] checkStoreLowStock failed:', e); }
}

/* ───────── Finance workflow lookups (voucher, purchase order, payroll) ───────── */

export async function notifyVoucher(p: { voucherId: string; action: 'submitted' | 'approved' | 'paid' | 'cancelled'; userId?: string }) {
  try {
    const v = await prisma.paymentVoucher.findUnique({ where: { id: p.voucherId }, select: { id: true, voucherNo: true, payeeName: true, amount: true } });
    if (!v) return;
    const title = { submitted: 'Voucher Awaiting Approval', approved: 'Voucher Approved', paid: 'Voucher Paid', cancelled: 'Voucher Cancelled' }[p.action];
    await notifyFinance({ title, body: `${v.voucherNo} to ${v.payeeName} (${naira(v.amount)})`, entityType: 'PaymentVoucher', entityId: v.id, userId: p.userId });
  } catch (e) { console.error('[Notification] notifyVoucher failed:', e); }
}

export async function notifyPurchaseOrder(p: { poId: string; action: 'submitted' | 'approved' | 'received' | 'cancelled'; userId?: string }) {
  try {
    const po = await prisma.purchaseOrder.findUnique({ where: { id: p.poId }, select: { id: true, poNo: true, total: true, supplier: { select: { name: true } } } });
    if (!po) return;
    const title = { submitted: 'Purchase Order Awaiting Approval', approved: 'Purchase Order Approved', received: 'Goods Received', cancelled: 'Purchase Order Cancelled' }[p.action];
    await notifyFinance({ title, body: `${po.poNo} from ${po.supplier.name} (${naira(po.total)})`, entityType: 'PurchaseOrder', entityId: po.id, userId: p.userId });
  } catch (e) { console.error('[Notification] notifyPurchaseOrder failed:', e); }
}

export async function notifyPayroll(p: { periodId: string; action: 'created' | 'approved' | 'paid' | 'remitted'; detail?: string; userId?: string }) {
  try {
    const per = await prisma.payrollPeriod.findUnique({ where: { id: p.periodId }, select: { id: true, name: true } });
    if (!per) return;
    const title = { created: 'Payroll Created', approved: 'Payroll Approved', paid: 'Salaries Paid', remitted: 'Payroll Remittance' }[p.action];
    await notifyFinance({ title, body: `${per.name}${p.detail ? ` - ${p.detail}` : ''}`, entityType: 'PayrollPeriod', entityId: per.id, userId: p.userId });
  } catch (e) { console.error('[Notification] notifyPayroll failed:', e); }
}