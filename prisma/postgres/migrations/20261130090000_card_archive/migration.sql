-- AlterTable
ALTER TABLE "Board" ADD COLUMN     "autoArchiveAfterDays" INTEGER;
-- AlterTable
ALTER TABLE "TaskCard" ADD COLUMN     "archivedAt" TIMESTAMP(3);
-- CreateIndex
CREATE INDEX "TaskCard_columnId_archivedAt_idx" ON "TaskCard"("columnId", "archivedAt");
