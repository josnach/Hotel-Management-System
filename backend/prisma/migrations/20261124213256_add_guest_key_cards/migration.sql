-- CreateEnum
CREATE TYPE "GuestKeyCardStatus" AS ENUM ('ACTIVE', 'REVOKED');

-- CreateTable
CREATE TABLE "GuestKeyCard" (
    "id" TEXT NOT NULL,
    "stayId" TEXT NOT NULL,
    "cardSerial" TEXT NOT NULL,
    "roomNumber" TEXT NOT NULL,
    "checkInAt" TIMESTAMP(3) NOT NULL,
    "checkoutAt" TIMESTAMP(3) NOT NULL,
    "copyMode" BOOLEAN NOT NULL DEFAULT true,
    "sdkFlags" INTEGER NOT NULL DEFAULT 8,
    "status" "GuestKeyCardStatus" NOT NULL DEFAULT 'ACTIVE',
    "verified" BOOLEAN NOT NULL DEFAULT false,
    "issuedByUserId" TEXT NOT NULL,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "GuestKeyCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GuestKeyCard_cardSerial_key" ON "GuestKeyCard"("cardSerial");

-- CreateIndex
CREATE INDEX "GuestKeyCard_stayId_issuedAt_idx" ON "GuestKeyCard"("stayId", "issuedAt");

-- CreateIndex
CREATE INDEX "GuestKeyCard_issuedByUserId_issuedAt_idx" ON "GuestKeyCard"("issuedByUserId", "issuedAt");

-- CreateIndex
CREATE INDEX "GuestKeyCard_status_idx" ON "GuestKeyCard"("status");

-- AddForeignKey
ALTER TABLE "GuestKeyCard" ADD CONSTRAINT "GuestKeyCard_stayId_fkey" FOREIGN KEY ("stayId") REFERENCES "Stay"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuestKeyCard" ADD CONSTRAINT "GuestKeyCard_issuedByUserId_fkey" FOREIGN KEY ("issuedByUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
