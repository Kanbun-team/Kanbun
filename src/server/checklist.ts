// Checklist items (TaskSubtask): the writes shared by the card panel's server
// actions (tasks-actions.ts, checklist-actions.ts) and the REST API, so both
// leave the same card history, notifications, live updates and webhooks.
// Callers check board access (and that an assignee is a board member) first.

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { publishBoard } from "@/lib/realtime";
import { logActivity } from "@/server/activity";
import { notifySubtaskAssigned } from "@/server/watchers";
import { emitBoardEvent } from "@/server/webhooks";

export const CHECKLIST_TITLE_MAX = 200;

export interface ChecklistActor {
  id: string;
  name: string;
}

type Tx = Prisma.TransactionClient;

/** An item with what the writes need: its card, the card's title and board. */
export async function loadChecklistItem(itemId: string) {
  const item = await prisma.taskSubtask.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      cardId: true,
      title: true,
      done: true,
      position: true,
      assigneeId: true,
      dueDate: true,
      card: { select: { title: true, column: { select: { boardId: true } } } },
    },
  });
  return item ? { ...item, boardId: item.card.column.boardId } : null;
}

export type LoadedChecklistItem = NonNullable<Awaited<ReturnType<typeof loadChecklistItem>>>;

/** An assignee must be an active member of the board. */
export async function isActiveBoardMember(boardId: string, userId: string): Promise<boolean> {
  const member = await prisma.boardMember.findUnique({
    where: { boardId_userId: { boardId, userId } },
    select: { user: { select: { deactivatedAt: true } } },
  });
  return !!member && !member.user.deactivatedAt;
}

function refresh(boardId: string, cardId: string): void {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/cards/${cardId}`);
  revalidatePath("/tasks/me");
  publishBoard(boardId);
}

function emitChanged(boardId: string, cardId: string, actorId: string): void {
  emitBoardEvent(boardId, "card.updated", { cardId, actorId, extra: { changes: ["checklist"] } });
}

/**
 * Puts `itemId` at `position` (0-based index, clamped) and renumbers the
 * checklist. Returns false when the item was already there (stored positions
 * can have gaps, so this compares the order, not the number).
 */
async function placeItem(tx: Tx, cardId: string, itemId: string, position: number): Promise<boolean> {
  const items = await tx.taskSubtask.findMany({
    where: { cardId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, position: true },
  });
  const ids = items.map((i) => i.id).filter((id) => id !== itemId);
  const at = Math.max(0, Math.min(position, ids.length));
  const order = [...ids.slice(0, at), itemId, ...ids.slice(at)];
  if (order.every((id, idx) => items[idx]?.id === id)) return false;
  await Promise.all(order.map((id, idx) => tx.taskSubtask.update({ where: { id }, data: { position: idx } })));
  return true;
}

async function notifyAssigned(
  item: { title: string; cardId: string },
  cardTitle: string,
  boardId: string,
  assigneeId: string,
  actor: ChecklistActor
): Promise<void> {
  // Never to the person assigning themselves (dispatch skips the actor).
  await notifySubtaskAssigned({
    recipientId: assigneeId,
    item: item.title,
    cardId: item.cardId,
    cardTitle,
    boardId,
    actorId: actor.id,
    actorName: actor.name,
  });
}

export interface NewChecklistItem {
  cardId: string;
  boardId: string;
  title: string;
  assigneeId?: string | null;
  /** UTC midnight of the due date. */
  dueDate?: Date | null;
  /** 0-based; the end of the checklist when left out. */
  position?: number;
}

/** Adds an item (at the end, or at `position`) and returns its id. */
export async function addChecklistItem(input: NewChecklistItem, actor: ChecklistActor): Promise<string> {
  const title = input.title.trim().slice(0, CHECKLIST_TITLE_MAX);
  const item = await prisma.$transaction(async (tx) => {
    const last = await tx.taskSubtask.findFirst({
      where: { cardId: input.cardId },
      orderBy: { position: "desc" },
      select: { position: true },
    });
    const created = await tx.taskSubtask.create({
      data: {
        cardId: input.cardId,
        title,
        position: (last?.position ?? -1) + 1,
        assigneeId: input.assigneeId ?? null,
        dueDate: input.dueDate ?? null,
      },
      select: { id: true, title: true, cardId: true },
    });
    if (input.position !== undefined) await placeItem(tx, input.cardId, created.id, input.position);
    return created;
  });
  if (input.assigneeId) {
    const card = await prisma.taskCard.findUnique({ where: { id: input.cardId }, select: { title: true } });
    await notifyAssigned(item, card?.title ?? "", input.boardId, input.assigneeId, actor);
  }
  refresh(input.boardId, input.cardId);
  emitChanged(input.boardId, input.cardId, actor.id);
  return item.id;
}

export interface ChecklistItemChange {
  title?: string;
  done?: boolean;
  assigneeId?: string | null;
  dueDate?: Date | null;
  position?: number;
}

/**
 * Applies the fields that differ from the item. Ticking records "completed
 * <item>" in the card history, like the checkbox. Returns whether anything
 * changed; nothing is published or sent when not.
 */
export async function changeChecklistItem(
  item: LoadedChecklistItem,
  change: ChecklistItemChange,
  actor: ChecklistActor
): Promise<boolean> {
  const data: Prisma.TaskSubtaskUncheckedUpdateInput = {};
  const title = change.title?.trim().slice(0, CHECKLIST_TITLE_MAX);
  if (title && title !== item.title) data.title = title;
  if (change.done !== undefined && change.done !== item.done) {
    data.done = change.done;
    data.completedAt = change.done ? new Date() : null;
    data.completedById = change.done ? actor.id : null;
  }
  if (change.assigneeId !== undefined && change.assigneeId !== item.assigneeId) data.assigneeId = change.assigneeId;
  if (change.dueDate !== undefined && (change.dueDate?.getTime() ?? null) !== (item.dueDate?.getTime() ?? null)) {
    data.dueDate = change.dueDate;
  }
  if (!Object.keys(data).length && change.position === undefined) return false;

  const moved = await prisma.$transaction(async (tx) => {
    if (Object.keys(data).length) await tx.taskSubtask.update({ where: { id: item.id }, data });
    const moved = change.position !== undefined && (await placeItem(tx, item.cardId, item.id, change.position));
    if (data.done === true) {
      await logActivity(
        {
          cardId: item.cardId,
          boardId: item.boardId,
          actorId: actor.id,
          type: "subtaskDone",
          data: { title: (data.title as string | undefined) ?? item.title },
        },
        tx
      );
    }
    return moved;
  });
  if (!Object.keys(data).length && !moved) return false;
  if (typeof data.assigneeId === "string") {
    await notifyAssigned(
      { title: (data.title as string | undefined) ?? item.title, cardId: item.cardId },
      item.card.title,
      item.boardId,
      data.assigneeId,
      actor
    );
  }
  refresh(item.boardId, item.cardId);
  emitChanged(item.boardId, item.cardId, actor.id);
  return true;
}

export async function deleteChecklistItem(item: LoadedChecklistItem, actor: ChecklistActor): Promise<void> {
  await prisma.taskSubtask.delete({ where: { id: item.id } });
  refresh(item.boardId, item.cardId);
  emitChanged(item.boardId, item.cardId, actor.id);
}
