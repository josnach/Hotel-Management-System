import { DiscountType, PaymentMethod } from '@prisma/client';
import { Prisma, D, Tx, prisma } from '../lib/prisma';
import { HttpError } from '../lib/http';
import { config } from '../config';
import { ACC, postJournal } from './accounting';
import {
  folioBalance,
  newFolioNo,
  postFolioCharge,
  postFolioPayment,
} from './folio';
import { audit } from '../lib/audit';
import { consentData } from '../messaging/consent';
import { canApprove, getMaxDiscountPercent } from './policy';
import { createTask } from './housekeeping';
import { checkCredit } from './receivables';
import { assertNotBlacklisted } from './crm';
import { newPin } from './portal';
import {
  notifyCheckIn,
  notifyCheckOut,
  notifyRoomNeedsCleaning,
  notifyOutstandingBalance,
} from './notificationEvents';
import { notifyRoles } from './staffNotifications'; // still used by runAutoExtension
import { createHash } from 'node:crypto';
import { createLedgerEntry } from './cityLedger';

import {
  nightsBetween,
  overdueNights,
} from './stayNights';

export function priceStay(p: {
  rate: Prisma.Decimal.Value;
  nights: number;
  discountType: DiscountType;
  discountValue: Prisma.Decimal.Value;
  complimentary: boolean;
  vat: boolean;
  service: boolean;
}) {
  const gross = D(p.rate).times(p.nights);

  let discount = D(0);

  if (p.discountType === 'PERCENTAGE') {
    discount = gross.times(D(p.discountValue)).div(100);
  }

  if (p.discountType === 'FIXED') {
    discount = D(p.discountValue);
  }

  if (discount.gt(gross)) {
    discount = gross;
  }

  const net = p.complimentary ? D(0) : gross.minus(discount);
  const service = p.service ? net.times(config.serviceChargeRate) : D(0);
  const vat = p.vat ? net.times(config.vatRate) : D(0);

  return {
    gross,
    discount,
    net,
    service,
    vat,
    total: net.plus(service).plus(vat),
  };
}

export interface CheckInInput {
  guestId?: string;
  guest?: {
    firstName: string;
    lastName: string;
    phone: string;
    email?: string;
    address?: string;
    idType?: string;
    idNumber?: string;
    nationality?: string;
    whatsappOptIn?: boolean;
  };
  reservationId?: string;
  roomId: string;
  groupId?: string;
  numGuests: number;
  expectedDeparture: Date;
  discountType: DiscountType;
  discountValue: number;
  discountReason?: string;
  isComplimentary: boolean;
  complimentaryReason?: string;
  authorizedBy?: string;
  applyVat: boolean;
  applyServiceCharge: boolean;
  advancePayment: number;
  paymentMethod?: PaymentMethod;
  specialRequests?: string;
  registrationDetails?: {
    placeOfIssue?: string;
    purposeOfVisit?: string;
    vehicleRegistration?: string;
    emergencyContactName?: string;
    emergencyContactPhone?: string;
    emergencyContactRelationship?: string;
  };
}

export async function checkIn(
  input: CheckInInput,
  userId: string,
  role?: string,
) {
  const maxDiscount = canApprove(role)
    ? 100
    : await getMaxDiscountPercent();

  const result = await prisma.$transaction(
    async (tx) => {
      // Must use the same lock key as reservation creation.
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(
          hashtext(${input.roomId})::bigint
        )::text AS lock_result
      `;

      const room = await tx.room.findUnique({
        where: { id: input.roomId },
        include: { roomType: true },
      });

      if (!room) {
        throw new HttpError(404, 'Room not found');
      }

      if (
        room.status !== 'AVAILABLE' &&
        room.status !== 'RESERVED'
      ) {
        throw new HttpError(
          409,
          `Room ${room.number} is ${room.status.toLowerCase()} and cannot be assigned`,
        );
      }

      if (
        input.discountType !== 'NONE' &&
        !input.discountReason
      ) {
        throw new HttpError(400, 'A discount reason is required');
      }

      if (
        input.isComplimentary &&
        !input.complimentaryReason
      ) {
        throw new HttpError(
          400,
          'A reason is required for complimentary stays',
        );
      }

      if (input.expectedDeparture <= new Date()) {
        throw new HttpError(400, 'Departure must be in the future');
      }

      const now = new Date();

      type LinkedReservation = Prisma.ReservationGetPayload<{
        include: {
          payments: {
            select: {
              id: true;
              amount: true;
              description: true;
              method: true;
              transferredAt: true;
            };
          };
        };
      }>;

      let linkedReservation: LinkedReservation | null = null;

      if (input.reservationId) {
        linkedReservation = await tx.reservation.findUnique({
          where: { id: input.reservationId },
          include: {
            payments: {
              select: {
                id: true,
                amount: true,
                description: true,
                method: true,
                transferredAt: true,
              },
              orderBy: {
                createdAt: 'asc',
              },
            },
          },
        });

        if (!linkedReservation) {
          throw new HttpError(404, 'Reservation not found');
        }

        if (
          linkedReservation.status !== 'PENDING' &&
          linkedReservation.status !== 'CONFIRMED'
        ) {
          throw new HttpError(
            409,
            `This reservation cannot be checked in because its status is ${linkedReservation.status}.`,
          );
        }

        if (linkedReservation.roomId !== input.roomId) {
          throw new HttpError(
            409,
            'The selected room does not match the reservation.',
          );
        }

        if (linkedReservation.arrival > now) {
          throw new HttpError(
            409,
            'This reservation is not due for check-in yet.',
          );
        }

        if (linkedReservation.departure <= now) {
          throw new HttpError(
            409,
            'This reservation has passed its departure date.',
          );
        }

        if (
          input.guestId &&
          input.guestId !== linkedReservation.guestId
        ) {
          throw new HttpError(
            409,
            'The selected guest does not match the reservation.',
          );
        }

        if (input.guest) {
          throw new HttpError(
            400,
            'Do not submit new guest details when checking in against an existing reservation.',
          );
        }

        // Compare calendar dates because the reservation departure
        // may be stored at midnight while the hotel's checkout time is later.
        const departureDay = new Date(
          input.expectedDeparture.getFullYear(),
          input.expectedDeparture.getMonth(),
          input.expectedDeparture.getDate(),
        );

        const reservedDepartureDay = new Date(
          linkedReservation.departure.getFullYear(),
          linkedReservation.departure.getMonth(),
          linkedReservation.departure.getDate(),
        );

        if (departureDay > reservedDepartureDay) {
          throw new HttpError(
            409,
            'The requested departure is later than the reservation. Check in for the reserved dates and use Extend Stay for additional nights.',
          );
        }
      }

      // A walk-in must not take a room during another guest's reservation.
      // For a reserved check-in, ignore only its own reservation.
      const conflictingReservation = await tx.reservation.findFirst({
        where: {
          roomId: input.roomId,
          status: { in: ['PENDING', 'CONFIRMED'] },
          arrival: { lt: input.expectedDeparture },
          departure: { gt: now },
          ...(linkedReservation
            ? { id: { not: linkedReservation.id } }
            : {}),
        },
        select: { id: true },
      });

      if (conflictingReservation) {
        throw new HttpError(
          409,
          'This room has another reservation overlapping the requested stay.',
        );
      }

      let guestId = linkedReservation?.guestId ?? input.guestId;

      await assertNotBlacklisted(
        tx,
        guestId
          ? { guestId }
          : {
              phone: input.guest?.phone,
              idNumber: input.guest?.idNumber,
              email: input.guest?.email,
            },
        userId,
      );

      if (!guestId) {
        if (!input.guest) {
          throw new HttpError(400, 'Select or register a guest');
        }

        guestId = (
          await tx.guest.create({
            data: consentData(input.guest),
          })
        ).id;
      }

      const rate = room.rateOverride ?? room.roomType.nightlyRate;
      const nights = nightsBetween(new Date(), input.expectedDeparture);

      const price = priceStay({
        rate,
        nights,
        discountType: input.discountType,
        discountValue: input.discountValue,
        complimentary: input.isComplimentary,
        vat: input.applyVat,
        service: input.applyServiceCharge,
      });

      if (input.groupId) {
        await checkCredit(input.groupId, price.total, role, userId);
      }

      // Free stays and large discounts need a manager or admin.
      if (!canApprove(role)) {
        if (input.isComplimentary) {
          throw new HttpError(
            403,
            'Only a manager or admin can give a complimentary stay',
          );
        }

        const pct = price.gross.gt(0)
          ? price.discount.div(price.gross).times(100)
          : D(0);

        if (pct.gt(maxDiscount)) {
          throw new HttpError(
            403,
            `Discounts above ${maxDiscount}% need a manager or admin (this one is ${pct.toFixed(1)}%)`,
          );
        }
      }

      const stay = await tx.stay.create({
        data: {
          reservationId: linkedReservation?.id,
          guestId,
          roomId: room.id,
          groupId: input.groupId,
          numGuests: input.numGuests,
          expectedDeparture: input.expectedDeparture,
          nightlyRate: rate,
          discountType: input.discountType,
          discountValue: input.discountValue,
          discountReason: input.discountReason,
          isComplimentary: input.isComplimentary,
          complimentaryReason: input.complimentaryReason,
          authorizedBy: input.authorizedBy,
          applyVat: input.applyVat,
          applyServiceCharge: input.applyServiceCharge,
          specialRequests: input.specialRequests,
          placeOfIssue:
            input.registrationDetails?.placeOfIssue || null,
          purposeOfVisit:
            input.registrationDetails?.purposeOfVisit || null,
          vehicleRegistration:
            input.registrationDetails?.vehicleRegistration || null,
          emergencyContactName:
            input.registrationDetails?.emergencyContactName || null,
          emergencyContactPhone:
            input.registrationDetails?.emergencyContactPhone || null,
          emergencyContactRelationship:
            input.registrationDetails?.emergencyContactRelationship || null,
          portalPin: newPin(),
        },
      });

      if (linkedReservation) {
        await tx.reservation.update({
          where: { id: linkedReservation.id },
          data: { status: 'CHECKED_IN' },
        });
      }

      const folio = await tx.folio.create({
        data: {
          folioNo: newFolioNo(),
          stayId: stay.id,
          guestId,
          groupId: input.groupId,
          reservationId: linkedReservation?.id,
        },
      });

      const grp = !!input.groupId;

      // Transfer reservation deposits into the guest folio.
      // Each payment retains its original payment method.
      // All transfer markers and folio postings are committed atomically.
      if (linkedReservation) {
        const recordedMethod =
          linkedReservation.paymentMethod === 'CASH' ||
          linkedReservation.paymentMethod === 'CARD' ||
          linkedReservation.paymentMethod === 'TRANSFER'
            ? linkedReservation.paymentMethod
            : undefined;

        const fallbackMethod =
          recordedMethod ??
          (
            input.paymentMethod === 'CASH' ||
            input.paymentMethod === 'CARD' ||
            input.paymentMethod === 'TRANSFER'
              ? input.paymentMethod
              : undefined
          );

        if (linkedReservation.payments.length > 0) {
          for (const payment of linkedReservation.payments) {
            if (payment.transferredAt) {
              continue;
            }

            const method = payment.method ?? fallbackMethod;

            if (!method) {
              throw new HttpError(
                400,
                `Reservation deposit #${payment.id} has no recorded payment method. Select the actual payment method before checking in.`,
              );
            }

            const claimed = await tx.reservationPayment.updateMany({
              where: {
                id: payment.id,
                reservationId: linkedReservation.id,
                transferredAt: null,
              },
              data: {
                transferredAt: new Date(),
              },
            });

            if (claimed.count !== 1) {
              continue;
            }

            await postFolioPayment(tx, {
              folioId: folio.id,
              amount: payment.amount,
              method,
              description: `Transferred reservation deposit: ${payment.description}`,
              userId,
              groupFolio: grp,
              reference: `RESERVATION:${linkedReservation.id}:PAYMENT:${payment.id}`,
            });
          }
        } else {
          // Backward compatibility for old reservations that have
          // a deposit amount but no ReservationPayment records.
          const legacyDeposit = D(linkedReservation.deposit);

          if (legacyDeposit.gt(0)) {
            if (!fallbackMethod) {
              throw new HttpError(
                400,
                'This reservation has an existing deposit but no recorded payment method. Select the actual payment method before checking in.',
              );
            }

            await postFolioPayment(tx, {
              folioId: folio.id,
              amount: legacyDeposit,
              method: fallbackMethod,
              description: 'Transferred legacy reservation deposit',
              userId,
              groupFolio: grp,
              reference: `RESERVATION:${linkedReservation.id}:LEGACY_DEPOSIT`,
            });
          }
        }
      }

      const ref = `STAY:${stay.id}`;

      if (input.isComplimentary) {
        await postJournal(tx, {
          description: `Complimentary room for ${room.number}`,
          reference: ref,
          userId,
          lines: [
            {
              code: ACC.COMPLIMENTARY,
              debit: price.gross,
            },
            {
              code: ACC.ROOM_REVENUE,
              credit: price.gross,
            },
          ],
        });
      } else {
        await chargeRoom(
          tx,
          folio.id,
          room.number,
          price,
          grp,
          userId,
          ref,
        );
      }

      if (input.advancePayment > 0) {
        await postFolioPayment(tx, {
          folioId: folio.id,
          amount: input.advancePayment,
          method: input.paymentMethod ?? 'CASH',
          description: 'Advance payment/deposit',
          userId,
          groupFolio: grp,
          reference: ref,
        });
      }

      await tx.room.update({
        where: { id: room.id },
        data: { status: 'OCCUPIED' },
      });

      await audit(tx, {
        userId,
        action: 'CHECK_IN',
        entity: 'Stay',
        entityId: stay.id,
        meta: {
          room: room.number,
          nights,
          nightlyRate: Number(rate),
          discountType: input.discountType,
          discountValue: input.discountValue,
          complimentary: input.isComplimentary,
          authorizedBy: input.authorizedBy ?? null,
          advancePayment: input.advancePayment,
        },
      });

      return {
        stay,
        folio,
        roomNumber: room.number,
      };
    },
    {
      maxWait: 10_000,
      timeout: 15_000,
    },
  );

  // Notify after the check-in transaction has committed.
  const checkedInGuest = await prisma.guest.findUnique({
    where: { id: result.stay.guestId },
    select: {
      firstName: true,
      lastName: true,
    },
  });

  void notifyCheckIn({
    guestName: checkedInGuest
      ? `${checkedInGuest.firstName} ${checkedInGuest.lastName}`.trim()
      : 'Guest',
    roomNumber: result.roomNumber,
    stayId: result.stay.id,
    userId,
  });

  return {
    stay: result.stay,
    folio: result.folio,
  };
}

async function chargeRoom(
  tx: Tx,
  folioId: string,
  roomNo: string,
  price: ReturnType<typeof priceStay>,
  group: boolean,
  userId: string | undefined,
  reference: string,
) {
  const base = {
    folioId,
    groupFolio: group,
    userId,
    reference,
  };

  await postFolioCharge(tx, {
    ...base,
    description: `Room charge for ${roomNo}`,
    amount: price.net,
    creditCode: ACC.ROOM_REVENUE,
  });

  await postFolioCharge(tx, {
    ...base,
    description: `Service Charge (10%) on room charge for ${roomNo}`,
    amount: price.service,
    creditCode: ACC.SERVICE_PAYABLE,
  });

  await postFolioCharge(tx, {
    ...base,
    description: `VAT (7.5%) on room charge for ${roomNo}`,
    amount: price.vat,
    creditCode: ACC.VAT_PAYABLE,
  });
}

export async function extendStay(
  stayId: string,
  nights: number,
  userId: string | undefined,
  auto = false,
  idempotencyKey?: string,
) {
  // Automatic extensions retain their existing behaviour.
  // Every manual extension must carry a stable key for safe retries.
  if (!auto && !idempotencyKey) {
    throw new HttpError(
      400,
      'An Idempotency-Key header is required',
    );
  }

  const requestHash = !auto
    ? createHash('sha256')
        .update(
          JSON.stringify({
            stayId,
            nights,
            userId: userId ?? null,
          }),
        )
        .digest('hex')
    : undefined;

  return prisma.$transaction(
    async (tx) => {
      // Serialize manual requests using the same idempotency key.
      if (!auto && idempotencyKey) {
        await tx.$queryRaw<{ locked: number }[]>`
          WITH acquired AS MATERIALIZED (
            SELECT pg_advisory_xact_lock(
              hashtext(${`stay-extension:${idempotencyKey}`})::bigint
            )
          )
          SELECT 1::int AS locked
          FROM acquired
        `;

        // Check globally so the same key cannot be reused for another stay.
        const previous = await tx.auditLog.findFirst({
          where: {
            action: 'EXTEND',
            entity: 'Stay',
            meta: {
              path: ['idempotencyKey'],
              equals: idempotencyKey,
            },
          },
        });

        if (previous) {
          const saved = previous.meta as Record<string, unknown>;

          if (saved.requestHash !== requestHash) {
            throw new HttpError(
              409,
              'This Idempotency-Key has already been used for a different extension request.',
            );
          }

          if (
            typeof saved.expectedDeparture !== 'string' ||
            typeof saved.charged !== 'string'
          ) {
            throw new HttpError(
              500,
              'The previous extension request has incomplete saved results.',
            );
          }

          return {
            expectedDeparture: new Date(saved.expectedDeparture),
            charged: D(saved.charged),
          };
        }
      }

      // Find the room so we can acquire its shared allocation lock.
      const initialStay = await tx.stay.findUnique({
        where: { id: stayId },
        select: { roomId: true },
      });

      if (!initialStay) {
        throw new HttpError(404, 'Active stay not found');
      }

      // Preserve the existing room-level allocation lock.
      await tx.$queryRaw<{ locked: number }[]>`
        WITH acquired AS MATERIALIZED (
          SELECT pg_advisory_xact_lock(
            hashtext(${initialStay.roomId})::bigint
          )
        )
        SELECT 1::int AS locked
        FROM acquired
      `;

      // Re-read after acquiring the room lock.
      const stay = await tx.stay.findUnique({
        where: { id: stayId },
        include: {
          room: true,
          folio: true,
        },
      });

      if (
        !stay ||
        stay.status !== 'CHECKED_IN' ||
        !stay.folio
      ) {
        throw new HttpError(404, 'Active stay not found');
      }

      const price = priceStay({
        rate: stay.nightlyRate,
        nights,
        discountType: stay.discountType,
        discountValue:
          stay.discountType === 'PERCENTAGE'
            ? stay.discountValue
            : D(0),
        complimentary: stay.isComplimentary,
        vat: stay.applyVat,
        service: stay.applyServiceCharge,
      });

      const grp = !!stay.groupId;

      if (!stay.isComplimentary) {
        await chargeRoom(
          tx,
          stay.folio.id,
          stay.room.number,
          price,
          grp,
          userId,
          `STAY:${stay.id}`,
        );
      }

      const next = standardCheckout(
        stay.expectedDeparture,
        nights,
      );

      const reservationClash = await tx.reservation.findFirst({
        where: {
          roomId: stay.roomId,
          status: { in: ['PENDING', 'CONFIRMED'] },
          arrival: { lt: next },
          departure: { gt: stay.expectedDeparture },
          ...(stay.reservationId
            ? { id: { not: stay.reservationId } }
            : {}),
        },
        select: { id: true },
      });

      if (reservationClash) {
        throw new HttpError(
          409,
          'This stay cannot be extended because the room has a reservation during the extension period.',
        );
      }

      await tx.stay.update({
        where: { id: stayId },
        data: {
          expectedDeparture: next,
        },
      });

      await tx.stayExtension.create({
        data: {
          stayId,
          nights,
          amount: price.total,
          auto,
          userId,
        },
      });

      await tx.auditLog.create({
        data: {
          userId,
          action: auto ? 'AUTO_EXTEND' : 'EXTEND',
          entity: 'Stay',
          entityId: stayId,
          meta: auto
            ? { nights }
            : {
                nights,
                idempotencyKey,
                requestHash,
                expectedDeparture: next.toISOString(),
                charged: price.total.toString(),
              },
        },
      });

      return {
        expectedDeparture: next,
        charged: price.total,
      };
    },
    {
      maxWait: 10000,
      timeout: 30000,
    },
  );
}

/** Today's standard checkout time (12:00) shifted by `offsetDays`. */
export const standardCheckout = (
  d: Date,
  offsetDays = 0,
) => {
  const x = new Date(d);
  x.setHours(config.checkoutHour, 0, 0, 0);
  x.setDate(x.getDate() + offsetDays);
  return x;
};

export async function checkOut(
  stayId: string,
  userId: string,
  pay?: {
    amount: number;
    method: PaymentMethod;
  },
  moveToCityLedger = false,
) {
  const result = await prisma.$transaction(async (tx) => {
    const stay = await tx.stay.findUnique({
      where: { id: stayId },
      include: {
        folio: true,
        room: true,
        guest: true,
      },
    });

    if (
      !stay ||
      stay.status !== 'CHECKED_IN' ||
      !stay.folio
    ) {
      throw new HttpError(404, 'Active stay not found');
    }

    if (pay && pay.amount > 0) {
      await postFolioPayment(tx, {
        folioId: stay.folio.id,
        amount: pay.amount,
        method: pay.method,
        description: 'Payment at checkout',
        userId,
        groupFolio: !!stay.groupId,
      });
    }

    const bal = await folioBalance(stay.folio.id, tx);

    if (
      bal.gt(0) &&
      !moveToCityLedger &&
      !stay.groupId
    ) {
      throw new HttpError(
        409,
        `Outstanding balance of ₦${bal.toFixed(2)} must be settled before checkout`,
      );
    }

    await tx.stay.update({
      where: { id: stayId },
      data: {
        status: 'CHECKED_OUT',
        checkOutAt: new Date(),
      },
    });

    await tx.folio.update({
      where: { id: stay.folio.id },
      data: {
        status: bal.lte(0) ? 'SETTLED' : 'CHECKED_OUT',
      },
    });

    // Individual guests only: a company stay is already on the group's account.
    if (
      moveToCityLedger &&
      !stay.groupId &&
      !bal.equals(0)
    ) {
      await createLedgerEntry(tx, {
        guestId: stay.guestId,
        stayId: stay.id,
        folioId: stay.folio.id,
        type: bal.gt(0) ? 'DEBIT' : 'CREDIT',
        amount: bal.abs(),
        description: bal.gt(0)
          ? 'Outstanding balance moved to city ledger'
          : 'Credit balance moved to city ledger',
        userId,
      });
    }

    await tx.room.update({
      where: { id: stay.roomId },
      data: { status: 'CLEANING' },
    });

    const task = await createTask(
      tx,
      stay.roomId,
      'CHECKOUT_CLEAN',
    );

    await audit(tx, {
      userId,
      action: 'CHECK_OUT',
      entity: 'Stay',
      entityId: stayId,
      meta: {
        balance: Number(bal),
        movedToCityLedger: moveToCityLedger,
      },
    });

    return {
      balance: bal,
      roomNumber: stay.room.number,
      roomId: stay.roomId,
      taskCreated: !!task,
      guestName: `${stay.guest.firstName} ${stay.guest.lastName}`.trim(),
      folioId: stay.folio.id,
    };
  });

  // Notify the relevant departments after checkout commits.
  void notifyCheckOut({
    guestName: result.guestName,
    roomNumber: result.roomNumber,
    stayId,
    userId,
  });

  if (result.taskCreated) {
    void notifyRoomNeedsCleaning({
      roomId: result.roomId,
      type: 'CHECKOUT_CLEAN',
      userId,
    });
  }

  if (result.balance.gt(0)) {
    void notifyOutstandingBalance({
      guestName: result.guestName,
      roomNumber: result.roomNumber,
      amount: result.balance.toFixed(2),
      folioId: result.folioId,
      userId,
    });
  }

  return {
    balance: result.balance,
  };
}

/** Extends every checked-in guest whose departure has passed. Runs daily at 14:00. */
export async function runAutoExtension(
  userId?: string,
  ip?: string,
  action = 'AUTO_RUN',
) {
  const now = new Date();

  const due = await prisma.stay.findMany({
    where: {
      status: 'CHECKED_IN',
      expectedDeparture: { lte: now },
    },
  });

  let count = 0;
  let revenue = D(0);

  for (const s of due) {
    try {
      const nights = overdueNights(
        s.expectedDeparture,
        now,
      );

      if (nights < 1) {
        continue;
      }

      const r = await extendStay(
        s.id,
        nights,
        userId,
        true,
      );

      revenue = revenue.plus(r.charged);
      count++;
    } catch (e) {
      console.error(
        'Auto extension failed for stay',
        s.id,
        e,
      );
    }
  }

  await prisma.autoExtensionLog.create({
    data: {
      action,
      userId,
      ip,
      count,
      revenue,
    },
  });

  if (count > 0) {
    void notifyRoles(
      ['ADMIN', 'MANAGER', 'RECEPTIONIST'],
      {
        title: 'Guests auto-extended',
        body: `${count} guest(s) past checkout were extended (₦${Number(revenue).toLocaleString()} charged).`,
        category: 'FRONT_DESK',
        createdByUserId: userId ?? undefined,
      },
    );
  }

  return {
    count,
    revenue,
  };
}