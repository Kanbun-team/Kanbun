-- CreateTable
CREATE TABLE "BoardMailbox" (
    "id" TEXT NOT NULL,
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
    "lastCheckedAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastError" TEXT,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardMailbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoardMailboxMessage" (
    "id" TEXT NOT NULL,
    "mailboxId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "cardId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardMailboxMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BoardMailbox_boardId_key" ON "BoardMailbox"("boardId");

-- CreateIndex
CREATE INDEX "BoardMailbox_enabled_idx" ON "BoardMailbox"("enabled");

-- CreateIndex
CREATE INDEX "BoardMailboxMessage_mailboxId_createdAt_idx" ON "BoardMailboxMessage"("mailboxId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "BoardMailboxMessage_mailboxId_messageId_key" ON "BoardMailboxMessage"("mailboxId", "messageId");

-- AddForeignKey
ALTER TABLE "BoardMailbox" ADD CONSTRAINT "BoardMailbox_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardMailbox" ADD CONSTRAINT "BoardMailbox_columnId_fkey" FOREIGN KEY ("columnId") REFERENCES "BoardColumn"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardMailbox" ADD CONSTRAINT "BoardMailbox_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardMailboxMessage" ADD CONSTRAINT "BoardMailboxMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES "BoardMailbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;

