-- Tags, statement reconciliation, bills, budgets that roll over, and debt terms.
-- Only adds columns and tables. The new columns have constant defaults, so
-- existing rows are not rewritten, and the release before this one still works.

-- AlterTable
ALTER TABLE "Budget" ADD COLUMN "carryIn" DECIMAL(19,4) NOT NULL DEFAULT 0,
ADD COLUMN "rollover" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "rolloverFrom" DATE;

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "reconciliationId" TEXT,
ADD COLUMN "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Bill" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "accountId" TEXT,
    "name" TEXT NOT NULL,
    "amount" DECIMAL(19,4) NOT NULL,
    "category" TEXT,
    "frequency" TEXT NOT NULL,
    "firstDue" DATE NOT NULL,
    "nextDue" DATE,
    "remindDays" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Bill_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillPayment" (
    "id" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "dueDate" DATE NOT NULL,
    "paidOn" DATE,
    "amount" DECIMAL(19,4) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reconciliation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "statementDate" DATE NOT NULL,
    "openingBalance" DECIMAL(19,4) NOT NULL,
    "closingBalance" DECIMAL(19,4) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reconciliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DebtTerms" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "annualRate" DECIMAL(7,4) NOT NULL,
    "minimumPayment" DECIMAL(19,4) NOT NULL,
    "originalAmount" DECIMAL(19,4),
    "termMonths" INTEGER,
    "firstPaymentDate" DATE,

    CONSTRAINT "DebtTerms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Bill_workspaceId_idx" ON "Bill"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "BillPayment_billId_dueDate_key" ON "BillPayment"("billId", "dueDate");

-- CreateIndex
CREATE INDEX "Reconciliation_accountId_idx" ON "Reconciliation"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "DebtTerms_accountId_key" ON "DebtTerms"("accountId");

-- CreateIndex
CREATE INDEX "Transaction_reconciliationId_idx" ON "Transaction"("reconciliationId");

-- AddForeignKey
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_reconciliationId_fkey" FOREIGN KEY ("reconciliationId") REFERENCES "Reconciliation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bill" ADD CONSTRAINT "Bill_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillPayment" ADD CONSTRAINT "BillPayment_billId_fkey" FOREIGN KEY ("billId") REFERENCES "Bill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reconciliation" ADD CONSTRAINT "Reconciliation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DebtTerms" ADD CONSTRAINT "DebtTerms_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;

