-- Time tracking (v1.7, docs/TIME_TRACKING.md): an estimate per card and the
-- time entries people log on it, by hand or with the timer.

-- AlterTable
ALTER TABLE "TaskCard" ADD COLUMN "estimateMinutes" INTEGER;

-- CreateTable
CREATE TABLE "TaskTimeEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "cardId" TEXT NOT NULL,
    "userId" TEXT,
    "startedAt" DATETIME NOT NULL,
    "endedAt" DATETIME,
    "minutes" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskTimeEntry_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "TaskCard" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "TaskTimeEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "TaskTimeEntry_cardId_startedAt_idx" ON "TaskTimeEntry"("cardId", "startedAt");

-- CreateIndex
CREATE INDEX "TaskTimeEntry_userId_endedAt_idx" ON "TaskTimeEntry"("userId", "endedAt");

