"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { publishBoard } from "@/lib/realtime";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { logActivity } from "@/server/activity";
import { changedFields, emitBoardEvent } from "@/server/webhooks";
import { applyFieldChanges, cardFieldValues, FieldValueError, loadBoardFields, planFieldChanges } from "@/server/custom-fields";
import { createFieldDef, deleteFieldDef, updateFieldDef } from "@/server/custom-field-defs";
import { cleanOptionNames, FIELD_NAME_MAX, FIELD_OPTION_MAX, FIELD_TYPES, parseFieldOptions } from "@/lib/custom-fields";

// Custom fields (docs/CUSTOM_FIELDS.md). Board owners and admins manage the
// definitions in board settings; anyone who can edit cards on the board
// (owners, members, admins, not observers) sets a card's values. Definitions
// are written by src/server/custom-field-defs.ts, shared with the REST API.

async function manageField(fieldId: string) {
  const field = await prisma.boardCustomField.findUnique({ where: { id: fieldId } });
  if (!field) throw new ActionError("notFound");
  const access = await loadBoardAccess(field.boardId);
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  return field;
}

const actorOf = (user: { id: string; username: string }) => ({ id: user.id, name: user.username });

const nameSchema = z.string().trim().min(1).max(FIELD_NAME_MAX);

/** One option name per line, from a textarea. */
const lines = (raw: FormDataEntryValue | null) => String(raw ?? "").split(/\r?\n/);

const createSchema = z.object({
  boardId: z.string().min(1),
  name: nameSchema,
  type: z.enum(FIELD_TYPES),
});

export async function createCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = createSchema.parse({
      boardId: formData.get("boardId"),
      name: formData.get("name"),
      type: formData.get("type"),
    });
    const access = await loadBoardAccess(data.boardId);
    if (!canManageBoard(access)) throw new ActionError("forbidden");
    const field = await createFieldDef(
      data.boardId,
      { name: data.name, type: data.type, options: data.type === "dropdown" ? lines(formData.get("options")) : [] },
      actorOf(user)
    );
    return { id: field.id };
  });
}

const updateSchema = z.object({ fieldId: z.string().min(1), name: nameSchema });

/**
 * Renames a field and, for dropdowns, renames, removes and adds options.
 * Existing options come as `option:<id>` inputs (emptied = removed: cards
 * with that option lose the value); new ones as lines of `newOptions`. The
 * type can not change: values would not survive it.
 */
export async function updateCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = updateSchema.parse({ fieldId: formData.get("fieldId"), name: formData.get("name") });
    const field = await manageField(data.fieldId);

    let options: { id?: string; name: string }[] | undefined;
    if (field.type === "dropdown") {
      options = [];
      const seen = new Set<string>();
      for (const option of parseFieldOptions(field.options)) {
        const raw = formData.get(`option:${option.id}`);
        // Not sent at all: leave the option as it is. Emptied or a duplicate: removed.
        const name = raw === null ? option.name : String(raw).trim().slice(0, FIELD_OPTION_MAX);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        options.push({ id: option.id, name });
      }
      for (const name of cleanOptionNames(lines(formData.get("newOptions")))) {
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        options.push({ name });
      }
    }
    await updateFieldDef(field, { name: data.name, options }, actorOf(user));
  });
}

const moveSchema = z.object({ fieldId: z.string().min(1), direction: z.enum(["up", "down"]) });

export async function moveCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = moveSchema.parse({ fieldId: formData.get("fieldId"), direction: formData.get("direction") });
    const field = await manageField(data.fieldId);
    const ids = (
      await prisma.boardCustomField.findMany({
        where: { boardId: field.boardId },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true },
      })
    ).map((f) => f.id);
    const to = ids.indexOf(field.id) + (data.direction === "up" ? -1 : 1);
    if (to < 0 || to >= ids.length) return;
    await updateFieldDef(field, { position: to }, actorOf(user));
  });
}

const showSchema = z.object({ fieldId: z.string().min(1), showOnCard: z.enum(["true", "false"]) });

/**
 * Shows or hides a field on the card face (the board, share links and the
 * offline view). Board owners and admins only, like the other field
 * settings: it also decides what a share link shows.
 */
export async function setCustomFieldShowOnCardAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const data = showSchema.parse({ fieldId: formData.get("fieldId"), showOnCard: formData.get("showOnCard") });
    const field = await manageField(data.fieldId);
    await updateFieldDef(field, { showOnCard: data.showOnCard === "true" }, actorOf(user));
  });
}

export async function deleteCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const field = await manageField(String(formData.get("fieldId") ?? ""));
    await deleteFieldDef(field, actorOf(user));
  });
}

const valueSchema = z.object({
  cardId: z.string().min(1),
  fieldId: z.string().min(1),
  value: z.string().max(2000),
});

/** Sets (or, with an empty value, clears) one custom field of a card. */
export async function setCardFieldValueAction(formData: FormData) {
  return safeAction(async () => {
    const data = valueSchema.parse({
      cardId: formData.get("cardId"),
      fieldId: formData.get("fieldId"),
      value: formData.get("value") ?? "",
    });
    const card = await prisma.taskCard.findUnique({
      where: { id: data.cardId },
      select: { column: { select: { boardId: true } } },
    });
    if (!card) throw new ActionError("notFound");
    const boardId = card.column.boardId;
    // "edit": observers can see the values but not change them.
    const access = await loadBoardAccess(boardId);
    const fields = await loadBoardFields(boardId);
    let changes;
    try {
      changes = planFieldChanges(fields, await cardFieldValues(data.cardId), { [data.fieldId]: data.value });
    } catch (err) {
      if (err instanceof FieldValueError) throw new ActionError("invalid");
      throw err;
    }
    if (changes.length === 0) return;
    const activity = await prisma.$transaction(async (tx) => {
      const entries = await applyFieldChanges(tx, { cardId: data.cardId, boardId, actorId: access.userId }, changes);
      await tx.taskCard.update({ where: { id: data.cardId }, data: { updatedAt: new Date() } });
      await logActivity(entries, tx);
      return entries;
    });
    revalidatePath(`/tasks/${boardId}`);
    revalidatePath(`/tasks/${boardId}/cards/${data.cardId}`);
    publishBoard(boardId);
    emitBoardEvent(boardId, "card.updated", { cardId: data.cardId, actorId: access.userId, extra: { changes: changedFields(activity) } });
  });
}
