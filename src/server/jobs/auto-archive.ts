// Job: archive the cards that have been in a board's last column for the
// number of days set in board settings (Board.autoArchiveAfterDays). The
// rules live in runAutoArchive (src/server/card-archive.ts); this wrapper
// sends the live board updates and the card.archived webhooks afterwards.

import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { publishBoard } from "@/lib/realtime";
import { runAutoArchive } from "@/server/card-archive";
import { emitBoardEvent } from "@/server/webhooks";

export async function runAutoArchiveJob(now: Date = new Date(), db: PrismaClient = prisma): Promise<number> {
  const archived = await runAutoArchive(now, db);
  for (const a of archived) {
    emitBoardEvent(a.boardId, "card.archived", { cardId: a.cardId, actorId: null, extra: { reason: "autoArchive", days: a.days } }, db);
  }
  for (const boardId of new Set(archived.map((a) => a.boardId))) publishBoard(boardId);
  return archived.length;
}
