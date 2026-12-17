
import { Router } from 'express';
import { z } from 'zod';
import { POStatus, Prisma } from '@prisma/client';
import { config } from '../config';
import { asyncHandler, clientIp, HttpError, parse } from '../lib/http';
import { audit } from '../lib/audit';
import { D, prisma, Tx } from '../lib/prisma';
import { requireRole } from '../middleware/auth';
import { ACC, postJournal, type JLine } from '../services/accounting';
import { notifyPurchaseOrder } from '../services/notificationEvents';
import {
  calculateMovingAverageCost,
  calculatePartialPurchaseOrderReceiptCosts,
  calculatePurchaseOrderTotals,
  normalizePurchaseOrderLines,
} from '../lib/purchaseOrderCosts';

const SERIALIZABLE = {
  isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
};

const isUnique = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

const blank = (v?: string | null) => (v && v.trim() ? v.trim() : null);

/* ═══════════════════════════ SUPPLIERS ═══════════════════════════ */

export const suppliersRouter = Router();

// ADMIN and MANAGER pass automatically (see requireRole).
suppliersRouter.use(requireRole('ACCOUNTANT'));

async function nextSupplierCode(db: Tx | typeof prisma) {
  const last = await db.supplier.findFirst({
    where: { code: { startsWith: 'SUP-' } },
    orderBy: { code: 'desc' },
    select: { code: true },
  });

  const parsed = Number(last?.code?.slice(4));
  const n = Number.isFinite(parsed) ? parsed + 1 : 1;

  return `SUP-${String(n).padStart(4, '0')}`;
}

/** Dropdown on the purchase-order form (active suppliers only). */
suppliersRouter.get(
  '/options',
  asyncHandler(async (_q, res) => {
    const rows = await prisma.supplier.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        contactPerson: true,
        phone: true,
        address: true,
        city: true,
      },
    });

    res.json(rows);
  }),
);

suppliersRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const { q, status } = req.query as Record<string, string | undefined>;

    const rows = await prisma.supplier.findMany({
      where: {
        ...(status === 'ACTIVE'
          ? { isActive: true }
          : status === 'INACTIVE'
            ? { isActive: false }
            : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' } },
                { code: { contains: q, mode: 'insensitive' } },
                { contactPerson: { contains: q, mode: 'insensitive' } },
                { phone: { contains: q } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 1000,
      include: { _count: { select: { orders: true } } },
    });

    res.json({
      rows: rows.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        contactPerson: s.contactPerson,
        phone: s.phone,
        isActive: s.isActive,
        orders: s._count.orders,
      })),
    });
  }),
);

suppliersRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const opt = z.string().trim().max(250).optional();

    const b = parse(
      z.object({
        name: z.string().trim().min(1, 'Supplier name is required').max(160),
        code: z.string().trim().max(30).optional(),
        contactPerson: opt,
        email: z
          .string()
          .trim()
          .email('Enter a valid email address')
          .optional()
          .or(z.literal('')),
        phone: z.string().trim().min(5, 'Phone is required').max(40),
        altPhone: opt,
        address: z.string().trim().max(500).optional(),
        city: opt,
        state: opt,
        country: opt,
        postalCode: opt,
        taxId: opt,
        paymentTerms: opt,
        bankName: opt,
        accountNumber: opt,
        accountName: opt,
        notes: z.string().trim().max(1000).optional(),
        isActive: z.boolean().default(true),
      }),
      req.body,
    );

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const supplier = await prisma.$transaction(async (tx) => {
          const created = await tx.supplier.create({
            data: {
              name: b.name,
              code: blank(b.code) ?? (await nextSupplierCode(tx)),
              contactPerson: blank(b.contactPerson),
              email: blank(b.email),
              phone: b.phone,
              altPhone: blank(b.altPhone),
              address: blank(b.address),
              city: blank(b.city),
              state: blank(b.state),
              country: blank(b.country) ?? 'Nigeria',
              postalCode: blank(b.postalCode),
              taxId: blank(b.taxId),
              paymentTerms: blank(b.paymentTerms),
              bankName: blank(b.bankName),
              accountNumber: blank(b.accountNumber),
              accountName: blank(b.accountName),
              notes: blank(b.notes),
              isActive: b.isActive,
            },
          });

          await audit(tx, {
            userId: req.user!.id,
            action: 'SUPPLIER_CREATE',
            entity: 'Supplier',
            entityId: created.id,
            ip: clientIp(req),
            meta: { name: created.name },
          });

          return created;
        });

        return res.status(201).json(supplier);
      } catch (e) {
        if (isUnique(e)) {
          const target = String(
            (e as Prisma.PrismaClientKnownRequestError).meta?.target ?? '',
          );

          if (target.includes('name')) {
            throw new HttpError(409, 'A supplier with this name already exists');
          }

          if (target.includes('code') && blank(b.code)) {
            throw new HttpError(409, 'This supplier code is already in use');
          }

          if (attempt < 2) continue;
        }

        throw e;
      }
    }
  }),
);

suppliersRouter.post(
  '/:id/toggle',
  asyncHandler(async (req, res) => {
    const s = await prisma.supplier.findUnique({
      where: { id: req.params.id },
    });

    if (!s) throw new HttpError(404, 'Supplier not found');

    const updated = await prisma.supplier.update({
      where: { id: s.id },
      data: { isActive: !s.isActive },
    });

    await audit(prisma, {
      userId: req.user!.id,
      action: 'SUPPLIER_TOGGLE',
      entity: 'Supplier',
      entityId: s.id,
      ip: clientIp(req),
      meta: { name: s.name, isActive: updated.isActive },
    });

    res.json({ isActive: updated.isActive });
  }),
);

/* ═══════════════════════════ PURCHASE ORDERS ═══════════════════════════ */

export const purchaseOrdersRouter = Router();

const approver = requireRole('MANAGER'); // ADMIN and MANAGER only

const vatRate = () => Number(config.vatRate);

/** PO-YYYYMMDD-NNNN, counting up within the day. */
async function nextPoNo(db: Tx | typeof prisma, now = new Date()) {
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const prefix = `PO-${ymd}-`;

  const last = await db.purchaseOrder.findFirst({
    where: { poNo: { startsWith: prefix } },
    orderBy: { poNo: 'desc' },
    select: { poNo: true },
  });

  const parsed = Number(last?.poNo.slice(prefix.length));
  const n = Number.isFinite(parsed) ? parsed + 1 : 1;

  return `${prefix}${String(n).padStart(4, '0')}`;
}

purchaseOrdersRouter.get(
  '/next-number',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (_q, res) =>
    res.json({ poNo: await nextPoNo(prisma), vatRate: vatRate() }),
  ),
);

/** The "Item" dropdown on the purchase-order form. */
purchaseOrdersRouter.get(
  '/options/items',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (_q, res) => {
    const items = await prisma.inventoryItem.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        costPrice: true,
        salesPoint: { select: { name: true } },
      },
    });

    // Items belong to a sales point, so the same name can exist twice: show where each one lives.
    res.json(
      items.map((i) => ({
        id: i.id,
        name: i.name,
        label: `${i.name} (${i.salesPoint.name})`,
        costPrice: i.costPrice,
      })),
    );
  }),
);

purchaseOrdersRouter.get(
  '/receiving/approved',
  requireRole('STOREKEEPER'),
  asyncHandler(async (_req, res) => {
    const rows = await prisma.purchaseOrder.findMany({
      where: {
        status: {
          in: ['APPROVED', 'PARTIALLY_RECEIVED'],
        },
      },
      orderBy: [
        { expectedDelivery: 'asc' },
        { orderDate: 'asc' },
      ],
      take: 200,
      select: {
        id: true,
        poNo: true,
        status: true,
        orderDate: true,
        expectedDelivery: true,
        supplierContact: true,
        supplierAddress: true,
        supplier: {
          select: {
            name: true,
            phone: true,
            email: true,
            contactPerson: true,
            address: true,
            city: true,
            state: true,
            country: true,
          },
        },
        items: {
          select: {
            id: true,
            quantity: true,
            description: true,
            receiptItems: {
              select: {
                receivedQuantity: true,
              },
            },
            item: {
              select: {
                name: true,
                salesPoint: { select: { name: true } },
              },
            },
          },
        },
      },
    });

    const items = rows.map((po) => ({
      ...po,
      items: po.items.map((line) => {
        const receivedQuantity = line.receiptItems.reduce(
          (sum, receipt) => sum.plus(receipt.receivedQuantity),
          new Prisma.Decimal(0),
        );

        const outstanding = line.quantity.minus(receivedQuantity);

        return {
          ...line,
          receivedQuantity,
          remainingQuantity: outstanding.gt(0)
            ? outstanding
            : new Prisma.Decimal(0),
        };
      }),
    }));

    res.json({ items });
  }),
);
purchaseOrdersRouter.get(
  '/',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (req, res) => {
    const { status, supplierId, q, start, end } = req.query as Record<
      string,
      string | undefined
    >;

    const where: Prisma.PurchaseOrderWhereInput = {
      ...(status ? { status: status as POStatus } : {}),
      ...(supplierId ? { supplierId } : {}),
      ...(q
        ? {
            OR: [
              { poNo: { contains: q, mode: 'insensitive' } },
              { supplier: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
      ...(start || end
        ? {
            orderDate: {
              gte: start ? new Date(start) : undefined,
              lte: end ? new Date(`${end}T23:59:59.999`) : undefined,
            },
          }
        : {}),
    };

    const [rows, grouped] = await Promise.all([
      prisma.purchaseOrder.findMany({
        where,
        orderBy: [{ orderDate: 'desc' }, { createdAt: 'desc' }],
        take: 500,
        include: {
          supplier: { select: { name: true } },
          vatReviewedBy: {
            select: { id: true, fullName: true, username: true },
          },
          _count: { select: { items: true } },
        },
      }),
      prisma.purchaseOrder.groupBy({
        by: ['status'],
        where,
        _count: true,
      }),
    ]);

    const count = (s: POStatus) =>
      grouped.find((g) => g.status === s)?._count ?? 0;

    res.json({
      summary: {
        total: grouped.reduce((s, g) => s + g._count, 0),
        draft: count('DRAFT'),
        pending: count('PENDING'),
        approved: count('APPROVED'),
        partiallyReceived: count('PARTIALLY_RECEIVED'),
        received: count('RECEIVED'),
        cancelled: count('CANCELLED'),
      },
      rows: rows.map((p) => ({
        id: p.id,
        poNo: p.poNo,
        supplier: p.supplier.name,
        orderDate: p.orderDate,
        expectedDelivery: p.expectedDelivery,
        status: p.status,
        total: p.total,
        vatAmount: p.vatAmount,
        vatTreatment: p.vatTreatment,
        vatInvoiceNumber: p.vatInvoiceNumber,
        vatInvoiceDate: p.vatInvoiceDate,
        vatSupplierTin: p.vatSupplierTin,
        vatReviewedAt: p.vatReviewedAt,
        vatReviewNote: p.vatReviewNote,
        vatReviewedBy: p.vatReviewedBy
          ? {
              id: p.vatReviewedBy.id,
              fullName: p.vatReviewedBy.fullName,
              username: p.vatReviewedBy.username,
            }
          : null,
        itemCount: p._count.items,
      })),
    });
  }),
);

purchaseOrdersRouter.post(
  '/',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (req, res) => {
    const b = parse(
      z.object({
        supplierId: z.string().optional(),
        supplierName: z.string().trim().min(1, 'Supplier name is required').max(160),
        supplierContact: z.string().trim().max(200).optional(),
        supplierAddress: z.string().trim().max(500).optional(),
        orderDate: z.coerce.date(),
        expectedDelivery: z.coerce.date().optional().nullable(),
        items: z
          .array(
            z.object({
              itemId: z.string().min(1, 'Select an item for every row'),
              quantity: z.coerce.number().positive('Quantity must be greater than zero'),
              unitPrice: z.coerce.number().min(0, 'Unit price cannot be negative'),
              description: z.string().trim().max(250).optional(),
            }),
          )
          .min(1, 'Add at least one item'),
        notes: z.string().trim().max(1000).optional(),
        terms: z.string().trim().max(1000).optional(),
        submit: z.boolean().default(false),
      }),
      req.body,
    );

    const normalizedItems = normalizePurchaseOrderLines(
      b.items.map((item) => ({
        itemId: item.itemId,
        quantity: item.quantity,
        unitCost: item.unitPrice,
        description: item.description,
      })),
    );

    if (normalizedItems.some((item) => item.quantity.lte(0))) {
      throw new HttpError(
        400,
        'Every purchase order quantity must be at least 0.001.',
      );
    }

    const {
      subtotal,
      vatAmount: vat,
      total,
    } = calculatePurchaseOrderTotals(normalizedItems, vatRate());

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const po = await prisma.$transaction(async (tx) => {
          // Use the chosen supplier, or find/create one from the typed name.
          let supplierId = b.supplierId;

          if (supplierId) {
            if (
              !(await tx.supplier.findUnique({
                where: { id: supplierId },
                select: { id: true },
              }))
            ) {
              throw new HttpError(404, 'Supplier not found');
            }
          } else {
            const existing = await tx.supplier.findFirst({
              where: {
                name: { equals: b.supplierName, mode: 'insensitive' },
              },
              select: { id: true },
            });

            supplierId =
              existing?.id ??
              (
                await tx.supplier.create({
                  data: {
                    name: b.supplierName,
                    code: await nextSupplierCode(tx),
                    contactPerson: blank(b.supplierContact),
                    address: blank(b.supplierAddress),
                  },
                })
              ).id;
          }

          const uniqueItemIds = [...new Set(b.items.map((i) => i.itemId))];

          const found = await tx.inventoryItem.count({
            where: { id: { in: uniqueItemIds } },
          });

          if (found !== uniqueItemIds.length) {
            throw new HttpError(400, 'One of the selected items no longer exists');
          }

          const created = await tx.purchaseOrder.create({
            data: {
              poNo: await nextPoNo(tx),
              supplierId,
              status: b.submit ? 'PENDING' : 'DRAFT',
              submittedAt: b.submit ? new Date() : null,
              subtotal,
              vatAmount: vat,
              total,
              notes: blank(b.notes),
              terms: blank(b.terms),
              supplierContact: blank(b.supplierContact),
              supplierAddress: blank(b.supplierAddress),
              orderDate: b.orderDate,
              expectedDelivery: b.expectedDelivery ?? null,
              createdById: req.user!.id,
              items: {
                create: normalizedItems.map((i) => ({
                  itemId: i.itemId,
                  quantity: i.quantity,
                  unitCost: i.unitCost,
                  description: blank(i.description),
                })),
              },
            },
          });

          await audit(tx, {
            userId: req.user!.id,
            action: b.submit ? 'PO_SUBMIT' : 'PO_DRAFT',
            entity: 'PurchaseOrder',
            entityId: created.id,
            ip: clientIp(req),
            meta: {
              poNo: created.poNo,
              total: Number(total),
            },
          });

          return created;
        });

        if (b.submit) {
          void notifyPurchaseOrder({
            poId: po.id,
            action: 'submitted',
            userId: req.user!.id,
          });
        }

        return res.status(201).json(po);
      } catch (e) {
        if (isUnique(e) && attempt < 2) continue;
        throw e;
      }
    }
  }),
);

/* ───────────── Workflow: submit → approve → receive, or cancel ───────────── */

purchaseOrdersRouter.post(
  '/:id/submit',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (req, res) => {
    await prisma.$transaction(async (tx) => {
      // Serialize this workflow transition against VAT review,
      // receipt and supporting-document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.id}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
      });

      if (!po) throw new HttpError(404, 'Purchase order not found');

      if (po.status !== 'DRAFT') {
        throw new HttpError(409, `This order is already ${po.status.toLowerCase()}`);
      }

      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: {
          status: 'PENDING',
          submittedAt: new Date(),
        },
      });

      await audit(tx, {
        userId: req.user!.id,
        action: 'PO_SUBMIT',
        entity: 'PurchaseOrder',
        entityId: po.id,
        ip: clientIp(req),
        meta: { poNo: po.poNo },
      });
    }, SERIALIZABLE);

    void notifyPurchaseOrder({
      poId: req.params.id,
      action: 'submitted',
      userId: req.user!.id,
    });

    res.json({ ok: true });
  }),
);

purchaseOrdersRouter.post(
  '/:id/approve',
  requireRole('ACCOUNTANT'),
  approver,
  asyncHandler(async (req, res) => {
    await prisma.$transaction(async (tx) => {
      // Serialize this workflow transition against VAT review,
      // receipt and supporting-document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.id}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
      });

      if (!po) throw new HttpError(404, 'Purchase order not found');

      if (po.status !== 'PENDING') {
        throw new HttpError(409, 'Only pending orders can be approved');
      }

      if (po.createdById === req.user!.id && req.user!.role !== 'ADMIN') {
        throw new HttpError(403, 'You cannot approve an order you created');
      }

      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: {
          status: 'APPROVED',
          approvedById: req.user!.id,
          approvedAt: new Date(),
        },
      });

      await audit(tx, {
        userId: req.user!.id,
        action: 'PO_APPROVE',
        entity: 'PurchaseOrder',
        entityId: po.id,
        ip: clientIp(req),
        meta: {
          poNo: po.poNo,
          total: Number(po.total),
        },
      });
    }, SERIALIZABLE);

    void notifyPurchaseOrder({
      poId: req.params.id,
      action: 'approved',
      userId: req.user!.id,
    });

    res.json({ ok: true });
  }),
);

purchaseOrdersRouter.post(
  '/:id/cancel',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (req, res) => {
    await prisma.$transaction(async (tx) => {
      // Serialize this workflow transition against VAT review,
      // receipt and supporting-document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.id}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
      });

      if (!po) throw new HttpError(404, 'Purchase order not found');

      if (
        po.status === 'RECEIVED' ||
        po.status === 'PARTIALLY_RECEIVED'
      ) {
        throw new HttpError(
          409,
          'An order with recorded receipts cannot be cancelled',
        );
      }

      if (po.status === 'CANCELLED') {
        throw new HttpError(409, 'This order is already cancelled');
      }

      await tx.purchaseOrder.update({
        where: { id: po.id },
        data: { status: 'CANCELLED' },
      });

      await audit(tx, {
        userId: req.user!.id,
        action: 'PO_CANCEL',
        entity: 'PurchaseOrder',
        entityId: po.id,
        ip: clientIp(req),
        meta: { poNo: po.poNo },
      });
    }, SERIALIZABLE);

    void notifyPurchaseOrder({
      poId: req.params.id,
      action: 'cancelled',
      userId: req.user!.id,
    });

    res.json({ ok: true });
  }),
);

/**
 * Receiving adds the stock and posts the journal (same behaviour as the old endpoint):
 *   Dr Inventory (subtotal)  Dr VAT (input VAT, offsets VAT payable)  Cr Bank (or the payables account if unpaid).
 */
// Accountant review of supplier VAT before receipt.
purchaseOrdersRouter.post(
  '/:id/review-vat',
  requireRole('ACCOUNTANT'),
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        vatTreatment: z.enum(['RECOVERABLE', 'NON_RECOVERABLE']),
        confirmRecoverable: z.boolean().default(false),
        vatInvoiceNumber: z.string().trim().min(1).max(100).optional(),
        vatInvoiceDate: z.preprocess(
          (value) => value === null || value === '' ? undefined : value,
          z.coerce.date().optional(),
        ),
        vatSupplierTin: z.string().trim().min(1).max(50).optional(),
        vatReviewNote: z.string().trim().min(10).max(1000),
      }),
      req.body ?? {},
    );

    if (body.vatTreatment === 'RECOVERABLE') {
      if (!body.confirmRecoverable) {
        throw new HttpError(
          400,
          'Explicit confirmation is required before VAT can be marked recoverable.',
        );
      }

      if (
        !body.vatInvoiceNumber ||
        !body.vatInvoiceDate ||
        !body.vatSupplierTin
      ) {
        throw new HttpError(
          400,
          'Recoverable VAT requires the supplier VAT invoice number, invoice date and supplier TIN.',
        );
      }
    } else if (body.confirmRecoverable) {
      throw new HttpError(
        400,
        'Recoverability confirmation is only valid for recoverable VAT.',
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      // Serialize this operation against VAT review, receipt and document changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.id}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
      });

      if (!po) {
        throw new HttpError(404, 'Purchase order not found');
      }

      if (po.status !== 'APPROVED') {
        throw new HttpError(
          409,
          'VAT can only be reviewed on an approved purchase order.',
        );
      }

      if (po.vatAmount.lte(0)) {
        throw new HttpError(
          409,
          'This purchase order has no VAT amount to review.',
        );
      }

      if (po.vatTreatment !== 'PENDING_REVIEW') {
        throw new HttpError(
          409,
          'The VAT treatment has already been reviewed.',
        );
      }

      if (body.vatTreatment === 'RECOVERABLE') {
        const documentCount = await tx.purchaseOrderDocument.count({
          where: { poId: po.id },
        });

        if (documentCount < 1) {
          throw new HttpError(
            409,
            'At least one supporting VAT document must be uploaded before VAT can be approved as recoverable.',
          );
        }
      }

      const reviewedAt = new Date();

      const result = await tx.purchaseOrder.updateMany({
        where: {
          id: po.id,
          status: 'APPROVED',
          vatTreatment: 'PENDING_REVIEW',
        },
        data: {
          vatTreatment: body.vatTreatment,
          vatInvoiceNumber: body.vatInvoiceNumber ?? null,
          vatInvoiceDate: body.vatInvoiceDate ?? null,
          vatSupplierTin: body.vatSupplierTin ?? null,
          vatReviewedById: req.user!.id,
          vatReviewedAt: reviewedAt,
          vatReviewNote: body.vatReviewNote,
        },
      });

      if (result.count !== 1) {
        throw new HttpError(
          409,
          'The purchase order changed during VAT review. Refresh and try again.',
        );
      }

      const reviewed = await tx.purchaseOrder.findUniqueOrThrow({
        where: { id: po.id },
      });

      await audit(tx, {
        userId: req.user!.id,
        action: 'PO_VAT_REVIEW',
        entity: 'PurchaseOrder',
        entityId: po.id,
        ip: clientIp(req),
        meta: {
          poNo: po.poNo,
          vatTreatment: body.vatTreatment,
          vatAmount: Number(po.vatAmount),
          vatInvoiceNumber: body.vatInvoiceNumber ?? null,
          vatInvoiceDate: body.vatInvoiceDate?.toISOString() ?? null,
          vatSupplierTin: body.vatSupplierTin ?? null,
          vatReviewNote: body.vatReviewNote,
        },
      });

      return reviewed;
    }, SERIALIZABLE);

    res.json(updated);
  }),
);

purchaseOrdersRouter.post(
  '/:id/receive',
  requireRole('STOREKEEPER'),
  asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        paid: z.boolean().default(true),
        items: z.array(
          z.object({
            purchaseOrderItemId: z.string().min(1),
            receivedQuantity: z
              .string()
              .regex(/^\d+(?:\.\d{1,3})?$/, 'Enter a quantity with up to 3 decimal places'),
            notes: z.string().max(500).nullable().optional(),
          }),
        ).min(1),
        notes: z.string().max(1000).nullable().optional(),
      }).superRefine((value, ctx) => {
        const seen = new Set<string>();

        for (const [index, item] of value.items.entries()) {
          if (seen.has(item.purchaseOrderItemId)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['items', index, 'purchaseOrderItemId'],
              message: 'A purchase-order line can only appear once per delivery.',
            });
          }
          seen.add(item.purchaseOrderItemId);

          if (new Prisma.Decimal(item.receivedQuantity).lte(0)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['items', index, 'receivedQuantity'],
              message: 'Receipt quantity must be greater than zero.',
            });
          }
        }
      }),
      req.body ?? {},
    );

    // Storekeepers record physical receipt only; they cannot mark invoices paid.
    const paid =
      req.user?.role === 'STOREKEEPER' ? false : body.paid;

    const result = await prisma.$transaction(async (tx) => {
      // Serialize deliveries against other receipts and PO document/VAT changes.
      await tx.$queryRaw`
        SELECT "id"
        FROM "PurchaseOrder"
        WHERE "id" = ${req.params.id}
        FOR UPDATE
      `;

      const po = await tx.purchaseOrder.findUnique({
        where: { id: req.params.id },
        include: {
          items: {
            include: {
              receiptItems: {
                select: {
                  receivedQuantity: true,
                },
              },
            },
          },
        },
      });

      if (!po) throw new HttpError(404, 'Purchase order not found');

      if (
        po.status !== 'APPROVED' &&
        po.status !== 'PARTIALLY_RECEIVED'
      ) {
        throw new HttpError(
          409,
          'Only approved or partially received purchase orders can receive another delivery.',
        );
      }

      const hasVat = po.vatAmount.gt(0);

      if (hasVat && po.vatTreatment === 'PENDING_REVIEW') {
        throw new HttpError(
          409,
          'This purchase order VAT is awaiting Accountant review and cannot be received.',
        );
      }

      const recoverableVat =
        hasVat && po.vatTreatment === 'RECOVERABLE';

      const previouslyReceived = new Map<string, Prisma.Decimal>();

      for (const line of po.items) {
        const received = line.receiptItems.reduce(
          (sum, receipt) => sum.plus(receipt.receivedQuantity),
          new Prisma.Decimal(0),
        );
        previouslyReceived.set(line.id, received);
      }

      const incomingQuantities = new Map<string, Prisma.Decimal>();
      const lineNotes = new Map<string, string | null>();

      for (const line of body.items) {
        incomingQuantities.set(
          line.purchaseOrderItemId,
          new Prisma.Decimal(line.receivedQuantity),
        );
        lineNotes.set(
          line.purchaseOrderItemId,
          line.notes?.trim() || null,
        );
      }

      let receiptCosts: ReturnType<
        typeof calculatePartialPurchaseOrderReceiptCosts
      >;

      try {
        receiptCosts = calculatePartialPurchaseOrderReceiptCosts(
          po.items.map((line) => ({
            purchaseOrderItemId: line.id,
            itemId: line.itemId,
            quantity: line.quantity,
            unitCost: line.unitCost,
            description: line.description,
          })),
          po.subtotal,
          po.vatAmount,
          !recoverableVat,
          previouslyReceived,
          incomingQuantities,
        );
      } catch (error) {
        throw new HttpError(
          400,
          error instanceof Error
            ? error.message
            : 'The delivery quantities could not be calculated.',
        );
      }

      const complete = po.items.every((line) => {
        const received = new Prisma.Decimal(
          previouslyReceived.get(line.id) ?? 0,
        ).plus(incomingQuantities.get(line.id) ?? 0);

        return received.gte(line.quantity);
      });

      const claim = await tx.purchaseOrder.updateMany({
        where: {
          id: po.id,
          status: {
            in: ['APPROVED', 'PARTIALLY_RECEIVED'],
          },
        },
        data: {
          status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED',
          receivedAt: complete ? new Date() : null,
        },
      });

      if (claim.count !== 1) {
        throw new HttpError(
          409,
          'This purchase order has already been received or changed.',
        );
      }

      const receipt = await tx.purchaseOrderReceipt.create({
        data: {
          poId: po.id,
          receivedById: req.user!.id,
          paid,
          notes: body.notes?.trim() || null,
          items: {
            create: receiptCosts.items.map((line) => ({
              purchaseOrderItemId: line.purchaseOrderItemId,
              receivedQuantity: line.receivedQuantity,
              baseValue: line.baseValue,
              vatAmount: line.vatAmount,
              unitCostSnapshot: line.unitCostSnapshot,
              notes: lineNotes.get(line.purchaseOrderItemId) ?? null,
            })),
          },
        },
      });

      // Lock inventory in deterministic order before calculating moving averages.
      const orderedReceipts = [...receiptCosts.inventoryCosts].sort(
        (a, b) => a.itemId.localeCompare(b.itemId),
      );

      for (const received of orderedReceipts) {
        await tx.$queryRaw`
          SELECT "id"
          FROM "InventoryItem"
          WHERE "id" = ${received.itemId}
          FOR UPDATE
        `;

        const existing = await tx.inventoryItem.findUnique({
          where: { id: received.itemId },
          select: {
            quantity: true,
            costPrice: true,
          },
        });

        if (!existing) {
          throw new HttpError(404, 'Inventory item not found');
        }

        const newCostPrice = calculateMovingAverageCost(
          existing.quantity,
          existing.costPrice,
          received.quantity,
          received.receiptValue,
          received.costPrice,
        );

        const updatedItem = await tx.inventoryItem.update({
          where: { id: received.itemId },
          data: {
            quantity: { increment: received.quantity },
            costPrice: newCostPrice,
          },
        });

        await tx.stockMovement.create({
          data: {
            itemId: received.itemId,
            type: 'PURCHASE',
            quantity: received.quantity,
            balance: updatedItem.quantity,
            reference: `${po.poNo}/REC/${receipt.id}`,
            userId: req.user!.id,
          },
        });
      }

      // Post only this delivery's value, not the full PO value.
      const journalLines: JLine[] = [
        {
          code: ACC.INVENTORY,
          debit: receiptCosts.inventoryValue,
        },
      ];

      if (recoverableVat) {
        journalLines.push({
          code: ACC.INPUT_VAT,
          debit: receiptCosts.vatAmount,
        });
      }

      journalLines.push({
        code: paid ? ACC.BANK : ACC.TRADE_PAYABLES,
        credit: receiptCosts.total,
      });

      await postJournal(tx, {
        description: `Goods received ${po.poNo} (${receipt.id})`,
        reference: `${po.poNo}/REC/${receipt.id}`,
        userId: req.user!.id,
        lines: journalLines,
      });

      await audit(tx, {
        userId: req.user!.id,
        action: 'PO_RECEIVE',
        entity: 'PurchaseOrder',
        entityId: po.id,
        ip: clientIp(req),
        meta: {
          poNo: po.poNo,
          receiptId: receipt.id,
          subtotal: Number(receiptCosts.subtotal),
          vatAmount: Number(receiptCosts.vatAmount),
          total: Number(receiptCosts.total),
          inventoryValue: Number(receiptCosts.inventoryValue),
          paid,
          complete,
          status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED',
          vatTreatment: po.vatTreatment,
          recoverableVat,
          items: receiptCosts.items.map((line) => ({
            purchaseOrderItemId: line.purchaseOrderItemId,
            receivedQuantity: Number(line.receivedQuantity),
          })),
        },
      });

      return {
        receiptId: receipt.id,
        status: complete ? 'RECEIVED' : 'PARTIALLY_RECEIVED',
        subtotal: receiptCosts.subtotal,
        vatAmount: receiptCosts.vatAmount,
        total: receiptCosts.total,
      };
    }, SERIALIZABLE);

    void notifyPurchaseOrder({
      poId: req.params.id,
      action: 'received',
      userId: req.user!.id,
    });

    res.json({ ok: true, ...result });
  }),
);
