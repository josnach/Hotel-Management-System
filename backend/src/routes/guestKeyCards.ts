import { Router } from 'express';
import { z } from 'zod';
import { GuestKeyCardStatus, StayStatus } from '@prisma/client';

import { asyncHandler, HttpError } from '../lib/http';
import { prisma } from '../lib/prisma';

import { audit } from '../lib/audit';
import { requireRole } from '../middleware/auth';

export const guestKeyCardsRouter = Router();

const receptionist = requireRole('RECEPTIONIST');

/**
 * Report guest key-card hardware availability.
 *
 * This endpoint does not contact the bridge or initialize the SDK.
 */
guestKeyCardsRouter.get(
  '/status',
  receptionist,
  asyncHandler(async (_req, res) => {
    res.json({
      hardwareEnabled: LOCK_HARDWARE_ENABLED,
      copyModeRequired: true,
      sdkFlags: 8,
    });
  }),
);
const BRIDGE_URL = (
  process.env.LOCK_BRIDGE_URL || 'http://127.0.0.1:47831'
).replace(/\/+$/, '');

const BRIDGE_SECRET = process.env.LOCK_BRIDGE_SECRET;

const LOCK_HARDWARE_ENABLED = process.env.LOCK_HARDWARE_ENABLED === 'true';

const bridgeResponseSchema = z.object({
  ok: z.literal(true),
  cardSerial: z.string().min(1),
  roomNo: z.string().min(1),
  checkoutAt: z.string().min(1),
  flags: z.literal(8),
  verified: z.literal(true),
});

function formatBridgeDate(value: Date): string {
  const pad = (number: number) => String(number).padStart(2, '0');

  return [
    value.getFullYear(),
    '-',
    pad(value.getMonth() + 1),
    '-',
    pad(value.getDate()),
    ' ',
    pad(value.getHours()),
    ':',
    pad(value.getMinutes()),
    ':',
    pad(value.getSeconds()),
  ].join('');
}

/**
 * Issue an additional guest card.
 *
 * Copy mode (SDK flag 8) is mandatory:
 * previously issued guest cards must remain valid.
 *
 * A database record is created only after the bridge confirms
 * a successful SDK write and readback verification.
 */
guestKeyCardsRouter.post(
  '/:stayId/issue',
  receptionist,
  asyncHandler(async (req, res) => {

    if (!LOCK_HARDWARE_ENABLED) {
      await audit(prisma, {
        userId: req.user!.id,
        action: 'GUEST_KEY_CARD_ISSUE_BLOCKED',
        entity: 'GuestKeyCard',
        entityId: req.params.stayId,
        ip: req.ip,
        meta: {
          reason: 'LOCK_HARDWARE_DISABLED',
          copyMode: true,
          sdkFlags: 8,
        },
      });

      throw new HttpError(
        503,
        'Guest key-card issuance is disabled. Hardware has not been enabled or verified.',
      );
    }
if (!BRIDGE_SECRET || BRIDGE_SECRET.length < 32) {
      throw new HttpError(
        503,
        'Guest key-card bridge is not configured on the server',
      );
    }

    const params = z.object({
      stayId: z.string().min(1),
    }).parse(req.params);

    const stay = await prisma.stay.findUnique({
      where: { id: params.stayId },
      include: {
        room: true,
      },
    });

    if (!stay) {
      throw new HttpError(404, 'Stay not found');
    }

    if (stay.status !== StayStatus.CHECKED_IN || stay.checkOutAt) {
      throw new HttpError(
        409,
        'A guest key card can only be issued for an active checked-in stay',
      );
    }

    if (stay.expectedDeparture <= new Date()) {
      throw new HttpError(
        409,
        'The stay checkout time has passed. Extend the stay before issuing another card.',
      );
    }

    let bridgeHttpResponse: Response;

    try {
      bridgeHttpResponse = await fetch(`${BRIDGE_URL}/issue`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Lock-Bridge-Secret': BRIDGE_SECRET,
        },
        body: JSON.stringify({
          roomNo: stay.room.number,
          checkinAt: formatBridgeDate(stay.checkInAt),
          checkoutAt: formatBridgeDate(stay.expectedDeparture),
        }),
      });
    } catch {
      throw new HttpError(
        503,
        'The guest key-card bridge is unavailable. No card issuance was confirmed.',
      );
    }

    const bridgePayload: unknown = await bridgeHttpResponse
      .json()
      .catch(() => null);

    if (!bridgeHttpResponse.ok) {
      const message =
        typeof bridgePayload === 'object' &&
        bridgePayload !== null &&
        'message' in bridgePayload &&
        typeof bridgePayload.message === 'string'
          ? bridgePayload.message
          : 'The lock reader could not issue the guest card';

      throw new HttpError(502, message);
    }

    const verified = bridgeResponseSchema.safeParse(bridgePayload);

    if (!verified.success) {
      throw new HttpError(
        502,
        'The lock bridge did not return a valid verified card result. No card was recorded.',
      );
    }

    const result = verified.data;

    if (result.roomNo !== stay.room.number) {
      throw new HttpError(
        502,
        'The lock bridge returned a different room number. The card was not recorded.',
      );
    }

    if (result.flags !== undefined && result.flags !== 8) {
      throw new HttpError(
        502,
        'The lock bridge did not confirm the required copy-mode flag.',
      );
    }

    const expectedCheckout = formatBridgeDate(stay.expectedDeparture);

    if (result.checkoutAt !== expectedCheckout) {
      throw new HttpError(
        502,
        'The lock bridge returned a different checkout time. The card was not recorded.',
      );
    }

    const existingCard = await prisma.guestKeyCard.findUnique({
      where: { cardSerial: result.cardSerial },
      select: { id: true },
    });

    if (existingCard) {
      throw new HttpError(
        409,
        'This card serial is already recorded. No duplicate card record was created.',
      );
    }

    const card = await prisma.guestKeyCard.create({
      data: {
        stayId: stay.id,
        cardSerial: result.cardSerial,
        roomNumber: stay.room.number,
        checkInAt: stay.checkInAt,
        checkoutAt: stay.expectedDeparture,
        copyMode: true,
        sdkFlags: 8,
        status: GuestKeyCardStatus.ACTIVE,
        verified: true,
        issuedByUserId: req.user!.id,
        verifiedAt: new Date(),
      },
      select: {
        id: true,
        stayId: true,
        cardSerial: true,
        roomNumber: true,
        checkInAt: true,
        checkoutAt: true,
        copyMode: true,
        sdkFlags: true,
        status: true,
        verified: true,
        issuedAt: true,
        verifiedAt: true,
      },
    });

    res.status(201).json({
      message: 'Guest key card issued and verified',
      card,
    });
  }),
);

/**
 * View all card records associated with a stay.
 * This does not invalidate or modify any card.
 */
guestKeyCardsRouter.get(
  '/stay/:stayId',
  receptionist,
  asyncHandler(async (req, res) => {
    const params = z.object({
      stayId: z.string().min(1),
    }).parse(req.params);

    const stay = await prisma.stay.findUnique({
      where: { id: params.stayId },
      select: { id: true },
    });

    if (!stay) {
      throw new HttpError(404, 'Stay not found');
    }

    const cards = await prisma.guestKeyCard.findMany({
      where: { stayId: stay.id },
      orderBy: { issuedAt: 'desc' },
      select: {
        id: true,
        cardSerial: true,
        roomNumber: true,
        checkInAt: true,
        checkoutAt: true,
        copyMode: true,
        sdkFlags: true,
        status: true,
        verified: true,
        issuedAt: true,
        verifiedAt: true,
        issuedBy: {
          select: {
            id: true,
            username: true,
          },
        },
      },
    });

    res.json({ cards });
  }),
);
