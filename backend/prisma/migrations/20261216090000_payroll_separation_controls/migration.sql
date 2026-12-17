ALTER TABLE "PayrollPeriod"
ADD COLUMN "createdById" TEXT,
ADD COLUMN "approvedById" TEXT,
ADD COLUMN "paidById" TEXT;

CREATE UNIQUE INDEX "PayrollRemittance_periodId_kind_key"
ON "PayrollRemittance"("periodId", "kind");