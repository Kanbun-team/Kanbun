import { z } from "zod";
import { PALETTE } from "@/lib/palette";
import { FIELD_NAME_MAX, FIELD_OPTION_MAX, MAX_FIELD_OPTIONS } from "@/lib/custom-fields";
import { ESTIMATE_MAX_MINUTES } from "@/lib/time-tracking";
import { formatMb } from "./file-size";
import type { ExportBoard, ExportCard, ExportField } from "./format";

// Maps WeKan's board JSON export (`_format: "wekan-board-1.0.0"`, from the
// board menu, Export board, JSON) onto a Kanbun board (docs/IMPORT_WEKAN.md).
// Pure, so it is testable; src/app/api/import/wekan/route.ts reads the file,
// matches people and writes the result.
//
// Decisions:
// - Lists become columns in WeKan's order, with their WIP limit when it is
//   on. Archived lists, swimlanes and cards are left out (and counted).
// - With more than one swimlane, each becomes a tag ("Swimlane: <name>") on
//   its cards; cards are ordered by swimlane, then by their place.
// - Labels become tags; WeKan's 25 colors map to the closest palette hue.
//   Card colors become the cover.
// - Checklists become the card's one checklist; with more than one, items
//   start with the checklist's name.
// - Custom fields keep their type where Kanbun has it (number, date,
//   dropdown, checkbox); text, currency, multi-select and template fields
//   become text fields.
// - People are matched by the caller, by username: WeKan's export has no
//   email addresses. Card members and assignees both become assignees.
//   Board members that WeKan lets only comment (or only read) become
//   observers, the others members.
// - Comments keep their author when matched, else "Originally by <name>".
// - Attachments whose contents are in the export (WeKan leaves them out when
//   exported "without attachments") are listed in `files` for the server to
//   store after the board is written, the card's cover first (Kanbun covers
//   are colors). Files larger than `maxFileBytes` are named at the end of the
//   description instead. Spent time becomes one time entry for the importer.

export const MAX_WEKAN_CARDS = 5000;

const id = z.union([z.string(), z.number()]).transform(String);
const text = z.string().nullish();
const sort = z.number().nullish();
const date = z.union([z.string(), z.number()]).nullish();

const wekanSchema = z.object({
  _format: z.string().nullish(),
  title: z.string().default(""),
  labels: z.array(z.object({ _id: id, name: text, color: text })).default([]),
  members: z
    .array(
      z.object({
        userId: id,
        isActive: z.boolean().nullish(),
        isAdmin: z.boolean().nullish(),
        isCommentOnly: z.boolean().nullish(),
        isNoComments: z.boolean().nullish(),
        isReadOnly: z.boolean().nullish(),
        isReadAssignedOnly: z.boolean().nullish(),
      })
    )
    .default([]),
  lists: z
    .array(
      z.object({
        _id: id,
        title: z.string().default(""),
        archived: z.boolean().nullish(),
        sort,
        wipLimit: z.object({ value: z.number().nullish(), enabled: z.boolean().nullish() }).nullish(),
      })
    )
    .default([]),
  swimlanes: z.array(z.object({ _id: id, title: z.string().default(""), archived: z.boolean().nullish(), sort })).default([]),
  cards: z
    .array(
      z.object({
        _id: id,
        title: z.string().default(""),
        description: text,
        listId: id.nullish(),
        swimlaneId: id.nullish(),
        sort,
        archived: z.boolean().nullish(),
        color: text,
        labelIds: z.array(id).nullish(),
        members: z.array(id).nullish(),
        assignees: z.array(id).nullish(),
        dueAt: date,
        createdAt: date,
        userId: id.nullish(),
        spentTime: z.number().nullish(),
        customFields: z.array(z.object({ _id: id, value: z.unknown() })).nullish(),
        coverId: id.nullish(),
      })
    )
    .default([]),
  comments: z.array(z.object({ cardId: id, text: text, userId: id.nullish(), createdAt: date })).default([]),
  checklists: z.array(z.object({ _id: id, cardId: id, title: text, sort })).default([]),
  checklistItems: z
    .array(z.object({ checklistId: id, cardId: id.nullish(), title: text, isFinished: z.boolean().nullish(), sort }))
    .default([]),
  customFields: z
    .array(
      z.object({
        _id: id,
        name: z.string().default(""),
        type: z.string().default("text"),
        showOnCard: z.boolean().nullish(),
        settings: z
          .object({
            dropdownItems: z.array(z.object({ _id: id, name: text })).nullish(),
            currencyCode: text,
          })
          .nullish(),
      })
    )
    .default([]),
  users: z
    .array(z.object({ _id: id, username: text, profile: z.object({ fullname: text }).nullish() }))
    .default([]),
  attachments: z.array(z.unknown()).default([]),
});

// Read one at a time, so one odd attachment does not turn the file away.
const attachmentSchema = z.object({
  _id: id,
  cardId: id.nullish(),
  source: text,
  name: text,
  type: text,
  file: z.string().nullish(),
});

/** A file from the export to store once the board is written. */
export interface WekanFile {
  /** The WeKan card id (the card's `id` in the mapped board). */
  cardId: string;
  fileName: string;
  /** The contents, base64 as in the export. */
  base64: string;
}

/** Bytes that a base64 string decodes to. */
export function base64Size(b64: string): number {
  const len = b64.length;
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((len * 3) / 4) - pad);
}


export type WekanBoardFile = z.output<typeof wekanSchema>;
export type WekanUser = WekanBoardFile["users"][number];

export class WekanFormatError extends Error {
  constructor(
    public readonly code: "notWekan" | "tooManyCards",
    public readonly issues: string[] = []
  ) {
    super(`Not a WeKan board: ${issues.join("; ")}`);
    this.name = "WekanFormatError";
  }
}

/** Parses a WeKan board export. Throws WekanFormatError. */
export function parseWekanFile(raw: string): WekanBoardFile {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new WekanFormatError("notWekan", ["not JSON"]);
  }
  // WeKan writes `_format: "wekan-board-1.0.0"`; older exports have none but
  // always have lists and cards next to labels and members.
  const looksLike =
    !!json &&
    typeof json === "object" &&
    !Array.isArray(json) &&
    (String((json as { _format?: unknown })._format ?? "").startsWith("wekan-board") ||
      (Array.isArray((json as { lists?: unknown }).lists) &&
        Array.isArray((json as { cards?: unknown }).cards) &&
        Array.isArray((json as { members?: unknown }).members) &&
        Array.isArray((json as { labels?: unknown }).labels)));
  if (!looksLike) throw new WekanFormatError("notWekan");
  const parsed = wekanSchema.safeParse(json);
  if (!parsed.success) {
    throw new WekanFormatError(
      "notWekan",
      parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "board"}: ${i.message}`)
    );
  }
  if (parsed.data.cards.length > MAX_WEKAN_CARDS) throw new WekanFormatError("tooManyCards");
  return parsed.data;
}

/** WeKan's 25 colors (config/const.js ALLOWED_COLORS), matched by hand to the closest palette hue. */
const COLOR_GROUPS: [(typeof PALETTE)[number], string[]][] = [
  ["#2563eb", ["blue", "navy", "slateblue"]],
  ["#7c3aed", ["purple", "plum", "indigo"]],
  ["#16a34a", ["green", "darkgreen"]],
  ["#dc2626", ["red", "crimson"]],
  ["#ea580c", ["orange", "peachpuff", "saddlebrown"]],
  ["#0891b2", ["sky", "paleturquoise"]],
  ["#db2777", ["pink", "magenta", "mistyrose"]],
  ["#65a30d", ["lime"]],
  ["#d97706", ["yellow", "gold"]],
  ["#475569", ["white", "black", "silver", "gray"]],
];
const WEKAN_COLORS = new Map(COLOR_GROUPS.flatMap(([hex, names]) => names.map((n) => [n, hex] as const)));

export function wekanColor(name: string | null | undefined): string {
  return (name && WEKAN_COLORS.get(name)) || PALETTE[9];
}

export function describeWekanUser(u: WekanUser): string {
  const name = u.profile?.fullname?.trim();
  const username = u.username?.trim();
  if (name && username) return `${name} (@${username})`;
  return name || (username ? `@${username}` : `#${u._id}`);
}

export interface WekanMapOptions {
  /** Kanbun username that may be assigned or made a member, or undefined. */
  assignable: (user: WekanUser) => string | undefined;
  /** Kanbun username for authorship (comments, card creator), or undefined. */
  author: (user: WekanUser) => string | undefined;
  /** The importing user's username, for the spent time entry. */
  importer: string;
  /** Lower-cased names of the target board's fields (they take no room). */
  existingFieldNames: Set<string>;
  /** How many new fields fit. */
  fieldRoom: number;
  /** Files larger than this are named on the card instead of copied. */
  maxFileBytes: number;
  text: {
    fallbackName: string;
    /** "Swimlane: {name}" */
    swimlaneTag: string;
    spentNote: string;
    /** Heading over the files left out, with the size limit filled in. */
    filesLeftOut: string;
  };
  now?: Date;
}

export interface WekanMapResult {
  board: ExportBoard;
  stats: {
    columns: number;
    cards: number;
    comments: number;
    checklistItems: number;
    tags: number;
    fields: number;
    members: number;
    /** Archived lists, swimlanes and cards, which are left out. */
    archived: number;
    /** Attached files to store. */
    files: number;
    /** Attached files larger than maxFileBytes, named on their card. */
    filesTooLarge: number;
    /** Attachments whose contents are not in the export. */
    filesMissing: number;
  };
  files: WekanFile[];
  /** Field names that did not fit on the board. */
  skippedFields: string[];
  /** "Name (@username)" of WeKan people with no Kanbun account to match. */
  unmatchedUsers: string[];
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const bySort = <T extends { sort?: number | null }>(a: T, b: T) => (a.sort ?? 0) - (b.sort ?? 0);

function toDate(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}
const dateOnly = (value: string | number | null | undefined) => toDate(value)?.toISOString().slice(0, 10) ?? null;
const isoOrNull = (value: string | number | null | undefined) => toDate(value)?.toISOString() ?? null;

type WekanField = WekanBoardFile["customFields"][number];

function fieldType(f: WekanField): ExportField["type"] {
  if (f.type === "number" || f.type === "date" || f.type === "checkbox") return f.type;
  if (f.type === "dropdown" && (f.settings?.dropdownItems?.length ?? 0) > 0) return "dropdown";
  return "text";
}

/** A card's value for a field, as Kanbun keeps it, or null when empty. */
function fieldValue(f: WekanField, value: unknown, type: ExportField["type"]): string | number | boolean | null {
  if (value === null || value === undefined || value === "") return null;
  const itemName = (v: unknown) => f.settings?.dropdownItems?.find((i) => i._id === String(v))?.name?.trim() || null;
  switch (type) {
    case "number": {
      const n = typeof value === "number" ? value : Number(String(value).replace(",", "."));
      return Number.isFinite(n) ? n : null;
    }
    case "date":
      return dateOnly(typeof value === "number" || typeof value === "string" ? value : null);
    case "dropdown":
      return itemName(value);
    case "checkbox":
      // An unticked box is no value.
      return value === true || value === "true" ? true : null;
  }
  // Text, from whatever WeKan keeps.
  let s: string | null = null;
  if (f.type === "dropdownMultiSelect" && Array.isArray(value)) s = value.map(itemName).filter(Boolean).join(", ");
  else if (f.type === "dropdown") s = itemName(value);
  else if (f.type === "currency" && (typeof value === "number" || typeof value === "string")) {
    s = `${value}${f.settings?.currencyCode ? ` ${f.settings.currencyCode}` : ""}`;
  } else if (Array.isArray(value)) s = value.filter((v) => typeof v === "string" || typeof v === "number").join(", ");
  else if (typeof value === "string" || typeof value === "number") s = String(value);
  s = s?.trim() ?? "";
  return s ? clip(s, 500) : null;
}

/** Maps a parsed export. */
export function mapWekanBoard(file: WekanBoardFile, opts: WekanMapOptions): WekanMapResult {
  const users = new Map(file.users.map((u) => [u._id, u]));
  const unmatched = new Set<string>();
  const assignableCache = new Map<string, string | undefined>();
  const assignee = (userId: string | null | undefined): string | undefined => {
    if (!userId) return undefined;
    if (assignableCache.has(userId)) return assignableCache.get(userId);
    const u = users.get(userId);
    const username = u ? opts.assignable(u) : undefined;
    if (u && !username) unmatched.add(describeWekanUser(u));
    assignableCache.set(userId, username);
    return username;
  };
  const authorOf = (userId: string | null | undefined) => {
    const u = userId ? users.get(userId) : undefined;
    return u ? opts.author(u) : undefined;
  };

  // Tags: labels, then swimlanes when there is more than one.
  const tags: { name: string; color: string }[] = [];
  const tagNames = new Set<string>();
  const addTag = (base: string, color: string, alt: string): string | null => {
    let name = clip(base.trim(), 40).trim();
    if (!name || tagNames.has(name.toLowerCase())) name = clip(`${base.trim()} (${alt})`, 40).trim();
    if (!name || tagNames.has(name.toLowerCase())) return null;
    tagNames.add(name.toLowerCase());
    tags.push({ name, color });
    return name;
  };
  const labelTag = new Map<string, string>();
  for (const label of file.labels) {
    const name = addTag(label.name?.trim() || label.color || "label", wekanColor(label.color), label.color || "2");
    if (name) labelTag.set(label._id, name);
  }
  const swimlanes = file.swimlanes.filter((s) => !s.archived).sort(bySort);
  const swimlaneOrder = new Map(swimlanes.map((s, i) => [s._id, i]));
  const swimlaneTag = new Map<string, string>();
  if (swimlanes.length > 1) {
    for (const s of swimlanes) {
      const name = addTag(opts.text.swimlaneTag.replace("{name}", s.title.trim() || "-"), PALETTE[9], String(swimlaneOrder.get(s._id)! + 1));
      if (name) swimlaneTag.set(s._id, name);
    }
  }

  // Custom fields.
  const fields: ExportField[] = [];
  const fieldByWekanId = new Map<string, { field: ExportField; source: WekanField }>();
  const skippedFields: string[] = [];
  let room = opts.fieldRoom;
  for (const f of file.customFields) {
    const name = clip(f.name.trim(), FIELD_NAME_MAX).trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const same = fields.find((x) => x.name.toLowerCase() === key);
    if (same) {
      // Two WeKan fields of one name: the first one's type wins, values fill in.
      fieldByWekanId.set(f._id, { field: same, source: f });
      continue;
    }
    if (!opts.existingFieldNames.has(key)) {
      if (room <= 0) {
        skippedFields.push(name);
        continue;
      }
      room -= 1;
    }
    const type = fieldType(f);
    const options =
      type === "dropdown"
        ? Array.from(
            new Set(
              (f.settings?.dropdownItems ?? [])
                .map((i) => clip((i.name ?? "").trim(), FIELD_OPTION_MAX).trim())
                .filter(Boolean)
            )
          ).slice(0, MAX_FIELD_OPTIONS)
        : [];
    const field: ExportField = { name, type, options, showOnCard: !!f.showOnCard };
    fields.push(field);
    fieldByWekanId.set(f._id, { field, source: f });
  }

  const group = <T, K>(rows: T[], key: (r: T) => K) => {
    const map = new Map<K, T[]>();
    for (const r of rows) {
      const k = key(r);
      const list = map.get(k);
      if (list) list.push(r);
      else map.set(k, [r]);
    }
    return map;
  };
  const checklistsByCard = group(file.checklists, (c) => c.cardId);
  const itemsByChecklist = group(file.checklistItems, (i) => i.checklistId);
  const commentsByCard = group(file.comments, (c) => c.cardId);

  const lists = file.lists.filter((l) => !l.archived).sort(bySort);
  const listIds = new Set(lists.map((l) => l._id));
  const archivedSwimlanes = new Set(file.swimlanes.filter((s) => s.archived).map((s) => s._id));
  const stats = {
    columns: lists.length,
    cards: 0,
    comments: 0,
    checklistItems: 0,
    tags: tags.length,
    fields: fields.length,
    members: 0,
    archived: file.lists.length - lists.length + archivedSwimlanes.size,
    /** Files to store. */
    files: 0,
    /** Files larger than maxFileBytes, named on their card. */
    filesTooLarge: 0,
    /** Attachments whose contents are not in the export. */
    filesMissing: 0,
  };
  const files: WekanFile[] = [];
  const attachments = file.attachments
    .map((a) => attachmentSchema.safeParse(a))
    .flatMap((r) => (r.success && r.data.cardId && r.data.source !== "board-background" ? [r.data] : []));
  const attachmentsByCard = group(attachments, (a) => a.cardId!);
  const now = (opts.now ?? new Date()).toISOString();

  const live = file.cards.filter((card) => {
    const ok = !card.archived && !!card.listId && listIds.has(card.listId) && !(card.swimlaneId && archivedSwimlanes.has(card.swimlaneId));
    if (!ok) stats.archived += 1;
    return ok;
  });
  live.sort(
    (a, b) =>
      (swimlaneOrder.get(a.swimlaneId ?? "") ?? 0) - (swimlaneOrder.get(b.swimlaneId ?? "") ?? 0) || bySort(a, b)
  );

  const cardsByList = new Map<string, ExportCard[]>();
  for (const card of live) {
    const checklists = [...(checklistsByCard.get(card._id) ?? [])].sort(bySort);
    const checklist = checklists.flatMap((cl) =>
      [...(itemsByChecklist.get(cl._id) ?? [])].sort(bySort).map((item) => ({
        title:
          clip(checklists.length > 1 && cl.title?.trim() ? `${cl.title.trim()}: ${item.title ?? ""}` : (item.title ?? ""), 500).trim() ||
          "-",
        done: !!item.isFinished,
      }))
    );
    const comments = [...(commentsByCard.get(card._id) ?? [])]
      .filter((c) => c.text?.trim())
      .sort((a, b) => (toDate(a.createdAt)?.getTime() ?? 0) - (toDate(b.createdAt)?.getTime() ?? 0))
      .map((c) => {
        const u = c.userId ? users.get(c.userId) : undefined;
        return {
          author: authorOf(c.userId) ?? null,
          authorName: u ? clip(describeWekanUser(u), 200) : "WeKan",
          body: clip(c.text!.trim(), 20_000),
          createdAt: isoOrNull(c.createdAt) ?? new Date(0).toISOString(),
        };
      });
    const assignees: string[] = [];
    for (const userId of [...(card.assignees ?? []), ...(card.members ?? [])]) {
      const username = assignee(userId);
      if (username && !assignees.includes(username)) assignees.push(username);
    }
    const cardTags = (card.labelIds ?? []).map((l) => labelTag.get(l)).filter((n): n is string => !!n);
    const lane = card.swimlaneId ? swimlaneTag.get(card.swimlaneId) : undefined;
    if (lane) cardTags.push(lane);
    const values: Record<string, string | number | boolean> = {};
    for (const v of card.customFields ?? []) {
      const target = fieldByWekanId.get(v._id);
      if (!target || target.field.name in values) continue;
      const value = fieldValue(target.source, v.value, target.field.type);
      if (value !== null) values[target.field.name] = value;
    }
    const minutes = Math.min(ESTIMATE_MAX_MINUTES, Math.round((card.spentTime ?? 0) * 60));
    const leftOut: string[] = [];
    const cardAttachments = [...(attachmentsByCard.get(card._id) ?? [])].sort(
      (a, b) => Number(b._id === card.coverId) - Number(a._id === card.coverId)
    );
    for (const a of cardAttachments) {
      const fileName = clip((a.name ?? "").trim() || "file", 255);
      const b64 = (a.file ?? "").replace(/\s/g, "");
      if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
        stats.filesMissing += 1;
        continue;
      }
      const size = base64Size(b64);
      if (size > opts.maxFileBytes) {
        stats.filesTooLarge += 1;
        leftOut.push(`- ${fileName.replace(/[[\]]/g, "")} (${formatMb(size)})`);
        continue;
      }
      stats.files += 1;
      files.push({ cardId: card._id, fileName, base64: b64 });
    }
    let description = card.description?.trim() ? card.description : "";
    if (leftOut.length) description = `${description.trimEnd()}${description ? "\n\n" : ""}${opts.text.filesLeftOut}\n\n${leftOut.join("\n")}`;

    stats.cards += 1;
    stats.comments += comments.length;
    stats.checklistItems += checklist.length;
    const list = cardsByList.get(card.listId!) ?? [];
    list.push({
      id: card._id,
      title: clip(card.title.trim() || "Untitled", 500),
      description: description ? clip(description, 50_000) : null,
      priority: "normal",
      coverColor: card.color && WEKAN_COLORS.has(card.color) ? wekanColor(card.color) : null,
      deadline: dateOnly(card.dueAt),
      createdAt: isoOrNull(card.createdAt) ?? undefined,
      createdBy: authorOf(card.userId) ?? null,
      tags: Array.from(new Set(cardTags)),
      assignees,
      checklist,
      comments,
      blocks: [],
      attachments: [],
      ...(Object.keys(values).length ? { fields: values } : {}),
      ...(minutes >= 1 ? { timeEntries: [{ user: opts.importer, startedAt: now, minutes, note: opts.text.spentNote }] } : {}),
    });
    cardsByList.set(card.listId!, list);
  }

  const members: { username: string; role: "member" | "observer" }[] = [];
  for (const m of file.members) {
    if (m.isActive === false) continue;
    const username = assignee(m.userId);
    if (!username) continue;
    const role = m.isCommentOnly || m.isReadOnly || m.isReadAssignedOnly ? "observer" : "member";
    const existing = members.find((x) => x.username === username);
    if (existing) {
      if (role === "member") existing.role = "member";
    } else members.push({ username, role });
  }
  stats.members = members.length;

  const board: ExportBoard = {
    name: clip(file.title.trim() || opts.text.fallbackName, 120),
    color: PALETTE[0],
    archived: false,
    members,
    tags,
    fields,
    templates: [],
    automations: [],
    columns: (lists.length ? lists : [{ _id: "", title: opts.text.fallbackName, wipLimit: null }]).map((l) => {
      const wip = l.wipLimit?.enabled && l.wipLimit.value && l.wipLimit.value >= 1 ? Math.min(999, Math.round(l.wipLimit.value)) : null;
      return { name: clip(l.title.trim() || "Untitled", 80), wipLimit: wip, cards: cardsByList.get(l._id) ?? [] };
    }),
  };
  return { board, stats, files, skippedFields, unmatchedUsers: Array.from(unmatched).sort((a, b) => a.localeCompare(b)) };
}
