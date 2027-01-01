-- The mileage log and a workspace's own rates.
-- Only adds tables; the release before this one still works.

-- CreateTable
CREATE TABLE "MileageTrip" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "miles" DECIMAL(9,2) NOT NULL,
    "origin" TEXT,
    "destination" TEXT,
    "purpose" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MileageTrip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MileageRate" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "rate" DECIMAL(9,4) NOT NULL,

    CONSTRAINT "MileageRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MileageTrip_workspaceId_date_idx" ON "MileageTrip"("workspaceId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "MileageRate_workspaceId_kind_effectiveFrom_key" ON "MileageRate"("workspaceId", "kind", "effectiveFrom");

-- AddForeignKey
ALTER TABLE "MileageTrip" ADD CONSTRAINT "MileageTrip_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MileageRate" ADD CONSTRAINT "MileageRate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

