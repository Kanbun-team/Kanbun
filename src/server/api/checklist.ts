// REST API: checklist items of a card. Same rules as the card panel: anyone
// who can open the card can read and change its checklist, assignees must be
// active board members. The writes go through src/server/checklist.ts.

import { z } from "zod";
import { prisma } from "@/lib/db-local";
import {
  addChecklistItem,
  changeChecklistItem,
  CHECKLIST_TITLE_MAX,
  deleteChecklistItem,
  isActiveBoardMember,
  loadChecklistItem,
} from "@/server/checklist";
import { ApiError, notFound, type ApiContext } from "./http";
import { access, actorName, deadlineSchema, loadCard } from "./service";
import { checklistItemInclude, checklistItemJson } from "./serialize";

const titleSchema = z.string().trim().min(1).max(CHECKLIST_TITLE_MAX);

const createSchema = z.object({
  title: titleSchema,
  assigneeId: z.string().min(1).nullable().optional(),
  dueDate: deadlineSchema.optional(),
  position: z.number().int().min(0).optional(),
});

const updateSchema = z.object({
  title: titleSchema.optional(),
  done: z.boolean().optional(),
  assigneeId: z.string().min(1).nullable().optional(),
  dueDate: deadlineSchema.optional(),
  position: z.number().int().min(0).optional(),
});

const actor = (ctx: ApiContext) => ({ id: ctx.user.id, name: actorName(ctx) });

async function checkAssignee(boardId: string, assigneeId: string | null | undefined): Promise<void> {
  if (assigneeId && !(await isActiveBoardMember(boardId, assigneeId))) {
    throw new ApiError(422, "validation_failed", "The assignee must be an active member of the board.", {
      assigneeId,
    });
  }
}

async function itemJson(itemId: string) {
  return checklistItemJson(
    await prisma.taskSubtask.findUniqueOrThrow({ where: { id: itemId }, include: checklistItemInclude })
  );
}

/** Items in checklist order. */
export async function listChecklist(ctx: ApiContext, cardId: string) {
  await loadCard(ctx, cardId, "view");
  const items = await prisma.taskSubtask.findMany({
    where: { cardId },
    include: checklistItemInclude,
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
  return { data: items.map(checklistItemJson) };
}

export async function createChecklistItem(ctx: ApiContext, cardId: string, body: unknown) {
  const data = createSchema.parse(body);
  const { card } = await loadCard(ctx, cardId);
  const boardId = card.column.boardId;
  await checkAssignee(boardId, data.assigneeId);
  const id = await addChecklistItem(
    { cardId, boardId, title: data.title, assigneeId: data.assigneeId, dueDate: data.dueDate, position: data.position },
    actor(ctx)
  );
  return itemJson(id);
}

/** An item the token's user can reach: 404 when there is none, 403 without board access. */
async function loadItem(ctx: ApiContext, itemId: string) {
  const item = await loadChecklistItem(itemId);
  if (!item) throw notFound("Checklist item");
  await access(ctx, item.boardId);
  return item;
}

export async function updateChecklistItem(ctx: ApiContext, itemId: string, body: unknown) {
  const data = updateSchema.parse(body);
  const item = await loadItem(ctx, itemId);
  await checkAssignee(item.boardId, data.assigneeId);
  await changeChecklistItem(item, data, actor(ctx));
  return itemJson(item.id);
}

export async function removeChecklistItem(ctx: ApiContext, itemId: string) {
  const item = await loadItem(ctx, itemId);
  await deleteChecklistItem(item, actor(ctx));
}
