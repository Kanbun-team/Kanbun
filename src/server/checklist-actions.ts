"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { loadBoardAccess } from "@/server/board-access";
import { safeAction } from "@/server/safe-action";
import { logActivity } from "@/server/activity";
import { publishBoard } from "@/lib/realtime";
import { emitBoardEvent } from "@/server/webhooks";
import { requireUser } from "@/auth";
import { publishRuleRuns, runEnterColumnRules } from "@/server/automations";
import {
  changeChecklistItem,
  isActiveBoardMember,
  loadChecklistItem,
  type ChecklistActor,
  type LoadedChecklistItem,
} from "@/server/checklist";

// Checklists 2.0: per-item assignee and due date, reordering and turning an
// item into a card of its own. Adding, ticking, renaming and deleting items
// live with the other card actions in tasks-actions.ts. The writes themselves
// are in src/server/checklist.ts, shared with the REST API.

async function loadSubtask(subtaskId: string) {
  const sub = await prisma.taskSubtask.findUnique({
    where: { id: subtaskId },
    select: {
      id: true,
      title: true,
      cardId: true,
      assigneeId: true,
      dueDate: true,
      card: { select: { id: true, position: true, columnId: true, column: { select: { boardId: true, name: true } } } },
    },
  });
  if (!sub) throw new ActionError("notFound");
  const access = await loadBoardAccess(sub.card.column.boardId);
  return { sub, access, boardId: sub.card.column.boardId };
}

function refresh(boardId: string, cardId: string) {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/cards/${cardId}`);
  revalidatePath("/tasks/me");
  publishBoard(boardId);
}

/** A checklist item the signed-in user may change, and the user as its actor. */
async function itemAndActor(subtaskId: string): Promise<{ item: LoadedChecklistItem; actor: ChecklistActor }> {
  const item = await loadChecklistItem(subtaskId);
  if (!item) throw new ActionError("notFound");
  await loadBoardAccess(item.boardId);
  const user = await requireUser();
  return { item, actor: { id: user.id, name: user.displayName ?? user.username } };
}

const assigneeSchema = z.object({ subtaskId: z.string().min(1), userId: z.string().min(1).nullable() });

/** Assign a checklist item to a board member, or clear it (userId null). */
export async function setSubtaskAssigneeAction(input: { subtaskId: string; userId: string | null }) {
  return safeAction(async () => {
    const data = assigneeSchema.parse(input);
    const { item, actor } = await itemAndActor(data.subtaskId);
    // Only board members, so an item cannot be used to reach arbitrary users.
    if (data.userId && !(await isActiveBoardMember(item.boardId, data.userId))) throw new ActionError("forbidden");
    await changeChecklistItem(item, { assigneeId: data.userId }, actor);
  });
}

const dueSchema = z.object({
  subtaskId: z.string().min(1),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});

/** Due date as a calendar date "YYYY-MM-DD" (stored as UTC midnight), or null. */
export async function setSubtaskDueAction(input: { subtaskId: string; dueDate: string | null }) {
  return safeAction(async () => {
    const data = dueSchema.parse(input);
    const due = data.dueDate ? new Date(`${data.dueDate}T00:00:00.000Z`) : null;
    if (due && Number.isNaN(due.getTime())) throw new ActionError("invalid");
    const { item, actor } = await itemAndActor(data.subtaskId);
    await changeChecklistItem(item, { dueDate: due }, actor);
  });
}

const moveSchema = z.object({ subtaskId: z.string().min(1), position: z.number().int().min(0) });

/** Move an item to `position` (0-based) in its checklist. */
export async function moveSubtaskAction(input: { subtaskId: string; position: number }) {
  return safeAction(async () => {
    const data = moveSchema.parse(input);
    const { item, actor } = await itemAndActor(data.subtaskId);
    await changeChecklistItem(item, { position: data.position }, actor);
  });
}

/**
 * Turns a checklist item into a card right below its parent, in the same
 * column, keeping the title, the assignee (if still a member) and the due
 * date as the deadline. The item is removed from the checklist.
 */
export async function convertSubtaskToCardAction(subtaskId: string) {
  return safeAction(async () => {
    const { sub, access, boardId } = await loadSubtask(z.string().min(1).parse(subtaskId));
    const assigneeId = sub.assigneeId && (await isActiveBoardMember(boardId, sub.assigneeId)) ? sub.assigneeId : null;
    const parent = sub.card;
    const card = await prisma.$transaction(async (tx) => {
      await tx.taskCard.updateMany({
        where: { columnId: parent.columnId, position: { gt: parent.position } },
        data: { position: { increment: 1 } },
      });
      const created = await tx.taskCard.create({
        data: {
          columnId: parent.columnId,
          title: sub.title,
          position: parent.position + 1,
          deadline: sub.dueDate,
          createdById: access.userId,
          assignees: assigneeId ? { create: [{ userId: assigneeId }] } : undefined,
        },
        select: { id: true, title: true },
      });
      await tx.taskCardMoveEvent.create({
        data: {
          cardId: created.id,
          cardTitle: created.title,
          boardId,
          toColumnName: parent.column.name,
          userId: access.userId,
        },
      });
      await tx.taskSubtask.delete({ where: { id: sub.id } });
      await logActivity(
        [
          { cardId: created.id, boardId, actorId: access.userId, type: "created", data: { column: parent.column.name, columnId: parent.columnId } },
          { cardId: parent.id, boardId, actorId: access.userId, type: "subtaskConverted", data: { title: sub.title } },
        ],
        tx
      );
      // A new card in the parent's column: that column's rules run.
      const runs = await runEnterColumnRules(tx, { cardId: created.id, boardId, columnId: parent.columnId, actorId: access.userId });
      return { ...created, runs };
    });
    refresh(boardId, parent.id);
    emitBoardEvent(boardId, "card.created", { cardId: card.id, actorId: access.userId });
    await publishRuleRuns(card.runs);
    return { cardId: card.id, boardId };
  });
}
