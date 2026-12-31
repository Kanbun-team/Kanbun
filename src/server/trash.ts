import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { isStoredValueValid, toFieldDefs, type FieldDef } from "@/lib/custom-fields";
import { withBoardPeople } from "@/server/custom-fields";
import { removeAttachmentFiles } from "@/server/attachment-storage";
import { announceBoardChanges, syncGroupBoards, type BoardChange } from "@/server/group-boards";

// Deleting a card, column or board stores its whole subtree as a JSON
// snapshot in TrashItem and then removes the live rows. Restoring recreates
// the rows with their original ids. References that no longer exist (a user
// deleted since, a tag removed) are dropped or nulled instead of failing.

type Tx = Prisma.TransactionClient;

export const TRASH_RETENTION_DAYS = 30;
const RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Items deleted before this moment have expired. */
export function trashCutoff(): Date {
  return new Date(Date.now() - RETENTION_MS);
}

export type TrashKind = "card" | "column" | "board";

interface CardSnapshot {
  id: string;
  columnId: string;
  title: string;
  description: string | null;
  position: number;
  priority: string;
  coverColor: string | null;
  deadline: string | null;
  createdAt: string;
  createdById: string | null;
  assigneeIds: string[];
  tagIds: string[];
  subtasks: {
    id: string;
    title: string;
    done: boolean;
    position: number;
    createdAt: string;
    completedAt: string | null;
    completedById: string | null;
    // Added in v0.6; older snapshots lack them.
    assigneeId?: string | null;
    dueDate?: string | null;
  }[];
  /** Metadata only: the files stay on disk until the trash item is purged. Added in v0.6. */
  attachments?: {
    id: string;
    uploaderId: string | null;
    fileName: string;
    mimeType: string;
    size: number;
    storageKey: string;
    width: number | null;
    height: number | null;
    createdAt: string;
  }[];
  comments: { id: string; authorId: string | null; body: string; createdAt: string }[];
  blocks: { id: string; blockerId: string; blockedId: string; createdAt: string; createdById: string | null }[];
  /** Missing in snapshots taken before watchers existed. */
  watcherIds?: string[];
  /**
   * Added in v1.5: set when the card was archived. A restore from the trash
   * brings it back archived (to the board's archive, not onto the board).
   */
  archivedAt?: string | null;
  /** Added in v1.6: custom field values. A value whose field is gone is not restored. */
  fieldValues?: { fieldId: string; value: string }[];
  /** Added in v1.7: time tracking. A running timer is kept as it was. */
  estimateMinutes?: number | null;
  timeEntries?: {
    id: string;
    userId: string | null;
    startedAt: string;
    endedAt: string | null;
    minutes: number;
    note: string | null;
    createdAt: string;
  }[];
}

interface ColumnSnapshot {
  id: string;
  boardId: string;
  name: string;
  position: number;
  wipLimit: number | null;
  cards: CardSnapshot[];
}

interface BoardSnapshot {
  id: string;
  name: string;
  description: string | null;
  color: string;
  position: number;
  archived: boolean;
  /** Added in v1.5. */
  autoArchiveAfterDays?: number | null;
  createdAt: string;
  createdById: string | null;
  categoryId: string | null;
  members: { userId: string; role: string; addedAt: string; viaGroup?: boolean }[];
  /** SCIM groups the board was linked to. Missing in older snapshots. */
  scimGroups?: { groupId: string; role: string }[];
  tags: { id: string; name: string; color: string; position: number; createdAt: string }[];
  columns: ColumnSnapshot[];
  /** Missing in snapshots taken before watchers existed. */
  watcherIds?: string[];
  // Optional: snapshots taken before card templates existed lack them.
  templates?: {
    id: string;
    name: string;
    title: string;
    description: string | null;
    priority: string;
    tagIds: string;
    checklist: string;
    createdById: string | null;
    createdAt: string;
  }[];
  recurrences?: {
    id: string;
    templateId: string | null;
    columnId: string | null;
    rule: string;
    weekday: number | null;
    monthDay: number | null;
    timeOfDay: string | null;
    nextRunAt: string;
    lastRunAt: string | null;
    active: boolean;
    createdById: string | null;
    createdAt: string;
  }[];
  /** Added in v1.0. Delivery history is not kept. */
  webhooks?: {
    id: string;
    url: string;
    secret: string;
    events: string;
    active: boolean;
    createdById: string | null;
    createdAt: string;
  }[];
  /** Added in v1.6. The URL stays encrypted; delivery history is not kept. */
  chatWebhooks?: {
    id: string;
    provider: string;
    name: string;
    urlEnc: string;
    urlHint: string;
    events: string;
    locale: string;
    active: boolean;
    createdById: string | null;
    createdAt: string;
  }[];
  /**
   * Added in v1.6. The password stays encrypted; the record of processed
   * messages is not kept. Restored switched off.
   */
  mailbox?: {
    id: string;
    host: string;
    port: number;
    security: string;
    username: string;
    passwordEnc: string;
    /** Added in v1.7, absent before: "password". The token stays encrypted. */
    authType?: string;
    oauthTokenEnc?: string | null;
    folder: string;
    columnId: string | null;
    createdById: string | null;
    createdAt: string;
  } | null;
  /** Added in v1.7. The record of messages already taken is not kept. */
  inboundAddress?: {
    id: string;
    token: string;
    columnId: string | null;
    enabled: boolean;
    createdById: string | null;
    createdAt: string;
  } | null;
  /** Added in v1.6. The cards' values are in their own snapshots. */
  customFields?: {
    id: string;
    name: string;
    type: string;
    options: string;
    position: number;
    /** Added in v1.7; older snapshots restore the field hidden. */
    showOnCard?: boolean;
    createdAt: string;
  }[];
  /** Added in v1.4. The record of past rule runs is not part of it. */
  automations?: {
    id: string;
    name: string;
    trigger: string;
    columnId: string | null;
    actions: string;
    enabled: boolean;
    createdById: string | null;
    createdAt: string;
  }[];
}

const cardInclude = {
  assignees: { select: { userId: true } },
  tags: { select: { tagId: true } },
  subtasks: true,
  comments: true,
  blocking: true,
  blockedBy: true,
  watchers: { select: { userId: true } },
  attachments: true,
  fieldValues: { select: { fieldId: true, value: true } },
  timeEntries: true,
} satisfies Prisma.TaskCardInclude;

type CardWithRelations = Prisma.TaskCardGetPayload<{ include: typeof cardInclude }>;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function snapshotCard(card: CardWithRelations): CardSnapshot {
  const blocks = new Map<string, CardSnapshot["blocks"][number]>();
  for (const b of [...card.blocking, ...card.blockedBy]) {
    blocks.set(b.id, {
      id: b.id,
      blockerId: b.blockerId,
      blockedId: b.blockedId,
      createdAt: b.createdAt.toISOString(),
      createdById: b.createdById,
    });
  }
  return {
    id: card.id,
    columnId: card.columnId,
    title: card.title,
    description: card.description,
    position: card.position,
    priority: card.priority,
    coverColor: card.coverColor,
    deadline: iso(card.deadline),
    createdAt: card.createdAt.toISOString(),
    createdById: card.createdById,
    assigneeIds: card.assignees.map((a) => a.userId),
    tagIds: card.tags.map((t) => t.tagId),
    subtasks: card.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      done: s.done,
      position: s.position,
      createdAt: s.createdAt.toISOString(),
      completedAt: iso(s.completedAt),
      completedById: s.completedById,
      assigneeId: s.assigneeId,
      dueDate: iso(s.dueDate),
    })),
    attachments: card.attachments.map((a) => ({
      id: a.id,
      uploaderId: a.uploaderId,
      fileName: a.fileName,
      mimeType: a.mimeType,
      size: a.size,
      storageKey: a.storageKey,
      width: a.width,
      height: a.height,
      createdAt: a.createdAt.toISOString(),
    })),
    comments: card.comments.map((c) => ({
      id: c.id,
      authorId: c.authorId,
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    })),
    blocks: [...blocks.values()],
    watcherIds: card.watchers.map((w) => w.userId),
    archivedAt: iso(card.archivedAt),
    fieldValues: card.fieldValues.map((v) => ({ fieldId: v.fieldId, value: v.value })),
    estimateMinutes: card.estimateMinutes,
    timeEntries: card.timeEntries.map((e) => ({
      id: e.id,
      userId: e.userId,
      startedAt: e.startedAt.toISOString(),
      endedAt: iso(e.endedAt),
      minutes: e.minutes,
      note: e.note,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

/** Storage keys of the attachment files held by a trash item's snapshot. */
export function snapshotStorageKeys(kind: string, payload: string): string[] {
  try {
    const snap = JSON.parse(payload) as CardSnapshot | ColumnSnapshot | BoardSnapshot;
    const cards: CardSnapshot[] =
      kind === "card"
        ? [snap as CardSnapshot]
        : kind === "column"
          ? (snap as ColumnSnapshot).cards
          : (snap as BoardSnapshot).columns.flatMap((c) => c.cards);
    return cards.flatMap((c) => (c.attachments ?? []).map((a) => a.storageKey));
  } catch {
    return [];
  }
}

/** Ids of the cards held by a trash item's snapshot. */
export function snapshotCardIds(kind: string, payload: string): string[] {
  try {
    const snap = JSON.parse(payload) as CardSnapshot | ColumnSnapshot | BoardSnapshot;
    if (kind === "card") return [(snap as CardSnapshot).id];
    if (kind === "column") return (snap as ColumnSnapshot).cards.map((c) => c.id);
    return (snap as BoardSnapshot).columns.flatMap((c) => c.cards.map((card) => card.id));
  } catch {
    return [];
  }
}

// Rows that point at a card without a foreign key (so they survive the card
// sitting in the trash) and mean nothing once it is gone for good. Move
// events stay: they feed the activity heatmaps and carry the card title.
async function purgeCardLeftovers(tx: Tx, cardIds: string[]): Promise<void> {
  for (let i = 0; i < cardIds.length; i += 500) {
    const chunk = cardIds.slice(i, i + 500);
    // Defensive: keep the rows of any id that is a live card again.
    const live = await tx.taskCard.findMany({ where: { id: { in: chunk } }, select: { id: true } });
    const liveIds = new Set(live.map((c) => c.id));
    const gone = chunk.filter((id) => !liveIds.has(id));
    if (gone.length === 0) continue;
    await tx.cardActivity.deleteMany({ where: { cardId: { in: gone } } });
    await tx.dueSoonNotice.deleteMany({ where: { cardId: { in: gone } } });
    await tx.automationRun.deleteMany({ where: { cardId: { in: gone } } });
    await tx.notification.deleteMany({ where: { cardId: { in: gone } } });
  }
}

/**
 * Drops trash items deleted before `cutoff`, with the card history and other
 * rows of their cards. Returns the storage keys of their attachment files,
 * which the caller removes once the transaction has committed, so a rollback
 * keeps them.
 */
export async function purgeExpired(tx: Tx, cutoff: Date = trashCutoff()): Promise<string[]> {
  const expired = await tx.trashItem.findMany({
    where: { deletedAt: { lt: cutoff } },
    select: { id: true, kind: true, payload: true },
  });
  if (expired.length === 0) return [];
  await tx.trashItem.deleteMany({ where: { id: { in: expired.map((e) => e.id) } } });
  await purgeCardLeftovers(tx, expired.flatMap((e) => snapshotCardIds(e.kind, e.payload)));
  return expired.flatMap((e) => snapshotStorageKeys(e.kind, e.payload));
}

/** Background job: purge expired trash even when nobody deletes anything. */
export async function runTrashPurge(now: Date = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - RETENTION_MS);
  const keys = await prisma.$transaction((tx) => purgeExpired(tx, cutoff));
  if (keys.length) await removeAttachmentFiles(keys);
}

async function withPurge(run: (tx: Tx) => Promise<string>): Promise<string> {
  let keys: string[] = [];
  const id = await prisma.$transaction(async (tx) => {
    const result = await run(tx);
    keys = await purgeExpired(tx);
    return result;
  });
  if (keys.length) await removeAttachmentFiles(keys);
  return id;
}

export async function trashCard(cardId: string, userId: string): Promise<string> {
  return withPurge(async (tx) => {
    const card = await tx.taskCard.findUnique({
      where: { id: cardId },
      include: { ...cardInclude, column: { select: { boardId: true } } },
    });
    if (!card) throw new ActionError("notFound");
    const item = await tx.trashItem.create({
      data: {
        kind: "card",
        entityId: card.id,
        boardId: card.column.boardId,
        label: card.title,
        payload: JSON.stringify(snapshotCard(card)),
        deletedById: userId,
      },
    });
    await tx.taskCard.delete({ where: { id: cardId } });
    return item.id;
  });
}

export async function trashColumn(columnId: string, userId: string): Promise<string> {
  return withPurge(async (tx) => {
    const col = await tx.boardColumn.findUnique({
      where: { id: columnId },
      include: { cards: { include: cardInclude, orderBy: { position: "asc" } } },
    });
    if (!col) throw new ActionError("notFound");
    const snapshot: ColumnSnapshot = {
      id: col.id,
      boardId: col.boardId,
      name: col.name,
      position: col.position,
      wipLimit: col.wipLimit,
      cards: col.cards.map(snapshotCard),
    };
    const item = await tx.trashItem.create({
      data: {
        kind: "column",
        entityId: col.id,
        boardId: col.boardId,
        label: col.name,
        payload: JSON.stringify(snapshot),
        deletedById: userId,
      },
    });
    await tx.boardColumn.delete({ where: { id: columnId } });
    return item.id;
  });
}

export async function trashBoard(boardId: string, userId: string): Promise<string> {
  return withPurge(async (tx) => {
    const board = await tx.board.findUnique({
      where: { id: boardId },
      include: {
        members: true,
        scimGroups: true,
        tags: true,
        watchers: { select: { userId: true } },
        cardTemplates: true,
        cardRecurrences: true,
        webhooks: true,
        chatWebhooks: true,
        mailbox: true,
        inboundAddress: true,
        automationRules: true,
        customFields: true,
        columns: {
          orderBy: { position: "asc" },
          include: { cards: { include: cardInclude, orderBy: { position: "asc" } } },
        },
      },
    });
    if (!board) throw new ActionError("notFound");
    const snapshot: BoardSnapshot = {
      id: board.id,
      name: board.name,
      description: board.description,
      color: board.color,
      position: board.position,
      archived: board.archived,
      autoArchiveAfterDays: board.autoArchiveAfterDays,
      createdAt: board.createdAt.toISOString(),
      createdById: board.createdById,
      categoryId: board.categoryId,
      members: board.members.map((m) => ({ userId: m.userId, role: m.role, addedAt: m.addedAt.toISOString(), viaGroup: m.viaGroup })),
      scimGroups: board.scimGroups.map((g) => ({ groupId: g.groupId, role: g.role })),
      tags: board.tags.map((t) => ({
        id: t.id,
        name: t.name,
        color: t.color,
        position: t.position,
        createdAt: t.createdAt.toISOString(),
      })),
      columns: board.columns.map((c) => ({
        id: c.id,
        boardId: c.boardId,
        name: c.name,
        position: c.position,
        wipLimit: c.wipLimit,
        cards: c.cards.map(snapshotCard),
      })),
      watcherIds: board.watchers.map((w) => w.userId),
      templates: board.cardTemplates.map((tp) => ({
        id: tp.id,
        name: tp.name,
        title: tp.title,
        description: tp.description,
        priority: tp.priority,
        tagIds: tp.tagIds,
        checklist: tp.checklist,
        createdById: tp.createdById,
        createdAt: tp.createdAt.toISOString(),
      })),
      recurrences: board.cardRecurrences.map((r) => ({
        id: r.id,
        templateId: r.templateId,
        columnId: r.columnId,
        rule: r.rule,
        weekday: r.weekday,
        monthDay: r.monthDay,
        timeOfDay: r.timeOfDay,
        nextRunAt: r.nextRunAt.toISOString(),
        lastRunAt: iso(r.lastRunAt),
        active: r.active,
        createdById: r.createdById,
        createdAt: r.createdAt.toISOString(),
      })),
      webhooks: board.webhooks.map((w) => ({
        id: w.id,
        url: w.url,
        secret: w.secret,
        events: w.events,
        active: w.active,
        createdById: w.createdById,
        createdAt: w.createdAt.toISOString(),
      })),
      chatWebhooks: board.chatWebhooks.map((c) => ({
        id: c.id,
        provider: c.provider,
        name: c.name,
        urlEnc: c.urlEnc,
        urlHint: c.urlHint,
        events: c.events,
        locale: c.locale,
        active: c.active,
        createdById: c.createdById,
        createdAt: c.createdAt.toISOString(),
      })),
      mailbox: board.mailbox
        ? {
            id: board.mailbox.id,
            host: board.mailbox.host,
            port: board.mailbox.port,
            security: board.mailbox.security,
            username: board.mailbox.username,
            passwordEnc: board.mailbox.passwordEnc,
            authType: board.mailbox.authType,
            oauthTokenEnc: board.mailbox.oauthTokenEnc,
            folder: board.mailbox.folder,
            columnId: board.mailbox.columnId,
            createdById: board.mailbox.createdById,
            createdAt: board.mailbox.createdAt.toISOString(),
          }
        : null,
      inboundAddress: board.inboundAddress
        ? {
            id: board.inboundAddress.id,
            token: board.inboundAddress.token,
            columnId: board.inboundAddress.columnId,
            enabled: board.inboundAddress.enabled,
            createdById: board.inboundAddress.createdById,
            createdAt: board.inboundAddress.createdAt.toISOString(),
          }
        : null,
      customFields: board.customFields.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        options: f.options,
        position: f.position,
        showOnCard: f.showOnCard,
        createdAt: f.createdAt.toISOString(),
      })),
      automations: board.automationRules.map((r) => ({
        id: r.id,
        name: r.name,
        trigger: r.trigger,
        columnId: r.columnId,
        actions: r.actions,
        enabled: r.enabled,
        createdById: r.createdById,
        createdAt: r.createdAt.toISOString(),
      })),
    };
    const item = await tx.trashItem.create({
      data: {
        kind: "board",
        entityId: board.id,
        boardId: board.id,
        label: board.name,
        payload: JSON.stringify(snapshot),
        deletedById: userId,
      },
    });
    await tx.board.delete({ where: { id: boardId } });
    return item.id;
  });
}

/** Board owners recorded in a board snapshot (they may restore the board). */
export function boardSnapshotOwners(payload: string): string[] {
  const snap = JSON.parse(payload) as BoardSnapshot;
  return snap.members.filter((m) => m.role === "owner").map((m) => m.userId);
}

async function existingIds(
  ids: Iterable<string | null>,
  find: (ids: string[]) => Promise<{ id: string }[]>
): Promise<Set<string>> {
  const list = [...new Set([...ids].filter((v): v is string => !!v))];
  if (list.length === 0) return new Set();
  return new Set((await find(list)).map((r) => r.id));
}

async function restoreCards(tx: Tx, cards: CardSnapshot[], columnFor: (card: CardSnapshot) => string) {
  const users = await existingIds(
    cards.flatMap((c) => [
      c.createdById,
      ...c.assigneeIds,
      ...c.subtasks.flatMap((s) => [s.completedById, s.assigneeId ?? null]),
      ...(c.attachments ?? []).map((a) => a.uploaderId),
      ...c.comments.map((m) => m.authorId),
      ...c.blocks.map((b) => b.createdById),
      ...(c.watcherIds ?? []),
      ...(c.timeEntries ?? []).map((e) => e.userId),
    ]),
    (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  const tags = await existingIds(cards.flatMap((c) => c.tagIds), (ids) =>
    tx.boardTag.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  const keepUser = (id: string | null) => (id && users.has(id) ? id : null);
  // Values of fields deleted (or whose option was removed) since stay out.
  const fieldIds = [...new Set(cards.flatMap((c) => (c.fieldValues ?? []).map((v) => v.fieldId)))];
  const fieldRows = fieldIds.length
    ? await tx.boardCustomField.findMany({ where: { id: { in: fieldIds } }, select: { id: true, boardId: true, name: true, type: true, options: true } })
    : [];
  const fields = new Map<string, FieldDef>();
  // A person value stays only while that person is still on the board.
  for (const boardId of new Set(fieldRows.map((f) => f.boardId))) {
    const defs = await withBoardPeople(boardId, toFieldDefs(fieldRows.filter((f) => f.boardId === boardId)), tx);
    for (const f of defs) fields.set(f.id, f);
  }
  const keepValue = (v: { fieldId: string; value: string }) => {
    const field = fields.get(v.fieldId);
    return !!field && isStoredValueValid(field, v.value);
  };

  for (const c of cards) {
    await tx.taskCard.create({
      data: {
        id: c.id,
        columnId: columnFor(c),
        title: c.title,
        description: c.description,
        position: c.position,
        priority: c.priority,
        coverColor: c.coverColor,
        deadline: c.deadline ? new Date(c.deadline) : null,
        archivedAt: c.archivedAt ? new Date(c.archivedAt) : null,
        estimateMinutes: c.estimateMinutes ?? null,
        createdAt: new Date(c.createdAt),
        createdById: keepUser(c.createdById),
        assignees: { create: c.assigneeIds.filter((id) => users.has(id)).map((userId) => ({ userId })) },
        tags: { create: c.tagIds.filter((id) => tags.has(id)).map((tagId) => ({ tagId })) },
        watchers: { create: (c.watcherIds ?? []).filter((id) => users.has(id)).map((userId) => ({ userId })) },
        fieldValues: {
          create: (c.fieldValues ?? []).filter(keepValue).map((v) => ({ fieldId: v.fieldId, value: v.value })),
        },
        timeEntries: {
          create: (c.timeEntries ?? []).map((e) => ({
            id: e.id,
            userId: keepUser(e.userId),
            startedAt: new Date(e.startedAt),
            endedAt: e.endedAt ? new Date(e.endedAt) : null,
            minutes: e.minutes,
            note: e.note,
            createdAt: new Date(e.createdAt),
          })),
        },
        subtasks: {
          create: c.subtasks.map((s) => ({
            id: s.id,
            title: s.title,
            done: s.done,
            position: s.position,
            createdAt: new Date(s.createdAt),
            completedAt: s.completedAt ? new Date(s.completedAt) : null,
            completedById: keepUser(s.completedById),
            assigneeId: keepUser(s.assigneeId ?? null),
            dueDate: s.dueDate ? new Date(s.dueDate) : null,
          })),
        },
        attachments: {
          create: (c.attachments ?? []).map((a) => ({
            id: a.id,
            uploaderId: keepUser(a.uploaderId),
            fileName: a.fileName,
            mimeType: a.mimeType,
            size: a.size,
            storageKey: a.storageKey,
            width: a.width,
            height: a.height,
            createdAt: new Date(a.createdAt),
          })),
        },
        comments: {
          create: c.comments.map((m) => ({
            id: m.id,
            authorId: keepUser(m.authorId),
            body: m.body,
            createdAt: new Date(m.createdAt),
          })),
        },
      },
    });
  }

  // Blocks last: both ends must exist, and the other end may be a card that
  // is still on the board or one restored in this same batch.
  const blocks = new Map(cards.flatMap((c) => c.blocks).map((b) => [b.id, b]));
  const ends = await existingIds(
    [...blocks.values()].flatMap((b) => [b.blockerId, b.blockedId]),
    (ids) => tx.taskCard.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  for (const b of blocks.values()) {
    if (!ends.has(b.blockerId) || !ends.has(b.blockedId)) continue;
    await tx.taskBlock.upsert({
      where: { blockerId_blockedId: { blockerId: b.blockerId, blockedId: b.blockedId } },
      update: {},
      create: {
        id: b.id,
        blockerId: b.blockerId,
        blockedId: b.blockedId,
        createdAt: new Date(b.createdAt),
        createdById: keepUser(b.createdById),
      },
    });
  }
}

async function restoreColumn(tx: Tx, col: ColumnSnapshot) {
  await tx.boardColumn.updateMany({
    where: { boardId: col.boardId, position: { gte: col.position } },
    data: { position: { increment: 1 } },
  });
  await tx.boardColumn.create({
    data: { id: col.id, boardId: col.boardId, name: col.name, position: col.position, wipLimit: col.wipLimit },
  });
  await restoreCards(tx, col.cards, () => col.id);
}

async function restoreTemplates(tx: Tx, b: BoardSnapshot) {
  const templates = b.templates ?? [];
  const recurrences = b.recurrences ?? [];
  const users = await existingIds(
    [...templates.map((tp) => tp.createdById), ...recurrences.map((r) => r.createdById)],
    (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  const keepUser = (id: string | null) => (id && users.has(id) ? id : null);
  for (const tp of templates) {
    await tx.cardTemplate.create({
      data: {
        id: tp.id,
        boardId: b.id,
        name: tp.name,
        title: tp.title,
        description: tp.description,
        priority: tp.priority,
        tagIds: tp.tagIds,
        checklist: tp.checklist,
        createdById: keepUser(tp.createdById),
        createdAt: new Date(tp.createdAt),
      },
    });
  }
  const templateIds = new Set(templates.map((tp) => tp.id));
  const columnIds = new Set(b.columns.map((c) => c.id));
  for (const r of recurrences) {
    const templateId = r.templateId && templateIds.has(r.templateId) ? r.templateId : null;
    const columnId = r.columnId && columnIds.has(r.columnId) ? r.columnId : null;
    await tx.cardRecurrence.create({
      data: {
        id: r.id,
        boardId: b.id,
        templateId,
        columnId,
        rule: r.rule,
        weekday: r.weekday,
        monthDay: r.monthDay,
        timeOfDay: r.timeOfDay,
        nextRunAt: new Date(r.nextRunAt),
        lastRunAt: r.lastRunAt ? new Date(r.lastRunAt) : null,
        active: r.active && !!templateId && !!columnId,
        createdById: keepUser(r.createdById),
        createdAt: new Date(r.createdAt),
      },
    });
  }
}

async function restoreWebhooks(tx: Tx, b: BoardSnapshot) {
  const hooks = b.webhooks ?? [];
  const users = await existingIds(
    hooks.map((w) => w.createdById),
    (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  for (const w of hooks) {
    await tx.webhook.create({
      data: {
        id: w.id,
        boardId: b.id,
        url: w.url,
        secret: w.secret,
        events: w.events,
        active: w.active,
        createdById: w.createdById && users.has(w.createdById) ? w.createdById : null,
        createdAt: new Date(w.createdAt),
      },
    });
  }
}

/** Restored switched off: mail that arrived meanwhile becomes cards only once someone switches it on. */
async function restoreMailbox(tx: Tx, b: BoardSnapshot) {
  const m = b.mailbox;
  if (!m) return;
  const users = await existingIds([m.createdById], (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } }));
  const column = m.columnId && b.columns.some((c) => c.id === m.columnId) ? m.columnId : null;
  await tx.boardMailbox.create({
    data: {
      id: m.id,
      boardId: b.id,
      host: m.host,
      port: m.port,
      security: m.security,
      username: m.username,
      passwordEnc: m.passwordEnc,
      authType: m.authType ?? "password",
      oauthTokenEnc: m.oauthTokenEnc ?? null,
      folder: m.folder,
      columnId: column,
      enabled: false,
      createdById: m.createdById && users.has(m.createdById) ? m.createdById : null,
      createdAt: new Date(m.createdAt),
    },
  });
}

/** Restored as it was: nothing piles up for an address while its board is gone. */
async function restoreInboundAddress(tx: Tx, b: BoardSnapshot) {
  const a = b.inboundAddress;
  if (!a) return;
  const users = await existingIds([a.createdById], (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } }));
  await tx.boardInboundAddress.create({
    data: {
      id: a.id,
      boardId: b.id,
      token: a.token,
      columnId: a.columnId && b.columns.some((c) => c.id === a.columnId) ? a.columnId : null,
      enabled: a.enabled,
      createdById: a.createdById && users.has(a.createdById) ? a.createdById : null,
      createdAt: new Date(a.createdAt),
    },
  });
}

async function restoreChatWebhooks(tx: Tx, b: BoardSnapshot) {
  const targets = b.chatWebhooks ?? [];
  const users = await existingIds(
    targets.map((c) => c.createdById),
    (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  for (const c of targets) {
    await tx.chatWebhook.create({
      data: {
        id: c.id,
        boardId: b.id,
        provider: c.provider,
        name: c.name,
        urlEnc: c.urlEnc,
        urlHint: c.urlHint,
        events: c.events,
        locale: c.locale,
        active: c.active,
        createdById: c.createdById && users.has(c.createdById) ? c.createdById : null,
        createdAt: new Date(c.createdAt),
      },
    });
  }
}

async function restoreAutomations(tx: Tx, b: BoardSnapshot) {
  const rules = b.automations ?? [];
  const users = await existingIds(
    rules.map((r) => r.createdById),
    (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
  );
  for (const r of rules) {
    await tx.automationRule.create({
      data: {
        id: r.id,
        boardId: b.id,
        name: r.name,
        trigger: r.trigger,
        columnId: r.columnId,
        actions: r.actions,
        enabled: r.enabled,
        createdById: r.createdById && users.has(r.createdById) ? r.createdById : null,
        createdAt: new Date(r.createdAt),
      },
    });
  }
}

/** Restores a trash item and deletes it. Returns the board id it belongs to. */
export async function restoreTrashItem(item: { id: string; kind: string; boardId: string; payload: string }): Promise<string> {
  let groupChanges: BoardChange[] = [];
  const restored = await prisma.$transaction(async (tx) => {
    let boardId: string;
    if (item.kind === "card") {
      const card = JSON.parse(item.payload) as CardSnapshot;
      const original = await tx.boardColumn.findUnique({ where: { id: card.columnId }, select: { id: true } });
      boardId = item.boardId;
      const board = await tx.board.findUnique({ where: { id: boardId }, select: { id: true } });
      if (!board) throw new ActionError("restoreBoardFirst");
      let columnId = original?.id;
      if (!columnId) {
        const first = await tx.boardColumn.findFirst({
          where: { boardId },
          orderBy: { position: "asc" },
          select: { id: true },
        });
        if (!first) throw new ActionError("noColumns");
        columnId = first.id;
      }
      // An archived card comes back archived: it takes no place on the board.
      if (!card.archivedAt) {
        await tx.taskCard.updateMany({
          where: { columnId, archivedAt: null, position: { gte: card.position } },
          data: { position: { increment: 1 } },
        });
      }
      await restoreCards(tx, [card], () => columnId);
    } else if (item.kind === "column") {
      const col = JSON.parse(item.payload) as ColumnSnapshot;
      boardId = col.boardId;
      const board = await tx.board.findUnique({ where: { id: boardId }, select: { id: true } });
      if (!board) throw new ActionError("restoreBoardFirst");
      await restoreColumn(tx, col);
    } else {
      const b = JSON.parse(item.payload) as BoardSnapshot;
      boardId = b.id;
      const users = await existingIds(
        [b.createdById, ...b.members.map((m) => m.userId), ...(b.watcherIds ?? [])],
        (ids) => tx.user.findMany({ where: { id: { in: ids } }, select: { id: true } })
      );
      const scimGroups = await existingIds(
        (b.scimGroups ?? []).map((g) => g.groupId),
        (ids) => tx.scimGroup.findMany({ where: { id: { in: ids } }, select: { id: true } })
      );
      const category = b.categoryId
        ? await tx.boardCategory.findUnique({ where: { id: b.categoryId }, select: { id: true } })
        : null;
      await tx.board.updateMany({
        where: { categoryId: category?.id ?? null, position: { gte: b.position } },
        data: { position: { increment: 1 } },
      });
      await tx.board.create({
        data: {
          id: b.id,
          name: b.name,
          description: b.description,
          color: b.color,
          position: b.position,
          archived: b.archived,
          autoArchiveAfterDays: b.autoArchiveAfterDays ?? null,
          createdAt: new Date(b.createdAt),
          createdById: b.createdById && users.has(b.createdById) ? b.createdById : null,
          categoryId: category?.id ?? null,
          members: {
            create: b.members
              .filter((m) => users.has(m.userId))
              .map((m) => ({ userId: m.userId, role: m.role, addedAt: new Date(m.addedAt), viaGroup: m.viaGroup ?? false })),
          },
          scimGroups: { create: (b.scimGroups ?? []).filter((g) => scimGroups.has(g.groupId)) },
          watchers: {
            create: (b.watcherIds ?? []).filter((id) => users.has(id)).map((userId) => ({ userId })),
          },
          tags: {
            create: b.tags.map((t) => ({
              id: t.id,
              name: t.name,
              color: t.color,
              position: t.position,
              createdAt: new Date(t.createdAt),
            })),
          },
          // Before the cards, whose values point at them.
          customFields: {
            create: (b.customFields ?? []).map((f) => ({
              id: f.id,
              name: f.name,
              type: f.type,
              options: f.options,
              position: f.position,
              showOnCard: f.showOnCard === true,
              createdAt: new Date(f.createdAt),
            })),
          },
        },
      });
      for (const col of b.columns) {
        await tx.boardColumn.create({
          data: { id: col.id, boardId: b.id, name: col.name, position: col.position, wipLimit: col.wipLimit },
        });
      }
      await restoreCards(tx, b.columns.flatMap((c) => c.cards), (card) => card.columnId);
      await restoreTemplates(tx, b);
      await restoreWebhooks(tx, b);
      await restoreChatWebhooks(tx, b);
      await restoreMailbox(tx, b);
      await restoreInboundAddress(tx, b);
      await restoreAutomations(tx, b);
      // Groups may have changed, or gone, while the board was in the trash.
      groupChanges = await syncGroupBoards(tx, { boardIds: [b.id] });
    }
    await tx.trashItem.delete({ where: { id: item.id } });
    return boardId;
  });
  await announceBoardChanges(groupChanges, null);
  return restored;
}
