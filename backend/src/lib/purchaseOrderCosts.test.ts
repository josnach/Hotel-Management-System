import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  calculateMovingAverageCost,
  calculatePartialPurchaseOrderReceiptCosts,
  calculatePurchaseOrderReceiptCosts,
  calculatePurchaseOrderTotals,
  normalizePurchaseOrderLines,
} from './purchaseOrderCosts';

const D = (value: string | number) => new Prisma.Decimal(value);

describe('purchase order cost calculations', () => {
  it('normalizes quantity and unit cost to database precision', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1.2345, unitCost: 10.126 },
    ]);

    expect(lines[0].quantity.toString()).toBe('1.235');
    expect(lines[0].unitCost.toString()).toBe('10.13');
  });

  it('rounds the subtotal before calculating VAT', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 0.666, unitCost: 0.1 },
    ]);

    const totals = calculatePurchaseOrderTotals(lines, 0.075);

    expect(totals.subtotal.toString()).toBe('0.07');
    expect(totals.vatAmount.toString()).toBe('0.01');
    expect(totals.total.toString()).toBe('0.08');
  });

  it('aggregates duplicate inventory items using their combined value', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 2, unitCost: 10 },
      { itemId: 'A', quantity: 3, unitCost: 20 },
    ]);

    const totals = calculatePurchaseOrderTotals(lines, 0);

    const costs = calculatePurchaseOrderReceiptCosts(
      lines,
      totals.subtotal,
      totals.vatAmount,
      false,
    );

    expect(costs).toHaveLength(1);
    expect(costs[0].quantity.toString()).toBe('5');
    expect(costs[0].costPrice.toString()).toBe('16');
  });

  it('includes non-recoverable VAT in allocated inventory cost', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1, unitCost: 100 },
      { itemId: 'B', quantity: 1, unitCost: 100 },
    ]);

    const costs = calculatePurchaseOrderReceiptCosts(
      lines,
      D(200),
      D(15),
      true,
    );

    expect(costs.map((item) => item.costPrice.toString())).toEqual([
      '107.5',
      '107.5',
    ]);
  });

  it('excludes recoverable VAT from inventory cost', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1, unitCost: 100 },
    ]);

    const costs = calculatePurchaseOrderReceiptCosts(
      lines,
      D(100),
      D(7.5),
      false,
    );

    expect(costs[0].costPrice.toString()).toBe('100');
  });

  it('allocates VAT cents exactly, including rounding residuals', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1, unitCost: 10 },
      { itemId: 'B', quantity: 1, unitCost: 10 },
      { itemId: 'C', quantity: 1, unitCost: 10 },
    ]);

    const costs = calculatePurchaseOrderReceiptCosts(
      lines,
      D(30),
      D(2.26),
      true,
    );

    const allocatedValue = costs.reduce(
      (sum, item) => sum.plus(item.quantity.times(item.costPrice)),
      D(0),
    );

    expect(allocatedValue.toString()).toBe('32.26');
  });

  it('calculates moving average using exact receipt value, not rounded unit cost times quantity', () => {
    const cost = calculateMovingAverageCost(
      D(1),
      D(0),
      D(3),
      D('10.01'),
      D('3.34'),
    );

    expect(cost.toString()).toBe('2.5025');
  });

  it('uses receipt unit cost when opening inventory quantity is zero', () => {
    const cost = calculateMovingAverageCost(
      D(0),
      D(12),
      D(3),
      D('10.01'),
      D('3.34'),
    );

    expect(cost.toString()).toBe('3.34');
  });

  it('uses receipt unit cost when opening inventory quantity is negative', () => {
    const cost = calculateMovingAverageCost(
      D(-2),
      D(12),
      D(5),
      D('16.70'),
      D('3.34'),
    );

    expect(cost.toString()).toBe('3.34');
  });

  it('rejects a non-positive receipt quantity in moving-average calculation', () => {
    expect(() =>
      calculateMovingAverageCost(D(5), D(10), D(0), D(0), D(10)),
    ).toThrow('Receipt quantity must be greater than zero.');
  });

  it('diagnoses the carrying-value difference after a single receipt', () => {
    const openingQuantity = D(1);
    const openingCost = D(0);
    const receiptQuantity = D(3);
    const receiptValue = D('10.01');
    const receiptUnitCost = D('3.34');

    const newCost = calculateMovingAverageCost(
      openingQuantity,
      openingCost,
      receiptQuantity,
      receiptValue,
      receiptUnitCost,
    );

    const newQuantity = openingQuantity.plus(receiptQuantity);
    const recordedInventoryValue = newQuantity.times(newCost);
    const exactInventoryValue = openingQuantity
      .times(openingCost)
      .plus(receiptValue);

    expect(newCost.toString()).toBe('2.5025');
    expect(recordedInventoryValue.toString()).toBe('10.01');
    expect(exactInventoryValue.toString()).toBe('10.01');
    expect(
      recordedInventoryValue.minus(exactInventoryValue).toString(),
    ).toBe('0');
  });

  it('diagnoses cumulative carrying-value differences across successive receipts', () => {
    let quantity = D(0);
    let costPrice = D(0);
    let exactInventoryValue = D(0);

    const receipts = [
      { quantity: D(1), value: D('1.00'), unitCost: D('1.00') },
      { quantity: D(1), value: D('1.01'), unitCost: D('1.01') },
      { quantity: D(1), value: D('1.00'), unitCost: D('1.00') },
    ];

    for (const receipt of receipts) {
      costPrice = calculateMovingAverageCost(
        quantity,
        costPrice,
        receipt.quantity,
        receipt.value,
        receipt.unitCost,
      );

      quantity = quantity.plus(receipt.quantity);
      exactInventoryValue = exactInventoryValue.plus(receipt.value);
    }

    const recordedInventoryValue = quantity.times(costPrice);

    expect(quantity.toString()).toBe('3');
    expect(costPrice.toString()).toBe('1.0033');
    expect(recordedInventoryValue.toString()).toBe('3.0099');
    expect(exactInventoryValue.toString()).toBe('3.01');
    expect(
      recordedInventoryValue.minus(exactInventoryValue).toString(),
    ).toBe('-0.0001');
  });

  it('preserves exact allocated receipt values for recoverable and non-recoverable VAT', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1, unitCost: 100 },
      { itemId: 'B', quantity: 1, unitCost: 100 },
    ]);

    const recoverableCosts = calculatePurchaseOrderReceiptCosts(
      lines,
      D(200),
      D(15),
      false,
    );

    const nonRecoverableCosts = calculatePurchaseOrderReceiptCosts(
      lines,
      D(200),
      D(15),
      true,
    );

    const recoverableValue = recoverableCosts.reduce(
      (sum, item) => sum.plus(item.receiptValue),
      D(0),
    );

    const nonRecoverableValue = nonRecoverableCosts.reduce(
      (sum, item) => sum.plus(item.receiptValue),
      D(0),
    );

    expect(recoverableValue.toString()).toBe('200');
    expect(nonRecoverableValue.toString()).toBe('215');
  });
  it('rejects positive VAT allocation across zero-value lines', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 1, unitCost: 0 },
    ]);

    expect(() =>
      calculatePurchaseOrderReceiptCosts(
        lines,
        D(0),
        D(1),
        true,
      ),
    ).toThrow('zero-value lines');
  });
});
describe('partial purchase order receipt calculations', () => {
  it('allocates exact subtotal and VAT cents across successive deliveries', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 3, unitCost: '3.3367' },
    ]).map((line, index) => ({
      ...line,
      purchaseOrderItemId: `PO-LINE-${index + 1}`,
    }));

    const previous = new Map<string, string>();
    const deliveries = [
      { quantity: '1', expectedBase: '3.34', expectedVat: '0.25' },
      { quantity: '1', expectedBase: '3.33', expectedVat: '0.25' },
      { quantity: '1', expectedBase: '3.34', expectedVat: '0.25' },
    ];

    let totalBase = D(0);
    let totalVat = D(0);
    let totalInventory = D(0);

    for (const delivery of deliveries) {
      const result = calculatePartialPurchaseOrderReceiptCosts(
        lines,
        D('10.01'),
        D('0.75'),
        true,
        previous,
        new Map([['PO-LINE-1', delivery.quantity]]),
      );

      expect(result.subtotal.toString()).toBe(delivery.expectedBase);
      expect(result.vatAmount.toString()).toBe(delivery.expectedVat);

      totalBase = totalBase.plus(result.subtotal);
      totalVat = totalVat.plus(result.vatAmount);
      totalInventory = totalInventory.plus(result.inventoryValue);

      previous.set(
        'PO-LINE-1',
        new Prisma.Decimal(previous.get('PO-LINE-1') ?? 0)
          .plus(delivery.quantity)
          .toString(),
      );
    }

    expect(totalBase.toString()).toBe('10.01');
    expect(totalVat.toString()).toBe('0.75');
    expect(totalInventory.toString()).toBe('10.76');
  });

  it('keeps recoverable VAT out of inventory value while retaining VAT for journals', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 2, unitCost: 50 },
    ]).map((line) => ({
      ...line,
      purchaseOrderItemId: 'PO-LINE-A',
    }));

    const result = calculatePartialPurchaseOrderReceiptCosts(
      lines,
      D(100),
      D(7.5),
      false,
      new Map(),
      new Map([['PO-LINE-A', '1']]),
    );

    expect(result.subtotal.toString()).toBe('50');
    expect(result.vatAmount.toString()).toBe('3.75');
    expect(result.total.toString()).toBe('53.75');
    expect(result.inventoryValue.toString()).toBe('50');
    expect(result.inventoryCosts[0].receiptValue.toString()).toBe('50');
  });

  it('groups duplicate inventory items without losing receipt-line allocations', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 2, unitCost: 10 },
      { itemId: 'A', quantity: 3, unitCost: 20 },
    ]).map((line, index) => ({
      ...line,
      purchaseOrderItemId: `PO-LINE-${index + 1}`,
    }));

    const result = calculatePartialPurchaseOrderReceiptCosts(
      lines,
      D(80),
      D(0),
      false,
      new Map(),
      new Map([
        ['PO-LINE-1', '1'],
        ['PO-LINE-2', '1.5'],
      ]),
    );

    expect(result.items).toHaveLength(2);
    expect(result.inventoryCosts).toHaveLength(1);
    expect(result.inventoryCosts[0].itemId).toBe('A');
    expect(result.inventoryCosts[0].quantity.toString()).toBe('2.5');
    expect(result.inventoryCosts[0].receiptValue.toString()).toBe('40');
  });

  it('rejects quantities that exceed the outstanding balance', () => {
    const lines = normalizePurchaseOrderLines([
      { itemId: 'A', quantity: 5, unitCost: 10 },
    ]).map((line) => ({
      ...line,
      purchaseOrderItemId: 'PO-LINE-A',
    }));

    expect(() =>
      calculatePartialPurchaseOrderReceiptCosts(
        lines,
        D(50),
        D(0),
        false,
        new Map([['PO-LINE-A', '4']]),
        new Map([['PO-LINE-A', '1.001']]),
      ),
    ).toThrow('exceeds the outstanding quantity');
  });
});
