-- Card archive (v1.5): archived cards stay in TaskCard with archivedAt set;
-- boards can archive cards from their last column after N days.

-- AlterTable
ALTER TABLE "Board" ADD COLUMN "autoArchiveAfterDays" INTEGER;

-- AlterTable
ALTER TABLE "TaskCard" ADD COLUMN "archivedAt" DATETIME;

-- CreateIndex
CREATE INDEX "TaskCard_columnId_archivedAt_idx" ON "TaskCard"("columnId", "archivedAt");
