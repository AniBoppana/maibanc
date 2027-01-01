-- Bills from vendors: who they are from, when they were billed, part payments,
-- and the bank transactions that paid them. Only adds tables and empty columns;
-- the release before this one still works.

-- AlterTable
ALTER TABLE "Bill" ADD COLUMN     "billedDays" INTEGER,
ADD COLUMN     "contactId" TEXT,
ADD COLUMN     "owedFrom" DATE,
ADD COLUMN     "reference" TEXT;

-- AlterTable
ALTER TABLE "BillPayment" ADD COLUMN     "setCountsAs" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "transactionId" TEXT;

-- CreateTable
CREATE TABLE "BillPartPayment" (
    "id" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "paidOn" DATE NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "transactionId" TEXT,
    "setCountsAs" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillPartPayment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BillPartPayment_billId_idx" ON "BillPartPayment"("billId");

-- CreateIndex
CREATE INDEX "BillPartPayment_transactionId_idx" ON "BillPartPayment"("transactionId");

-- CreateIndex
CREATE INDEX "Bill_contactId_idx" ON "Bill"("contactId");

-- CreateIndex
CREATE INDEX "BillPayment_transactionId_idx" ON "BillPayment"("transactionId");

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillPayment" ADD CONSTRAINT "BillPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillPartPayment" ADD CONSTRAINT "BillPartPayment_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillPartPayment" ADD CONSTRAINT "BillPartPayment_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

