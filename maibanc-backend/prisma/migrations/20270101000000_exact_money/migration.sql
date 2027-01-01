-- Exact decimals for money. Each table is rewritten once, in a single statement,
-- so the lock on it lasts only as long as the rewrite. The currently deployed
-- release reads and writes these columns unchanged.
ALTER TABLE "Account"
  ALTER COLUMN "currentBalance" TYPE DECIMAL(19,4),
  ALTER COLUMN "availableBalance" TYPE DECIMAL(19,4);

ALTER TABLE "BalanceSnapshot" ALTER COLUMN "balance" TYPE DECIMAL(19,4);

ALTER TABLE "Security" ALTER COLUMN "closePrice" TYPE DECIMAL(30,12);

ALTER TABLE "Holding"
  ALTER COLUMN "quantity" TYPE DECIMAL(30,12),
  ALTER COLUMN "costBasis" TYPE DECIMAL(19,4),
  ALTER COLUMN "institutionValue" TYPE DECIMAL(19,4),
  ALTER COLUMN "institutionPrice" TYPE DECIMAL(30,12);

ALTER TABLE "Transaction" ALTER COLUMN "amount" TYPE DECIMAL(19,4);

ALTER TABLE "TransactionSplit" ALTER COLUMN "amount" TYPE DECIMAL(19,4);

ALTER TABLE "SavingsGoal"
  ALTER COLUMN "targetAmount" TYPE DECIMAL(19,4),
  ALTER COLUMN "currentAmount" TYPE DECIMAL(19,4);

ALTER TABLE "Budget" ALTER COLUMN "amount" TYPE DECIMAL(19,4);
