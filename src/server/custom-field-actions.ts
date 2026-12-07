"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { requireUser } from "@/auth";
import { safeAction } from "@/server/safe-action";
import { ActionError } from "@/lib/action-result";
import { audit } from "@/server/audit";
import { publishBoard } from "@/lib/realtime";
import { canManageBoard, loadBoardAccess } from "@/server/board-access";
import { logActivity } from "@/server/activity";
import { changedFields, emitBoardEvent } from "@/server/webhooks";
import { applyFieldChanges, cardFieldValues, FieldValueError, loadBoardFields, planFieldChanges } from "@/server/custom-fields";
import {
  cleanOptionNames,
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  FIELD_TYPES,
  MAX_FIELD_OPTIONS,
  MAX_FIELDS_PER_BOARD,
  newOptionId,
  parseFieldOptions,
  type FieldOption,
} from "@/lib/custom-fields";

// Custom fields (docs/CUSTOM_FIELDS.md). Board owners and admins manage the
// definitions in board settings; anyone who can edit cards on the board
// (owners, members, admins, not observers) sets a card's values.

function refresh(boardId: string) {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/settings`);
  publishBoard(boardId);
}

async function manageField(fieldId: string) {
  const field = await prisma.boardCustomField.findUnique({ where: { id: fieldId } });
  if (!field) throw new ActionError("notFound");
  const access = await loadBoardAccess(field.boardId);
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  return field;
}

const nameSchema = z.string().trim().min(1).max(FIELD_NAME_MAX);

async function requireUniqueName(boardId: string, name: string, exceptId?: string) {
  const others = await prisma.boardCustomField.findMany({
    where: { boardId, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { name: true },
  });
  if (others.some((o) => o.name.toLowerCase() === name.toLowerCase())) throw new ActionError("fieldExists");
}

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
    const count = await prisma.boardCustomField.count({ where: { boardId: data.boardId } });
    if (count >= MAX_FIELDS_PER_BOARD) throw new ActionError("limitReached");
    await requireUniqueName(data.boardId, data.name);

    let options: FieldOption[] = [];
    if (data.type === "dropdown") {
      const names = cleanOptionNames(lines(formData.get("options")));
      if (names.length === 0 || names.length > MAX_FIELD_OPTIONS) throw new ActionError("invalid");
      const ids: string[] = [];
      options = names.map((name) => {
        const id = newOptionId(ids);
        ids.push(id);
        return { id, name };
      });
    }
    const last = await prisma.boardCustomField.findFirst({
      where: { boardId: data.boardId },
      orderBy: { position: "desc" },
      select: { position: true },
    });
    const field = await prisma.boardCustomField.create({
      data: {
        boardId: data.boardId,
        name: data.name,
        type: data.type,
        options: JSON.stringify(options),
        position: (last?.position ?? -1) + 1,
      },
    });
    await audit({
      action: "customField.create",
      actor: { id: user.id, name: user.username },
      target: { type: "customField", id: field.id, name: field.name },
      details: { boardId: data.boardId, type: field.type },
    });
    refresh(data.boardId);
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
    await requireUniqueName(field.boardId, data.name, field.id);

    let options = parseFieldOptions(field.options);
    const removed: string[] = [];
    if (field.type === "dropdown") {
      const kept: FieldOption[] = [];
      const seen = new Set<string>();
      for (const option of options) {
        const raw = formData.get(`option:${option.id}`);
        // Not sent at all: leave the option as it is.
        const name = raw === null ? option.name : String(raw).trim().slice(0, FIELD_OPTION_MAX);
        if (!name || seen.has(name.toLowerCase())) {
          removed.push(option.id);
          continue;
        }
        seen.add(name.toLowerCase());
        kept.push({ id: option.id, name });
      }
      const ids = kept.map((o) => o.id).concat(removed);
      for (const name of cleanOptionNames(lines(formData.get("newOptions")))) {
        if (seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        const id = newOptionId(ids);
        ids.push(id);
        kept.push({ id, name });
      }
      if (kept.length === 0 || kept.length > MAX_FIELD_OPTIONS) throw new ActionError("invalid");
      options = kept;
    }

    await prisma.$transaction(async (tx) => {
      await tx.boardCustomField.update({
        where: { id: field.id },
        data: { name: data.name, options: JSON.stringify(options) },
      });
      // A removed option takes its values with it, like a deleted field.
      if (removed.length) await tx.cardFieldValue.deleteMany({ where: { fieldId: field.id, value: { in: removed } } });
    });
    await audit({
      action: "customField.update",
      actor: { id: user.id, name: user.username },
      target: { type: "customField", id: field.id, name: data.name },
      details: { boardId: field.boardId, ...(field.name !== data.name ? { from: field.name } : {}), removedOptions: removed.length },
    });
    refresh(field.boardId);
  });
}

const moveSchema = z.object({ fieldId: z.string().min(1), direction: z.enum(["up", "down"]) });

export async function moveCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const data = moveSchema.parse({ fieldId: formData.get("fieldId"), direction: formData.get("direction") });
    const field = await manageField(data.fieldId);
    const all = await prisma.boardCustomField.findMany({
      where: { boardId: field.boardId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    const ids = all.map((f) => f.id);
    const from = ids.indexOf(field.id);
    const to = data.direction === "up" ? from - 1 : from + 1;
    if (to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to], ids[from]];
    await prisma.$transaction(ids.map((id, position) => prisma.boardCustomField.update({ where: { id }, data: { position } })));
    refresh(field.boardId);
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
    const showOnCard = data.showOnCard === "true";
    if (field.showOnCard === showOnCard) return;
    await prisma.boardCustomField.update({ where: { id: field.id }, data: { showOnCard } });
    await audit({
      action: "customField.update",
      actor: { id: user.id, name: user.username },
      target: { type: "customField", id: field.id, name: field.name },
      details: { boardId: field.boardId, showOnCard },
    });
    refresh(field.boardId);
  });
}

export async function deleteCustomFieldAction(formData: FormData) {
  return safeAction(async () => {
    const user = await requireUser();
    const field = await manageField(String(formData.get("fieldId") ?? ""));
    const values = await prisma.cardFieldValue.count({ where: { fieldId: field.id } });
    // Values go with it (onDelete: Cascade).
    await prisma.boardCustomField.delete({ where: { id: field.id } });
    await audit({
      action: "customField.delete",
      actor: { id: user.id, name: user.username },
      target: { type: "customField", id: field.id, name: field.name },
      details: { boardId: field.boardId, type: field.type, values },
    });
    refresh(field.boardId);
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
