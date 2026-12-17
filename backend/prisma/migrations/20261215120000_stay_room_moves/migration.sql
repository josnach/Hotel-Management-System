-- CreateTable
CREATE TABLE "StayRoomMove" (
    "id" TEXT NOT NULL,
    "stayId" TEXT NOT NULL,
    "fromRoomId" TEXT NOT NULL,
    "toRoomId" TEXT NOT NULL,
    "fromRoomNumber" TEXT NOT NULL,
    "toRoomNumber" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "fromRate" DECIMAL(14,2) NOT NULL,
    "toRate" DECIMAL(14,2) NOT NULL,
    "nightsRepriced" INTEGER NOT NULL,
    "oldAmount" DECIMAL(14,2) NOT NULL,
    "newAmount" DECIMAL(14,2) NOT NULL,
    "adjustment" DECIMAL(14,2) NOT NULL,
    "balanceBefore" DECIMAL(14,2) NOT NULL,
    "balanceAfter" DECIMAL(14,2) NOT NULL,
    "paymentAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL,
    "userId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StayRoomMove_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StayRoomMove_idempotencyKey_key" ON "StayRoomMove"("idempotencyKey");

-- CreateIndex
CREATE INDEX "StayRoomMove_stayId_createdAt_idx" ON "StayRoomMove"("stayId", "createdAt");

-- AddForeignKey
ALTER TABLE "StayRoomMove" ADD CONSTRAINT "StayRoomMove_stayId_fkey" FOREIGN KEY ("stayId") REFERENCES "Stay"("id") ON DELETE RESTRICT ON UPDATE CASCADE;