import { PaymentMethod } from '@prisma/client';
import { Prisma, D, Tx, prisma } from '../lib/prisma';
import { HttpError } from '../lib/http';
import { audit } from '../lib/audit';
import { ACC, postJournal } from './accounting';

export const REVERSAL_PREFIX = 'REVERSAL:';

export const newFolioNo = () => {
  const d = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hex = Math.random().toString(16).slice(2, 8).toUpperCase().padEnd(6, '0');
  return `F${d}${hex}`;
};

export const cashAccountFor = (m?: PaymentMethod | null) => (m === 'CASH' || !m ? ACC.CASH : ACC.BANK);

export async function folioBalance(folioId: string, tx: Tx | typeof prisma = prisma) {
  const a = await tx.folioTransaction.aggregate({ where: { folioId }, _sum: { bill: true, payment: true } });
  return D(a._sum.bill ?? 0).minus(D(a._sum.payment ?? 0));
}

/** Debit the guest folio and credit a revenue/liability account. */
export async function postFolioCharge(
  tx: Tx,
  p: {
    folioId: string;
    description: string;
    amount: Prisma.Decimal.Value;
    creditCode: string;
    salesPointId?: string | null;
    userId?: string;
    reference?: string;
    groupFolio?: boolean;
  },
) {
  const amount = D(p.amount);
  if (amount.lte(0)) return null;
  const journal = await postJournal(tx, {
    description: p.description,
    reference: p.reference,
    userId: p.userId,
    lines: [
      { code: p.groupFolio ? ACC.AR_CITY : ACC.AR_GUEST, debit: amount },
      { code: p.creditCode, credit: amount },
    ],
  });
  return tx.folioTransaction.create({
    data: {
      folioId: p.folioId,
      type: p.groupFolio ? 'DEBIT_GROUP' : 'DEBIT_PERSONAL',
      description: p.description,
      bill: amount,
      salesPointId: p.salesPointId ?? undefined,
      journalId: journal?.id,
      userId: p.userId,
    },
  });
}

export async function postFolioPayment(
  tx: Tx,
  p: {
    folioId: string;
    amount: Prisma.Decimal.Value;
    method: PaymentMethod;
    description?: string;
    userId?: string;
    groupFolio?: boolean;
    reference?: string;
  },
) {
  const amount = D(p.amount);
  if (amount.lte(0)) return null;
  const description = p.description ?? 'Payment received';
  const journal = await postJournal(tx, {
    description,
    reference: p.reference,
    userId: p.userId,
    lines: [
      { code: cashAccountFor(p.method), debit: amount },
      { code: p.groupFolio ? ACC.AR_CITY : ACC.AR_GUEST, credit: amount },
    ],
  });
  return tx.folioTransaction.create({
    data: {
      folioId: p.folioId,
      type: 'CREDIT',
      description,
      payment: amount,
      method: p.method,
      journalId: journal?.id,
      userId: p.userId,
    },
  });
}

/**
 * Reverse ONE folio transaction. Append-only: the original row is never edited or deleted.
 *  - a new contra row is added to the folio (a charge is cancelled by a credit, a payment by a debit)
 *  - the original's journal entry is mirrored with debits and credits swapped
 *  - an audit row marks the original as reversed so it cannot be reversed twice
 * Must be called inside prisma.$transaction.
 */
export async function reverseFolioTransaction(
  tx: Tx,
  p: { folioId: string; txId: string; userId?: string; reason?: string; ip?: string },
) {
  // Serialise concurrent attempts on the same transaction.
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtext(${`folio-tx-reverse:${p.txId}`})::bigint)::text AS lock_result
  `;

  const folio = await tx.folio.findUnique({ where: { id: p.folioId } });
  if (!folio) throw new HttpError(404, 'Folio not found');
  if (folio.status !== 'ACTIVE') throw new HttpError(409, 'Transactions can only be reversed on an active folio');

  const original = await tx.folioTransaction.findFirst({ where: { id: p.txId, folioId: folio.id } });
  if (!original) throw new HttpError(404, 'Transaction not found on this folio');
  if (original.description.startsWith(REVERSAL_PREFIX)) throw new HttpError(409, 'A reversal entry cannot itself be reversed');

  const already = await tx.auditLog.findFirst({
    where: { action: 'FOLIO_TX_REVERSED', entity: 'FolioTransaction', entityId: original.id },
    select: { id: true },
  });
  if (already) throw new HttpError(409, 'This transaction has already been reversed');

  const bill = D(original.bill);
  const payment = D(original.payment);
  if (bill.lte(0) && payment.lte(0)) throw new HttpError(400, 'There is nothing to reverse on this transaction');

  // Mirror the original journal entry (only that one entry, not everything sharing its reference).
  let journalId: string | undefined;
  if (original.journalId) {
    const j = await tx.journalEntry.findUnique({
      where: { id: original.journalId },
      include: { lines: { include: { account: true } } },
    });
    if (j) {
      const rj = await postJournal(tx, {
        description: `${REVERSAL_PREFIX} ${j.description}`,
        reference: `REVERSAL:FOLIO_TX:${original.id}`,
        userId: p.userId,
        lines: j.lines.map((l) => ({ code: l.account.code, debit: l.credit, credit: l.debit, memo: l.memo ?? undefined })),
      });
      journalId = rj?.id;
    }
  }

  const reversal = await tx.folioTransaction.create({
    data: {
      folioId: folio.id,
      type: bill.gt(0) ? 'CREDIT' : folio.groupId ? 'DEBIT_GROUP' : 'DEBIT_PERSONAL',
      description: `${REVERSAL_PREFIX} ${original.description}`,
      bill: payment, // a reversed payment becomes a charge
      payment: bill, // a reversed charge becomes a credit
      salesPointId: original.salesPointId ?? undefined,
      journalId,
      userId: p.userId,
    },
  });

  await audit(tx, {
    userId: p.userId,
    action: 'FOLIO_TX_REVERSED',
    entity: 'FolioTransaction',
    entityId: original.id,
    ip: p.ip,
    meta: {
      folioId: folio.id,
      reversalId: reversal.id,
      description: original.description,
      bill: bill.toString(),
      payment: payment.toString(),
      reason: p.reason ?? null,
      journaled: !!journalId,
    },
  });

  return { reversal, balance: await folioBalance(folio.id, tx) };
}