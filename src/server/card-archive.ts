// Archiving and restoring cards, and the auto-archive run. Server-only, not
// a "use server" module: the actions (archive-actions.ts), the REST API and
// the job (jobs/auto-archive.ts) call these and then send the live updates and
// webhooks themselves.
//
// Archive is not the trash: the card stays a live TaskCard row with
// `archivedAt` set, keeps its column, position, history and everything on it,
// and never expires. Board views and counts leave it out (LIVE_CARD).

import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { ActionError } from "@/lib/action-result";
import { autoArchiveDue, enteredColumnAt, type EntryEvent } from "@/lib/card-archive";
import { FLOW_ACTIVITY_TYPES } from "@/lib/flow";
import { logActivity } from "@/server/activity";

export interface ArchiveChange {
  cardId: string;
  boardId: string;
  title: string;
  columnId: string;
  columnName: string;
  /** False when the card already was in that state (nothing was written). */
  changed: boolean;
}

async function loadCard(db: PrismaClient, cardId: string) {
  const card = await db.taskCard.findUnique({
    where: { id: cardId },
    select: {
      id: true,
      title: true,
      position: true,
      columnId: true,
      archivedAt: true,
      column: { select: { name: true, boardId: true } },
    },
  });
  if (!card) throw new ActionError("notFound");
  return card;
}

/**
 * Archives a card. Already archived: nothing changes (`changed: false`), so a
 * repeated request or two people at once are harmless. The caller checks
 * board access.
 */
export async function archiveCard(cardId: string, actorId: string | null, db: PrismaClient = prisma): Promise<ArchiveChange> {
  const card = await loadCard(db, cardId);
  const result: ArchiveChange = {
    cardId,
    boardId: card.column.boardId,
    title: card.title,
    columnId: card.columnId,
    columnName: card.column.name,
    changed: false,
  };
  if (card.archivedAt) return result;
  result.changed = await db.$transaction(async (tx) => {
    const done = await tx.taskCard.updateMany({ where: { id: cardId, archivedAt: null }, data: { archivedAt: new Date() } });
    if (done.count === 0) return false;
    await logActivity(
      { cardId, boardId: card.column.boardId, actorId, type: "archived", data: { column: card.column.name, columnId: card.columnId } },
      tx
    );
    return true;
  });
  return result;
}

/**
 * Puts an archived card back on the board: same column, same place in it
 * (the cards from its old position down move one down). Not archived:
 * nothing changes. The caller checks board access.
 */
export async function unarchiveCard(cardId: string, actorId: string | null, db: PrismaClient = prisma): Promise<ArchiveChange> {
  const card = await loadCard(db, cardId);
  const result: ArchiveChange = {
    cardId,
    boardId: card.column.boardId,
    title: card.title,
    columnId: card.columnId,
    columnName: card.column.name,
    changed: false,
  };
  if (!card.archivedAt) return result;
  result.changed = await db.$transaction(async (tx) => {
    const done = await tx.taskCard.updateMany({ where: { id: cardId, archivedAt: { not: null } }, data: { archivedAt: null } });
    if (done.count === 0) return false;
    await tx.taskCard.updateMany({
      where: { columnId: card.columnId, archivedAt: null, id: { not: cardId }, position: { gte: card.position } },
      data: { position: { increment: 1 } },
    });
    await logActivity(
      { cardId, boardId: card.column.boardId, actorId, type: "unarchived", data: { column: card.column.name, columnId: card.columnId } },
      tx
    );
    return true;
  });
  return result;
}

export interface AutoArchived {
  boardId: string;
  cardId: string;
  days: number;
}

const ENTRY_TYPES = [...FLOW_ACTIVITY_TYPES, "unarchived"];
function toColumnId(type: string, raw: string): string | null {
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    const id = type === "moved" ? data.toId : data.columnId;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

/**
 * The auto-archive run: on every board that has it on (and is not archived
 * itself), archives the cards that are still in the board's current last
 * column and entered it at least `autoArchiveAfterDays` days ago (see
 * enteredColumnAt). Archived cards and cards in other columns are left alone,
 * and cards in the trash are not live rows, so running it twice archives
 * nothing new. Each card is claimed with `archivedAt: null` in the same
 * statement, so a card archived by hand meanwhile is not recorded twice.
 */
export async function runAutoArchive(now: Date = new Date(), db: PrismaClient = prisma): Promise<AutoArchived[]> {
  const boards = await db.board.findMany({
    where: { autoArchiveAfterDays: { not: null }, archived: false },
    select: {
      id: true,
      autoArchiveAfterDays: true,
      columns: { orderBy: { position: "desc" }, take: 1, select: { id: true, name: true } },
    },
  });
  const out: AutoArchived[] = [];
  for (const board of boards) {
    const last = board.columns[0];
    const days = board.autoArchiveAfterDays;
    if (!last || !days) continue;
    const cards = await db.taskCard.findMany({
      where: { columnId: last.id, archivedAt: null },
      select: { id: true, updatedAt: true },
    });
    if (cards.length === 0) continue;
    const events = new Map<string, EntryEvent[]>();
    for (let i = 0; i < cards.length; i += 500) {
      const rows = await db.cardActivity.findMany({
        where: { cardId: { in: cards.slice(i, i + 500).map((c) => c.id) }, type: { in: ENTRY_TYPES } },
        select: { cardId: true, type: true, data: true, createdAt: true },
      });
      for (const r of rows) {
        const list = events.get(r.cardId) ?? [];
        list.push({ type: r.type, at: r.createdAt.getTime(), toColumnId: toColumnId(r.type, r.data) });
        events.set(r.cardId, list);
      }
    }
    const due = cards.filter((c) =>
      autoArchiveDue(enteredColumnAt(last.id, events.get(c.id) ?? [], c.updatedAt.getTime()), days, now.getTime())
    );
    for (let i = 0; i < due.length; i += 100) {
      const chunk = due.slice(i, i + 100);
      const archived = await db.$transaction(async (tx) => {
        const ids: string[] = [];
        for (const c of chunk) {
          const done = await tx.taskCard.updateMany({
            where: { id: c.id, columnId: last.id, archivedAt: null },
            data: { archivedAt: now },
          });
          if (done.count > 0) ids.push(c.id);
        }
        await logActivity(
          ids.map((cardId) => ({
            cardId,
            boardId: board.id,
            actorId: null,
            type: "archived" as const,
            data: { column: last.name, columnId: last.id, auto: true, days },
          })),
          tx
        );
        return ids;
      });
      for (const cardId of archived) out.push({ boardId: board.id, cardId, days });
    }
  }
  return out;
}
