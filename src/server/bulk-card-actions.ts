"use server";

import { revalidatePath } from "next/cache";
import { requireUser } from "@/auth";
import { notify } from "@/lib/notifications";
import { publishBoard } from "@/lib/realtime";
import { loadBoardAccess } from "@/server/board-access";
import { bulkEdit, bulkInputSchema, openUndo, sealUndo, undoBulkEdit, type BulkOp } from "@/server/bulk-cards";
import { emitChatEvent } from "@/server/chat-notifications";
import { publishRuleRuns, runNotices } from "@/server/automations";
import { safeAction } from "@/server/safe-action";
import { notifyMoved } from "@/server/watchers";
import { emitBoardEvent } from "@/server/webhooks";

// Several cards at once (docs/BULK_EDIT.md). Anyone who can edit the board
// (not observers), like for one card. Not queued offline.

function refresh(boardId: string) {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/archive`);
  publishBoard(boardId);
}

export async function bulkCardsAction(input: { boardId: string; cardIds: string[]; op: BulkOp }) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = bulkInputSchema.parse(input);
    const access = await loadBoardAccess(data.boardId);
    const result = await bulkEdit(data.boardId, data.cardIds, data.op, access.userId);
    refresh(data.boardId);

    // The same webhooks, chat posts and notifications as one card at a time.
    const actorName = user.displayName ?? user.username;
    for (const c of result.changed) {
      const base = { cardId: c.cardId, actorId: user.id };
      if (data.op.kind === "archive") emitBoardEvent(data.boardId, "card.archived", base);
      else if (data.op.kind === "delete") emitBoardEvent(data.boardId, "card.deleted", base);
      else if (c.move) {
        emitBoardEvent(data.boardId, "card.moved", { ...base, extra: { from: c.move.from, to: c.move.to } });
        await notifyMoved({ cardId: c.cardId, cardTitle: c.title, boardId: data.boardId, actorId: user.id, actorName, toColumnName: c.move.to.columnName });
      } else if (c.fields.length) emitBoardEvent(data.boardId, "card.updated", { ...base, extra: { changes: c.fields } });
      if (c.assigned.length) {
        emitChatEvent(data.boardId, "card.assigned", { ...base, assigneeIds: c.assigned });
        for (const recipientId of c.assigned) {
          await notify({ recipientId, type: "assigned", cardId: c.cardId, cardTitle: c.title, boardId: data.boardId, actorId: user.id, actorName });
        }
      }
    }
    await publishRuleRuns(result.runs);
    return {
      count: result.changed.length,
      undo: result.undo ? sealUndo(result.undo, user.id, data.boardId) : null,
      automation: runNotices(result.runs),
    };
  });
}

export async function undoBulkCardsAction(undo: string) {
  return safeAction(async () => {
    const user = await requireUser();
    const payload = openUndo(undo, user.id);
    // Still allowed to edit that board?
    const access = await loadBoardAccess(payload.board);
    const result = await undoBulkEdit(payload, access.userId);
    refresh(payload.board);
    for (const c of result.cards) {
      const base = { cardId: c.cardId, actorId: user.id };
      if (result.kind === "archive") emitBoardEvent(payload.board, "card.unarchived", base);
      else if (c.move) emitBoardEvent(payload.board, "card.moved", { ...base, extra: { from: c.move.from, to: c.move.to } });
      else if (c.fields.length && result.kind === "changes") emitBoardEvent(payload.board, "card.updated", { ...base, extra: { changes: c.fields } });
    }
    return { count: result.cards.length };
  });
}
