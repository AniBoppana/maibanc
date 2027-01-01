-- Accounts belong to a workspace themselves, so that one bank login can hold
-- both personal and business accounts. They start where their bank is.
ALTER TABLE "Account" ADD COLUMN "workspaceId" TEXT;
UPDATE "Account" a SET "workspaceId" = i."workspaceId" FROM "PlaidItem" i WHERE i."id" = a."itemId";
ALTER TABLE "Account" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "Account_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "Account_workspaceId_idx" ON "Account"("workspaceId");

-- What a transaction counts as, when the user has decided: income, spend or transfer.
ALTER TABLE "Transaction" ADD COLUMN "countsAs" TEXT;
