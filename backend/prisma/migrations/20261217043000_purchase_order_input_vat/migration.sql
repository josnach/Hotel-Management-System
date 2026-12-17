BEGIN;
-- Conditional supplier input VAT treatment.
-- Historical purchase orders remain NON_RECOVERABLE.
-- New purchase orders default to PENDING_REVIEW.

CREATE TYPE "PurchaseVatTreatment" AS ENUM (
    'PENDING_REVIEW',
    'RECOVERABLE',
    'NON_RECOVERABLE'
);

-- Preserve historical treatment while adding the new columns.
ALTER TABLE "PurchaseOrder"
    ADD COLUMN "vatTreatment" "PurchaseVatTreatment"
        NOT NULL DEFAULT 'NON_RECOVERABLE',
    ADD COLUMN "vatInvoiceNumber" TEXT,
    ADD COLUMN "vatInvoiceDate" TIMESTAMP(3),
    ADD COLUMN "vatSupplierTin" TEXT,
    ADD COLUMN "vatReviewedById" TEXT,
    ADD COLUMN "vatReviewedAt" TIMESTAMP(3),
    ADD COLUMN "vatReviewNote" TEXT;

-- Only future purchase orders receive the pending-review default.
ALTER TABLE "PurchaseOrder"
    ALTER COLUMN "vatTreatment" SET DEFAULT 'PENDING_REVIEW';

CREATE TABLE "PurchaseOrderDocument" (
    "id" TEXT NOT NULL,
    "poId" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "uploadedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrderDocument_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PurchaseOrderDocument_storageKey_key"
    ON "PurchaseOrderDocument"("storageKey");

CREATE INDEX "PurchaseOrderDocument_poId_createdAt_idx"
    ON "PurchaseOrderDocument"("poId", "createdAt");

ALTER TABLE "PurchaseOrder"
    ADD CONSTRAINT "PurchaseOrder_vatReviewedById_fkey"
    FOREIGN KEY ("vatReviewedById")
    REFERENCES "User"("id")
    ON DELETE SET NULL
    ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderDocument"
    ADD CONSTRAINT "PurchaseOrderDocument_poId_fkey"
    FOREIGN KEY ("poId")
    REFERENCES "PurchaseOrder"("id")
    ON DELETE CASCADE
    ON UPDATE CASCADE;

ALTER TABLE "PurchaseOrderDocument"
    ADD CONSTRAINT "PurchaseOrderDocument_uploadedById_fkey"
    FOREIGN KEY ("uploadedById")
    REFERENCES "User"("id")
    ON DELETE SET NULL
    ON UPDATE CASCADE;

-- Insert the two system accounts safely.
-- Existing codes must match the expected configuration exactly.
-- Deterministic IDs must not already belong to another account.

DO $$
DECLARE
    existing_account RECORD;
    existing_id TEXT;
BEGIN
    -- Input VAT Receivable: 130000

    SELECT
        "code",
        "name",
        "type"::TEXT AS account_type,
        "category",
        "isSystem",
        "isActive"
    INTO existing_account
    FROM "Account"
    WHERE "code" = '130000';

    IF FOUND THEN
        IF existing_account."name" IS DISTINCT FROM 'Input VAT Receivable'
           OR existing_account.account_type IS DISTINCT FROM 'ASSET'
           OR existing_account."category" IS DISTINCT FROM 'Tax Receivables'
           OR existing_account."isSystem" IS DISTINCT FROM TRUE
           OR existing_account."isActive" IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION
                'Account code 130000 already exists with an unexpected configuration.';
        END IF;
    ELSE
        SELECT "id"
        INTO existing_id
        FROM "Account"
        WHERE "id" = 'account_input_vat_receivable_130000';

        IF FOUND THEN
            RAISE EXCEPTION
                'Account ID account_input_vat_receivable_130000 is already occupied by another account.';
        END IF;

        INSERT INTO "Account" (
            "id",
            "code",
            "name",
            "type",
            "category",
            "isActive",
            "isSystem",
            "createdAt",
            "updatedAt"
        )
        VALUES (
            'account_input_vat_receivable_130000',
            '130000',
            'Input VAT Receivable',
            'ASSET',
            'Tax Receivables',
            TRUE,
            TRUE,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
        );
    END IF;

    -- Trade Payables: 245000

    SELECT
        "code",
        "name",
        "type"::TEXT AS account_type,
        "category",
        "isSystem",
        "isActive"
    INTO existing_account
    FROM "Account"
    WHERE "code" = '245000';

    IF FOUND THEN
        IF existing_account."name" IS DISTINCT FROM 'Trade Payables'
           OR existing_account.account_type IS DISTINCT FROM 'LIABILITY'
           OR existing_account."category" IS DISTINCT FROM 'Payables'
           OR existing_account."isSystem" IS DISTINCT FROM TRUE
           OR existing_account."isActive" IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION
                'Account code 245000 already exists with an unexpected configuration.';
        END IF;
    ELSE
        SELECT "id"
        INTO existing_id
        FROM "Account"
        WHERE "id" = 'account_trade_payables_245000';

        IF FOUND THEN
            RAISE EXCEPTION
                'Account ID account_trade_payables_245000 is already occupied by another account.';
        END IF;

        INSERT INTO "Account" (
            "id",
            "code",
            "name",
            "type",
            "category",
            "isActive",
            "isSystem",
            "createdAt",
            "updatedAt"
        )
        VALUES (
            'account_trade_payables_245000',
            '245000',
            'Trade Payables',
            'LIABILITY',
            'Payables',
            TRUE,
            TRUE,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
        );
    END IF;
END $$;
COMMIT;
