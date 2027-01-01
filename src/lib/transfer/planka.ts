import { z } from "zod";
import { PALETTE } from "@/lib/palette";
import { FIELD_NAME_MAX } from "@/lib/custom-fields";
import { ESTIMATE_MAX_MINUTES } from "@/lib/time-tracking";
import { formatMb } from "./file-size";
import type { ExportBoard, ExportCard, ExportField } from "./format";

// Maps a board read from a PLANKA v2 instance (docs/IMPORT_PLANKA.md) onto
// a Kanbun board. The server code in src/server/transfer/planka-client.ts
// fetches the pieces; this file only maps them, so it is pure and testable.
//
// Decisions:
// - Lists of type "active" and "closed" become columns, in PLANKA's order.
//   Cards in PLANKA's archive and trash are not read.
// - Labels become tags; the 42 PLANKA colors map to the closest palette hue.
// - Task lists become the card's one checklist; with more than one task
//   list, items start with the list's name. Task assignees are kept.
// - Custom fields become text fields named after the field (with the group
//   name in front when two groups have a field of the same name). Values are
//   text in PLANKA, so they stay text.
// - People are matched by the caller (email, else username); the board's
//   editors become members and its viewers observers.
// - Comments keep their author when matched, else "Originally by <name>".
// - File attachments are listed in `files` for the server to download after
//   the board is written (the card's cover first, since Kanbun covers are
//   colors); files larger than `maxFileBytes` are named at the end of the
//   description instead. Link attachments are added to the end of the
//   description. A stopwatch's total becomes one time entry.

const id = z.union([z.string(), z.number()]).transform(String);
const text = z.string().nullish();
const pos = z.number().nullish();

const plankaUserSchema = z.object({
  id,
  name: text,
  username: text,
  email: text,
  isDeactivated: z.boolean().nullish(),
});
export type PlankaUser = z.output<typeof plankaUserSchema>;

const customFieldSchema = z.object({
  id,
  customFieldGroupId: id.nullish(),
  baseCustomFieldGroupId: id.nullish(),
  name: z.string().default(""),
  position: pos,
  showOnFrontOfCard: z.boolean().nullish(),
});

const boardResponseSchema = z.object({
  item: z.object({ id, name: z.string().default("PLANKA board"), projectId: id.nullish() }),
  included: z.object({
    lists: z.array(z.object({ id, type: z.string().nullish(), position: pos, name: text })).default([]),
    cards: z
      .array(
        z.object({
          id,
          listId: id,
          name: z.string().default(""),
          description: text,
          position: pos,
          dueDate: text,
          creatorUserId: id.nullish(),
          createdAt: text,
          commentsTotal: z.number().nullish(),
          stopwatch: z.object({ total: z.number().nullish(), startedAt: text }).nullish(),
          coverAttachmentId: id.nullish(),
        })
      )
      .default([]),
    labels: z.array(z.object({ id, name: text, color: text, position: pos })).default([]),
    cardLabels: z.array(z.object({ cardId: id, labelId: id })).default([]),
    cardMemberships: z.array(z.object({ cardId: id, userId: id })).default([]),
    boardMemberships: z.array(z.object({ userId: id, role: z.string().nullish() })).default([]),
    taskLists: z.array(z.object({ id, cardId: id, name: text, position: pos })).default([]),
    tasks: z
      .array(z.object({ taskListId: id, name: z.string().default(""), isCompleted: z.boolean().nullish(), position: pos, assigneeUserId: id.nullish() }))
      .default([]),
    customFieldGroups: z
      .array(z.object({ id, boardId: id.nullish(), cardId: id.nullish(), baseCustomFieldGroupId: id.nullish(), name: text, position: pos }))
      .default([]),
    customFields: z.array(customFieldSchema).default([]),
    customFieldValues: z.array(z.object({ cardId: id, customFieldGroupId: id, customFieldId: id, content: text })).default([]),
    users: z.array(plankaUserSchema).default([]),
    attachments: z
      .array(
        z.object({
          id: id.nullish(),
          cardId: id,
          type: z.string().nullish(),
          name: text,
          data: z.object({ url: text, size: z.number().nullish() }).partial().nullish(),
        })
      )
      .default([]),
  }),
});

/** What the client fetched for one board. */
export interface PlankaBundle {
  /** The answer of GET /api/boards/:id. */
  board: unknown;
  /** The project's base custom field groups and their fields (GET /api/projects). */
  baseGroups: { id: string; name: string | null }[];
  baseFields: unknown[];
  /** Every comment of the board's cards (GET /api/cards/:id/comments). */
  comments: { cardId: string; userId: string | null; text: string; createdAt: string | null }[];
  /** Users of the comments' answers, who may not be on the board. */
  commentUsers: unknown[];
}

export interface PlankaMapOptions {
  /** Kanbun username that may be assigned or made a member, or undefined. */
  assignable: (user: PlankaUser) => string | undefined;
  /** Kanbun username for authorship (comments, card creator), or undefined. */
  author: (user: PlankaUser) => string | undefined;
  /** The importing user's username, for the stopwatch time entry. */
  importer: string;
  /** Lower-cased names of the target board's fields (they take no room). */
  existingFieldNames: Set<string>;
  /** How many new fields fit. */
  fieldRoom: number;
  /** Files larger than this are named on the card instead of copied. */
  maxFileBytes: number;
  text: {
    linksHeading: string;
    stopwatchNote: string;
    fallbackName: string;
    /** Heading over the files left out, with the size limit filled in. */
    filesLeftOut: string;
  };
  now?: Date;
}

/** A PLANKA file to download once the board is written. */
export interface PlankaFile {
  /** The PLANKA card id (the card's `id` in the mapped board). */
  cardId: string;
  attachmentId: string;
  fileName: string;
  /** The file name as PLANKA's download URL spells it (one encoded path segment). */
  urlName: string;
}

export interface PlankaMapResult {
  board: ExportBoard;
  stats: {
    columns: number;
    cards: number;
    comments: number;
    checklistItems: number;
    tags: number;
    fields: number;
    members: number;
    /** File attachments to copy. */
    files: number;
    /** File attachments larger than maxFileBytes, named on their card. */
    filesTooLarge: number;
  };
  files: PlankaFile[];
  /** Field names that did not fit on the board. */
  skippedFields: string[];
  /** "Name (@username)" of PLANKA people with no Kanbun account to match. */
  unmatchedUsers: string[];
}

export class PlankaFormatError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Not a PLANKA board: ${issues.join("; ")}`);
    this.name = "PlankaFormatError";
  }
}

/** PLANKA's 42 label colors, matched by hand to the closest palette hue. */
const COLOR_GROUPS: [(typeof PALETTE)[number], string[]][] = [
  ["#2563eb", ["morning-sky", "antique-blue", "midnight-blue", "navy-blue", "deep-ocean", "summer-sky", "french-coast"]],
  ["#7c3aed", ["lilac-eyes", "sugar-plum", "lavender-fields", "sweet-lilac"]],
  ["#16a34a", ["fresh-salad", "tank-green", "coral-green", "modern-green", "wet-moss"]],
  ["#dc2626", ["apricot-red", "berry-red", "piggy-red", "red-burgundy"]],
  ["#ea580c", ["autumn-leafs", "light-orange", "pumpkin-orange", "orange-peel", "shady-rust"]],
  ["#0891b2", ["lagoon-blue", "turquoise-sea"]],
  ["#db2777", ["pink-tulip"]],
  ["#65a30d", ["sunny-grass", "bright-moss"]],
  ["#d97706", ["egg-yellow", "desert-sand", "pirate-gold", "light-cocoa", "light-mud"]],
  ["#475569", ["muddy-grey", "dark-granite", "light-concrete", "silver-glint", "grey-stone", "wet-rock", "gun-metal"]],
];
const PLANKA_COLORS = new Map(COLOR_GROUPS.flatMap(([hex, names]) => names.map((n) => [n, hex] as const)));

export function plankaColor(name: string | null | undefined): string {
  return (name && PLANKA_COLORS.get(name)) || PALETTE[9];
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const byPos = <T extends { position?: number | null }>(a: T, b: T) => (a.position ?? 0) - (b.position ?? 0);

function dateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
function isoOrNull(iso: string | null | undefined): string | null {
  return iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toISOString() : null;
}


function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The last path segment of PLANKA's download URL, as it is spelled there. */
export function plankaUrlName(url: string | null | undefined): string | null {
  if (!url) return null;
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = path.match(/\/attachments\/[^/]+\/download\/([^/]+)$/);
  return m && m[1] !== "." && m[1] !== ".." ? m[1] : null;
}

/** "@[Anna Nowak](123)" (PLANKA's stored mention) -> "@anna". */
export function flattenMentions(s: string, nameOf: (userId: string, label: string) => string): string {
  return s.replace(/@\[([^\]]*)\]\(([^)]*)\)/g, (_, label: string, userId: string) => `@${nameOf(userId, label)}`);
}

export function describeUser(u: PlankaUser): string {
  const name = u.name?.trim();
  const username = u.username?.trim();
  if (name && username) return `${name} (@${username})`;
  return name || (username ? `@${username}` : `#${u.id}`);
}

/** Validates and maps one board. Throws PlankaFormatError. */
export function mapPlankaBoard(bundle: PlankaBundle, opts: PlankaMapOptions): PlankaMapResult {
  const parsed = boardResponseSchema.safeParse(bundle.board);
  if (!parsed.success) {
    throw new PlankaFormatError(parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "board"}: ${i.message}`));
  }
  const { item, included: inc } = parsed.data;
  const baseFields = z.array(customFieldSchema).safeParse(bundle.baseFields);
  const allFields = [...inc.customFields, ...(baseFields.success ? baseFields.data : [])];
  const commentUsers = z.array(plankaUserSchema).safeParse(bundle.commentUsers);

  // People: everyone the board or a comment names, matched once.
  const users = new Map<string, PlankaUser>();
  for (const u of [...inc.users, ...(commentUsers.success ? commentUsers.data : [])]) if (!users.has(u.id)) users.set(u.id, u);
  const unmatched = new Set<string>();
  const assignableCache = new Map<string, string | undefined>();
  const assignee = (userId: string | null | undefined): string | undefined => {
    if (!userId) return undefined;
    if (assignableCache.has(userId)) return assignableCache.get(userId);
    const u = users.get(userId);
    const username = u ? opts.assignable(u) : undefined;
    if (u && !username) unmatched.add(describeUser(u));
    assignableCache.set(userId, username);
    return username;
  };
  const authorOf = (userId: string | null | undefined): string | undefined => {
    const u = userId ? users.get(userId) : undefined;
    return u ? opts.author(u) : undefined;
  };
  const mentionName = (userId: string, label: string) => {
    const u = users.get(userId);
    return (u && opts.author(u)) || u?.username || label || "user";
  };

  // Tags.
  const labelById = new Map<string, string>();
  const tagNames = new Set<string>();
  const tags: { name: string; color: string }[] = [];
  for (const label of [...inc.labels].sort(byPos)) {
    let name = clip((label.name ?? "").trim() || (label.color ?? "label"), 40);
    if (tagNames.has(name.toLowerCase())) name = clip(`${name} (${label.color ?? "2"})`, 40);
    if (tagNames.has(name.toLowerCase())) continue;
    tagNames.add(name.toLowerCase());
    labelById.set(label.id, name);
    tags.push({ name, color: plankaColor(label.color) });
  }

  // Custom fields: group name and field name, per group (board or card).
  const baseGroupName = new Map(bundle.baseGroups.map((g) => [String(g.id), g.name]));
  const groups = [...inc.customFieldGroups].sort((a, b) => Number(!!a.cardId) - Number(!!b.cardId) || byPos(a, b));
  const groupName = (g: (typeof groups)[number]) =>
    (g.name ?? (g.baseCustomFieldGroupId ? baseGroupName.get(g.baseCustomFieldGroupId) : null) ?? "").trim();
  /** The fields of a group, its own or its base group's. */
  const fieldsOf = (g: (typeof groups)[number]) =>
    allFields
      .filter((f) => f.customFieldGroupId === g.id || (!!g.baseCustomFieldGroupId && f.baseCustomFieldGroupId === g.baseCustomFieldGroupId))
      .sort(byPos);
  // Field names used by more than one group get the group name in front.
  const groupsByFieldName = new Map<string, Set<string>>();
  for (const g of groups) {
    for (const f of fieldsOf(g)) {
      const key = f.name.trim().toLowerCase();
      if (!key) continue;
      const set = groupsByFieldName.get(key) ?? new Set();
      set.add(groupName(g).toLowerCase());
      groupsByFieldName.set(key, set);
    }
  }
  const kanbunName = (g: (typeof groups)[number], fieldName: string) => {
    const plain = fieldName.trim();
    const shared = (groupsByFieldName.get(plain.toLowerCase())?.size ?? 0) > 1;
    const gName = groupName(g);
    return clip(shared && gName ? `${gName}: ${plain}` : plain, FIELD_NAME_MAX).trim();
  };
  const fields: ExportField[] = [];
  const fieldKeys = new Set<string>();
  const skippedFields: string[] = [];
  let room = opts.fieldRoom;
  /** "<groupId>:<fieldId>" -> Kanbun field name, for values. */
  const fieldNameFor = new Map<string, string>();
  for (const g of groups) {
    for (const f of fieldsOf(g)) {
      const name = kanbunName(g, f.name);
      if (!name) continue;
      const key = name.toLowerCase();
      if (!fieldKeys.has(key)) {
        if (!opts.existingFieldNames.has(key)) {
          if (room <= 0) {
            if (!skippedFields.includes(name)) skippedFields.push(name);
            continue;
          }
          room -= 1;
        }
        fieldKeys.add(key);
        fields.push({ name, type: "text", options: [], showOnCard: !!f.showOnFrontOfCard });
      }
      fieldNameFor.set(`${g.id}:${f.id}`, fields.find((x) => x.name.toLowerCase() === key)!.name);
    }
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
  const labelsByCard = group(inc.cardLabels, (r) => r.cardId);
  const membersByCard = group(inc.cardMemberships, (r) => r.cardId);
  const taskListsByCard = group(inc.taskLists, (r) => r.cardId);
  const tasksByList = group(inc.tasks, (r) => r.taskListId);
  const valuesByCard = group(inc.customFieldValues, (r) => r.cardId);
  const attachmentsByCard = group(inc.attachments, (r) => r.cardId);
  const commentsByCard = group(bundle.comments, (r) => String(r.cardId));

  const lists = inc.lists.filter((l) => l.type === "active" || l.type === "closed").sort(byPos);
  const listIds = new Set(lists.map((l) => l.id));
  const stats = {
    columns: lists.length,
    cards: 0,
    comments: 0,
    checklistItems: 0,
    tags: tags.length,
    fields: fields.length,
    members: 0,
    files: 0,
    filesTooLarge: 0,
  };
  const files: PlankaFile[] = [];
  const now = (opts.now ?? new Date()).toISOString();

  const cardsByList = new Map<string, ExportCard[]>();
  for (const card of [...inc.cards].sort(byPos)) {
    if (!listIds.has(card.listId)) continue;
    const taskLists = [...(taskListsByCard.get(card.id) ?? [])].sort(byPos);
    const checklist = taskLists.flatMap((tl) =>
      [...(tasksByList.get(tl.id) ?? [])].sort(byPos).map((task) => ({
        title: clip(taskLists.length > 1 && tl.name?.trim() ? `${tl.name.trim()}: ${task.name}` : task.name, 500).trim() || "-",
        done: !!task.isCompleted,
        assignee: assignee(task.assigneeUserId) ?? null,
      }))
    );
    const comments = [...(commentsByCard.get(card.id) ?? [])]
      .filter((c) => c.text.trim())
      .sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""))
      .map((c) => {
        const u = c.userId ? users.get(String(c.userId)) : undefined;
        return {
          author: authorOf(c.userId) ?? null,
          authorName: u ? clip(describeUser(u), 200) : "PLANKA",
          body: clip(flattenMentions(c.text.trim(), mentionName), 20_000),
          createdAt: isoOrNull(c.createdAt) ?? new Date(0).toISOString(),
        };
      });
    const assignees: string[] = [];
    for (const m of membersByCard.get(card.id) ?? []) {
      const username = assignee(m.userId);
      if (username && !assignees.includes(username)) assignees.push(username);
    }
    const values: Record<string, string> = {};
    for (const v of valuesByCard.get(card.id) ?? []) {
      const name = fieldNameFor.get(`${v.customFieldGroupId}:${v.customFieldId}`);
      const content = (v.content ?? "").trim();
      if (name && content && !(name in values)) values[name] = clip(content, 500);
    }
    const links: string[] = [];
    const leftOut: string[] = [];
    // The cover first: it is the card's picture in PLANKA.
    const cardAttachments = [...(attachmentsByCard.get(card.id) ?? [])].sort(
      (a, b) => Number(!!b.id && b.id === card.coverAttachmentId) - Number(!!a.id && a.id === card.coverAttachmentId)
    );
    for (const a of cardAttachments) {
      if (a.type === "link") {
        if (a.data?.url && /^https?:\/\//i.test(a.data.url)) {
          const label = (a.name ?? "").replace(/[[\]]/g, "").trim() || a.data.url;
          links.push(`- [${label}](${a.data.url.replace(/[()\s]/g, encodeURIComponent)})`);
        }
        continue;
      }
      if (a.type !== "file" || !a.id) continue;
      const urlName = plankaUrlName(a.data?.url);
      const fileName = clip((a.name ?? "").trim() || (urlName ? safeDecode(urlName) : "") || "file", 255);
      if (!urlName) continue;
      const size = a.data?.size ?? 0;
      if (size > opts.maxFileBytes) {
        stats.filesTooLarge += 1;
        leftOut.push(`- ${fileName.replace(/[[\]]/g, "")} (${formatMb(size)})`);
        continue;
      }
      stats.files += 1;
      files.push({ cardId: card.id, attachmentId: a.id, fileName, urlName });
    }
    let description = card.description ? flattenMentions(card.description, mentionName) : "";
    const addSection = (heading: string, lines: string[]) => {
      if (lines.length) description = `${description.trimEnd()}${description.trim() ? "\n\n" : ""}${heading}\n\n${lines.join("\n")}`;
    };
    addSection(opts.text.linksHeading, links);
    addSection(opts.text.filesLeftOut, leftOut);
    const seconds = card.stopwatch?.total ?? 0;
    const minutes = Math.min(ESTIMATE_MAX_MINUTES, Math.round(seconds / 60));

    stats.cards += 1;
    stats.comments += comments.length;
    stats.checklistItems += checklist.length;
    const list = cardsByList.get(card.listId) ?? [];
    list.push({
      id: card.id,
      title: clip(card.name.trim() || "Untitled", 500),
      description: description ? clip(description, 50_000) : null,
      priority: "normal",
      deadline: dateOnly(card.dueDate),
      createdAt: isoOrNull(card.createdAt) ?? undefined,
      createdBy: authorOf(card.creatorUserId) ?? null,
      tags: Array.from(new Set((labelsByCard.get(card.id) ?? []).map((l) => labelById.get(l.labelId)).filter((n): n is string => !!n))),
      assignees,
      checklist,
      comments,
      ...(Object.keys(values).length ? { fields: values } : {}),
      ...(minutes >= 1 ? { timeEntries: [{ user: opts.importer, startedAt: now, minutes, note: opts.text.stopwatchNote }] } : {}),
    });
    cardsByList.set(card.listId, list);
  }

  const members: { username: string; role: "member" | "observer" }[] = [];
  for (const m of inc.boardMemberships) {
    const username = assignee(m.userId);
    if (!username) continue;
    const role = m.role === "viewer" ? "observer" : "member";
    const existing = members.find((x) => x.username === username);
    if (existing) {
      if (role === "member") existing.role = "member";
    } else members.push({ username, role });
  }
  stats.members = members.length;

  const board: ExportBoard = {
    name: clip(item.name.trim() || opts.text.fallbackName, 120),
    color: PALETTE[0],
    members,
    tags,
    fields,
    columns: (lists.length ? lists : [{ id: "", name: opts.text.fallbackName, type: "active", position: 0 }]).map((l) => ({
      name: clip((l.name ?? "").trim() || "Untitled", 80),
      cards: cardsByList.get(l.id) ?? [],
    })),
  };
  return { board, stats, files, skippedFields, unmatchedUsers: Array.from(unmatched).sort((a, b) => a.localeCompare(b)) };
}
