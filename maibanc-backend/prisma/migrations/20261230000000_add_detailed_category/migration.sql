-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN "categoryDetailed" TEXT;

-- Clearing the cursor makes the next sync replay available history, which fills
-- the new column. Existing rows are updated in place; user edits are kept.
UPDATE "PlaidItem" SET "cursor" = NULL WHERE "status" <> 'manual';
