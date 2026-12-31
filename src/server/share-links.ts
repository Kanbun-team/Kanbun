// Read-only share links: managing a board's link and reading the board (and
// one card) for a token. Server-only.
//
// One link per board (BoardShareLink.boardId). Board owners and admins turn it
// on, give it a new token ("New link") and turn it off. The token in the URL
// is the only credential: it reads this one board, read only, and nothing
// else. Unknown, revoked and expired tokens all look the same (null here, a
// 404 on the page), so a share URL never tells whether a board exists.
//
// What a share view contains is chosen here, field by field: columns, live
// cards with their tags, priority, cover, deadline and checklist counts,
// assignees by display name only, and for one card its description,
// checklist, attachment names and sizes and the cards that block it. Never
// email addresses, usernames, avatar URLs, comments, history or anything
// about the rest of the instance.

import type { CardDTO, ColumnDTO, MemberOption, TagOption } from "@/components/board/types";
import { ActionError } from "@/lib/action-result";
import { LIVE_CARD } from "@/lib/card-archive";
import { fieldPeople, toFieldDefs, withPeople, type FieldDef } from "@/lib/custom-fields";
import { boardCardTimes } from "@/server/time-tracking";
import { prisma } from "@/lib/db-local";
import { counterStore } from "@/lib/rate-limit-store";
import {
  generateShareToken,
  hashShareToken,
  isShareExpired,
  parseShareToken,
  shareExpiresAt,
  shareExpiryOf,
  shareTokenMatches,
  shareTokenPrefix,
  shareUrl,
  type ShareExpiryDays,
} from "@/lib/share-links";
import { audit } from "@/server/audit";
import { canManageBoard, resolveBoardAccess } from "@/server/board-access";
import { appBaseUrl } from "@/server/email";

/** lastUsedAt is written at most this often per link. */
const TOUCH_EVERY_MS = 5 * 60_000;
export const SHARE_MISS_WINDOW_MS = 15 * 60_000;
/** Lookups per client IP per 15 minutes that did not find a link. */
export const SHARE_MISSES_PER_WINDOW = 30;

export interface ShareUser {
  id: string;
  username: string;
  role: string;
}

export interface ShareLinkInfo {
  prefix: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

/** Only board owners and admins manage the link. Returns the board's name. */
async function requireManager(user: ShareUser, boardId: string): Promise<string> {
  const access = await resolveBoardAccess(user, boardId); // throws notFound / forbidden
  if (!canManageBoard(access)) throw new ActionError("forbidden");
  const board = await prisma.board.findUnique({ where: { id: boardId }, select: { name: true } });
  if (!board) throw new ActionError("notFound");
  return board.name;
}

/** The board's link, without its token. */
export async function getShareLinkInfo(boardId: string): Promise<ShareLinkInfo | null> {
  return prisma.boardShareLink.findUnique({
    where: { boardId },
    select: { prefix: true, createdAt: true, expiresAt: true, lastUsedAt: true },
  });
}

/**
 * Turns the link on, or gives it a new token when it is on (the old URL
 * stops working at once). A new token keeps the link's expiry unless one is
 * given. The URL is returned only here; the database keeps the token's hash.
 */
export async function issueShareLink(
  user: ShareUser,
  boardId: string,
  expiresInDays?: ShareExpiryDays,
  now: Date = new Date(),
): Promise<{ token: string; url: string; expiresAt: Date | null; replaced: boolean }> {
  const boardName = await requireManager(user, boardId);
  const existing = await prisma.boardShareLink.findUnique({
    where: { boardId },
    select: { id: true, createdAt: true, expiresAt: true },
  });
  const days = expiresInDays ?? (existing ? shareExpiryOf(existing.createdAt, existing.expiresAt) : 0);
  const token = generateShareToken();
  const expiresAt = shareExpiresAt(days, now);
  const data = {
    tokenHash: hashShareToken(token),
    prefix: shareTokenPrefix(token),
    createdById: user.id,
    expiresAt,
    lastUsedAt: null,
    createdAt: now,
  };
  const row = await prisma.boardShareLink.upsert({
    where: { boardId },
    create: { boardId, ...data },
    update: data,
    select: { id: true },
  });
  await audit({
    action: existing ? "shareLink.rotate" : "shareLink.enable",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: boardId, name: boardName },
    details: { linkId: row.id, expiresAt: expiresAt?.toISOString() ?? null },
  });
  return { token, url: shareUrl(appBaseUrl(), token), expiresAt, replaced: !!existing };
}

/** Turns the link off (deletes it); its URL stops working. False when it was off. */
export async function revokeShareLink(user: ShareUser, boardId: string): Promise<boolean> {
  const boardName = await requireManager(user, boardId);
  const row = await prisma.boardShareLink.findUnique({ where: { boardId }, select: { id: true } });
  if (!row) return false;
  await prisma.boardShareLink.deleteMany({ where: { id: row.id } });
  await audit({
    action: "shareLink.disable",
    actor: { id: user.id, name: user.username },
    target: { type: "board", id: boardId, name: boardName },
    details: { linkId: row.id },
  });
  return true;
}

export interface OpenedShare {
  linkId: string;
  boardId: string;
}

/**
 * The board for a token from the URL, or null for anything that must answer
 * 404: a malformed, unknown, revoked or expired token. A client address that
 * missed SHARE_MISSES_PER_WINDOW times in the window gets null for every
 * token, without a database lookup, until the window ends.
 */
export async function openShareLink(segment: string, ip: string, now: Date = new Date()): Promise<OpenedShare | null> {
  const store = counterStore();
  const missKey = `share-miss:${ip}`;
  if ((await store.get(missKey)) >= SHARE_MISSES_PER_WINDOW) return null;
  const miss = async () => {
    await store.increment(missKey, SHARE_MISS_WINDOW_MS);
    return null;
  };

  const token = parseShareToken(segment);
  if (!token) return miss();
  const link = await prisma.boardShareLink.findUnique({
    where: { tokenHash: hashShareToken(token) },
    select: { id: true, boardId: true, tokenHash: true, expiresAt: true, lastUsedAt: true },
  });
  if (!link || !shareTokenMatches(token, link.tokenHash) || isShareExpired(link.expiresAt, now)) return miss();

  if (!link.lastUsedAt || now.getTime() - link.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    await prisma.boardShareLink.updateMany({ where: { id: link.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  }
  return { linkId: link.id, boardId: link.boardId };
}

/** A person on a shared board: a display name, nothing that identifies the account. */
function sharedPerson(
  cache: Map<string, MemberOption>,
  u: { id: string; displayName: string | null },
  fallbackName: string,
): MemberOption {
  let p = cache.get(u.id);
  if (!p) {
    // The id is only a React key in the view; it is replaced by a counter so
    // account ids do not leave the instance either.
    p = { id: `p${cache.size + 1}`, displayName: u.displayName?.trim() || fallbackName, username: "", avatarUrl: null };
    cache.set(u.id, p);
  }
  return p;
}

export interface SharedBoard {
  id: string;
  name: string;
  description: string | null;
  color: string;
  archived: boolean;
  columns: ColumnDTO[];
  /**
   * Only the custom fields marked "Show on card": cards carry values for
   * these and no others, so hidden fields never reach the share view.
   */
  fields: FieldDef[];
}

// A share link shows a custom field only when a board owner marked it "Show
// on card" (docs/CUSTOM_FIELDS.md). The filter is in the query, so values of
// other fields are never loaded.
const SHOWN_FIELD = { showOnCard: true } as const;
const shownFieldSelect = {
  where: SHOWN_FIELD,
  orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
  select: { id: true, name: true, type: true, options: true, showOnCard: true },
};

/** Stored values by field id, or nothing when the card has none. */
function valuesOf(rows: { fieldId: string; value: string }[]): Record<string, string> | undefined {
  return rows.length ? Object.fromEntries(rows.map((v) => [v.fieldId, v.value])) : undefined;
}

/**
 * Person fields on a share link: only the members some card names in a
 * shown field get a name, so the link does not list everyone on the board.
 */
async function sharedFields(boardId: string, fields: FieldDef[], values: { fieldId: string; value: string }[]): Promise<FieldDef[]> {
  const personFields = new Set(fields.filter((f) => f.type === "person").map((f) => f.id));
  const ids = [...new Set(values.filter((v) => personFields.has(v.fieldId)).map((v) => v.value))];
  if (ids.length === 0) return fields;
  const members = await prisma.boardMember.findMany({
    where: { boardId, userId: { in: ids }, user: { deactivatedAt: null } },
    select: { user: { select: { id: true, username: true, displayName: true } } },
  });
  // Names only: no user names reach a share link.
  return withPeople(fields, fieldPeople(members.map((m) => m.user)).map(({ id, name }) => ({ id, name })));
}

/** The board as the share view shows it (live cards only). */
export async function loadSharedBoard(boardId: string, fallbackName: string): Promise<SharedBoard | null> {
  const board = await prisma.board.findUnique({
    where: { id: boardId },
    select: {
      id: true,
      name: true,
      description: true,
      color: true,
      archived: true,
      tags: { orderBy: { position: "asc" }, select: { id: true, name: true, color: true } },
      customFields: shownFieldSelect,
      columns: {
        orderBy: { position: "asc" },
        select: {
          id: true,
          name: true,
          position: true,
          wipLimit: true,
          cards: {
            where: LIVE_CARD,
            orderBy: { position: "asc" },
            select: {
              id: true,
              title: true,
              priority: true,
              coverColor: true,
              deadline: true,
              position: true,
              estimateMinutes: true,
              assignees: { select: { user: { select: { id: true, displayName: true } } } },
              tags: { select: { tagId: true } },
              fieldValues: { where: { field: SHOWN_FIELD }, select: { fieldId: true, value: true } },
              _count: { select: { subtasks: true, blockedBy: true, attachments: true } },
            },
          },
        },
      },
    },
  });
  if (!board) return null;

  const doneRows = await prisma.taskSubtask.groupBy({
    by: ["cardId"],
    where: { done: true, card: { column: { boardId }, ...LIVE_CARD } },
    _count: { _all: true },
  });
  const subtasksDone = new Map(doneRows.map((r) => [r.cardId, r._count._all]));
  // Time on the card face: totals only, never who logged it or their notes.
  const times = await boardCardTimes(
    boardId,
    new Map(board.columns.flatMap((c) => c.cards.map((card) => [card.id, card.estimateMinutes] as const)))
  );
  const tagById = new Map<string, TagOption>(board.tags.map((tg) => [tg.id, { id: tg.id, name: tg.name, color: tg.color }]));
  const people = new Map<string, MemberOption>();

  return {
    id: board.id,
    name: board.name,
    description: board.description,
    color: board.color,
    archived: board.archived,
    fields: await sharedFields(
      boardId,
      toFieldDefs(board.customFields),
      board.columns.flatMap((c) => c.cards.flatMap((card) => card.fieldValues))
    ),
    columns: board.columns.map((c) => ({
      id: c.id,
      name: c.name,
      position: c.position,
      wipLimit: c.wipLimit,
      cards: c.cards.map(
        (card): CardDTO => ({
          id: card.id,
          title: card.title,
          priority: card.priority,
          coverColor: card.coverColor,
          deadline: card.deadline ? card.deadline.toISOString() : null,
          position: card.position,
          assignees: card.assignees.map((a) => sharedPerson(people, a.user, fallbackName)),
          tags: card.tags.flatMap((tt) => tagById.get(tt.tagId) ?? []),
          subtasksTotal: card._count.subtasks,
          subtasksDone: subtasksDone.get(card.id) ?? 0,
          // Comments are not shared, so their count is not shown either.
          commentsCount: 0,
          blockedByCount: card._count.blockedBy,
          attachmentsCount: card._count.attachments,
          ...(card.fieldValues.length ? { fields: valuesOf(card.fieldValues) } : {}),
          ...(times.has(card.id) ? { time: times.get(card.id) } : {}),
        }),
      ),
    })),
  };
}

export interface SharedCard {
  id: string;
  title: string;
  columnName: string;
  description: string;
  priority: string;
  coverColor: string | null;
  deadline: string | null;
  assignees: string[];
  tags: TagOption[];
  checklist: { id: string; title: string; done: boolean; dueDate: string | null }[];
  attachments: { id: string; fileName: string; mimeType: string; size: number }[];
  blockedBy: string[];
  /** Custom fields to show with their stored values (share links: only those marked "Show on card"). */
  fields?: { field: FieldDef; value: string }[];
}

/** One live card of the shared board, read only; null when it is not on that board. */
export async function loadSharedCard(boardId: string, cardId: string, fallbackName: string): Promise<SharedCard | null> {
  if (!cardId || cardId.length > 64) return null;
  const card = await prisma.taskCard.findFirst({
    where: { id: cardId, ...LIVE_CARD, column: { boardId } },
    select: {
      id: true,
      title: true,
      description: true,
      priority: true,
      coverColor: true,
      deadline: true,
      column: { select: { name: true } },
      assignees: { select: { user: { select: { id: true, displayName: true } } } },
      tags: { select: { tag: { select: { id: true, name: true, color: true, position: true } } } },
      subtasks: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: { id: true, title: true, done: true, dueDate: true },
      },
      attachments: { orderBy: { createdAt: "asc" }, select: { id: true, fileName: true, mimeType: true, size: true } },
      // Only blockers that are on the same board and still live.
      blockedBy: {
        where: { blocker: { ...LIVE_CARD, column: { boardId } } },
        select: { blocker: { select: { title: true } } },
      },
      fieldValues: { where: { field: SHOWN_FIELD }, select: { fieldId: true, value: true } },
    },
  });
  if (!card) return null;
  const people = new Map<string, MemberOption>();
  const values = valuesOf(card.fieldValues) ?? {};
  const fields = card.fieldValues.length
    ? await sharedFields(
        boardId,
        toFieldDefs(await prisma.boardCustomField.findMany({ ...shownFieldSelect, where: { boardId, ...SHOWN_FIELD } })),
        card.fieldValues
      )
    : [];
  return {
    id: card.id,
    title: card.title,
    columnName: card.column.name,
    description: card.description ?? "",
    priority: card.priority,
    coverColor: card.coverColor,
    deadline: card.deadline ? card.deadline.toISOString() : null,
    assignees: card.assignees.map((a) => sharedPerson(people, a.user, fallbackName).displayName!),
    tags: card.tags
      .map((tt) => tt.tag)
      .sort((a, b) => a.position - b.position)
      .map((tg) => ({ id: tg.id, name: tg.name, color: tg.color })),
    checklist: card.subtasks.map((s) => ({
      id: s.id,
      title: s.title,
      done: s.done,
      dueDate: s.dueDate ? s.dueDate.toISOString().slice(0, 10) : null,
    })),
    attachments: card.attachments,
    blockedBy: card.blockedBy.map((b) => b.blocker.title),
    fields: fields.flatMap((field) => (values[field.id] ? [{ field, value: values[field.id] }] : [])),
  };
}
