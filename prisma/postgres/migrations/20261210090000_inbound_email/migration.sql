-- CreateTable
CREATE TABLE "BoardInboundAddress" (
    "id" TEXT NOT NULL,
    "boardId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "columnId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "lastReceivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BoardInboundAddress_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "BoardInboundMessage" (
    "id" TEXT NOT NULL,
    "addressId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "cardId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardInboundMessage_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundAddress_boardId_key" ON "BoardInboundAddress"("boardId");
-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundAddress_token_key" ON "BoardInboundAddress"("token");
-- CreateIndex
CREATE INDEX "BoardInboundMessage_addressId_createdAt_idx" ON "BoardInboundMessage"("addressId", "createdAt");
-- CreateIndex
CREATE UNIQUE INDEX "BoardInboundMessage_addressId_messageId_key" ON "BoardInboundMessage"("addressId", "messageId");
-- AddForeignKey
ALTER TABLE "BoardInboundAddress" ADD CONSTRAINT "BoardInboundAddress_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "BoardInboundAddress" ADD CONSTRAINT "BoardInboundAddress_columnId_fkey" FOREIGN KEY ("columnId") REFERENCES "BoardColumn"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "BoardInboundAddress" ADD CONSTRAINT "BoardInboundAddress_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "BoardInboundMessage" ADD CONSTRAINT "BoardInboundMessage_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "BoardInboundAddress"("id") ON DELETE CASCADE ON UPDATE CASCADE;
