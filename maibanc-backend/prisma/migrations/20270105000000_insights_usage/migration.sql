-- CreateTable
CREATE TABLE "InsightsUsage" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "questions" INTEGER NOT NULL,

    CONSTRAINT "InsightsUsage_pkey" PRIMARY KEY ("userId","day")
);

-- AddForeignKey
ALTER TABLE "InsightsUsage" ADD CONSTRAINT "InsightsUsage_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
