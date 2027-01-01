-- Workspaces, members, invitations, an audit log, and a user ID of our own.
-- Everyone's existing data moves into a Personal workspace that they own. Only
-- small tables change; transactions and accounts are not touched. The "userId"
-- columns stay, unused, so that the previous release can still read its data.

-- Existing IDs stay as they are, so nothing that refers to them has to change.
-- New users get a generated ID.
ALTER TABLE "User" ADD COLUMN "clerkId" TEXT;
UPDATE "User" SET "clerkId" = "id";
ALTER TABLE "User" ALTER COLUMN "clerkId" SET NOT NULL;
CREATE UNIQUE INDEX "User_clerkId_key" ON "User"("clerkId");

CREATE TABLE "Workspace" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "personalForUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Workspace_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Membership" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Membership_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Invitation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invitation_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "AuditEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT,
    "action" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "targetId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Workspace_personalForUserId_key" ON "Workspace"("personalForUserId");
CREATE INDEX "Membership_userId_idx" ON "Membership"("userId");
CREATE UNIQUE INDEX "Membership_workspaceId_userId_key" ON "Membership"("workspaceId", "userId");
CREATE UNIQUE INDEX "Invitation_tokenHash_key" ON "Invitation"("tokenHash");
CREATE INDEX "Invitation_workspaceId_idx" ON "Invitation"("workspaceId");
CREATE INDEX "AuditEntry_workspaceId_createdAt_idx" ON "AuditEntry"("workspaceId", "createdAt");

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_personalForUserId_fkey" FOREIGN KEY ("personalForUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Membership" ADD CONSTRAINT "Membership_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Invitation" ADD CONSTRAINT "Invitation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEntry" ADD CONSTRAINT "AuditEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEntry" ADD CONSTRAINT "AuditEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A Personal workspace for everyone, owned by them.
INSERT INTO "Workspace" ("id", "name", "personalForUserId", "createdAt")
  SELECT 'ws_' || md5("id"), 'Personal', "id", "createdAt" FROM "User";
INSERT INTO "Membership" ("id", "workspaceId", "userId", "role")
  SELECT 'mb_' || md5("id"), 'ws_' || md5("id"), "id", 'owner' FROM "User";

ALTER TABLE "PlaidItem" DROP CONSTRAINT "PlaidItem_userId_fkey", ALTER COLUMN "userId" DROP NOT NULL, ADD COLUMN "workspaceId" TEXT;
UPDATE "PlaidItem" SET "workspaceId" = 'ws_' || md5("userId");
ALTER TABLE "PlaidItem" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "PlaidItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "PlaidItem_userId_idx";
CREATE INDEX "PlaidItem_workspaceId_idx" ON "PlaidItem"("workspaceId");

ALTER TABLE "CategoryRule" DROP CONSTRAINT "CategoryRule_userId_fkey", ALTER COLUMN "userId" DROP NOT NULL, ADD COLUMN "workspaceId" TEXT;
UPDATE "CategoryRule" SET "workspaceId" = 'ws_' || md5("userId");
ALTER TABLE "CategoryRule" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "CategoryRule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "CategoryRule_userId_idx";
CREATE INDEX "CategoryRule_workspaceId_idx" ON "CategoryRule"("workspaceId");

ALTER TABLE "SavingsGoal" DROP CONSTRAINT "SavingsGoal_userId_fkey", ALTER COLUMN "userId" DROP NOT NULL, ADD COLUMN "workspaceId" TEXT;
UPDATE "SavingsGoal" SET "workspaceId" = 'ws_' || md5("userId");
ALTER TABLE "SavingsGoal" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "SavingsGoal_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "SavingsGoal_userId_idx";
CREATE INDEX "SavingsGoal_workspaceId_idx" ON "SavingsGoal"("workspaceId");

ALTER TABLE "GroupedCategory" DROP CONSTRAINT "GroupedCategory_userId_fkey", ALTER COLUMN "userId" DROP NOT NULL, ADD COLUMN "workspaceId" TEXT;
UPDATE "GroupedCategory" SET "workspaceId" = 'ws_' || md5("userId");
ALTER TABLE "GroupedCategory" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "GroupedCategory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP INDEX "GroupedCategory_userId_idx";
CREATE INDEX "GroupedCategory_workspaceId_idx" ON "GroupedCategory"("workspaceId");

ALTER TABLE "Budget" DROP CONSTRAINT "Budget_userId_fkey", ALTER COLUMN "userId" DROP NOT NULL, ADD COLUMN "workspaceId" TEXT;
UPDATE "Budget" SET "workspaceId" = 'ws_' || md5("userId");
ALTER TABLE "Budget" ALTER COLUMN "workspaceId" SET NOT NULL,
  ADD CONSTRAINT "Budget_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX "Budget_workspaceId_category_period_key" ON "Budget"("workspaceId", "category", "period");
