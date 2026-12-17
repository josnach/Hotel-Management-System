BEGIN;

ALTER TYPE "POStatus" ADD VALUE 'PARTIALLY_RECEIVED';

CREATE TABLE "PurchaseOrderReceipt" (
    "id" TEXT NOT NULL,
    "poId" TEXT NOT NULL,
    "receivedById" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    CONSTRAINT "PurchaseOrderReceipt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PurchaseOrderReceiptItem" (
    "id" TEXT NOT NULL,
    "receiptId" TEXT NOT NULL,
    "purchaseOrderItemId" TEXT NOT NULL,
    "receivedQuantity" DECIMAL(14,3) NOT NULL,
    "baseValue" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "vatAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "unitCostSnapshot" DECIMAL(16,4) NOT NULL DEFAULT 0,
    "notes" TEXT,
    CONSTRAINT "PurchaseOrderReceiptItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PurchaseOrderReceipt_poId_receivedAt_idx"
    ON "PurchaseOrderReceipt"("poId", "receivedAt");

CREATE INDEX "PurchaseOrderReceipt_receivedById_idx"
    ON "PurchaseOrderReceipt"("receivedById");

CREATE INDEX "PurchaseOrderReceiptItem_receiptId_idx"
    ON "PurchaseOrderReceiptItem"("receiptId");

CREATE INDEX "PurchaseOrderReceiptItem_purchaseOrderItemId_idx"
    ON "PurchaseOrderReceiptItem"("purchaseOrderItemId");

ALTER TABLE "PurchaseOrderReceipt"
    ADD CONSTRAINT "PurchaseOrderReceipt_poId_fkey"
    FOREIGN KEY ("poId") REFERENCES "PurchaseOrder"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderReceipt"
    ADD CONSTRAINT "PurchaseOrderReceipt_receivedById_fkey"
    FOREIGN KEY ("receivedById") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderReceiptItem"
    ADD CONSTRAINT "PurchaseOrderReceiptItem_receiptId_fkey"
    FOREIGN KEY ("receiptId") REFERENCES "PurchaseOrderReceipt"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderReceiptItem"
    ADD CONSTRAINT "PurchaseOrderReceiptItem_purchaseOrderItemId_fkey"
    FOREIGN KEY ("purchaseOrderItemId") REFERENCES "PurchaseOrderItem"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;