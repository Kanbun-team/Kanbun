// Several cards at once (docs/BULK_EDIT.md): move, assign, tag, set the
// priority or the deadline, archive or delete the selected cards of one
// board in one step, and undo that step. Server-only, not a "use server"
// module: bulk-card-actions.ts checks the session and calls these.
//
// Field changes go through the same code as automation rules (automations.ts
// applyChanges / revertChanges), so the history, the "as far as the card
// still shows it" undo and the column rules behave the same. The undo is a
// sealed token the browser keeps for the toast: it names the user and the
// board, expires after 15 minutes, and holds what was changed per card.

import { z } from "zod";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { decryptFor, encryptFor } from "@/lib/secret-box";
import { PRIORITIES } from "@/lib/labels";
import type { AutomationChange } from "@/lib/automations";
import {
  applyChanges,
  loadEnv,
  revertChanges,
  runEnterColumnRules,
  type BoardContextCache,
  type RuleRun,
} from "@/server/automations";
import { archiveCard, unarchiveCard } from "@/server/card-archive";
import { restoreTrashItem, trashCard } from "@/server/trash";

export const MAX_BULK_CARDS = 200;
const UNDO_PURPOSE = "bulk-undo-v1";
const UNDO_TTL_MS = 15 * 60 * 1000;

const id = z.string().min(1).max(64);
export const bulkOpSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("move"), columnId: id }),
  z.object({ kind: z.literal("assign"), userId: id, on: z.boolean() }),
  z.object({ kind: z.literal("tag"), tagId: id, on: z.boolean() }),
  z.object({ kind: z.literal("priority"), priority: z.enum(PRIORITIES as unknown as [string, ...string[]]) }),
  z.object({ kind: z.literal("deadline"), deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }),
  z.object({ kind: z.literal("archive") }),
  z.object({ kind: z.literal("delete") }),
]);
export type BulkOp = z.infer<typeof bulkOpSchema>;

export const bulkInputSchema = z.object({
  boardId: id,
  cardIds: z.array(id).min(1).max(MAX_BULK_CARDS),
  op: bulkOpSchema,
});

/** What the action did per card, for webhooks, notifications and the undo. */
export interface BulkResult {
  boardId: string;
  /** Cards that changed, in board order. */
  changed: { cardId: string; title: string; fields: string[]; move: RuleRun["move"]; assigned: string[] }[];
  /** Rule runs set off by moves. */
  runs: RuleRun[];
  undo: UndoPayload | null;
}

type UndoPayload =
  | { kind: "changes"; cards: { cardId: string; changes: AutomationChange[] }[] }
  | { kind: "archive"; cardIds: string[] }
  | { kind: "delete"; trashIds: string[] };

export function sealUndo(payload: UndoPayload, userId: string, boardId: string, now = Date.now()): string {
  return encryptFor(UNDO_PURPOSE, JSON.stringify({ ...payload, user: userId, board: boardId, exp: now + UNDO_TTL_MS }));
}

export function openUndo(sealed: unknown, userId: string, now = Date.now()): UndoPayload & { board: string } {
  if (typeof sealed !== "string" || sealed.length > 512 * 1024) throw new ActionError("undoExpired");
  const plain = decryptFor(UNDO_PURPOSE, sealed);
  if (!plain) throw new ActionError("undoExpired");
  const value = JSON.parse(plain) as UndoPayload & { user?: string; board?: string; exp?: number };
  if (value.user !== userId || typeof value.board !== "string" || typeof value.exp !== "number" || value.exp < now) {
    throw new ActionError("undoExpired");
  }
  return value as UndoPayload & { board: string };
}

/** The board's live cards among `cardIds`, in board order (column, then position). */
async function boardCards(boardId: string, cardIds: string[]) {
  const cards = await prisma.taskCard.findMany({
    where: { id: { in: [...new Set(cardIds)] }, archivedAt: null, column: { boardId } },
    select: { id: true, title: true, position: true, column: { select: { position: true } } },
  });
  return cards.sort((a, b) => a.column.position - b.column.position || a.position - b.position);
}

/**
 * Applies `op` to the cards. The caller checked that the actor can edit the
 * board; cards of other boards and archived cards are skipped.
 */
export async function bulkEdit(boardId: string, cardIds: string[], op: BulkOp, actorId: string): Promise<BulkResult> {
  const cards = await boardCards(boardId, cardIds);
  const result: BulkResult = { boardId, changed: [], runs: [], undo: null };
  if (cards.length === 0) return result;

  if (op.kind === "archive") {
    const done: string[] = [];
    for (const c of cards) {
      const r = await archiveCard(c.id, actorId);
      if (r.changed) {
        done.push(c.id);
        result.changed.push({ cardId: c.id, title: c.title, fields: ["archived"], move: null, assigned: [] });
      }
    }
    result.undo = done.length ? { kind: "archive", cardIds: done } : null;
    return result;
  }
  if (op.kind === "delete") {
    const trashIds: string[] = [];
    for (const c of cards) {
      trashIds.push(await trashCard(c.id, actorId));
      result.changed.push({ cardId: c.id, title: c.title, fields: ["deleted"], move: null, assigned: [] });
    }
    result.undo = { kind: "delete", trashIds };
    return result;
  }

  // Field changes: checked against the board once, applied in one transaction.
  if (op.kind === "move") {
    const column = await prisma.boardColumn.findUnique({ where: { id: op.columnId }, select: { boardId: true } });
    if (!column || column.boardId !== boardId) throw new ActionError("forbidden");
  }
  if (op.kind === "assign" && op.on) {
    // Only active board members can be assigned, like one card at a time.
    const member = await prisma.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId: op.userId } },
      select: { user: { select: { deactivatedAt: true } } },
    });
    if (!member || member.user.deactivatedAt) throw new ActionError("forbidden");
  }
  if (op.kind === "tag") {
    const tag = await prisma.boardTag.findUnique({ where: { id: op.tagId }, select: { boardId: true } });
    if (!tag || tag.boardId !== boardId) throw new ActionError("forbidden");
  }
  const deadline = op.kind === "deadline" ? (op.deadline ? new Date(`${op.deadline}T00:00:00.000Z`).toISOString() : null) : undefined;

  const applied: { cardId: string; changes: AutomationChange[] }[] = [];
  await prisma.$transaction(
    async (tx) => {
      const cache: BoardContextCache = new Map();
      const now = new Date();
      for (const c of cards) {
        const env = await loadEnv(tx, c.id, now, cache);
        if (!env || env.boardId !== boardId) continue;
        const changes: AutomationChange[] = [];
        switch (op.kind) {
          case "move":
            if (env.card.columnId !== op.columnId) {
              changes.push({ kind: "move", fromColumnId: env.card.columnId, toColumnId: op.columnId, fromPosition: env.position });
            }
            break;
          case "assign":
            if (op.on && !env.card.assigneeIds.includes(op.userId)) changes.push({ kind: "assigneeAdd", userId: op.userId });
            if (!op.on && env.card.assigneeIds.includes(op.userId)) changes.push({ kind: "assigneeRemove", userId: op.userId });
            break;
          case "tag":
            if (op.on && !env.card.tagIds.includes(op.tagId)) changes.push({ kind: "tagAdd", tagId: op.tagId });
            if (!op.on && env.card.tagIds.includes(op.tagId)) changes.push({ kind: "tagRemove", tagId: op.tagId });
            break;
          case "priority":
            if (env.card.priority !== op.priority) changes.push({ kind: "priority", from: env.card.priority, to: op.priority });
            break;
          case "deadline":
            if (env.card.deadline !== deadline) changes.push({ kind: "deadline", from: env.card.deadline, to: deadline ?? null });
            break;
        }
        if (changes.length === 0) continue;
        const move = changes.find((ch) => ch.kind === "move");
        const fromName = move ? (env.columns.get(env.card.columnId) ?? "") : "";
        const fields = await applyChanges(tx, env, changes, actorId);
        applied.push({ cardId: c.id, changes });
        result.changed.push({
          cardId: c.id,
          title: c.title,
          fields,
          move:
            move && move.kind === "move"
              ? {
                  from: { columnId: move.fromColumnId, columnName: fromName },
                  to: { columnId: move.toColumnId, columnName: env.columns.get(move.toColumnId) ?? "" },
                }
              : null,
          assigned: op.kind === "assign" && op.on ? [op.userId] : [],
        });
        // The rules of the column it entered, like a move by hand.
        if (move && move.kind === "move") {
          result.runs.push(...(await runEnterColumnRules(tx, { cardId: c.id, boardId, columnId: move.toColumnId, actorId, now })));
        }
      }
    },
    { timeout: 60_000, maxWait: 10_000 }
  );
  result.undo = applied.length ? { kind: "changes", cards: applied } : null;
  return result;
}

/** What an undo changed, for the live update and webhooks. */
export interface UndoBulkResult {
  boardId: string;
  cards: { cardId: string; fields: string[]; move: RuleRun["move"] }[];
  kind: UndoPayload["kind"];
}

/**
 * Reverts a bulk edit, as far as the cards still show it. The caller checked
 * that the actor can still edit the board named in the payload.
 */
export async function undoBulkEdit(payload: UndoPayload & { board: string }, actorId: string): Promise<UndoBulkResult> {
  const result: UndoBulkResult = { boardId: payload.board, cards: [], kind: payload.kind };
  if (payload.kind === "archive") {
    // Last first: archiving leaves the other cards' positions as they are,
    // so each card goes back to its old place.
    for (const cardId of [...payload.cardIds].reverse()) {
      const card = await prisma.taskCard.findUnique({ where: { id: cardId }, select: { column: { select: { boardId: true } } } });
      if (card?.column.boardId !== payload.board) continue;
      const r = await unarchiveCard(cardId, actorId);
      if (r.changed) result.cards.push({ cardId, fields: ["archived"], move: null });
    }
    return result;
  }
  if (payload.kind === "delete") {
    // Last first, like the archive.
    for (const trashId of [...payload.trashIds].reverse()) {
      const item = await prisma.trashItem.findUnique({ where: { id: trashId } });
      // Restored already, or purged.
      if (!item || item.kind !== "card" || item.boardId !== payload.board) continue;
      await restoreTrashItem(item);
      result.cards.push({ cardId: item.entityId, fields: ["deleted"], move: null });
    }
    return result;
  }
  await prisma.$transaction(
    async (tx) => {
      const cache: BoardContextCache = new Map();
      const now = new Date();
      // In the order they were changed, so moved cards go back to their places.
      for (const c of payload.cards) {
        const env = await loadEnv(tx, c.cardId, now, cache);
        if (!env || env.boardId !== payload.board) continue;
        const reverted = await revertChanges(tx, env, c.changes, actorId);
        if (reverted.fields.length || reverted.move) result.cards.push({ cardId: c.cardId, fields: reverted.fields, move: reverted.move });
      }
    },
    { timeout: 60_000, maxWait: 10_000 }
  );
  return result;
}
