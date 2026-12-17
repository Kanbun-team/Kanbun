"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser } from "@/auth";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { notify } from "@/lib/notifications";
import { publishBoard, publishBoardList } from "@/lib/realtime";
import { audit } from "@/server/audit";
import { publishRuleRuns, runNotices } from "@/server/automations";
import { canManageBoard, loadBoardAccess, requireInstanceUser } from "@/server/board-access";
import { copyBoard } from "@/server/board-copy";
import { duplicateCard } from "@/server/card-copy";
import { safeAction } from "@/server/safe-action";
import { IMPORT_TX } from "@/server/transfer/import";
import { notifyNewCards, notifySubtaskAssigned } from "@/server/watchers";
import { emitBoardEvent } from "@/server/webhooks";

/** Puts a copy of a card right below it (see duplicateCard). */
export async function duplicateCardAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const cardId = z.string().min(1).parse(formData.get("cardId"));
    const source = await prisma.taskCard.findUnique({
      where: { id: cardId },
      select: { column: { select: { boardId: true } } },
    });
    if (!source) throw new ActionError("notFound");
    await loadBoardAccess(source.column.boardId);

    const copy = await prisma.$transaction((tx) => duplicateCard(tx, cardId, user.id));
    const actor = { id: user.id, name: user.displayName ?? user.username };
    const event = { cardId: copy.id, cardTitle: copy.title, boardId: copy.boardId, actorId: actor.id, actorName: actor.name };
    await notifyNewCards(copy.boardId, [copy], actor);

    // Read back: a rule of the column may have changed who is on the card.
    const people = await prisma.taskCard.findUnique({
      where: { id: copy.id },
      select: {
        assignees: { select: { userId: true } },
        subtasks: { where: { assigneeId: { not: null } }, orderBy: { position: "asc" }, select: { title: true, assigneeId: true } },
      },
    });
    // Everyone hears about the copy once, however many items are theirs.
    const told = new Set([actor.id]);
    for (const { userId } of people?.assignees ?? []) {
      if (told.has(userId)) continue;
      told.add(userId);
      await notify({ ...event, recipientId: userId, type: "assigned" });
    }
    for (const item of people?.subtasks ?? []) {
      if (!item.assigneeId || told.has(item.assigneeId)) continue;
      told.add(item.assigneeId);
      await notifySubtaskAssigned({ ...event, recipientId: item.assigneeId, item: item.title });
    }

    emitBoardEvent(copy.boardId, "card.created", { cardId: copy.id, actorId: user.id });
    await publishRuleRuns(copy.runs);
    revalidatePath(`/tasks/${copy.boardId}`);
    publishBoard(copy.boardId);
    return { cardId: copy.id, automation: runNotices(copy.runs) };
  });
}

/** Makes a new board from this one (see copyBoard) and opens it. */
export async function copyBoardAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    // Guests do not create boards.
    requireInstanceUser(user);
    const data = z
      .object({ boardId: z.string().min(1), name: z.string().trim().min(1).max(120), withCards: z.boolean() })
      .parse({
        boardId: formData.get("boardId"),
        name: formData.get("name"),
        withCards: formData.get("withCards") === "on",
      });
    const access = await loadBoardAccess(data.boardId);
    if (!canManageBoard(access)) throw new ActionError("forbidden");

    const copy = await prisma.$transaction((tx) => copyBoard(tx, { ...data, actorId: user.id }), IMPORT_TX);
    await audit({
      action: "board.copy",
      actor: { id: user.id, name: user.username },
      target: { type: "board", id: copy.boardId, name: data.name },
      details: { from: data.boardId, cards: copy.cards },
    });
    revalidatePath("/tasks");
    publishBoardList();
    redirect(`/tasks/${copy.boardId}`);
  });
}
