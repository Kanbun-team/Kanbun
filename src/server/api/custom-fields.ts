// REST API: custom field definitions (docs/CUSTOM_FIELDS.md, docs/API.md).
// Anyone who can open the board reads them; creating, changing and deleting
// them is for board owners and admins with a write token, like board
// settings. Guests are never owners, and are refused here explicitly too.
// Writes go through src/server/custom-field-defs.ts, which keeps the rules
// and the audit log the same as in board settings.

import { z } from "zod";
import type { BoardCustomField } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import {
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  FIELD_TYPES,
  MAX_FIELD_OPTIONS,
  MAX_FIELDS_PER_BOARD,
} from "@/lib/custom-fields";
import type { BoardAccess } from "@/server/board-access";
import { createFieldDef, deleteFieldDef, findFieldByName, updateFieldDef } from "@/server/custom-field-defs";
import { ApiError, notFound, type ApiContext } from "./http";
import { access, requireManage } from "./service";
import { customFieldRowsJson } from "./serialize";

const auditActor = (ctx: ApiContext) => ({ id: ctx.user.id, name: ctx.user.username });
/** Marks API writes in the audit log details. */
const viaApi = (ctx: ApiContext) => ({ via: "api", tokenId: ctx.token.id });

function requireManageFields(a: BoardAccess): void {
  if (a.isGuest) throw new ApiError(403, "forbidden", "Guests can not manage custom fields.");
  requireManage(a);
}

export function fieldJson(row: BoardCustomField) {
  const [json] = customFieldRowsJson([row]);
  if (!json) throw notFound("Custom field");
  return json;
}

/** ActionErrors of custom-field-defs as API errors. */
async function translate<T>(boardId: string, name: string | undefined, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ActionError) {
      if (err.code === "limitReached") {
        throw new ApiError(409, "limit_reached", `A board can have at most ${MAX_FIELDS_PER_BOARD} custom fields.`);
      }
      if (err.code === "fieldExists") {
        const existing = name ? await findFieldByName(boardId, name.trim()) : null;
        throw new ApiError(409, "field_exists", `The board already has a field named "${existing?.name ?? name}".`, {
          fieldId: existing?.id ?? null,
        });
      }
      if (err.code === "invalid") {
        throw new ApiError(
          422,
          "validation_failed",
          `Dropdown options must be 1 to ${MAX_FIELD_OPTIONS} non-empty names, unique ignoring case; existing options are named by their id.`
        );
      }
    }
    throw err;
  }
}

const nameSchema = z.string().trim().min(1).max(FIELD_NAME_MAX);
const optionNameSchema = z.string().trim().min(1).max(FIELD_OPTION_MAX);

const createSchema = z
  .object({
    name: nameSchema,
    type: z.enum(FIELD_TYPES),
    /** Option names (or { name } objects), for dropdowns. */
    options: z
      .array(z.union([optionNameSchema, z.object({ name: optionNameSchema })]))
      .max(MAX_FIELD_OPTIONS)
      .optional(),
    showOnCard: z.boolean().optional(),
  })
  .superRefine((v, c) => {
    if (v.type === "dropdown" && !v.options?.length) {
      c.addIssue({ code: "custom", path: ["options"], message: "A dropdown needs at least one option." });
    }
    if (v.type !== "dropdown" && v.options?.length) {
      c.addIssue({ code: "custom", path: ["options"], message: "Only dropdown fields have options." });
    }
  });

export async function createCustomField(ctx: ApiContext, boardId: string, body: unknown) {
  const data = createSchema.parse(body);
  requireManageFields(await access(ctx, boardId));
  const names = (data.options ?? []).map((o) => (typeof o === "string" ? o : o.name));
  const lower = names.map((n) => n.toLowerCase());
  if (new Set(lower).size !== lower.length) {
    throw new ApiError(422, "validation_failed", "Option names must be unique, ignoring case.");
  }
  const row = await translate(boardId, data.name, () =>
    createFieldDef(boardId, { name: data.name, type: data.type, options: names, showOnCard: data.showOnCard }, auditActor(ctx), viaApi(ctx))
  );
  return fieldJson(row);
}

async function loadField(ctx: ApiContext, fieldId: string, need: "view" | "manage") {
  const field = await prisma.boardCustomField.findUnique({ where: { id: fieldId } });
  if (!field) throw notFound("Custom field");
  const a = await access(ctx, field.boardId, need === "view" ? "view" : "edit");
  if (need === "manage") requireManageFields(a);
  return field;
}

export async function getCustomField(ctx: ApiContext, fieldId: string) {
  return fieldJson(await loadField(ctx, fieldId, "view"));
}

const updateSchema = z
  .object({
    name: nameSchema.optional(),
    /** Accepted only when it is the field's own type: a type never changes. */
    type: z.enum(FIELD_TYPES).optional(),
    options: z
      .array(z.object({ id: z.string().min(1).max(64).nullable().optional(), name: optionNameSchema }))
      .min(1)
      .max(MAX_FIELD_OPTIONS)
      .optional(),
    showOnCard: z.boolean().optional(),
    position: z.number().int().min(0).optional(),
  })
  .strict();

/**
 * Renames a field, replaces a dropdown's options (see FieldUpdateInput),
 * shows or hides it on the card face, or moves it. Any subset of these.
 */
export async function updateCustomField(ctx: ApiContext, fieldId: string, body: unknown) {
  const data = updateSchema.parse(body);
  const field = await loadField(ctx, fieldId, "manage");
  if (data.type !== undefined && data.type !== field.type) {
    throw new ApiError(422, "validation_failed", "A field's type can not change: add a new field instead.", { type: field.type });
  }
  if (data.options !== undefined && field.type !== "dropdown") {
    throw new ApiError(422, "validation_failed", "Only dropdown fields have options.");
  }
  const row = await translate(field.boardId, data.name, () =>
    updateFieldDef(
      field,
      { name: data.name, options: data.options, showOnCard: data.showOnCard, position: data.position },
      auditActor(ctx),
      viaApi(ctx)
    )
  );
  return fieldJson(row);
}

/** Deletes a field with every card's value for it (not into the trash). */
export async function deleteCustomField(ctx: ApiContext, fieldId: string) {
  const field = await loadField(ctx, fieldId, "manage");
  return { id: field.id, deletedValues: await deleteFieldDef(field, auditActor(ctx), viaApi(ctx)) };
}
