-- Inbound email address per board (v1.7): mail delivered by a mail service to
-- /api/inbound/email/* becomes a card. BoardInboundMessage dedupes by
-- Message-ID.

-- CreateTable
CREATE TABLE "BoardInboundAddress" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "boardId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "columnId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "lastReceivedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BoardInboundAddress_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BoardInboundAddress_columnId_fkey" FOREIGN KEY ("columnId") REFERENCES "BoardColumn" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BoardInboundAddress_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BoardInboundMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "addressId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "cardId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BoardInboundMessage_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "BoardInboundAddress" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundAddress_boardId_key" ON "BoardInboundAddress"("boardId");

-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundAddress_token_key" ON "BoardInboundAddress"("token");

-- CreateIndex
CREATE INDEX "BoardInboundMessage_addressId_createdAt_idx" ON "BoardInboundMessage"("addressId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundMessage_addressId_messageId_key" ON "BoardInboundMessage"("addressId", "messageId");

