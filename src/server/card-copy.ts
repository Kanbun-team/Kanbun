// Duplicating a card on its board. Server-only, not a "use server" module:
// copy-actions.ts checks access, then sends live updates and notifications.

import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-result";
import { logActivity } from "@/server/activity";
import { watchCard } from "@/server/watchers";
import { runEnterColumnRules, type RuleRun } from "@/server/automations";

export interface CardCopy {
  id: string;
  title: string;
  boardId: string;
  runs: RuleRun[];
}

/**
 * Puts a copy of a card right below it: title, description, priority, cover,
 * deadline, estimate, tags, custom fields, assignees and the checklist with
 * every item open again. Comments, history, attachments, time entries,
 * watchers and blockers belong to the original and stay with it. People who
 * left the board or were deactivated are not assigned again.
 *
 * Like any new card it "enters" its column, so the column's rules run:
 * publish `runs` after the commit.
 */
export async function duplicateCard(tx: Prisma.TransactionClient, cardId: string, actorId: string): Promise<CardCopy> {
  const source = await tx.taskCard.findUnique({
    where: { id: cardId },
    include: {
      column: { select: { id: true, name: true, boardId: true } },
      tags: { select: { tagId: true } },
      assignees: { select: { userId: true } },
      fieldValues: { select: { fieldId: true, value: true } },
      subtasks: { orderBy: { position: "asc" }, select: { title: true, dueDate: true, assigneeId: true } },
    },
  });
  // An archived card is off the board, so there is no place below it.
  if (!source || source.archivedAt) throw new ActionError("notFound");
  const { column } = source;

  const people = new Set(
    (
      await tx.boardMember.findMany({
        where: { boardId: column.boardId, user: { deactivatedAt: null } },
        select: { userId: true },
      })
    ).map((m) => m.userId)
  );
  const assigneeIds = source.assignees.map((a) => a.userId).filter((id) => people.has(id));

  await tx.taskCard.updateMany({
    where: { columnId: column.id, position: { gt: source.position } },
    data: { position: { increment: 1 } },
  });
  const card = await tx.taskCard.create({
    data: {
      columnId: column.id,
      title: source.title,
      description: source.description,
      priority: source.priority,
      coverColor: source.coverColor,
      deadline: source.deadline,
      estimateMinutes: source.estimateMinutes,
      position: source.position + 1,
      createdById: actorId,
      tags: { create: source.tags.map(({ tagId }) => ({ tagId })) },
      assignees: { create: assigneeIds.map((userId) => ({ userId })) },
      fieldValues: { create: source.fieldValues.map(({ fieldId, value }) => ({ fieldId, value })) },
      subtasks: {
        create: source.subtasks.map((s, position) => ({
          title: s.title,
          position,
          dueDate: s.dueDate,
          assigneeId: s.assigneeId && people.has(s.assigneeId) ? s.assigneeId : null,
        })),
      },
    },
    select: { id: true, title: true },
  });
  for (const userId of new Set([actorId, ...assigneeIds])) await watchCard(card.id, userId, tx);
  await tx.taskCardMoveEvent.create({
    data: { cardId: card.id, cardTitle: card.title, boardId: column.boardId, toColumnName: column.name, userId: actorId },
  });
  await logActivity(
    {
      cardId: card.id,
      boardId: column.boardId,
      actorId,
      type: "createdFromCard",
      data: { column: column.name, columnId: column.id, title: source.title },
    },
    tx
  );
  const runs = await runEnterColumnRules(tx, { cardId: card.id, boardId: column.boardId, columnId: column.id, actorId });
  return { id: card.id, title: card.title, boardId: column.boardId, runs };
}
