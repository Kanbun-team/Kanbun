-- Email to card (v1.6): an IMAP mailbox per board, polled in the background;
-- every unseen message becomes a card. The password is stored encrypted.
-- BoardMailboxMessage dedupes by Message-ID.

-- CreateTable
CREATE TABLE "BoardMailbox" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "boardId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 993,
    "security" TEXT NOT NULL DEFAULT 'tls',
    "username" TEXT NOT NULL,
    "passwordEnc" TEXT NOT NULL,
    "folder" TEXT NOT NULL DEFAULT 'INBOX',
    "columnId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "lastCheckedAt" DATETIME,
    "lastSuccessAt" DATETIME,
    "lastError" TEXT,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BoardMailbox_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BoardMailbox_columnId_fkey" FOREIGN KEY ("columnId") REFERENCES "BoardColumn" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "BoardMailbox_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BoardMailboxMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mailboxId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "cardId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BoardMailboxMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "BoardMailbox" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardMailbox_boardId_key" ON "BoardMailbox"("boardId");

-- CreateIndex
CREATE INDEX "BoardMailbox_enabled_idx" ON "BoardMailbox"("enabled");

-- CreateIndex
CREATE INDEX "BoardMailboxMessage_mailboxId_createdAt_idx" ON "BoardMailboxMessage"("mailboxId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BoardMailboxMessage_mailboxId_messageId_key" ON "BoardMailboxMessage"("mailboxId", "messageId");

