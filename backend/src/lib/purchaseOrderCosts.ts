import { Prisma } from '@prisma/client';

type DecimalInput = string | number | Prisma.Decimal;

export type PurchaseOrderCostLine = {
  itemId: string;
  quantity: DecimalInput;
  unitCost: DecimalInput;
  description?: string | null;
};

export type NormalizedPurchaseOrderLine = {
  itemId: string;
  quantity: Prisma.Decimal;
  unitCost: Prisma.Decimal;
  description?: string | null;
};

const ROUNDING = Prisma.Decimal.ROUND_HALF_UP;
const DOWN = Prisma.Decimal.ROUND_DOWN;

export function normalizePurchaseOrderLines(
  items: readonly PurchaseOrderCostLine[],
): NormalizedPurchaseOrderLine[] {
  return items.map((item) => ({
    itemId: item.itemId,
    quantity: new Prisma.Decimal(item.quantity).toDecimalPlaces(3, ROUNDING),
    unitCost: new Prisma.Decimal(item.unitCost).toDecimalPlaces(2, ROUNDING),
    description: item.description,
  }));
}

export function calculatePurchaseOrderTotals(
  items: readonly NormalizedPurchaseOrderLine[],
  vatRate: DecimalInput,
) {
  const rawSubtotal = items.reduce(
    (sum, item) => sum.plus(item.quantity.times(item.unitCost)),
    new Prisma.Decimal(0),
  );

  const subtotal = rawSubtotal.toDecimalPlaces(2, ROUNDING);
  const vatAmount = subtotal
    .times(new Prisma.Decimal(vatRate))
    .toDecimalPlaces(2, ROUNDING);

  return {
    subtotal,
    vatAmount,
    total: subtotal.plus(vatAmount),
  };
}

/**
 * Allocate a monetary amount in whole cents using proportional weights.
 * Largest fractional remainders receive residual cents, with original
 * line order providing deterministic tie-breaking.
 */
function allocateCents(
  amount: Prisma.Decimal,
  weights: readonly Prisma.Decimal[],
): Prisma.Decimal[] {
  const result = weights.map(() => new Prisma.Decimal(0));
  const targetCents = amount.times(100);

  if (targetCents.isZero()) return result;

  const totalWeight = weights.reduce(
    (sum, weight) => sum.plus(weight),
    new Prisma.Decimal(0),
  );

  if (totalWeight.lte(0)) {
    throw new Error('Cannot allocate a positive amount across zero-value lines.');
  }

  const fractions: Array<{ index: number; remainder: Prisma.Decimal }> = [];
  let allocated = new Prisma.Decimal(0);

  weights.forEach((weight, index) => {
    const exactShare = targetCents.times(weight).div(totalWeight);
    const wholeCents = exactShare.toDecimalPlaces(0, DOWN);

    result[index] = wholeCents;
    allocated = allocated.plus(wholeCents);

    fractions.push({
      index,
      remainder: exactShare.minus(wholeCents),
    });
  });

  const remainingCents = targetCents.minus(allocated).toNumber();

  fractions.sort((a, b) => {
    const comparison = b.remainder.comparedTo(a.remainder);
    return comparison === 0 ? a.index - b.index : comparison;
  });

  for (let i = 0; i < remainingCents; i++) {
    result[fractions[i].index] = result[fractions[i].index].plus(1);
  }

  return result;
}

/**
 * Calculate the inventory unit cost after a purchase receipt.
 * Existing positive stock contributes its current carrying value.
 * Zero or negative opening stock uses the new receipt's unit cost.
 */
export function calculateMovingAverageCost(
  existingQuantity: DecimalInput,
  existingCostPrice: DecimalInput,
  receiptQuantity: DecimalInput,
  receiptValue: DecimalInput,
  receiptUnitCost: DecimalInput,
): Prisma.Decimal {
  const openingQuantity = new Prisma.Decimal(existingQuantity);
  const openingCost = new Prisma.Decimal(existingCostPrice);
  const incomingQuantity = new Prisma.Decimal(receiptQuantity);
  const incomingValue = new Prisma.Decimal(receiptValue);
  const incomingUnitCost = new Prisma.Decimal(receiptUnitCost);

  if (incomingQuantity.lte(0)) {
    throw new Error('Receipt quantity must be greater than zero.');
  }

  const newQuantity = openingQuantity.plus(incomingQuantity);

  if (openingQuantity.gt(0)) {
    return openingQuantity
      .times(openingCost)
      .plus(incomingValue)
      .div(newQuantity)
      .toDecimalPlaces(4, ROUNDING);
  }

  return incomingUnitCost.toDecimalPlaces(4, ROUNDING);
}

export function calculatePurchaseOrderReceiptCosts(
  items: readonly NormalizedPurchaseOrderLine[],
  subtotal: DecimalInput,
  vatAmount: DecimalInput,
  includeVatInInventoryCost: boolean,
) {
  const lineAmounts = items.map((item) =>
    item.quantity.times(item.unitCost),
  );

  const baseAllocations = allocateCents(
    new Prisma.Decimal(subtotal),
    lineAmounts,
  );

  const vatAllocations = includeVatInInventoryCost
    ? allocateCents(new Prisma.Decimal(vatAmount), lineAmounts)
    : items.map(() => new Prisma.Decimal(0));

  const grouped = new Map<
    string,
    { quantity: Prisma.Decimal; valueCents: Prisma.Decimal }
  >();

  items.forEach((item, index) => {
    const existing = grouped.get(item.itemId) ?? {
      quantity: new Prisma.Decimal(0),
      valueCents: new Prisma.Decimal(0),
    };

    existing.quantity = existing.quantity.plus(item.quantity);
    existing.valueCents = existing.valueCents
      .plus(baseAllocations[index])
      .plus(vatAllocations[index]);

    grouped.set(item.itemId, existing);
  });

  return Array.from(grouped.entries()).map(([itemId, group]) => ({
    itemId,
    quantity: group.quantity,
    receiptValue: group.valueCents.div(100),
    costPrice: group.valueCents
      .div(100)
      .div(group.quantity)
      .toDecimalPlaces(4, ROUNDING),
  }));
}
// Partial purchase-order receipt allocation.
// All monetary allocations are kept in whole cents. Cumulative allocation
// ensures the final delivery receives any rounding residual.
export type PartialPurchaseOrderReceiptLine =
  NormalizedPurchaseOrderLine & {
    purchaseOrderItemId: string;
  };

export function calculatePartialPurchaseOrderReceiptCosts(
  items: readonly PartialPurchaseOrderReceiptLine[],
  subtotal: DecimalInput,
  vatAmount: DecimalInput,
  includeVatInInventoryCost: boolean,
  previouslyReceived: ReadonlyMap<string, DecimalInput>,
  incomingQuantities: ReadonlyMap<string, DecimalInput>,
) {
  const lineAmounts = items.map((item) =>
    item.quantity.times(item.unitCost),
  );

  // Allocate the complete approved PO amounts across its original lines.
  // VAT is always allocated separately for correct journal posting.
  const baseAllocations = allocateCents(
    new Prisma.Decimal(subtotal),
    lineAmounts,
  );
  const vatAllocations = allocateCents(
    new Prisma.Decimal(vatAmount),
    lineAmounts,
  );

  const receiptItems: Array<{
    purchaseOrderItemId: string;
    itemId: string;
    receivedQuantity: Prisma.Decimal;
    baseValue: Prisma.Decimal;
    vatAmount: Prisma.Decimal;
    inventoryValue: Prisma.Decimal;
    unitCostSnapshot: Prisma.Decimal;
  }> = [];

  const grouped = new Map<
    string,
    { quantity: Prisma.Decimal; valueCents: Prisma.Decimal }
  >();

  let receiptSubtotal = new Prisma.Decimal(0);
  let receiptVat = new Prisma.Decimal(0);

  const cumulativeCents = (
    totalLineCents: Prisma.Decimal,
    cumulativeQuantity: Prisma.Decimal,
    orderedQuantity: Prisma.Decimal,
  ) => {
    if (cumulativeQuantity.gte(orderedQuantity)) {
      return totalLineCents;
    }

    return totalLineCents
      .times(cumulativeQuantity)
      .div(orderedQuantity)
      .toDecimalPlaces(0, ROUNDING);
  };

  for (const item of items) {
    const previousQuantity = new Prisma.Decimal(
      previouslyReceived.get(item.purchaseOrderItemId) ?? 0,
    );
    const incomingQuantity = new Prisma.Decimal(
      incomingQuantities.get(item.purchaseOrderItemId) ?? 0,
    );

    if (previousQuantity.lt(0) || previousQuantity.gt(item.quantity)) {
      throw new Error(
        `Previously received quantity is invalid for purchase-order line ${item.purchaseOrderItemId}.`,
      );
    }

    if (incomingQuantity.lt(0)) {
      throw new Error('Receipt quantity cannot be negative.');
    }

    if (incomingQuantity.isZero()) continue;

    const newCumulativeQuantity = previousQuantity.plus(incomingQuantity);

    if (newCumulativeQuantity.gt(item.quantity)) {
      throw new Error(
        `Receipt quantity exceeds the outstanding quantity for purchase-order line ${item.purchaseOrderItemId}.`,
      );
    }

    const baseBefore = cumulativeCents(
      baseAllocations[items.indexOf(item)],
      previousQuantity,
      item.quantity,
    );
    const baseAfter = cumulativeCents(
      baseAllocations[items.indexOf(item)],
      newCumulativeQuantity,
      item.quantity,
    );

    const vatBefore = cumulativeCents(
      vatAllocations[items.indexOf(item)],
      previousQuantity,
      item.quantity,
    );
    const vatAfter = cumulativeCents(
      vatAllocations[items.indexOf(item)],
      newCumulativeQuantity,
      item.quantity,
    );

    const baseValue = baseAfter.minus(baseBefore).div(100);
    const lineVat = vatAfter.minus(vatBefore).div(100);
    const inventoryValue = includeVatInInventoryCost
      ? baseValue.plus(lineVat)
      : baseValue;

    const unitCostSnapshot = inventoryValue
      .div(incomingQuantity)
      .toDecimalPlaces(4, ROUNDING);

    receiptItems.push({
      purchaseOrderItemId: item.purchaseOrderItemId,
      itemId: item.itemId,
      receivedQuantity: incomingQuantity,
      baseValue,
      vatAmount: lineVat,
      inventoryValue,
      unitCostSnapshot,
    });

    receiptSubtotal = receiptSubtotal.plus(baseValue);
    receiptVat = receiptVat.plus(lineVat);

    const existing = grouped.get(item.itemId) ?? {
      quantity: new Prisma.Decimal(0),
      valueCents: new Prisma.Decimal(0),
    };

    existing.quantity = existing.quantity.plus(incomingQuantity);
    existing.valueCents = existing.valueCents.plus(
      inventoryValue.times(100),
    );

    grouped.set(item.itemId, existing);
  }

  for (const [purchaseOrderItemId, quantity] of incomingQuantities) {
    if (
      !items.some((item) => item.purchaseOrderItemId === purchaseOrderItemId) &&
      new Prisma.Decimal(quantity).gt(0)
    ) {
      throw new Error(
        `Unknown purchase-order line ${purchaseOrderItemId}.`,
      );
    }
  }

  if (receiptItems.length === 0) {
    throw new Error('At least one positive receipt quantity is required.');
  }

  const inventoryCosts = Array.from(grouped.entries()).map(
    ([itemId, group]) => ({
      itemId,
      quantity: group.quantity,
      receiptValue: group.valueCents.div(100),
      costPrice: group.valueCents
        .div(100)
        .div(group.quantity)
        .toDecimalPlaces(4, ROUNDING),
    }),
  );

  return {
    items: receiptItems,
    inventoryCosts,
    subtotal: receiptSubtotal,
    vatAmount: receiptVat,
    total: receiptSubtotal.plus(receiptVat),
    inventoryValue: includeVatInInventoryCost
      ? receiptSubtotal.plus(receiptVat)
      : receiptSubtotal,
  };
}