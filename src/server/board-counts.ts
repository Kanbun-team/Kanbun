// Card counts for the board tiles on the boards home: open, overdue, done and
// total per board, from two grouped queries over every visible column rather
// than one query per board. The last column of a board counts as "done".
// Archived cards are off their board and count nowhere (LIVE_CARD).

import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db-local";
import { LIVE_CARD } from "@/lib/card-archive";

export interface BoardCounts {
  open: number;
  overdue: number;
  done: number;
  total: number;
}

/** `columns` of each board in board order, last column first (position descending). */
export async function boardTileCounts(
  boards: { id: string; columns: { id: string }[] }[],
  now: Date = new Date(),
  db: PrismaClient = prisma
): Promise<Map<string, BoardCounts>> {
  const columnIds = boards.flatMap((b) => b.columns.map((c) => c.id));
  const doneColumnIds = new Set(boards.flatMap((b) => (b.columns[0] ? [b.columns[0].id] : [])));
  const openColumnIds = columnIds.filter((id) => !doneColumnIds.has(id));
  // Deadlines are calendar dates stored as UTC midnight (see lib/deadline.ts).
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));

  const [cardsPerColumn, overduePerColumn] = await Promise.all([
    columnIds.length
      ? db.taskCard.groupBy({ by: ["columnId"], where: { columnId: { in: columnIds }, ...LIVE_CARD }, _count: { _all: true } })
      : [],
    openColumnIds.length
      ? db.taskCard.groupBy({
          by: ["columnId"],
          where: { columnId: { in: openColumnIds }, deadline: { lt: today }, ...LIVE_CARD },
          _count: { _all: true },
        })
      : [],
  ]);
  const cardCount = new Map(cardsPerColumn.map((g) => [g.columnId, g._count._all]));
  const overdueCount = new Map(overduePerColumn.map((g) => [g.columnId, g._count._all]));
  return new Map(
    boards.map((b) => {
      const total = b.columns.reduce((sum, c) => sum + (cardCount.get(c.id) ?? 0), 0);
      const done = b.columns[0] ? cardCount.get(b.columns[0].id) ?? 0 : 0;
      const overdue = b.columns.reduce((sum, c) => sum + (overdueCount.get(c.id) ?? 0), 0);
      return [b.id, { open: total - done, overdue, done, total }];
    })
  );
}
