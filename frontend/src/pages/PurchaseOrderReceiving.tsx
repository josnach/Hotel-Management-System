import { useState } from 'react';
import { PageHeader, Loading, Empty, ErrorBox } from '@/components/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/api';
import { useAction, useGet } from '@/lib/hooks';

type ReceivingItem = {
  id: string;
  quantity: number | string;
  receivedQuantity: number | string;
  remainingQuantity: number | string;
  description: string | null;
  item: {
    name: string;
    salesPoint: { name: string } | null;
  };
};

type ApprovedPurchaseOrder = {
  id: string;
  poNo: string;
  status: 'APPROVED' | 'PARTIALLY_RECEIVED';
  orderDate: string;
  expectedDelivery: string | null;
  supplierContact: string | null;
  supplierAddress: string | null;
  supplier: {
    name: string;
    phone: string | null;
    email: string | null;
    contactPerson: string | null;
    address: string | null;
    city: string | null;
    state: string | null;
    country: string;
  };
  items: ReceivingItem[];
};

type ReceivingResponse = {
  items: ApprovedPurchaseOrder[];
};

type ReceivePayload = {
  id: string;
  items: {
    purchaseOrderItemId: string;
    receivedQuantity: string;
    notes?: string | null;
  }[];
  notes?: string | null;
};

const dateLabel = (value: string | null | undefined) => {
  if (!value) return 'Not specified';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Not specified'
    : date.toLocaleDateString();
};

const quantityLabel = (value: number | string) =>
  Number(value).toLocaleString(undefined, { maximumFractionDigits: 3 });

export default function PurchaseOrderReceiving() {
  const queryPath = '/finance/purchase-orders/receiving/approved';

  const { data, isLoading, error, refetch, isFetching } =
    useGet<ReceivingResponse>(queryPath);

  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [lineNotes, setLineNotes] = useState<Record<string, string>>({});
  const [receiptNotes, setReceiptNotes] = useState<Record<string, string>>({});
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});

  const receiveAction = useAction<ReceivePayload>(
    (payload) =>
      api.post(
        `/finance/purchase-orders/${encodeURIComponent(payload.id)}/receive`,
        {
          paid: false,
          items: payload.items,
          notes: payload.notes || null,
        },
      ),
    {
      success: 'Delivery quantities recorded successfully.',
      invalidate: [
        queryPath,
        '/inventory',
        '/stores',
        '/inventory/stock-position',
        '/stores/stock-position',
      ],
    },
  );

  const orders = data?.items ?? [];

  const receive = (order: ApprovedPurchaseOrder) => {
    const submittedItems: ReceivePayload['items'] = [];

    for (const item of order.items) {
      const raw = quantities[item.id]?.trim() ?? '';

      if (!raw) continue;

      if (!/^\d+(?:\.\d{1,3})?$/.test(raw)) {
        setValidationErrors((previous) => ({
          ...previous,
          [order.id]: `Enter a valid quantity with up to 3 decimal places for ${item.item.name}.`,
        }));
        return;
      }

      const quantity = Number(raw);
      const remaining = Number(item.remainingQuantity);

      if (!Number.isFinite(quantity) || quantity <= 0) {
        setValidationErrors((previous) => ({
          ...previous,
          [order.id]: `The delivery quantity for ${item.item.name} must be greater than zero.`,
        }));
        return;
      }

      if (quantity > remaining) {
        setValidationErrors((previous) => ({
          ...previous,
          [order.id]: `The delivery quantity for ${item.item.name} cannot exceed the remaining quantity of ${quantityLabel(item.remainingQuantity)}.`,
        }));
        return;
      }

      submittedItems.push({
        purchaseOrderItemId: item.id,
        receivedQuantity: raw,
        notes: lineNotes[item.id]?.trim() || null,
      });
    }

    if (submittedItems.length === 0) {
      setValidationErrors((previous) => ({
        ...previous,
        [order.id]: 'Enter a delivery quantity for at least one item.',
      }));
      return;
    }

    setValidationErrors((previous) => {
      const next = { ...previous };
      delete next[order.id];
      return next;
    });

    const confirmed = window.confirm(
      `Record this delivery for ${order.poNo}? Only the quantities entered will be added to inventory. Check the physical goods before continuing.`,
    );

    if (confirmed) {
      receiveAction.mutate({
        id: order.id,
        items: submittedItems,
        notes: receiptNotes[order.id]?.trim() || null,
      });
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Purchase Order Receiving"
        subtitle="Record each physical delivery against approved purchase orders, including partial deliveries."
      >
        <Button
          variant="outline"
          onClick={() => void refetch()}
          disabled={isFetching}
        >
          {isFetching ? 'Refreshing...' : 'Refresh'}
        </Button>
      </PageHeader>

      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
        Record only the quantities physically delivered and checked. You can
        record multiple deliveries against the same purchase order. Inventory
        will be updated for the quantities entered, and this action does not
        record supplier payment.
      </div>

      {isLoading && <Loading />}

      {!isLoading && error && <ErrorBox error={error} />}

      {!isLoading && !error && orders.length === 0 && (
        <Card className="p-6">
          <Empty>No approved or partially received purchase orders are awaiting delivery.</Empty>
        </Card>
      )}

      {!isLoading && !error && orders.map((order) => {
        const supplierAddress = [
          order.supplier.address,
          order.supplier.city,
          order.supplier.state,
          order.supplier.country,
        ].filter(Boolean).join(', ');

        const hasOutstanding = order.items.some(
          (item) => Number(item.remainingQuantity) > 0,
        );

        return (
          <Card key={order.id} className="space-y-4 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-semibold">{order.poNo}</h2>
                  <Badge variant="gray">
                    {order.status === 'PARTIALLY_RECEIVED'
                      ? 'Partially received'
                      : 'Approved · Awaiting receipt'}
                  </Badge>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  Order date: {dateLabel(order.orderDate)}
                </p>
              </div>

              <Button
                onClick={() => receive(order)}
                disabled={receiveAction.isPending || !hasOutstanding}
              >
                {receiveAction.isPending ? 'Processing...' : 'Record delivery'}
              </Button>
            </div>

            <div className="grid gap-3 rounded-md bg-muted/40 p-3 text-sm md:grid-cols-2">
              <div>
                <p className="font-medium">Supplier</p>
                <p>{order.supplier.name}</p>
                {order.supplier.contactPerson && (
                  <p className="text-muted-foreground">
                    Contact: {order.supplier.contactPerson}
                  </p>
                )}
                {(order.supplier.phone || order.supplierContact) && (
                  <p className="text-muted-foreground">
                    Phone: {order.supplier.phone || order.supplierContact}
                  </p>
                )}
                {order.supplier.email && (
                  <p className="text-muted-foreground">{order.supplier.email}</p>
                )}
              </div>

              <div>
                <p className="font-medium">Delivery information</p>
                <p>Expected delivery: {dateLabel(order.expectedDelivery)}</p>
                {(order.supplierAddress || supplierAddress) && (
                  <p className="text-muted-foreground">
                    {order.supplierAddress || supplierAddress}
                  </p>
                )}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold">
                Delivery quantities
              </h3>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50">
                    <tr>
                      <th className="px-3 py-2 text-left">Item</th>
                      <th className="px-3 py-2 text-left">Description</th>
                      <th className="px-3 py-2 text-left">Store / Location</th>
                      <th className="px-3 py-2 text-right">Ordered</th>
                      <th className="px-3 py-2 text-right">Received</th>
                      <th className="px-3 py-2 text-right">Remaining</th>
                      <th className="px-3 py-2 text-left">Delivering now</th>
                    </tr>
                  </thead>
                  <tbody>
                    {order.items.map((item) => {
                      const remaining = Number(item.remainingQuantity);
                      const quantityKey = item.id;

                      return (
                        <tr key={item.id} className="border-t align-top">
                          <td className="px-3 py-3 font-medium">
                            {item.item.name}
                          </td>
                          <td className="px-3 py-3">
                            {item.description || '—'}
                          </td>
                          <td className="px-3 py-3">
                            {item.item.salesPoint?.name || '—'}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums">
                            {quantityLabel(item.quantity)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums">
                            {quantityLabel(item.receivedQuantity)}
                          </td>
                          <td className="px-3 py-3 text-right tabular-nums font-medium">
                            {quantityLabel(item.remainingQuantity)}
                          </td>
                          <td className="min-w-48 px-3 py-3">
                            {remaining > 0 ? (
                              <div className="space-y-2">
                                <input
                                  type="number"
                                  min="0"
                                  max={remaining}
                                  step="0.001"
                                  inputMode="decimal"
                                  placeholder={`Max ${quantityLabel(item.remainingQuantity)}`}
                                  value={quantities[quantityKey] ?? ''}
                                  onChange={(event) =>
                                    setQuantities((previous) => ({
                                      ...previous,
                                      [quantityKey]: event.target.value,
                                    }))
                                  }
                                  className="w-full rounded-md border bg-background px-2 py-2 text-right"
                                  aria-label={`Delivery quantity for ${item.item.name}`}
                                />
                                <input
                                  type="text"
                                  maxLength={500}
                                  placeholder="Line note (optional)"
                                  value={lineNotes[item.id] ?? ''}
                                  onChange={(event) =>
                                    setLineNotes((previous) => ({
                                      ...previous,
                                      [item.id]: event.target.value,
                                    }))
                                  }
                                  className="w-full rounded-md border bg-background px-2 py-2 text-xs"
                                  aria-label={`Delivery note for ${item.item.name}`}
                                />
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">
                                Fully received
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2">
              <label
                htmlFor={`receipt-notes-${order.id}`}
                className="text-sm font-medium"
              >
                Delivery notes (optional)
              </label>
              <textarea
                id={`receipt-notes-${order.id}`}
                rows={2}
                maxLength={1000}
                value={receiptNotes[order.id] ?? ''}
                onChange={(event) =>
                  setReceiptNotes((previous) => ({
                    ...previous,
                    [order.id]: event.target.value,
                  }))
                }
                placeholder="Add delivery reference, shortages, damaged goods, or other observations."
                className="w-full rounded-md border bg-background px-3 py-2 text-sm"
              />
            </div>

            {validationErrors[order.id] && (
              <p className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
                {validationErrors[order.id]}
              </p>
            )}
          </Card>
        );
      })}
    </div>
  );
}