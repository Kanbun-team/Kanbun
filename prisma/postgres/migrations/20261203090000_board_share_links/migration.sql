-- CreateTable
CREATE TABLE "BoardShareLink" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "createdById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardShareLink_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "BoardShareLink_boardId_key" ON "BoardShareLink"("boardId");
-- CreateIndex
CREATE UNIQUE INDEX "BoardShareLink_tokenHash_key" ON "BoardShareLink"("tokenHash");
-- AddForeignKey
ALTER TABLE "BoardShareLink" ADD CONSTRAINT "BoardShareLink_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "BoardShareLink" ADD CONSTRAINT "BoardShareLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
