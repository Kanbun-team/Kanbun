// Copying a board. Server-only, not a "use server" module: copy-actions.ts
// checks access first.
//
// Rows are copied id by id, not through the export format: that one refers to
// columns, tags and fields by name, and a board may have two of the same name.

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { ActionError } from "@/lib/action-result";
import { parseActions, type AutomationAction } from "@/lib/automations";
import { parseStringArray } from "@/lib/card-templates";
import { logActivity } from "@/server/activity";

/** Rows per insert: SQLite limits the bound parameters of a statement. */
const CHUNK = 500;

async function inChunks<T>(rows: T[], write: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) await write(rows.slice(i, i + CHUNK));
}

/** A new id for every row, by its old one. */
const newIds = (rows: { id: string }[]) => new Map(rows.map((r) => [r.id, randomUUID() as string]));

/**
 * Makes a new board with the same columns, tags, custom fields, card
 * templates and automation rules, owned by `actorId`, who is the only person
 * on it. With `withCards` the cards on the board come along (not the archived
 * ones): checklists as they are, tags, custom fields, estimates and the
 * blockers between them. Because nobody else is on the new board, only
 * `actorId` stays assigned, and a rule that only assigned others is left out.
 *
 * Never copied: comments, history, attachments, time entries, repeating
 * schedules, and anything that sends data out or holds a secret (webhooks,
 * chat notifications, mailboxes, email addresses, share links, calendar
 * feeds, SCIM group links).
 */
export async function copyBoard(
  tx: Prisma.TransactionClient,
  input: { boardId: string; name: string; withCards: boolean; actorId: string }
): Promise<{ boardId: string; cards: number }> {
  const { actorId } = input;
  const source = await tx.board.findUnique({
    where: { id: input.boardId },
    include: {
      columns: { orderBy: { position: "asc" } },
      tags: { orderBy: { position: "asc" } },
      customFields: { orderBy: [{ position: "asc" }, { createdAt: "asc" }] },
      cardTemplates: true,
      automationRules: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!source) throw new ActionError("notFound");

  const last = await tx.board.findFirst({
    where: { categoryId: source.categoryId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  const { id: boardId } = await tx.board.create({
    data: {
      name: input.name,
      description: source.description,
      color: source.color,
      categoryId: source.categoryId,
      autoArchiveAfterDays: source.autoArchiveAfterDays,
      position: (last?.position ?? -1) + 1,
      createdById: actorId,
      members: { create: { userId: actorId, role: "owner" } },
    },
    select: { id: true },
  });

  const columnIds = newIds(source.columns);
  const tagIds = newIds(source.tags);
  const fieldIds = newIds(source.customFields);
  await tx.boardColumn.createMany({
    data: source.columns.map((c) => ({
      id: columnIds.get(c.id)!,
      boardId,
      name: c.name,
      position: c.position,
      wipLimit: c.wipLimit,
    })),
  });
  await tx.boardTag.createMany({
    data: source.tags.map((tag) => ({ id: tagIds.get(tag.id)!, boardId, name: tag.name, color: tag.color, position: tag.position })),
  });
  await tx.boardCustomField.createMany({
    data: source.customFields.map((f, position) => ({
      id: fieldIds.get(f.id)!,
      boardId,
      name: f.name,
      type: f.type,
      // Option ids only have to be unique in their field, so values still fit.
      options: f.options,
      position,
      showOnCard: f.showOnCard,
    })),
  });
  await tx.cardTemplate.createMany({
    data: source.cardTemplates.map((tpl) => ({
      boardId,
      name: tpl.name,
      title: tpl.title,
      description: tpl.description,
      priority: tpl.priority,
      tagIds: JSON.stringify(parseStringArray(tpl.tagIds).flatMap((id) => tagIds.get(id) ?? [])),
      checklist: tpl.checklist,
      createdById: actorId,
    })),
  });

  const copyAction = (a: AutomationAction): AutomationAction[] => {
    switch (a.type) {
      case "assign":
        return a.userIds.includes(actorId) ? [{ ...a, userIds: [actorId] }] : [];
      case "addTag":
      case "removeTag": {
        const tagId = tagIds.get(a.tagId);
        return tagId ? [{ ...a, tagId }] : [];
      }
      case "moveToColumn": {
        const columnId = columnIds.get(a.columnId);
        return columnId ? [{ ...a, columnId }] : [];
      }
      default:
        return [a];
    }
  };
  // One by one, so createdAt keeps their order (rules run in it).
  for (const rule of source.automationRules) {
    const columnId = rule.columnId ? columnIds.get(rule.columnId) : null;
    const actions = parseActions(rule.actions).flatMap(copyAction);
    if (columnId === undefined || actions.length === 0) continue;
    await tx.automationRule.create({
      data: {
        boardId,
        name: rule.name,
        trigger: rule.trigger,
        columnId,
        actions: JSON.stringify(actions),
        enabled: rule.enabled,
        createdById: actorId,
      },
    });
  }

  if (!input.withCards) return { boardId, cards: 0 };

  const cards = await tx.taskCard.findMany({
    where: { column: { boardId: source.id }, archivedAt: null },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    include: {
      tags: { select: { tagId: true } },
      assignees: { where: { userId: actorId }, select: { userId: true } },
      fieldValues: { select: { fieldId: true, value: true } },
      subtasks: { orderBy: { position: "asc" } },
      blocking: { select: { blockedId: true } },
    },
  });
  const cardIds = newIds(cards);
  const columnName = new Map(source.columns.map((c) => [c.id, c.name]));
  const mine = (userId: string | null) => (userId === actorId ? actorId : null);

  await inChunks(
    cards.map((c) => ({
      id: cardIds.get(c.id)!,
      columnId: columnIds.get(c.columnId)!,
      title: c.title,
      description: c.description,
      position: c.position,
      priority: c.priority,
      coverColor: c.coverColor,
      deadline: c.deadline,
      estimateMinutes: c.estimateMinutes,
      createdById: actorId,
    })),
    (data) => tx.taskCard.createMany({ data })
  );
  await inChunks(
    cards.flatMap((c) => c.tags.map((tg) => ({ cardId: cardIds.get(c.id)!, tagId: tagIds.get(tg.tagId)! }))),
    (data) => tx.taskCardTag.createMany({ data })
  );
  await inChunks(
    cards.flatMap((c) => c.assignees.map((a) => ({ cardId: cardIds.get(c.id)!, userId: a.userId }))),
    (data) => tx.taskCardAssignee.createMany({ data })
  );
  await inChunks(
    cards.flatMap((c) =>
      c.fieldValues.map((v) => ({ cardId: cardIds.get(c.id)!, fieldId: fieldIds.get(v.fieldId)!, value: v.value }))
    ),
    (data) => tx.cardFieldValue.createMany({ data })
  );
  await inChunks(
    cards.flatMap((c) =>
      c.subtasks.map((s) => ({
        cardId: cardIds.get(c.id)!,
        title: s.title,
        done: s.done,
        position: s.position,
        completedAt: s.completedAt,
        completedById: mine(s.completedById),
        assigneeId: mine(s.assigneeId),
        dueDate: s.dueDate,
      }))
    ),
    (data) => tx.taskSubtask.createMany({ data })
  );
  // Only between cards that came along: a card can be blocked by an archived
  // one or by one on another board.
  await inChunks(
    cards.flatMap((c) =>
      c.blocking.flatMap(({ blockedId }) => {
        const blocked = cardIds.get(blockedId);
        return blocked ? [{ blockerId: cardIds.get(c.id)!, blockedId: blocked, createdById: actorId }] : [];
      })
    ),
    (data) => tx.taskBlock.createMany({ data })
  );
  await inChunks(cards, (chunk) =>
    logActivity(
      chunk.map((c) => ({
        cardId: cardIds.get(c.id)!,
        boardId,
        actorId,
        type: "created" as const,
        data: { column: columnName.get(c.columnId) ?? "", columnId: columnIds.get(c.columnId)! },
      })),
      tx
    )
  );
  return { boardId, cards: cards.length };
}
