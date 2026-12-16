-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "templateEmail" TEXT;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "deviceFinancing" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "deviceSku" TEXT,
ADD COLUMN     "phoneNumber" TEXT;

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "deviceMonthlyCents" INTEGER,
ADD COLUMN     "deviceMonths" INTEGER,
ADD COLUMN     "deviceSince" TIMESTAMP(3),
ADD COLUMN     "deviceSku" TEXT;

-- AlterTable
ALTER TABLE "Voucher" ADD COLUMN     "perCustomer" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "VoucherRedemption" (
    "id" TEXT NOT NULL,
    "voucherId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VoucherRedemption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountPromo" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "creditCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountPromo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "VoucherRedemption_voucherId_customerId_key" ON "VoucherRedemption"("voucherId", "customerId");

-- CreateIndex
CREATE UNIQUE INDEX "AccountPromo_accountId_code_key" ON "AccountPromo"("accountId", "code");

-- CreateIndex
CREATE INDEX "Customer_expiresAt_idx" ON "Customer"("expiresAt");

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "Voucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherRedemption" ADD CONSTRAINT "VoucherRedemption_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountPromo" ADD CONSTRAINT "AccountPromo_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
