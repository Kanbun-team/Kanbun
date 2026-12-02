-- CreateTable
CREATE TABLE "ChatWebhook" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "urlEnc" TEXT NOT NULL,
    "urlHint" TEXT NOT NULL,
    "events" TEXT NOT NULL DEFAULT '[]',
    "locale" TEXT NOT NULL DEFAULT 'en',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "lastStatus" INTEGER,
    "lastDeliveredAt" TIMESTAMP(3),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatWebhook_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "ChatDelivery" (
    "id" TEXT NOT NULL,
    "chatWebhookId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "payload" TEXT,
    "nextAttemptAt" TIMESTAMP(3),
    "success" BOOLEAN NOT NULL DEFAULT false,
    "statusCode" INTEGER,
    "durationMs" INTEGER,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatDelivery_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "ChatWebhook_boardId_idx" ON "ChatWebhook"("boardId");
-- CreateIndex
CREATE INDEX "ChatDelivery_chatWebhookId_createdAt_idx" ON "ChatDelivery"("chatWebhookId", "createdAt");
-- CreateIndex
CREATE INDEX "ChatDelivery_status_nextAttemptAt_idx" ON "ChatDelivery"("status", "nextAttemptAt");
-- AddForeignKey
ALTER TABLE "ChatWebhook" ADD CONSTRAINT "ChatWebhook_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ChatWebhook" ADD CONSTRAINT "ChatWebhook_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "ChatDelivery" ADD CONSTRAINT "ChatDelivery_chatWebhookId_fkey" FOREIGN KEY ("chatWebhookId") REFERENCES "ChatWebhook"("id") ON DELETE CASCADE ON UPDATE CASCADE;
