-- Read-only share links (v1.6): one secret link per board that shows the
-- board without an account. Only the token's hash is stored.

-- CreateTable
CREATE TABLE "BoardShareLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "boardId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "createdById" TEXT,
    "expiresAt" DATETIME,
    "lastUsedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BoardShareLink_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BoardShareLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardShareLink_boardId_key" ON "BoardShareLink"("boardId");

-- CreateIndex
CREATE UNIQUE INDEX "BoardShareLink_tokenHash_key" ON "BoardShareLink"("tokenHash");
