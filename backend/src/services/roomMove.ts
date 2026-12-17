import { DiscountType, PaymentMethod } from '@prisma/client';
import { createHash } from 'node:crypto';
import { Prisma, D, Tx, prisma } from '../lib/prisma';
import { HttpError } from '../lib/http';
import { audit } from '../lib/audit';
import { ACC, JLine, postJournal } from './accounting';
import { folioBalance, postFolioPayment } from './folio';
import { createTask } from './housekeeping';
import { checkCredit } from './receivables';
import { priceStay } from './stays';
import { remainingNights } from './stayNights';
import { notifyRoomNeedsCleaning } from './notificationEvents';

/**
 * Moving an in-house guest to another room (upgrade / downgrade).
 *
 * HMS bills the whole stay up front at check-in. Nights already slept are left alone at the
 * OLD rate. Only the nights still to come are re-priced:
 *
 *     adjustment = price(new rate, remaining nights) - price(old rate, remaining nights)
 *
 *   adjustment > 0  -> guest is billed more (upgrade)
 *   adjustment < 0  -> guest is credited (downgrade)
 *
 * Posted as ONE signed folio line + ONE balanced journal (append-only). Whether the guest owes
 * money or has credit is decided by the real folio balance AFTER the move.
 */

export type EffectiveFrom = 'TONIGHT' | 'TOMORROW';
export type MoveDirection = 'UPGRADE' | 'DOWNGRADE' | 'SAME_RATE';
export type SettlementStatus = 'PAY_EXTRA' | 'CREDIT' | 'SETTLED';

type Db = Tx | typeof prisma;
type RoomWithType = Prisma.RoomGetPayload<{ include: { roomType: true } }>;

const r2 = (v: Prisma.Decimal.Value) => D(v).toDecimalPlaces(2);
const num = (v: Prisma.Decimal.Value) => Number(D(v).toFixed(2));
const naira = (v: Prisma.Decimal.Value) => `₦${Number(D(v).toFixed(2)).toLocaleString('en-NG')}`;

/** Same rule check-in uses: a per-room override wins over the room type's rate. */
export const roomRate = (r: { rateOverride: Prisma.Decimal | null; roomType: { nightlyRate: Prisma.Decimal } }) =>
  r.rateOverride ?? r.roomType.nightlyRate;

/* ───────────────────────────── pure price calculation ───────────────────────────── */

export function computeRoomMoveQuote(p: {
  oldRate: Prisma.Decimal.Value;
  newRate: Prisma.Decimal.Value;
  nights: number;
  discountType: DiscountType;
  discountValue: Prisma.Decimal.Value;
  complimentary: boolean;
  vat: boolean;
  service: boolean;
}) {
  // Same rule as extendStay(): a PERCENTAGE discount follows the guest to the new rate, while a
  // FIXED discount was a lump sum on the original booking and is not touched by a room move.
  const percent = p.discountType === 'PERCENTAGE';
  const price = (rate: Prisma.Decimal.Value) =>
    priceStay({
      rate,
      nights: p.nights,
      discountType: percent ? 'PERCENTAGE' : 'NONE',
      discountValue: percent ? p.discountValue : 0,
      complimentary: p.complimentary,
      vat: p.vat,
      service: p.service,
    });

  const before = price(p.oldRate);
  const after = price(p.newRate);

  // Round each component exactly as the database will store it, so folio, journal and quote agree.
  const part = (b: Prisma.Decimal.Value, a: Prisma.Decimal.Value) => ({
    before: r2(b),
    after: r2(a),
    delta: r2(a).minus(r2(b)),
  });
  const room = part(before.net, after.net);
  const service = part(before.service, after.service);
  const vat = part(before.vat, after.vat);

  const oldAmount = room.before.plus(service.before).plus(vat.before);
  const newAmount = room.after.plus(service.after).plus(vat.after);
  const adjustment = room.delta.plus(service.delta).plus(vat.delta);

  const rateDiff = D(p.newRate).comparedTo(D(p.oldRate));
  const direction: MoveDirection = rateDiff > 0 ? 'UPGRADE' : rateDiff < 0 ? 'DOWNGRADE' : 'SAME_RATE';

  return {
    direction,
    oldAmount,
    newAmount,
    adjustment,
    parts: { room, service, vat },
    /** Complimentary stays bill nothing, but the free-room value (account 580000) still changes. */
    complimentaryValueDelta: p.complimentary ? r2(after.gross).minus(r2(before.gross)) : D(0),
  };
}

export function settlementFor(balanceAfter: Prisma.Decimal.Value, adjustment: Prisma.Decimal.Value) {
  const bal = D(balanceAfter);
  const adj = D(adjustment);

  const priceLine = adj.gt(0)
    ? `The move adds ${naira(adj)} to the bill.`
    : adj.lt(0)
      ? `The move reduces the bill by ${naira(adj.abs())}.`
      : 'The move does not change the bill.';

  if (bal.gt(0)) {
    return { status: 'PAY_EXTRA' as SettlementStatus, amount: num(bal), message: `${priceLine} Guest owes ${naira(bal)}.` };
  }
  if (bal.lt(0)) {
    return { status: 'CREDIT' as SettlementStatus, amount: num(bal.abs()), message: `${priceLine} Guest has ${naira(bal.abs())} credit on the account.` };
  }
  return { status: 'SETTLED' as SettlementStatus, amount: 0, message: `${priceLine} The account is fully settled.` };
}

/* ───────────────────────────── availability ───────────────────────────── */

type StayForMove = Prisma.StayGetPayload<{
  include: { room: { include: { roomType: true } }; folio: true; guest: true };
}>;

async function loadStay(db: Db, stayId: string): Promise<StayForMove> {
  const stay = await db.stay.findUnique({
    where: { id: stayId },
    include: { room: { include: { roomType: true } }, folio: true, guest: true },
  });
  if (!stay || stay.status !== 'CHECKED_IN' || !stay.folio) {
    throw new HttpError(404, 'Active stay not found');
  }
  if (stay.folio.status !== 'ACTIVE') {
    throw new HttpError(409, 'The guest folio is not active, so the room cannot be changed');
  }
  return stay;
}

/** Throws unless `room` can take this guest for every remaining night. Call under the room lock when committing. */
async function assertRoomCanReceive(db: Db, stay: StayForMove, room: RoomWithType, now: Date) {
  if (room.id === stay.roomId) {
    throw new HttpError(400, `The guest is already in room ${room.number}`);
  }
  if (room.status !== 'AVAILABLE' && room.status !== 'RESERVED') {
    throw new HttpError(409, `Room ${room.number} is ${room.status.toLowerCase()} and cannot be assigned`);
  }

  const occupant = await db.stay.findFirst({
    where: { roomId: room.id, status: 'CHECKED_IN', id: { not: stay.id } },
    select: { id: true },
  });
  if (occupant) throw new HttpError(409, `Room ${room.number} already has a guest checked in`);

  const clash = await db.reservation.findFirst({
    where: {
      roomId: room.id,
      status: { in: ['PENDING', 'CONFIRMED'] },
      arrival: { lt: stay.expectedDeparture },
      departure: { gt: now },
      ...(stay.reservationId ? { id: { not: stay.reservationId } } : {}),
    },
    select: { id: true },
  });
  if (clash) {
    throw new HttpError(409, `Room ${room.number} has a reservation during the guest's remaining stay`);
  }
}

function buildQuote(stay: StayForMove, toRoom: RoomWithType, effectiveFrom: EffectiveFrom, now: Date) {
  const remaining = remainingNights(now, stay.expectedDeparture);
  const nights = effectiveFrom === 'TOMORROW' ? Math.max(0, remaining - 1) : remaining;

  const oldRate = stay.nightlyRate;
  const newRate = roomRate(toRoom);

  const q = computeRoomMoveQuote({
    oldRate,
    newRate,
    nights,
    discountType: stay.discountType,
    discountValue: stay.discountValue,
    complimentary: stay.isComplimentary,
    vat: stay.applyVat,
    service: stay.applyServiceCharge,
  });

  const warnings: string[] = [];
  if (nights === 0) {
    warnings.push('No nights are left to re-price, so the room changes with no effect on the bill.');
  }
  if (stay.numGuests > toRoom.roomType.capacity) {
    warnings.push(`Room ${toRoom.number} sleeps ${toRoom.roomType.capacity}, but this stay has ${stay.numGuests} guests.`);
  }
  if (stay.isComplimentary) {
    warnings.push('This is a complimentary stay, so nothing is billed; only the free-room value is adjusted.');
  }
  if (stay.discountType === 'FIXED' && D(stay.discountValue).gt(0)) {
    warnings.push('A fixed discount applies to this stay. It stays as granted and is not recalculated for the new room.');
  }

  return { ...q, nights, oldRate, newRate, warnings };
}

/* ───────────────────────────── read-only endpoints ───────────────────────────── */

/** Rooms the guest can be moved to right now, each with its nightly rate and difference from the current room. */
export async function getRoomMoveOptions(stayId: string) {
  const stay = await loadStay(prisma, stayId);
  const now = new Date();
  const currentRate = stay.nightlyRate;

  const candidates = await prisma.room.findMany({
    where: { id: { not: stay.roomId }, status: { in: ['AVAILABLE', 'RESERVED'] } },
    include: { roomType: true },
    orderBy: { number: 'asc' },
  });

  const clashes = candidates.length
    ? await prisma.reservation.findMany({
        where: {
          roomId: { in: candidates.map((r) => r.id) },
          status: { in: ['PENDING', 'CONFIRMED'] },
          arrival: { lt: stay.expectedDeparture },
          departure: { gt: now },
          ...(stay.reservationId ? { id: { not: stay.reservationId } } : {}),
        },
        select: { roomId: true },
      })
    : [];
  const blocked = new Set(clashes.map((c) => c.roomId));

  return {
    stayId: stay.id,
    guestName: `${stay.guest.firstName} ${stay.guest.lastName}`.trim(),
    expectedDeparture: stay.expectedDeparture,
    currentRoom: {
      id: stay.roomId,
      number: stay.room.number,
      typeName: stay.room.roomType.name,
      rate: num(currentRate),
    },
    rooms: candidates
      .filter((r) => !blocked.has(r.id))
      .map((r) => {
        const rate = roomRate(r);
        const diff = D(rate).minus(currentRate);
        return {
          id: r.id,
          number: r.number,
          floor: r.floor,
          typeName: r.roomType.name,
          capacity: r.roomType.capacity,
          rate: num(rate),
          rateDifferencePerNight: num(diff),
          direction: (diff.gt(0) ? 'UPGRADE' : diff.lt(0) ? 'DOWNGRADE' : 'SAME_RATE') as MoveDirection,
        };
      }),
  };
}

/** Full price impact and settlement for a proposed move. Saves nothing. */
export async function previewRoomMove(p: { stayId: string; toRoomId: string; effectiveFrom: EffectiveFrom }) {
  const stay = await loadStay(prisma, p.stayId);
  const toRoom = await prisma.room.findUnique({ where: { id: p.toRoomId }, include: { roomType: true } });
  if (!toRoom) throw new HttpError(404, 'Room not found');

  const now = new Date();
  await assertRoomCanReceive(prisma, stay, toRoom, now);

  const q = buildQuote(stay, toRoom, p.effectiveFrom, now);
  const balanceBefore = await folioBalance(stay.folio!.id);
  const balanceAfter = balanceBefore.plus(q.adjustment);

  return {
    stayId: stay.id,
    guestName: `${stay.guest.firstName} ${stay.guest.lastName}`.trim(),
    effectiveFrom: p.effectiveFrom,
    fromRoom: { id: stay.roomId, number: stay.room.number, typeName: stay.room.roomType.name, rate: num(q.oldRate) },
    toRoom: { id: toRoom.id, number: toRoom.number, typeName: toRoom.roomType.name, rate: num(q.newRate) },
    direction: q.direction,
    nightsRepriced: q.nights,
    oldAmount: num(q.oldAmount),
    newAmount: num(q.newAmount),
    adjustment: num(q.adjustment),
    breakdown: {
      room: num(q.parts.room.delta),
      serviceCharge: num(q.parts.service.delta),
      vat: num(q.parts.vat.delta),
    },
    balanceBefore: num(balanceBefore),
    balanceAfter: num(balanceAfter),
    settlement: settlementFor(balanceAfter, q.adjustment),
    warnings: q.warnings,
  };
}

/* ───────────────────────────── the move itself ───────────────────────────── */

export interface RoomMoveInput {
  stayId: string;
  toRoomId: string;
  effectiveFrom: EffectiveFrom;
  reason: string;
  /** What the cashier saw in the preview. If the price moved since, the request is rejected. */
  expectedAdjustment?: number;
  /** Optional: collect money owed as part of the move. */
  payment?: { amount: number; method: PaymentMethod };
  idempotencyKey: string;
  userId: string;
  role?: string;
  ip?: string;
}

/** Posts the signed room-move line and its balanced journal. Exported for testing. */
export async function postMoveAdjustment(
  tx: Tx,
  p: {
    stayId: string;
    folioId: string;
    groupFolio: boolean;
    description: string;
    userId: string;
    deltas: { room: Prisma.Decimal; service: Prisma.Decimal; vat: Prisma.Decimal };
  },
) {
  const lines: JLine[] = [];
  let total = D(0);
  const add = (code: string, d: Prisma.Decimal) => {
    if (d.gt(0)) lines.push({ code, credit: d });
    else if (d.lt(0)) lines.push({ code, debit: d.abs() });
    total = total.plus(d);
  };
  add(ACC.ROOM_REVENUE, p.deltas.room);
  add(ACC.SERVICE_PAYABLE, p.deltas.service);
  add(ACC.VAT_PAYABLE, p.deltas.vat);
  if (total.isZero()) return null;

  // The receivable side balances whatever mix of debits/credits the components produced.
  const ar = p.groupFolio ? ACC.AR_CITY : ACC.AR_GUEST;
  lines.push(total.gt(0) ? { code: ar, debit: total } : { code: ar, credit: total.abs() });

  const journal = await postJournal(tx, {
    description: p.description,
    // Must stay exactly STAY:<id>: the room-revenue and complimentary reports find a stay's journals by this reference.
    reference: `STAY:${p.stayId}`,
    userId: p.userId,
    lines,
  });

  // Signed bill amount: negative is a credit. Deliberately NOT written to `payment`, because the
  // payments/shift reports count every payment > 0 as money received, and a downgrade credit is not cash.
  return tx.folioTransaction.create({
    data: {
      folioId: p.folioId,
      type: p.groupFolio ? 'DEBIT_GROUP' : 'DEBIT_PERSONAL',
      description: p.description,
      bill: total,
      journalId: journal?.id,
      userId: p.userId,
    },
  });
}

export async function moveRoom(input: RoomMoveInput) {
  const result = await prisma.$transaction(
    async (tx) => {
      // Serialise retries of the same request.
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`stay-room-move:${input.idempotencyKey}`})::bigint)::text AS lock_result
      `;

      const previous = await tx.stayRoomMove.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (previous) {
        if (previous.stayId !== input.stayId || previous.toRoomId !== input.toRoomId) {
          throw new HttpError(409, 'This Idempotency-Key has already been used for a different room move.');
        }
        const settlement = settlementFor(previous.balanceAfter, previous.adjustment);
        return {
          replayed: true,
          moveId: previous.id,
          stayId: previous.stayId,
          fromRoom: previous.fromRoomNumber,
          toRoom: previous.toRoomNumber,
          direction: previous.direction as MoveDirection,
          nightsRepriced: previous.nightsRepriced,
          oldAmount: num(previous.oldAmount),
          newAmount: num(previous.newAmount),
          adjustment: num(previous.adjustment),
          balanceBefore: num(previous.balanceBefore),
          balanceAfter: num(previous.balanceAfter),
          paymentRecorded: num(previous.paymentAmount),
          settlement,
          keyCardsRevoked: 0,
          cleaningRoomId: null as string | null,
          cleaningTaskId: null as string | null,
        };
      }

      const initial = await tx.stay.findUnique({ where: { id: input.stayId }, select: { roomId: true } });
      if (!initial) throw new HttpError(404, 'Active stay not found');

      // Same lock key as check-in / extend, taken in a fixed order so two simultaneous moves can never deadlock.
      for (const roomId of [initial.roomId, input.toRoomId].sort()) {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${roomId})::bigint)::text AS lock_result`;
      }

      const stay = await loadStay(tx, input.stayId);
      if (stay.roomId !== initial.roomId) {
        throw new HttpError(409, 'The guest was moved by someone else a moment ago. Refresh and try again.');
      }

      const toRoom = await tx.room.findUnique({ where: { id: input.toRoomId }, include: { roomType: true } });
      if (!toRoom) throw new HttpError(404, 'Room not found');

      const now = new Date();
      await assertRoomCanReceive(tx, stay, toRoom, now);

      const q = buildQuote(stay, toRoom, input.effectiveFrom, now);

      if (input.expectedAdjustment !== undefined && !r2(input.expectedAdjustment).equals(q.adjustment)) {
        throw new HttpError(
          409,
          `The price changed since you previewed it (now ${naira(q.adjustment)}). Please review the new amount and confirm again.`,
        );
      }

      if (stay.groupId && q.adjustment.gt(0)) {
        await checkCredit(stay.groupId, q.adjustment, input.role, input.userId);
      }

      const folioId = stay.folio!.id;
      const grp = !!stay.groupId;
      const fromNo = stay.room.number;
      const toNo = toRoom.number;
      const balanceBefore = await folioBalance(folioId, tx);

      // Payment is validated against the amount due AFTER the adjustment, before anything is written.
      const dueAfterAdjustment = balanceBefore.plus(q.adjustment);
      const pay = input.payment && input.payment.amount > 0 ? input.payment : undefined;
      if (pay) {
        if (dueAfterAdjustment.lte(0)) {
          throw new HttpError(400, 'The guest owes nothing after this move, so there is no payment to collect.');
        }
        if (D(pay.amount).gt(dueAfterAdjustment)) {
          throw new HttpError(400, `The payment is more than the ${naira(dueAfterAdjustment)} the guest owes.`);
        }
      }

      const verb = q.direction === 'UPGRADE' ? 'upgrade' : q.direction === 'DOWNGRADE' ? 'downgrade' : 'change';
      const description =
        `Room ${verb} ${fromNo} → ${toNo}: ${q.nights} night(s) at ${naira(q.newRate)} instead of ${naira(q.oldRate)}`;

      if (stay.isComplimentary) {
        // Nothing to bill, but keep the free-room value correct.
        const v = q.complimentaryValueDelta;
        if (!v.isZero()) {
          await postJournal(tx, {
            description: `Complimentary room move ${fromNo} → ${toNo}`,
            reference: `STAY:${stay.id}`,
            userId: input.userId,
            lines: v.gt(0)
              ? [{ code: ACC.COMPLIMENTARY, debit: v }, { code: ACC.ROOM_REVENUE, credit: v }]
              : [{ code: ACC.ROOM_REVENUE, debit: v.abs() }, { code: ACC.COMPLIMENTARY, credit: v.abs() }],
          });
        }
      } else {
        await postMoveAdjustment(tx, {
          stayId: stay.id,
          folioId,
          groupFolio: grp,
          description,
          userId: input.userId,
          deltas: { room: q.parts.room.delta, service: q.parts.service.delta, vat: q.parts.vat.delta },
        });
      }

      if (pay) {
        await postFolioPayment(tx, {
          folioId,
          amount: pay.amount,
          method: pay.method,
          description: `Payment at room move ${fromNo} → ${toNo}`,
          userId: input.userId,
          groupFolio: grp,
          reference: `STAY:${stay.id}`,
        });
      }

      const balanceAfter = await folioBalance(folioId, tx);

      // Move the guest.
      await tx.stay.update({ where: { id: stay.id }, data: { roomId: toRoom.id, nightlyRate: q.newRate } });
      await tx.room.update({ where: { id: toRoom.id }, data: { status: 'OCCUPIED' } });
      await tx.room.update({ where: { id: stay.roomId }, data: { status: 'CLEANING' } });
      const task = await createTask(tx, stay.roomId, 'CHECKOUT_CLEAN', `Guest moved to room ${toNo}`);

      // A card encoded for the old room must not be shown as valid. A new card has to be issued for the new room.
      const revoked = await tx.guestKeyCard.updateMany({
        where: { stayId: stay.id, status: 'ACTIVE' },
        data: { status: 'REVOKED' },
      });

      const move = await tx.stayRoomMove.create({
        data: {
          stayId: stay.id,
          fromRoomId: stay.roomId,
          toRoomId: toRoom.id,
          fromRoomNumber: fromNo,
          toRoomNumber: toNo,
          direction: q.direction,
          fromRate: q.oldRate,
          toRate: q.newRate,
          nightsRepriced: q.nights,
          oldAmount: q.oldAmount,
          newAmount: q.newAmount,
          adjustment: q.adjustment,
          balanceBefore,
          balanceAfter,
          paymentAmount: pay ? D(pay.amount) : D(0),
          reason: input.reason,
          userId: input.userId,
          idempotencyKey: input.idempotencyKey,
        },
      });

      await audit(tx, {
        userId: input.userId,
        action: 'ROOM_MOVE',
        entity: 'Stay',
        entityId: stay.id,
        ip: input.ip,
        meta: {
          moveId: move.id,
          from: fromNo,
          to: toNo,
          direction: q.direction,
          fromRate: num(q.oldRate),
          toRate: num(q.newRate),
          nightsRepriced: q.nights,
          adjustment: num(q.adjustment),
          balanceBefore: num(balanceBefore),
          balanceAfter: num(balanceAfter),
          payment: pay ? pay.amount : 0,
          reason: input.reason,
          effectiveFrom: input.effectiveFrom,
          requestHash: createHash('sha256')
            .update(JSON.stringify({ s: input.stayId, r: input.toRoomId, e: input.effectiveFrom }))
            .digest('hex'),
        },
      });

      return {
        replayed: false,
        moveId: move.id,
        stayId: stay.id,
        fromRoom: fromNo,
        toRoom: toNo,
        direction: q.direction,
        nightsRepriced: q.nights,
        oldAmount: num(q.oldAmount),
        newAmount: num(q.newAmount),
        adjustment: num(q.adjustment),
        balanceBefore: num(balanceBefore),
        balanceAfter: num(balanceAfter),
        paymentRecorded: pay ? num(pay.amount) : 0,
        settlement: settlementFor(balanceAfter, q.adjustment),
        keyCardsRevoked: revoked.count,
        cleaningRoomId: stay.roomId as string | null,
        cleaningTaskId: (task?.id ?? null) as string | null,
      };
    },
    { maxWait: 10_000, timeout: 30_000 },
  );

  // After commit: tell housekeeping the vacated room needs cleaning. Never blocks or fails the move.
  if (result.cleaningTaskId && result.cleaningRoomId) {
    void notifyRoomNeedsCleaning({
      roomId: result.cleaningRoomId,
      taskId: result.cleaningTaskId,
      type: 'ROOM_MOVE',
      userId: input.userId,
    });
  }

  const { cleaningRoomId: _room, cleaningTaskId: _task, ...publicResult } = result;
  return publicResult;
}