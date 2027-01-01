-- Which Schedule C line each category belongs on, where the user chose one.
-- Only adds a table; the release before this one still works.

-- CreateTable
CREATE TABLE "CategoryTaxLine" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "line" TEXT NOT NULL,

    CONSTRAINT "CategoryTaxLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CategoryTaxLine_workspaceId_kind_category_key" ON "CategoryTaxLine"("workspaceId", "kind", "category");

-- AddForeignKey
ALTER TABLE "CategoryTaxLine" ADD CONSTRAINT "CategoryTaxLine_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

