// Calendar subscription feeds (iCal): managing a user's feed tokens and
// rendering a feed for a token. Server-only.
//
// Two kinds of feed, one of each per user and scope (CalendarFeed.feedKey):
// - personal: the cards assigned to the user that have a deadline, on every
//   board they can open now (admins: every board), like My work;
// - board: every card with a deadline on one board, for a user who can open
//   that board now.
//
// The token in the URL is the only credential; it reads this one feed and
// nothing else. Access is checked again on every request, as the token's
// user: a user who is deactivated or lost the board gets the same 404 as an
// unknown token, so a feed URL never tells whether a board exists. Archived
// and trashed cards are never listed (trashed ones are not in TaskCard).

import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { LIVE_CARD } from "@/lib/card-archive";
import {
  PERSONAL_FEED_KEY,
  feedTokenMatches,
  feedTokenPrefix,
  feedUrls,
  generateFeedToken,
  hashFeedToken,
  parseFeedToken,
} from "@/lib/calendar-feeds";
import { buildCalendar, type IcalEvent } from "@/lib/ical";
import { isLocale, t, type Locale } from "@/lib/i18n";
import { APP_VERSION } from "@/lib/version";
import { audit } from "@/server/audit";
import { resolveBoardAccess } from "@/server/board-access";
import { appBaseUrl } from "@/server/email";

/** Most events in one feed; the latest deadlines are kept. */
export const MAX_FEED_EVENTS = 2000;
/** Suggested refresh interval for calendar apps, in minutes. */
export const FEED_REFRESH_MINUTES = 60;
/** lastUsedAt is written at most this often per feed. */
const TOUCH_EVERY_MS = 5 * 60_000;

export interface FeedUser {
  id: string;
  username: string;
  role: string;
}

export interface FeedInfo {
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

const feedKeyOf = (boardId: string | null) => boardId ?? PERSONAL_FEED_KEY;

/** A board feed needs a user who can open the board now. Returns the board's name. */
async function requireFeedBoard(user: FeedUser, boardId: string): Promise<string> {
  await resolveBoardAccess(user, boardId); // throws notFound / forbidden
  const board = await prisma.board.findUnique({ where: { id: boardId }, select: { name: true } });
  if (!board) throw new ActionError("notFound");
  return board.name;
}

/** The user's feed for a board (or the personal one with null), without its token. */
export async function getFeedInfo(userId: string, boardId: string | null): Promise<FeedInfo | null> {
  return prisma.calendarFeed.findUnique({
    where: { userId_feedKey: { userId, feedKey: feedKeyOf(boardId) } },
    select: { prefix: true, createdAt: true, lastUsedAt: true },
  });
}

/**
 * Creates the feed, or gives it a new token when it exists (the old URL stops
 * working at once). The token is returned only here; the database keeps its hash.
 */
export async function issueFeed(
  user: FeedUser,
  boardId: string | null,
): Promise<{ token: string; urls: { https: string; webcal: string }; replaced: boolean }> {
  const boardName = boardId ? await requireFeedBoard(user, boardId) : null;
  const token = generateFeedToken();
  const feedKey = feedKeyOf(boardId);
  const existing = await prisma.calendarFeed.findUnique({
    where: { userId_feedKey: { userId: user.id, feedKey } },
    select: { id: true },
  });
  const data = { tokenHash: hashFeedToken(token), prefix: feedTokenPrefix(token), lastUsedAt: null, createdAt: new Date() };
  const row = await prisma.calendarFeed.upsert({
    where: { userId_feedKey: { userId: user.id, feedKey } },
    create: { userId: user.id, boardId, feedKey, ...data },
    update: data,
    select: { id: true },
  });
  await audit({
    action: "calendarFeed.create",
    actor: { id: user.id, name: user.username },
    target: boardId
      ? { type: "board", id: boardId, name: boardName }
      : { type: "user", id: user.id, name: user.username },
    details: { feed: boardId ? "board" : "personal", feedId: row.id, ...(existing ? { replaced: true } : {}) },
  });
  return { token, urls: feedUrls(appBaseUrl(), token), replaced: !!existing };
}

/** Deletes the feed; its URL stops working. False when there was none. */
export async function revokeFeed(user: FeedUser, boardId: string | null): Promise<boolean> {
  const feedKey = feedKeyOf(boardId);
  const row = await prisma.calendarFeed.findUnique({
    where: { userId_feedKey: { userId: user.id, feedKey } },
    select: { id: true, board: { select: { name: true } } },
  });
  if (!row) return false;
  await prisma.calendarFeed.deleteMany({ where: { id: row.id } });
  await audit({
    action: "calendarFeed.revoke",
    actor: { id: user.id, name: user.username },
    target: boardId
      ? { type: "board", id: boardId, name: row.board?.name ?? null }
      : { type: "user", id: user.id, name: user.username },
    details: { feed: boardId ? "board" : "personal", feedId: row.id },
  });
  return true;
}

export interface RenderedFeed {
  body: string;
  etag: string;
}

const cardSelect = {
  id: true,
  title: true,
  deadline: true,
  createdAt: true,
  updatedAt: true,
  column: { select: { name: true, board: { select: { id: true, name: true } } } },
  tags: { select: { tag: { select: { name: true } } } },
} as const;

/**
 * The feed for a token from the URL, or null for anything that must answer
 * 404: a malformed, unknown or revoked token, a deactivated user, or a board
 * the user can no longer open.
 */
export async function renderFeed(segment: string, now: Date = new Date()): Promise<RenderedFeed | null> {
  const token = parseFeedToken(segment);
  if (!token) return null;
  const feed = await prisma.calendarFeed.findUnique({
    where: { tokenHash: hashFeedToken(token) },
    include: {
      user: { select: { id: true, username: true, role: true, locale: true, deactivatedAt: true } },
      board: { select: { id: true, name: true } },
    },
  });
  if (!feed || !feedTokenMatches(token, feed.tokenHash) || feed.user.deactivatedAt) return null;
  const { user } = feed;
  const isAdmin = user.role === "admin";
  const locale: Locale = isLocale(user.locale) ? user.locale : "en";

  let where: Prisma.TaskCardWhereInput;
  let name: string;
  if (feed.boardId) {
    if (!feed.board) return null;
    if (!isAdmin) {
      const member = await prisma.boardMember.findUnique({
        where: { boardId_userId: { boardId: feed.boardId, userId: user.id } },
        select: { userId: true },
      });
      if (!member) return null;
    }
    where = { ...LIVE_CARD, deadline: { not: null }, column: { boardId: feed.boardId } };
    name = t("calendarFeedBoardName", locale).replace("{board}", feed.board.name);
  } else {
    // Like My work: boards the user can open, archived boards left out.
    where = {
      ...LIVE_CARD,
      deadline: { not: null },
      assignees: { some: { userId: user.id } },
      column: { board: { archived: false, ...(isAdmin ? {} : { members: { some: { userId: user.id } } }) } },
    };
    name = t("calendarFeedPersonalName", locale);
  }

  const cards = await prisma.taskCard.findMany({
    where,
    orderBy: [{ deadline: "desc" }, { id: "asc" }],
    take: MAX_FEED_EVENTS,
    select: cardSelect,
  });

  const base = appBaseUrl();
  let host = "kanbun";
  try {
    host = new URL(base).host || host;
  } catch {
    // keep the fallback
  }
  const events: IcalEvent[] = cards.map((card) => {
    const boardId = card.column.board.id;
    const url = `${base}/tasks/${boardId}/cards/${card.id}`;
    const deadline = card.deadline!;
    return {
      uid: `card-${card.id}@${host}`,
      summary: card.title,
      description: [
        t("calendarFeedEventBoard", locale).replace("{board}", card.column.board.name),
        t("calendarFeedEventColumn", locale).replace("{column}", card.column.name),
        "",
        url,
      ].join("\n"),
      url,
      start: deadline,
      // A card deadline is a calendar date: the UI, reminders and rules all
      // use its UTC date and never a time of day. Older rows (and the demo
      // seed) can hold a time; it is ignored here too, so the event is on the
      // same day the board shows, in every time zone.
      allDay: true,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      categories: card.tags.map((tt) => tt.tag.name),
    };
  });
  // Oldest deadline first reads better in a raw file; calendars do not care.
  events.reverse();

  const body = buildCalendar({
    prodId: `-//Kanbun//Kanbun ${APP_VERSION}//EN`,
    name,
    refreshMinutes: FEED_REFRESH_MINUTES,
    events,
  });

  if (!feed.lastUsedAt || now.getTime() - feed.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
    await prisma.calendarFeed.updateMany({ where: { id: feed.id }, data: { lastUsedAt: now } }).catch(() => undefined);
  }

  return { body, etag: `"${createHash("sha256").update(body, "utf8").digest("base64url").slice(0, 32)}"` };
}
