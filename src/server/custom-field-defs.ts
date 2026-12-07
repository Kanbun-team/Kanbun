// Writing custom field definitions (docs/CUSTOM_FIELDS.md): create, rename,
// change dropdown options, show on card, reorder and delete. Board settings
// (src/server/custom-field-actions.ts) and the REST API
// (src/server/api/custom-fields.ts) both go through these, so the rules and
// the audit log are the same everywhere. Access checks are the caller's job:
// only board owners and admins manage fields (never guests, never share links).

import type { BoardCustomField } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { publishBoard } from "@/lib/realtime";
import { audit } from "@/server/audit";
import {
  cleanOptionNames,
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  MAX_FIELD_OPTIONS,
  MAX_FIELDS_PER_BOARD,
  newOptionId,
  parseFieldOptions,
  type FieldOption,
  type FieldType,
} from "@/lib/custom-fields";

export interface FieldActor {
  id: string;
  name: string;
}

/** Added to every audit entry's details, e.g. { via: "api", tokenId }. */
type AuditExtra = Record<string, unknown>;

export function refreshFieldPages(boardId: string): void {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/settings`);
  publishBoard(boardId);
}

/** A trimmed field name, or "invalid". */
function cleanName(raw: string): string {
  const name = raw.replace(/\s+/g, " ").trim();
  if (!name || name.length > FIELD_NAME_MAX) throw new ActionError("invalid");
  return name;
}

/** Another field of the board with this name, ignoring case. */
export async function findFieldByName(boardId: string, name: string, exceptId?: string) {
  const others = await prisma.boardCustomField.findMany({
    where: { boardId, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true, name: true },
  });
  return others.find((o) => o.name.toLowerCase() === name.toLowerCase()) ?? null;
}

async function requireUniqueName(boardId: string, name: string, exceptId?: string) {
  if (await findFieldByName(boardId, name, exceptId)) throw new ActionError("fieldExists");
}

export interface FieldCreateInput {
  name: string;
  type: FieldType;
  /** Option names, for dropdowns (1 to MAX_FIELD_OPTIONS after cleaning). */
  options?: string[];
  showOnCard?: boolean;
}

/** Adds a field at the end of the board's fields. Throws limitReached, fieldExists or invalid. */
export async function createFieldDef(
  boardId: string,
  input: FieldCreateInput,
  actor: FieldActor,
  extra: AuditExtra = {}
): Promise<BoardCustomField> {
  const name = cleanName(input.name);
  const count = await prisma.boardCustomField.count({ where: { boardId } });
  if (count >= MAX_FIELDS_PER_BOARD) throw new ActionError("limitReached");
  await requireUniqueName(boardId, name);

  let options: FieldOption[] = [];
  if (input.type === "dropdown") {
    const names = cleanOptionNames(input.options ?? []);
    if (names.length === 0 || names.length > MAX_FIELD_OPTIONS) throw new ActionError("invalid");
    const ids: string[] = [];
    options = names.map((n) => {
      const id = newOptionId(ids);
      ids.push(id);
      return { id, name: n };
    });
  }
  const last = await prisma.boardCustomField.findFirst({
    where: { boardId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  const field = await prisma.boardCustomField.create({
    data: {
      boardId,
      name,
      type: input.type,
      options: JSON.stringify(options),
      position: (last?.position ?? -1) + 1,
      showOnCard: input.showOnCard === true,
    },
  });
  await audit({
    action: "customField.create",
    actor,
    target: { type: "customField", id: field.id, name: field.name },
    details: { boardId, type: field.type, ...(field.showOnCard ? { showOnCard: true } : {}), ...extra },
  });
  refreshFieldPages(boardId);
  return field;
}

export interface FieldUpdateInput {
  name?: string;
  /**
   * The dropdown's options after the change, in order: an entry with the id
   * of an existing option renames it in place (values keep it), one without
   * an id is a new option, and existing options left out are removed (cards
   * with them lose the value). Names must be non-empty and unique ignoring case.
   */
  options?: { id?: string | null; name: string }[];
  showOnCard?: boolean;
  /** The field's place among the board's fields, from 0 (clamped). */
  position?: number;
}

/**
 * Changes a field. Its type can not change (values would not survive it).
 * Records one `customField.update` audit entry with what changed; a call
 * that changes nothing writes nothing.
 */
export async function updateFieldDef(
  field: BoardCustomField,
  input: FieldUpdateInput,
  actor: FieldActor,
  extra: AuditExtra = {}
): Promise<BoardCustomField> {
  const details: Record<string, unknown> = { boardId: field.boardId };
  let changed = false;

  const name = input.name === undefined ? field.name : cleanName(input.name);
  if (name !== field.name) {
    await requireUniqueName(field.boardId, name, field.id);
    details.from = field.name;
    changed = true;
  }

  const current = parseFieldOptions(field.options);
  let options = current;
  const removed: string[] = [];
  if (input.options !== undefined) {
    if (field.type !== "dropdown") throw new ActionError("invalid");
    const known = new Map(current.map((o) => [o.id, o]));
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const next: FieldOption[] = [];
    const taken = current.map((o) => o.id);
    let added = 0;
    for (const entry of input.options) {
      const optionName = entry.name.trim().slice(0, FIELD_OPTION_MAX).trim();
      const key = optionName.toLowerCase();
      if (!optionName || seenNames.has(key)) throw new ActionError("invalid");
      seenNames.add(key);
      if (entry.id) {
        if (!known.has(entry.id) || seenIds.has(entry.id)) throw new ActionError("invalid");
        seenIds.add(entry.id);
        next.push({ id: entry.id, name: optionName });
      } else {
        const id = newOptionId(taken);
        taken.push(id);
        next.push({ id, name: optionName });
        added += 1;
      }
    }
    if (next.length === 0 || next.length > MAX_FIELD_OPTIONS) throw new ActionError("invalid");
    for (const o of current) if (!seenIds.has(o.id)) removed.push(o.id);
    const renamed = next.some((o) => known.has(o.id) && known.get(o.id)!.name !== o.name);
    const reordered = next.filter((o) => known.has(o.id)).some((o, i) => o.id !== current.filter((c) => seenIds.has(c.id))[i]?.id);
    if (added || removed.length || renamed || reordered) changed = true;
    if (added) details.addedOptions = added;
    options = next;
  }
  if (input.name !== undefined || input.options !== undefined) details.removedOptions = removed.length;

  const showOnCard = input.showOnCard ?? field.showOnCard;
  if (showOnCard !== field.showOnCard) {
    details.showOnCard = showOnCard;
    changed = true;
  }

  let order: string[] | null = null;
  if (input.position !== undefined) {
    const all = await prisma.boardCustomField.findMany({
      where: { boardId: field.boardId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    });
    const ids = all.map((f) => f.id);
    const from = ids.indexOf(field.id);
    const to = Math.max(0, Math.min(Math.floor(input.position), ids.length - 1));
    if (from !== to) {
      ids.splice(from, 1);
      ids.splice(to, 0, field.id);
      order = ids;
      details.position = to;
      changed = true;
    }
  }

  if (!changed) return field;
  await prisma.$transaction(async (tx) => {
    await tx.boardCustomField.update({
      where: { id: field.id },
      data: { name, options: JSON.stringify(options), showOnCard },
    });
    // A removed option takes its values with it, like a deleted field.
    if (removed.length) await tx.cardFieldValue.deleteMany({ where: { fieldId: field.id, value: { in: removed } } });
    if (order) {
      for (const [position, id] of order.entries()) await tx.boardCustomField.update({ where: { id }, data: { position } });
    }
  });
  await audit({
    action: "customField.update",
    actor,
    target: { type: "customField", id: field.id, name },
    details: { ...details, ...extra },
  });
  refreshFieldPages(field.boardId);
  return prisma.boardCustomField.findUniqueOrThrow({ where: { id: field.id } });
}

/** Deletes a field and every card's value for it; returns how many values went with it. */
export async function deleteFieldDef(field: BoardCustomField, actor: FieldActor, extra: AuditExtra = {}): Promise<number> {
  const values = await prisma.cardFieldValue.count({ where: { fieldId: field.id } });
  // Values go with it (onDelete: Cascade).
  await prisma.boardCustomField.delete({ where: { id: field.id } });
  await audit({
    action: "customField.delete",
    actor,
    target: { type: "customField", id: field.id, name: field.name },
    details: { boardId: field.boardId, type: field.type, values, ...extra },
  });
  refreshFieldPages(field.boardId);
  return values;
}
