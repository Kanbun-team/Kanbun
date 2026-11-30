"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { parseAutoArchiveDays } from "@/lib/card-archive";
import { publishBoard } from "@/lib/realtime";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { archiveCard, unarchiveCard } from "@/server/card-archive";
import { safeAction } from "@/server/safe-action";
import { emitBoardEvent } from "@/server/webhooks";

// Card archive actions. Archiving and restoring take board membership, the
// same as moving a card to the trash and back; the auto-archive setting is
// for board owners and admins, like the rest of board settings.

const cardIdSchema = z.string().min(1).max(64);

async function boardOf(cardId: string): Promise<string> {
  const card = await prisma.taskCard.findUnique({ where: { id: cardId }, select: { column: { select: { boardId: true } } } });
  if (!card) throw new ActionError("notFound");
  return card.column.boardId;
}

function refresh(boardId: string, cardId: string) {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/archive`);
  revalidatePath(`/tasks/${boardId}/cards/${cardId}`);
  publishBoard(boardId);
}

/** Archives a card. `archivedCardId` lets the toast offer Undo (a restore). */
export async function archiveCardAction(formData: FormData) {
  return safeAction(async () => {
    const cardId = cardIdSchema.parse(formData.get("cardId"));
    const access = await loadBoardAccess(await boardOf(cardId));
    const result = await archiveCard(cardId, access.userId);
    refresh(result.boardId, cardId);
    if (result.changed) emitBoardEvent(result.boardId, "card.archived", { cardId, actorId: access.userId });
    return { archivedCardId: cardId, boardId: result.boardId, column: result.columnName };
  });
}

/** Puts an archived card back on the board, in its column. */
export async function restoreArchivedCardAction(formData: FormData) {
  return safeAction(async () => {
    const cardId = cardIdSchema.parse(formData.get("cardId"));
    const access = await loadBoardAccess(await boardOf(cardId));
    const result = await unarchiveCard(cardId, access.userId);
    refresh(result.boardId, cardId);
    if (result.changed) emitBoardEvent(result.boardId, "card.unarchived", { cardId, actorId: access.userId });
    return { cardId, boardId: result.boardId, column: result.columnName };
  });
}

/** Board settings: archive cards after N days in the last column (empty turns it off). */
export async function updateAutoArchiveAction(formData: FormData) {
  return safeAction(async () => {
    const boardId = z.string().min(1).parse(formData.get("boardId"));
    const days = parseAutoArchiveDays(formData.get("autoArchiveAfterDays"));
    if (days === undefined) throw new ActionError("invalid");
    const access = await loadBoardAccess(boardId);
    if (!canManageBoard(access)) throw new ActionError("forbidden");
    await prisma.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: days } });
    revalidatePath(`/tasks/${boardId}/settings`);
    publishBoard(boardId);
  });
}
