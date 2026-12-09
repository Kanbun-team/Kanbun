// REST API: time entries of a card (docs/TIME_TRACKING.md). Same rules as
// the card panel: anyone who can open the card reads them; owners, members,
// admins and member guests log time; an entry is deleted by the person who
// logged it or by a board owner or admin. The estimate is a card field
// (estimateMinutes on PATCH /cards/{cardId}). Writes go through
// src/server/time-tracking.ts.

import { z } from "zod";
import { prisma } from "@/lib/db-local";
import { ENTRY_MAX_MINUTES, TIME_NOTE_MAX } from "@/lib/time-tracking";
import {
  addTimeEntry,
  canDeleteTimeEntry,
  cardSpentMinutes,
  deleteTimeEntry,
  loadTimeCard,
  loadTimeEntry,
} from "@/server/time-tracking";
import { ApiError, notFound, type ApiContext } from "./http";
import { access, loadCard } from "./service";
import { timeEntryInclude, timeEntryJson } from "./serialize";

const createSchema = z.object({
  minutes: z.number().int().min(1).max(ENTRY_MAX_MINUTES),
  /** ISO date-time the work started; `minutes` before now when left out. */
  startedAt: z.iso.datetime({ offset: true }).optional(),
  note: z.string().max(TIME_NOTE_MAX).nullable().optional(),
});

/** Entries newest first, the total of finished entries and the estimate. */
export async function listTimeEntries(ctx: ApiContext, cardId: string) {
  const { card } = await loadCard(ctx, cardId, "view");
  const [rows, spentMinutes] = await Promise.all([
    prisma.taskTimeEntry.findMany({
      where: { cardId },
      include: timeEntryInclude,
      orderBy: [{ startedAt: "desc" }, { createdAt: "desc" }],
    }),
    cardSpentMinutes(cardId),
  ]);
  return { data: rows.map(timeEntryJson), spentMinutes, estimateMinutes: card.estimateMinutes };
}

export async function createTimeEntry(ctx: ApiContext, cardId: string, body: unknown) {
  const data = createSchema.parse(body);
  await loadCard(ctx, cardId);
  const card = await loadTimeCard(cardId);
  if (!card) throw notFound("Card");
  let startedAt: Date | undefined;
  if (data.startedAt) {
    startedAt = new Date(data.startedAt);
    if (startedAt.getTime() + data.minutes * 60_000 > Date.now() + 60_000) {
      throw new ApiError(422, "validation_failed", "A time entry cannot end in the future.", { startedAt: data.startedAt });
    }
  }
  const id = await addTimeEntry(card, { minutes: data.minutes, startedAt, note: data.note }, { id: ctx.user.id });
  return timeEntryJson(await prisma.taskTimeEntry.findUniqueOrThrow({ where: { id }, include: timeEntryInclude }));
}

export async function removeTimeEntry(ctx: ApiContext, entryId: string) {
  const entry = await loadTimeEntry(entryId);
  if (!entry) throw notFound("Time entry");
  const a = await access(ctx, entry.boardId);
  if (!canDeleteTimeEntry(a, entry)) {
    throw new ApiError(403, "forbidden", "Only the person who logged this time, a board owner or an admin can delete it.");
  }
  await deleteTimeEntry(entry, { id: ctx.user.id });
}
