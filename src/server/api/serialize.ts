// JSON shapes of the REST API (and of webhook payloads). Keep these in sync
// with the schemas in docs/openapi.json.

import type { Prisma } from "@prisma/client";
import { parseActions } from "@/lib/automations";
import { fieldValueJson, toFieldDef, toFieldDefs, type FieldDef } from "@/lib/custom-fields";

export const userRefSelect = { id: true, username: true, displayName: true } satisfies Prisma.UserSelect;
type UserRef = Prisma.UserGetPayload<{ select: typeof userRefSelect }>;

export function userRef(u: UserRef | null | undefined) {
  return u ? { id: u.id, username: u.username, displayName: u.displayName } : null;
}

/** Calendar date (deadlines are stored as UTC midnight) as YYYY-MM-DD. */
export function dateOnly(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

export const cardInclude = {
  column: { select: { boardId: true } },
  createdBy: { select: userRefSelect },
  assignees: { select: { user: { select: userRefSelect } } },
  tags: { select: { tag: { select: { id: true, name: true, color: true, position: true } } } },
  fieldValues: { select: { value: true, field: { select: { id: true, name: true, type: true, options: true } } } },
} satisfies Prisma.TaskCardInclude;

export type CardRow = Prisma.TaskCardGetPayload<{ include: typeof cardInclude }>;

export function cardJson(c: CardRow) {
  return {
    id: c.id,
    boardId: c.column.boardId,
    columnId: c.columnId,
    title: c.title,
    description: c.description,
    position: c.position,
    priority: c.priority,
    deadline: dateOnly(c.deadline),
    coverColor: c.coverColor,
    createdBy: userRef(c.createdBy),
    assignees: c.assignees.map((a) => userRef(a.user)!),
    tags: c.tags
      .map((t) => t.tag)
      .sort((a, b) => a.position - b.position)
      .map((t) => ({ id: t.id, name: t.name, color: t.color })),
    /** Archived cards are off the board but still readable; see docs/API.md. */
    archived: c.archivedAt !== null,
    archivedAt: c.archivedAt ? c.archivedAt.toISOString() : null,
    /**
     * Custom field values by field id (docs/CUSTOM_FIELDS.md): text, a
     * number, a date (YYYY-MM-DD) or a dropdown option id. Fields without a
     * value are left out.
     */
    customFields: customFieldsJson(c.fieldValues),
    /** The estimate in minutes, null when none is set (docs/TIME_TRACKING.md). */
    estimateMinutes: c.estimateMinutes,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

function customFieldsJson(rows: CardRow["fieldValues"]): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const row of rows) {
    const field = toFieldDef(row.field);
    if (field) out[field.id] = fieldValueJson(field, row.value);
  }
  return out;
}

/** A board's custom field definition. */
export function customFieldJson(
  f: FieldDef & { boardId: string; position: number },
  extra?: { createdAt: Date; updatedAt: Date }
) {
  return {
    id: f.id,
    boardId: f.boardId,
    name: f.name,
    type: f.type,
    position: f.position,
    /** Dropdown options in order; empty for the other types (a person field's choices are the board's members). */
    options: f.type === "person" ? [] : f.options,
    /** Shown as a pill on the card face and on share links. */
    showOnCard: f.showOnCard === true,
    ...(extra ? { createdAt: extra.createdAt.toISOString(), updatedAt: extra.updatedAt.toISOString() } : {}),
  };
}

export function customFieldRowsJson(
  rows: {
    id: string;
    boardId: string;
    name: string;
    type: string;
    options: string;
    position: number;
    showOnCard: boolean;
    createdAt: Date;
    updatedAt: Date;
  }[]
) {
  const defs = new Map(toFieldDefs(rows).map((d) => [d.id, d]));
  return rows.flatMap((r) => {
    const def = defs.get(r.id);
    return def ? [customFieldJson({ ...def, boardId: r.boardId, position: r.position }, r)] : [];
  });
}

export type CardJson = ReturnType<typeof cardJson>;

export function columnJson(c: { id: string; boardId: string; name: string; position: number; wipLimit: number | null }) {
  return { id: c.id, boardId: c.boardId, name: c.name, position: c.position, wipLimit: c.wipLimit };
}

export function tagJson(t: { id: string; boardId: string; name: string; color: string }) {
  return { id: t.id, boardId: t.boardId, name: t.name, color: t.color };
}

export function automationJson(r: {
  id: string;
  boardId: string;
  name: string;
  trigger: string;
  columnId: string | null;
  actions: string;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: r.id,
    boardId: r.boardId,
    name: r.name,
    trigger: r.trigger,
    columnId: r.columnId,
    actions: parseActions(r.actions),
    enabled: r.enabled,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function boardJson(b: {
  id: string;
  name: string;
  description: string | null;
  color: string;
  archived: boolean;
  autoArchiveAfterDays: number | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: b.id,
    name: b.name,
    description: b.description,
    color: b.color,
    archived: b.archived,
    autoArchiveAfterDays: b.autoArchiveAfterDays,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

export const commentInclude = { author: { select: userRefSelect } } satisfies Prisma.TaskCardCommentInclude;
type CommentRow = Prisma.TaskCardCommentGetPayload<{ include: typeof commentInclude }>;

export function commentJson(c: CommentRow) {
  return {
    id: c.id,
    cardId: c.cardId,
    body: c.body,
    author: userRef(c.author),
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

export const checklistItemInclude = {
  assignee: { select: userRefSelect },
  completedBy: { select: userRefSelect },
} satisfies Prisma.TaskSubtaskInclude;
type ChecklistItemRow = Prisma.TaskSubtaskGetPayload<{ include: typeof checklistItemInclude }>;

export function checklistItemJson(s: ChecklistItemRow) {
  return {
    id: s.id,
    cardId: s.cardId,
    title: s.title,
    done: s.done,
    position: s.position,
    assignee: userRef(s.assignee),
    dueDate: dateOnly(s.dueDate),
    completedAt: s.completedAt ? s.completedAt.toISOString() : null,
    completedBy: userRef(s.completedBy),
    createdAt: s.createdAt.toISOString(),
  };
}

export const attachmentInclude = { uploader: { select: userRefSelect } } satisfies Prisma.CardAttachmentInclude;
type AttachmentRow = Prisma.CardAttachmentGetPayload<{ include: typeof attachmentInclude }>;

/**
 * An attachment's metadata. `downloadUrl` and `thumbnailUrl` are API paths
 * (they need the same bearer token); `thumbnailUrl` is set for images large
 * enough to get a WebP preview, and serves the original until it exists.
 */
export function attachmentJson(a: AttachmentRow, thumbnail: boolean) {
  const content = `/api/v1/attachments/${encodeURIComponent(a.id)}/content`;
  return {
    id: a.id,
    cardId: a.cardId,
    fileName: a.fileName,
    mimeType: a.mimeType,
    size: a.size,
    width: a.width,
    height: a.height,
    uploader: userRef(a.uploader),
    createdAt: a.createdAt.toISOString(),
    downloadUrl: content,
    thumbnailUrl: thumbnail ? `${content}?thumb=1` : null,
  };
}

export const timeEntryInclude = {
  user: { select: userRefSelect },
  card: { select: { column: { select: { boardId: true } } } },
} satisfies Prisma.TaskTimeEntryInclude;

export type TimeEntryRow = Prisma.TaskTimeEntryGetPayload<{ include: typeof timeEntryInclude }>;

/** A time entry (docs/TIME_TRACKING.md). A running timer has endedAt null and minutes 0. */
export function timeEntryJson(e: TimeEntryRow) {
  return {
    id: e.id,
    cardId: e.cardId,
    boardId: e.card.column.boardId,
    user: userRef(e.user),
    startedAt: e.startedAt.toISOString(),
    endedAt: e.endedAt ? e.endedAt.toISOString() : null,
    running: e.endedAt === null,
    minutes: e.minutes,
    note: e.note,
    createdAt: e.createdAt.toISOString(),
  };
}
