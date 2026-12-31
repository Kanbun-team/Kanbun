// Server-only helpers for custom fields (docs/CUSTOM_FIELDS.md): loading a
// board's definitions and writing a card's values. The card panel action and
// the REST API both go through setCardFieldValues, so validation and card
// history are the same everywhere. Access checks are the caller's job.

import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import {
  fieldPeople,
  fieldValueText,
  hasPersonField,
  normalizeFieldValue,
  toFieldDefs,
  withPeople,
  type FieldDef,
  type FieldPerson,
} from "@/lib/custom-fields";
import type { ActivityEntry } from "@/server/activity";

type Db = PrismaClient | Prisma.TransactionClient;

export const fieldSelect = { id: true, name: true, type: true, options: true, showOnCard: true } as const;

/** The choices of a board's person fields: its members who are not deactivated. */
export async function boardPeople(boardId: string, db: Db = prisma): Promise<FieldPerson[]> {
  const members = await db.boardMember.findMany({
    where: { boardId, user: { deactivatedAt: null } },
    select: { user: { select: { id: true, username: true, displayName: true } } },
  });
  return fieldPeople(members.map((m) => m.user));
}

/** Definitions with person fields given the board's members (only loaded when there is one). */
export async function withBoardPeople(boardId: string, fields: FieldDef[], db: Db = prisma): Promise<FieldDef[]> {
  return hasPersonField(fields) ? withPeople(fields, await boardPeople(boardId, db)) : fields;
}

/** A board's field definitions, in board order, person fields with their choices. */
export async function loadBoardFields(boardId: string, db: Db = prisma): Promise<FieldDef[]> {
  const rows = await db.boardCustomField.findMany({
    where: { boardId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: fieldSelect,
  });
  return withBoardPeople(boardId, toFieldDefs(rows), db);
}

export class FieldValueError extends Error {
  constructor(
    public readonly fieldId: string,
    public readonly reason: string
  ) {
    super(`${fieldId}: ${reason}`);
    this.name = "FieldValueError";
  }
}

/**
 * Validates `input` ({ fieldId: value | null }) against the board's fields
 * and returns the changes to make: unknown field ids and invalid values throw
 * FieldValueError before anything is written. Values equal to the current
 * ones are left out.
 */
export function planFieldChanges(
  fields: FieldDef[],
  current: Map<string, string>,
  input: Record<string, unknown>
): { field: FieldDef; value: string | null }[] {
  const byId = new Map(fields.map((f) => [f.id, f]));
  const changes: { field: FieldDef; value: string | null }[] = [];
  for (const [fieldId, raw] of Object.entries(input)) {
    const field = byId.get(fieldId);
    if (!field) throw new FieldValueError(fieldId, "Unknown field for this board.");
    const result = normalizeFieldValue(field, raw);
    if (!result.ok) throw new FieldValueError(fieldId, result.error);
    if ((current.get(fieldId) ?? null) === result.value) continue;
    changes.push({ field, value: result.value });
  }
  return changes;
}

/**
 * Writes planned changes for one card inside a transaction and returns the
 * card history entries (one "fieldChanged" per field), already logged by the
 * caller together with its other entries.
 */
export async function applyFieldChanges(
  tx: Prisma.TransactionClient,
  base: { cardId: string; boardId: string; actorId: string | null },
  changes: { field: FieldDef; value: string | null }[]
): Promise<ActivityEntry[]> {
  const activity: ActivityEntry[] = [];
  for (const { field, value } of changes) {
    if (value === null) {
      await tx.cardFieldValue.deleteMany({ where: { cardId: base.cardId, fieldId: field.id } });
    } else {
      await tx.cardFieldValue.upsert({
        where: { cardId_fieldId: { cardId: base.cardId, fieldId: field.id } },
        create: { cardId: base.cardId, fieldId: field.id, value },
        update: { value },
      });
    }
    activity.push({
      ...base,
      type: "fieldChanged",
      data: { field: field.name, kind: field.type, to: value === null ? null : fieldValueText(field, value) },
    });
  }
  return activity;
}

/** The stored values of one card, by field id. */
export async function cardFieldValues(cardId: string, db: Db = prisma): Promise<Map<string, string>> {
  const rows = await db.cardFieldValue.findMany({ where: { cardId }, select: { fieldId: true, value: true } });
  return new Map(rows.map((r) => [r.fieldId, r.value]));
}
