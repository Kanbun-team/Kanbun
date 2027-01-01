import type { Prisma } from "@prisma/client";
import { can, type BoardRole } from "@/lib/permissions";
import { prisma } from "@/lib/db-local";
import { PALETTE } from "@/lib/palette";
import type { ImportBoard } from "@/lib/transfer/format";
import type { CsvPlan } from "@/lib/transfer/csv-import";
import { automationFromExport } from "@/lib/automations";
import { TIME_NOTE_MAX } from "@/lib/time-tracking";
import {
  cleanOptionNames,
  MAX_FIELD_OPTIONS,
  MAX_FIELDS_PER_BOARD,
  newOptionId,
  normalizeFieldValue,
  withPeople,
  toFieldDef,
  type FieldDef,
} from "@/lib/custom-fields";

// Writes imported boards and CSV rows. Every import runs in one transaction:
// a file either lands completely or not at all. Server-only.

type Tx = Prisma.TransactionClient;

/** Imports can be large; give the transaction room (defaults are 5 seconds). */
export const IMPORT_TX = { timeout: 120_000, maxWait: 10_000 } as const;

export interface Importer {
  id: string;
  username: string;
}

export interface BoardImportStats {
  columns: number;
  cards: number;
  comments: number;
  checklistItems: number;
  tags: number;
  members: number;
  /** Usernames in the file with no active Kanbun user: left out. */
  unmatchedUsers: string[];
}

type UserIndex = Map<string, { id: string; active: boolean; guest?: boolean }>;

async function userIndex(tx: Tx): Promise<UserIndex> {
  const users = await tx.user.findMany({ select: { id: true, username: true, deactivatedAt: true, role: true } });
  return new Map(
    users.map((u) => [u.username.toLowerCase(), { id: u.id, active: !u.deactivatedAt, guest: can.isGuest(u.role) }])
  );
}

/** owner > member > observer: a user keeps the strongest role the file gives them. */
const ROLE_RANK: Record<BoardRole, number> = { observer: 0, member: 1, owner: 2 };

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const tagKey = (name: string) => clip(name.trim(), 40).toLowerCase();
const dayDate = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00.000Z`) : null);
const parseDate = (d: string | null | undefined) => {
  if (!d) return undefined;
  const date = new Date(d);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

async function createBoardRow(tx: Tx, board: ImportBoard, importer: Importer): Promise<string> {
  const category = board.category
    ? await tx.boardCategory.findFirst({ where: { name: board.category }, select: { id: true } })
    : null;
  const last = await tx.board.findFirst({
    where: { categoryId: category?.id ?? null },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  const created = await tx.board.create({
    data: {
      name: clip(board.name, 120),
      description: board.description ? clip(board.description, 2000) : null,
      color: board.color,
      archived: board.archived,
      categoryId: category?.id ?? null,
      position: (last?.position ?? -1) + 1,
      createdById: importer.id,
    },
    select: { id: true },
  });
  return created.id;
}

/**
 * Creates one board from validated export data, owned by the importer.
 * `originallyBy` formats the prefix of comments whose author is not a user here.
 *
 * With `intoBoardId` the content is added to that existing board instead
 * (the caller checked the importer may manage it): columns, tags and custom
 * fields are matched by name (ignoring case) and created when missing (a
 * dropdown of the board gains the options it lacks), cards
 * go to the end of their columns, and nobody is added to the board: people
 * who are not members already are left out (reported as unmatched). The
 * board's own settings (name, color, members) stay as they are.
 */
export async function writeBoard(
  tx: Tx,
  board: ImportBoard,
  importer: Importer,
  opts: { originallyBy: (name: string, date: string) => string; users?: UserIndex; intoBoardId?: string }
): Promise<{ boardId: string; stats: BoardImportStats; cardIds: Map<string, string> }> {
  const users = opts.users ?? (await userIndex(tx));
  const unmatched = new Set<string>();
  const into = opts.intoBoardId ?? null;
  const memberRoles = new Map<string, BoardRole>();
  if (into) {
    for (const m of await tx.boardMember.findMany({ where: { boardId: into }, select: { userId: true, role: true } })) {
      memberRoles.set(m.userId, m.role as BoardRole);
    }
  } else memberRoles.set(importer.id, "owner");
  const existingMembers = new Set(into ? memberRoles.keys() : []);

  /** Resolves a username to an active user and makes them a board member. */
  const member = (username: string | null | undefined, role: BoardRole = "member"): string | null => {
    if (!username) return null;
    const user = users.get(username.toLowerCase());
    if (!user || !user.active || (into && !existingMembers.has(user.id))) {
      unmatched.add(username.toLowerCase());
      return null;
    }
    // Importing into a board never changes who is on it.
    if (into) return user.id;
    // Guests are never owners.
    const wanted: BoardRole = user.guest && role === "owner" ? "member" : role;
    const current = memberRoles.get(user.id);
    if (!current || ROLE_RANK[wanted] > ROLE_RANK[current]) memberRoles.set(user.id, wanted);
    return user.id;
  };
  /** Any user (deactivated ones too) for authorship, without membership. */
  const author = (username: string | null | undefined): string | null =>
    username ? (users.get(username.toLowerCase())?.id ?? null) : null;

  if (!into) for (const m of board.members) member(m.username, m.role);

  const boardId = into ?? (await createBoardRow(tx, board, importer));

  // Tags: the board's own list first, then any name only used on a card.
  const tagIds = new Map<string, string>();
  let tagPosition = 0;
  if (into) {
    for (const tag of await tx.boardTag.findMany({ where: { boardId }, orderBy: { position: "asc" } })) {
      if (!tagIds.has(tagKey(tag.name))) tagIds.set(tagKey(tag.name), tag.id);
      tagPosition = Math.max(tagPosition, tag.position + 1);
    }
  }
  let newTags = 0;
  const ensureTag = async (name: string, color?: string) => {
    const key = tagKey(name);
    if (!key || tagIds.has(key)) return;
    const tag = await tx.boardTag.create({
      data: { boardId, name: clip(name.trim(), 40), color: color ?? PALETTE[tagIds.size % PALETTE.length], position: tagPosition++ },
      select: { id: true },
    });
    tagIds.set(key, tag.id);
    newTags += 1;
  };
  for (const tag of board.tags) await ensureTag(tag.name, tag.color);

  // Custom fields, by name (ignoring case). Cards' values that do not fit
  // their field (an unknown option, text in a number field) are skipped.
  const fieldByName = new Map<string, FieldDef>();
  let fieldPosition = 0;
  let fieldRows = 0;
  if (into) {
    for (const row of await tx.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } })) {
      fieldRows += 1;
      fieldPosition = Math.max(fieldPosition, row.position + 1);
      const def = toFieldDef(row);
      const key = row.name.trim().toLowerCase();
      if (def && !fieldByName.has(key)) fieldByName.set(key, def);
    }
  }
  for (const f of board.fields) {
    const key = f.name.trim().toLowerCase();
    const existing = key ? fieldByName.get(key) : undefined;
    if (existing) {
      // A dropdown of the board gains the options the file uses that it
      // lacks (up to the limit), so those values are not dropped.
      if (existing.type === "dropdown" && f.type === "dropdown") {
        const have = new Set(existing.options.map((o) => o.name.toLowerCase()));
        const missing = cleanOptionNames(f.options).filter((name) => !have.has(name.toLowerCase()));
        const added = missing.slice(0, Math.max(0, MAX_FIELD_OPTIONS - existing.options.length));
        if (added.length > 0) {
          const ids = existing.options.map((o) => o.id);
          const options = [
            ...existing.options,
            ...added.map((name) => {
              const id = newOptionId(ids);
              ids.push(id);
              return { id, name };
            }),
          ];
          await tx.boardCustomField.update({ where: { id: existing.id }, data: { options: JSON.stringify(options) } });
          existing.options = options;
        }
      }
      continue;
    }
    if (!key || fieldRows >= MAX_FIELDS_PER_BOARD) continue;
    const ids: string[] = [];
    const options =
      f.type === "dropdown"
        ? cleanOptionNames(f.options)
            .slice(0, MAX_FIELD_OPTIONS)
            .map((name) => {
              const id = newOptionId(ids);
              ids.push(id);
              return { id, name };
            })
        : [];
    if (f.type === "dropdown" && options.length === 0) continue;
    const row = await tx.boardCustomField.create({
      data: {
        boardId,
        name: clip(f.name.trim(), 40),
        type: f.type,
        options: JSON.stringify(options),
        position: fieldPosition++,
        showOnCard: f.showOnCard === true,
      },
      select: { id: true, name: true },
    });
    fieldRows += 1;
    fieldByName.set(key, { id: row.id, name: row.name, type: f.type, options });
  }
  const fieldValues = (values: Record<string, string | number | boolean> | undefined) => {
    const out: { fieldId: string; value: string }[] = [];
    for (const [name, raw] of Object.entries(values ?? {})) {
      const field = fieldByName.get(name.trim().toLowerCase());
      if (!field || out.some((v) => v.fieldId === field.id)) continue;
      if (field.type === "person") {
        // A user name, resolved like an assignee: only people who are (or,
        // on a new board, become) members of the board.
        const userId = typeof raw === "string" ? member(raw.trim()) : null;
        if (userId) out.push({ fieldId: field.id, value: userId });
        continue;
      }
      const result = normalizeFieldValue(field, raw);
      if (result.ok && result.value !== null) out.push({ fieldId: field.id, value: result.value });
    }
    return out;
  };

  const stats: BoardImportStats = {
    columns: 0,
    cards: 0,
    comments: 0,
    checklistItems: 0,
    tags: 0,
    members: 0,
    unmatchedUsers: [],
  };
  const newIdByFileId = new Map<string, string>();
  const blocks: { from: string; to: string }[] = [];
  const activity: Prisma.CardActivityCreateManyInput[] = [];

  // Existing columns (only when importing into a board), by name.
  const existingColumns = new Map<string, string>();
  let columnPosition = 0;
  if (into) {
    for (const c of await tx.boardColumn.findMany({ where: { boardId }, orderBy: { position: "asc" } })) {
      if (!existingColumns.has(c.name.toLowerCase())) existingColumns.set(c.name.toLowerCase(), c.id);
      columnPosition = Math.max(columnPosition, c.position + 1);
    }
  }

  for (const col of board.columns) {
    let columnId = existingColumns.get(clip(col.name, 80).toLowerCase());
    let firstPosition = 0;
    if (columnId) {
      const lastCard = await tx.taskCard.findFirst({ where: { columnId }, orderBy: { position: "desc" }, select: { position: true } });
      firstPosition = (lastCard?.position ?? -1) + 1;
    } else {
      const created = await tx.boardColumn.create({
        data: { boardId, name: clip(col.name, 80), position: columnPosition++, wipLimit: col.wipLimit ?? null },
        select: { id: true },
      });
      columnId = created.id;
      stats.columns += 1;
    }
    const column = { id: columnId };
    for (const [index, card] of col.cards.entries()) {
      const position = firstPosition + index;
      for (const name of card.tags) await ensureTag(name);
      const assigneeIds = Array.from(new Set(card.assignees.map((u) => member(u)).filter((id): id is string => !!id)));
      const createdAt = parseDate(card.createdAt);
      const row = await tx.taskCard.create({
        data: {
          columnId: column.id,
          title: clip(card.title, 200),
          description: card.description ? clip(card.description, 20_000) : null,
          position,
          priority: card.priority,
          coverColor: card.coverColor ?? null,
          deadline: dayDate(card.deadline),
          archivedAt: parseDate(card.archivedAt),
          createdById: author(card.createdBy) ?? importer.id,
          ...(createdAt ? { createdAt } : {}),
          tags: {
            create: Array.from(new Set(card.tags.map((n) => tagIds.get(tagKey(n))).filter((id): id is string => !!id))).map(
              (tagId) => ({ tagId })
            ),
          },
          assignees: { create: assigneeIds.map((userId) => ({ userId })) },
          fieldValues: { create: fieldValues(card.fields) },
          estimateMinutes: card.estimateMinutes ?? null,
          timeEntries: {
            create: (card.timeEntries ?? []).map((entry) => {
              const startedAt = new Date(entry.startedAt);
              const userId = author(entry.user);
              // Someone who is not a user here: logged by the importer, with
              // them named in the note. A deleted account stays unnamed.
              const unknown = !userId && entry.user;
              const note = unknown
                ? [opts.originallyBy(entry.user!, entry.startedAt.slice(0, 10)), entry.note].filter(Boolean).join(": ")
                : entry.note;
              return {
                userId: unknown ? importer.id : userId,
                startedAt,
                endedAt: new Date(startedAt.getTime() + entry.minutes * 60_000),
                minutes: entry.minutes,
                note: note ? clip(note, TIME_NOTE_MAX) : null,
              };
            }),
          },
          subtasks: {
            create: card.checklist.map((item, i) => ({
              title: clip(item.title, 500),
              done: item.done,
              position: i,
              completedAt: item.done ? new Date() : null,
              dueDate: dayDate(item.dueDate),
              assigneeId: member(item.assignee),
            })),
          },
          comments: {
            create: card.comments.map((c) => {
              const authorId = author(c.author);
              const createdAt = parseDate(c.createdAt);
              // Unknown authors: the importer posts it, with the original author named.
              const body =
                authorId || !(c.authorName || c.author)
                  ? c.body
                  : `${opts.originallyBy(c.authorName || c.author || "", c.createdAt.slice(0, 10))}\n\n${c.body}`;
              return { authorId: authorId ?? importer.id, body: clip(body, 20_000), ...(createdAt ? { createdAt } : {}) };
            }),
          },
        },
        select: { id: true },
      });
      newIdByFileId.set(card.id, row.id);
      for (const to of card.blocks) blocks.push({ from: card.id, to });
      stats.cards += 1;
      stats.comments += card.comments.length;
      stats.checklistItems += card.checklist.length;

      if (card.activity?.length) {
        for (const a of card.activity) {
          const data = JSON.stringify(a.data);
          activity.push({
            cardId: row.id,
            boardId,
            type: a.type,
            data: data.length <= 4000 ? data : "{}",
            actorId: author(a.actor),
            createdAt: parseDate(a.createdAt),
          });
        }
      } else {
        activity.push({
          cardId: row.id,
          boardId,
          type: "created",
          data: JSON.stringify({ column: clip(col.name, 80), columnId: column.id }),
          actorId: importer.id,
        });
      }
    }
  }

  const seen = new Set<string>();
  const blockRows: Prisma.TaskBlockCreateManyInput[] = [];
  for (const b of blocks) {
    const blockerId = newIdByFileId.get(b.from);
    const blockedId = newIdByFileId.get(b.to);
    const key = `${blockerId}:${blockedId}`;
    if (!blockerId || !blockedId || blockerId === blockedId || seen.has(key)) continue;
    seen.add(key);
    blockRows.push({ blockerId, blockedId, createdById: importer.id });
  }
  if (blockRows.length) await tx.taskBlock.createMany({ data: blockRows });
  for (let i = 0; i < activity.length; i += 500) {
    await tx.cardActivity.createMany({ data: activity.slice(i, i + 500) });
  }

  for (const tpl of board.templates) {
    await tx.cardTemplate.create({
      data: {
        boardId,
        name: clip(tpl.name, 80),
        title: clip(tpl.title, 200),
        description: tpl.description ? clip(tpl.description, 20_000) : null,
        priority: tpl.priority,
        tagIds: JSON.stringify(tpl.tags.map((n) => tagIds.get(tagKey(n))).filter(Boolean)),
        checklist: JSON.stringify(tpl.checklist.map((s) => clip(s, 500))),
        createdById: importer.id,
      },
    });
  }

  // Automation rules: by column, tag and member name on the new board.
  const columnIdByName = new Map<string, string>();
  for (const col of await tx.boardColumn.findMany({ where: { boardId }, orderBy: { position: "asc" } })) {
    if (!columnIdByName.has(col.name.toLowerCase())) columnIdByName.set(col.name.toLowerCase(), col.id);
  }
  for (const exp of board.automations) {
    const rule = automationFromExport(
      { ...exp, column: exp.column ?? null },
      {
        column: (name) => columnIdByName.get(name.toLowerCase()),
        tag: (name) => tagIds.get(tagKey(name)),
        // Only people who are members of the imported board anyway.
        user: (username) => {
          const user = users.get(username.toLowerCase());
          return user?.active && memberRoles.has(user.id) ? user.id : undefined;
        },
      }
    );
    if (!rule) continue;
    await tx.automationRule.create({
      data: {
        boardId,
        name: rule.name,
        trigger: rule.trigger,
        columnId: rule.columnId,
        actions: JSON.stringify(rule.actions),
        enabled: rule.enabled,
        createdById: importer.id,
      },
    });
  }

  if (!into) {
    await tx.boardMember.createMany({
      data: Array.from(memberRoles, ([userId, role]) => ({ boardId, userId, role })),
    });
  }

  // Into an existing board: only what this import added.
  stats.tags = into ? newTags : tagIds.size;
  stats.members = memberRoles.size;
  stats.unmatchedUsers = Array.from(unmatched).sort();
  // New card ids by the card `id`s of the file, for callers that attach files afterwards.
  return { boardId, stats, cardIds: newIdByFileId };
}

/** Imports every board of a validated export in one transaction. */
export async function importBoards(
  boards: ImportBoard[],
  importer: Importer,
  originallyBy: (name: string, date: string) => string
) {
  return prisma.$transaction(async (tx) => {
    const users = await userIndex(tx);
    const results = [];
    for (const board of boards) results.push(await writeBoard(tx, board, importer, { originallyBy, users }));
    return results;
  }, IMPORT_TX);
}

export interface CsvImportResult {
  cards: number;
  newColumns: number;
  newTags: number;
  newFields: number;
  /** The fields the import created, for the audit log. */
  createdFields: { id: string; name: string; type: string }[];
}

/**
 * Creates the new custom fields of a CSV plan and returns every planned
 * field as a definition, by PlannedField.key. Checked again against the
 * board as it is now: a field deleted since the preview, a name taken in the
 * meantime by a field of another type, or the field limit leave the column out.
 */
async function csvPlanFields(tx: Tx, boardId: string, plan: CsvPlan) {
  const rows = await tx.boardCustomField.findMany({ where: { boardId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
  const existing = rows.map(toFieldDef).filter((f): f is FieldDef => f !== null);
  let count = rows.length;
  let position = rows.reduce((max, r) => Math.max(max, r.position + 1), 0);
  const defs = new Map<string, FieldDef>();
  const created: { id: string; name: string; type: string }[] = [];
  for (const planned of plan.fields) {
    if (planned.fieldId) {
      const def = existing.find((f) => f.id === planned.fieldId);
      if (def) defs.set(planned.key, def);
      continue;
    }
    const sameName = existing.find((f) => f.name.trim().toLowerCase() === planned.name.trim().toLowerCase());
    if (sameName) {
      if (sameName.type === planned.type) defs.set(planned.key, sameName);
      continue;
    }
    if (count >= MAX_FIELDS_PER_BOARD) continue;
    const ids: string[] = [];
    const options =
      planned.type === "dropdown"
        ? cleanOptionNames(planned.newOptions)
            .slice(0, MAX_FIELD_OPTIONS)
            .map((name) => {
              const id = newOptionId(ids);
              ids.push(id);
              return { id, name };
            })
        : [];
    if (planned.type === "dropdown" && options.length === 0) continue;
    const row = await tx.boardCustomField.create({
      data: { boardId, name: planned.name, type: planned.type, options: JSON.stringify(options), position: position++ },
      select: { id: true, name: true },
    });
    count += 1;
    const def: FieldDef = { id: row.id, name: row.name, type: planned.type, options };
    existing.push(def);
    defs.set(planned.key, def);
    created.push({ id: row.id, name: row.name, type: planned.type });
  }
  return { defs, created };
}

/**
 * Adds planned CSV rows to the end of their columns, creating missing
 * columns, tags and custom fields, and sets the cards' field values.
 */
export async function writeCsvPlan(
  boardId: string,
  plan: CsvPlan,
  importer: Importer,
  /** The note on the time entry that carries a row's time spent. */
  timeNote: string
): Promise<CsvImportResult> {
  return prisma.$transaction(async (tx) => {
    const columns = await tx.boardColumn.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    const columnIds = new Map(columns.map((c) => [c.name.toLowerCase(), c.id]));
    let nextColumnPos = (columns.at(-1)?.position ?? -1) + 1;
    let newColumns = 0;
    const columnId = async (name: string) => {
      const key = name.toLowerCase();
      const existing = columnIds.get(key);
      if (existing) return existing;
      const col = await tx.boardColumn.create({ data: { boardId, name, position: nextColumnPos++ }, select: { id: true } });
      columnIds.set(key, col.id);
      newColumns += 1;
      return col.id;
    };

    const tags = await tx.boardTag.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    const tagIds = new Map(tags.map((t) => [t.name.toLowerCase(), t.id]));
    let nextTagPos = (tags.at(-1)?.position ?? -1) + 1;
    let newTags = 0;
    const tagId = async (name: string) => {
      const key = name.toLowerCase();
      const existing = tagIds.get(key);
      if (existing) return existing;
      const tag = await tx.boardTag.create({
        data: { boardId, name, color: PALETTE[(tags.length + newTags) % PALETTE.length], position: nextTagPos++ },
        select: { id: true },
      });
      tagIds.set(key, tag.id);
      newTags += 1;
      return tag.id;
    };

    // Only current board members can be assigned (the plan already checked;
    // this guards against a member removed between preview and import).
    const members = await tx.boardMember.findMany({
      where: { boardId, user: { deactivatedAt: null } },
      select: { userId: true, user: { select: { username: true, displayName: true } } },
    });
    const memberIds = new Map(members.map((m) => [m.user.username.toLowerCase(), m.userId]));

    const { defs: fieldDefs, created: createdFields } = await csvPlanFields(tx, boardId, plan);
    // Person fields choose from the board's members (by user name or name).
    const people = members.map((m) => ({ id: m.userId, name: m.user.displayName || m.user.username, username: m.user.username }));
    for (const [key, def] of fieldDefs) if (def.type === "person") fieldDefs.set(key, withPeople([def], people)[0]);
    /** A card's planned values as rows, checked once more against the field. */
    const fieldValues = (values: Record<string, string>) => {
      const out: { fieldId: string; value: string }[] = [];
      for (const [key, raw] of Object.entries(values ?? {})) {
        const field = fieldDefs.get(key);
        if (!field) continue;
        const result = normalizeFieldValue(field, raw);
        if (result.ok && result.value !== null) out.push({ fieldId: field.id, value: result.value });
      }
      return out;
    };

    const now = new Date();
    const nextPos = new Map<string, number>();
    const activity: Prisma.CardActivityCreateManyInput[] = [];
    for (const card of plan.cards) {
      const colId = await columnId(card.column);
      if (!nextPos.has(colId)) {
        const lastCard = await tx.taskCard.findFirst({
          where: { columnId: colId },
          orderBy: { position: "desc" },
          select: { position: true },
        });
        nextPos.set(colId, (lastCard?.position ?? -1) + 1);
      }
      const position = nextPos.get(colId)!;
      nextPos.set(colId, position + 1);
      const cardTagIds: string[] = [];
      for (const name of card.tags) cardTagIds.push(await tagId(name));
      const row = await tx.taskCard.create({
        data: {
          columnId: colId,
          title: card.title,
          description: card.description,
          position,
          priority: card.priority,
          deadline: dayDate(card.deadline),
          archivedAt: card.archived ? (dayDate(card.archivedOn) ?? new Date()) : null,
          createdById: importer.id,
          tags: { create: Array.from(new Set(cardTagIds)).map((id) => ({ tagId: id })) },
          assignees: {
            create: card.assignees
              .map((u) => memberIds.get(u))
              .filter((id): id is string => !!id)
              .map((userId) => ({ userId })),
          },
          fieldValues: { create: fieldValues(card.fields) },
          estimateMinutes: card.estimateMinutes,
          // The file has a total, not who worked when: one entry by the
          // importer, dated now, and marked as imported.
          ...(card.spentMinutes
            ? {
                timeEntries: {
                  create: [{ userId: importer.id, startedAt: now, endedAt: now, minutes: card.spentMinutes, note: clip(timeNote, TIME_NOTE_MAX) }],
                },
              }
            : {}),
        },
        select: { id: true },
      });
      activity.push({
        cardId: row.id,
        boardId,
        type: "created",
        data: JSON.stringify({ column: card.column, columnId: colId }),
        actorId: importer.id,
      });
    }
    for (let i = 0; i < activity.length; i += 500) {
      await tx.cardActivity.createMany({ data: activity.slice(i, i + 500) });
    }
    return { cards: plan.cards.length, newColumns, newTags, newFields: createdFields.length, createdFields };
  }, IMPORT_TX);
}
