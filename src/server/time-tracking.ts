// Time tracking (docs/TIME_TRACKING.md): the writes shared by the card
// panel's server actions (time-tracking-actions.ts) and the REST API, so both
// leave the same card history, live updates and webhooks. Callers check
// board access first; who may delete an entry is decided here
// (canDeleteTimeEntry) so the panel and the API agree.

import type { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db-local";
import { publishBoard } from "@/lib/realtime";
import { LIVE_CARD } from "@/lib/card-archive";
import { logActivity, type ActivityEntry } from "@/server/activity";
import { emitBoardEvent } from "@/server/webhooks";
import { canManageBoard, type BoardAccess } from "@/server/board-access";
import { summarizeTime, timerMinutes, TIME_NOTE_MAX, type CardTime } from "@/lib/time-tracking";

type Tx = Prisma.TransactionClient;

export interface TimeActor {
  id: string;
}

/** A card with what the writes need. */
export async function loadTimeCard(cardId: string) {
  const card = await prisma.taskCard.findUnique({
    where: { id: cardId },
    select: { id: true, title: true, estimateMinutes: true, column: { select: { boardId: true } } },
  });
  return card ? { id: card.id, title: card.title, estimateMinutes: card.estimateMinutes, boardId: card.column.boardId } : null;
}

export type TimeCard = NonNullable<Awaited<ReturnType<typeof loadTimeCard>>>;

/** An entry with its card's board. */
export async function loadTimeEntry(entryId: string) {
  const entry = await prisma.taskTimeEntry.findUnique({
    where: { id: entryId },
    select: {
      id: true,
      cardId: true,
      userId: true,
      minutes: true,
      endedAt: true,
      user: { select: { username: true, displayName: true } },
      card: { select: { column: { select: { boardId: true } } } },
    },
  });
  return entry ? { ...entry, boardId: entry.card.column.boardId } : null;
}

export type LoadedTimeEntry = NonNullable<Awaited<ReturnType<typeof loadTimeEntry>>>;

/** Your own entries, or any entry for board owners and instance admins. */
export function canDeleteTimeEntry(access: BoardAccess, entry: { userId: string | null }): boolean {
  if (!access.canEdit) return false;
  return entry.userId === access.userId || canManageBoard(access);
}

function refresh(boardId: string, cardId: string): void {
  revalidatePath(`/tasks/${boardId}`);
  revalidatePath(`/tasks/${boardId}/cards/${cardId}`);
  publishBoard(boardId);
}

function emitChanged(boardId: string, cardId: string, actorId: string, change: "estimateMinutes" | "timeEntries"): void {
  emitBoardEvent(boardId, "card.updated", { cardId, actorId, extra: { changes: [change] } });
}

function cleanNote(note: string | null | undefined): string | null {
  const text = (note ?? "").replace(/\s+/g, " ").trim().slice(0, TIME_NOTE_MAX);
  return text || null;
}

/** Sets (minutes) or clears (null) the estimate. Returns whether it changed. */
export async function setEstimate(card: TimeCard, minutes: number | null, actor: TimeActor): Promise<boolean> {
  if ((card.estimateMinutes ?? null) === minutes) return false;
  await prisma.$transaction(async (tx) => {
    await tx.taskCard.update({ where: { id: card.id }, data: { estimateMinutes: minutes } });
    await logActivity({ cardId: card.id, boardId: card.boardId, actorId: actor.id, type: "estimate", data: { to: minutes } }, tx);
  });
  refresh(card.boardId, card.id);
  emitChanged(card.boardId, card.id, actor.id, "estimateMinutes");
  return true;
}

/** The card history entry for an estimate change, for callers with their own transaction. */
export function estimateActivity(card: { id: string; boardId: string }, actorId: string, minutes: number | null): ActivityEntry {
  return { cardId: card.id, boardId: card.boardId, actorId, type: "estimate", data: { to: minutes } };
}

export interface NewTimeEntry {
  minutes: number;
  /** When the work started; defaults to `minutes` before now. */
  startedAt?: Date;
  note?: string | null;
}

/** Logs time by hand for the actor and returns the entry id. */
export async function addTimeEntry(card: TimeCard, input: NewTimeEntry, actor: TimeActor): Promise<string> {
  const now = new Date();
  const startedAt = input.startedAt ?? new Date(now.getTime() - input.minutes * 60_000);
  const id = await prisma.$transaction(async (tx) => {
    const entry = await tx.taskTimeEntry.create({
      data: {
        cardId: card.id,
        userId: actor.id,
        startedAt,
        endedAt: new Date(startedAt.getTime() + input.minutes * 60_000),
        minutes: input.minutes,
        note: cleanNote(input.note),
      },
      select: { id: true },
    });
    await logActivity(
      { cardId: card.id, boardId: card.boardId, actorId: actor.id, type: "timeLogged", data: { minutes: input.minutes } },
      tx
    );
    return entry.id;
  });
  refresh(card.boardId, card.id);
  emitChanged(card.boardId, card.id, actor.id, "timeEntries");
  return id;
}

type StoppedTimer = { entryId: string; cardId: string; boardId: string; minutes: number };

/** Stops every running timer of `userId` inside `tx` and logs the time on each card. */
async function stopRunning(tx: Tx, userId: string, now: Date, keepId?: string): Promise<StoppedTimer[]> {
  const running = await tx.taskTimeEntry.findMany({
    where: { userId, endedAt: null, ...(keepId ? { id: { not: keepId } } : {}) },
    select: { id: true, cardId: true, startedAt: true, card: { select: { column: { select: { boardId: true } } } } },
  });
  const stopped: StoppedTimer[] = [];
  for (const entry of running) {
    const minutes = timerMinutes(entry.startedAt, now);
    // Conditional on endedAt still being null: a timer stopped at the same
    // moment in another request is not counted twice.
    const { count } = await tx.taskTimeEntry.updateMany({
      where: { id: entry.id, endedAt: null },
      data: { endedAt: new Date(entry.startedAt.getTime() + minutes * 60_000), minutes },
    });
    if (count === 0) continue;
    const boardId = entry.card.column.boardId;
    await logActivity({ cardId: entry.cardId, boardId, actorId: userId, type: "timeLogged", data: { minutes, timer: true } }, tx);
    stopped.push({ entryId: entry.id, cardId: entry.cardId, boardId, minutes });
  }
  return stopped;
}

function publishStopped(stopped: StoppedTimer[], actorId: string): void {
  for (const s of stopped) {
    refresh(s.boardId, s.cardId);
    emitChanged(s.boardId, s.cardId, actorId, "timeEntries");
  }
}

/**
 * Starts the actor's timer on `card`. Each person has at most one running
 * timer: one running on another card is stopped first (and its time logged
 * there). Starting the timer that is already running on this card changes
 * nothing. Returns the running entry and the timers it stopped.
 */
export async function startTimer(card: TimeCard, actor: TimeActor, now = new Date()) {
  const result = await prisma.$transaction(async (tx) => {
    const same = await tx.taskTimeEntry.findFirst({
      where: { userId: actor.id, endedAt: null, cardId: card.id },
      select: { id: true },
    });
    // Every other running timer stops (normally at most one).
    const stopped = await stopRunning(tx, actor.id, now, same?.id);
    if (same) return { entryId: same.id, started: false, stopped };
    const entry = await tx.taskTimeEntry.create({
      data: { cardId: card.id, userId: actor.id, startedAt: now },
      select: { id: true },
    });
    return { entryId: entry.id, started: true, stopped };
  });
  publishStopped(result.stopped, actor.id);
  if (result.started) refresh(card.boardId, card.id);
  return result;
}

/**
 * Stops the actor's running timer (on any card) and logs its time. Returns
 * what was stopped; an empty list when no timer was running.
 */
export async function stopTimer(actor: TimeActor, now = new Date()): Promise<StoppedTimer[]> {
  const stopped = await prisma.$transaction((tx) => stopRunning(tx, actor.id, now));
  publishStopped(stopped, actor.id);
  return stopped;
}

/** Deletes an entry (a running timer too). The caller checks canDeleteTimeEntry. */
export async function deleteTimeEntry(entry: LoadedTimeEntry, actor: TimeActor): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.taskTimeEntry.delete({ where: { id: entry.id } });
    // A running timer had logged nothing yet: no history entry for it.
    if (entry.endedAt) {
      await logActivity(
        {
          cardId: entry.cardId,
          boardId: entry.boardId,
          actorId: actor.id,
          type: "timeRemoved",
          data: { minutes: entry.minutes, name: entry.user ? (entry.user.displayName ?? entry.user.username) : "" },
        },
        tx
      );
    }
  });
  refresh(entry.boardId, entry.cardId);
  emitChanged(entry.boardId, entry.cardId, actor.id, "timeEntries");
}

/** The signed-in user's running timer, wherever it is. */
export async function runningTimer(userId: string) {
  const entry = await prisma.taskTimeEntry.findFirst({
    where: { userId, endedAt: null },
    orderBy: { startedAt: "desc" },
    select: { id: true, cardId: true, startedAt: true, card: { select: { title: true, column: { select: { boardId: true } } } } },
  });
  return entry
    ? { id: entry.id, cardId: entry.cardId, startedAt: entry.startedAt, cardTitle: entry.card.title, boardId: entry.card.column.boardId }
    : null;
}

/** Minutes logged on a card (finished entries; a running timer counts once stopped). */
export async function cardSpentMinutes(cardId: string): Promise<number> {
  const sum = await prisma.taskTimeEntry.aggregate({ where: { cardId, endedAt: { not: null } }, _sum: { minutes: true } });
  return sum._sum.minutes ?? 0;
}

/**
 * Time per card on a board's live cards, in one grouped query plus the
 * estimates the caller already has. Cards with neither are left out.
 */
export async function boardCardTimes(
  boardId: string,
  estimates: Map<string, number | null>
): Promise<Map<string, CardTime>> {
  const rows = await prisma.taskTimeEntry.groupBy({
    by: ["cardId"],
    where: { endedAt: { not: null }, card: { column: { boardId }, ...LIVE_CARD } },
    _sum: { minutes: true },
  });
  const spent = new Map(rows.map((r) => [r.cardId, r._sum.minutes ?? 0]));
  const out = new Map<string, CardTime>();
  for (const [cardId, estimate] of estimates) {
    const s = spent.get(cardId) ?? 0;
    if (s > 0 || estimate) out.set(cardId, { spent: s, estimate: estimate ?? null });
  }
  return out;
}

/**
 * The board summary (insights page): totals over every card of the board,
 * archived ones too (the work was done), by column and by person. Running
 * timers count once stopped; cards in the trash are gone from the board.
 */
export async function boardTimeSummary(boardId: string) {
  const card = { column: { boardId } };
  const finished = { endedAt: { not: null } };
  const [cards, byCard, byUser] = await Promise.all([
    prisma.taskCard.findMany({
      where: { ...card, OR: [{ estimateMinutes: { not: null } }, { timeEntries: { some: finished } }] },
      select: { id: true, columnId: true, estimateMinutes: true },
    }),
    prisma.taskTimeEntry.groupBy({ by: ["cardId"], where: { ...finished, card }, _sum: { minutes: true } }),
    prisma.taskTimeEntry.groupBy({ by: ["userId"], where: { ...finished, card }, _sum: { minutes: true } }),
  ]);
  const spent = new Map(byCard.map((r) => [r.cardId, r._sum.minutes ?? 0]));
  const users = await prisma.user.findMany({
    where: { id: { in: byUser.flatMap((r) => r.userId ?? []) } },
    select: { id: true, username: true, displayName: true },
  });
  const names = new Map(users.map((u) => [u.id, u.displayName ?? u.username]));
  return {
    ...summarizeTime(cards.map((c) => ({ columnId: c.columnId, estimate: c.estimateMinutes, spent: spent.get(c.id) ?? 0 }))),
    /** Most time first. `name` is null for deleted accounts. */
    byPerson: byUser
      .map((r) => ({ userId: r.userId, name: r.userId ? (names.get(r.userId) ?? null) : null, spent: r._sum.minutes ?? 0 }))
      .sort((a, b) => b.spent - a.spent || (a.name ?? "").localeCompare(b.name ?? "")),
  };
}

export type BoardTimeSummary = Awaited<ReturnType<typeof boardTimeSummary>>;
