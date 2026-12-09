"use server";

import { z } from "zod";
import { ActionError } from "@/lib/action-result";
import { loadBoardAccess } from "@/server/board-access";
import { safeAction } from "@/server/safe-action";
import { ENTRY_MAX_MINUTES, ESTIMATE_MAX_MINUTES, TIME_NOTE_MAX } from "@/lib/time-tracking";
import {
  addTimeEntry,
  canDeleteTimeEntry,
  deleteTimeEntry,
  loadTimeCard,
  loadTimeEntry,
  setEstimate,
  startTimer,
  stopTimer,
} from "@/server/time-tracking";

// The card panel's time tracking (docs/TIME_TRACKING.md). Everyone who can
// edit the card (owners, members, admins, guests with a member role) sets
// the estimate, logs time and runs the timer; observers only read. Deleting
// an entry: your own, or any as a board owner or admin. The writes are in
// src/server/time-tracking.ts, shared with the REST API.

const id = z.string().min(1);

async function editableCard(cardId: string) {
  const card = await loadTimeCard(cardId);
  if (!card) throw new ActionError("notFound");
  // "edit": observers are refused here, not only by the missing controls.
  const access = await loadBoardAccess(card.boardId);
  return { card, access };
}

const estimateSchema = z.object({
  cardId: id,
  minutes: z.number().int().min(1).max(ESTIMATE_MAX_MINUTES).nullable(),
});

/** Sets the card's estimate in minutes, or clears it (null). */
export async function setCardEstimateAction(input: { cardId: string; minutes: number | null }) {
  return safeAction(async () => {
    const data = estimateSchema.parse(input);
    const { card, access } = await editableCard(data.cardId);
    await setEstimate(card, data.minutes, { id: access.userId });
  });
}

const entrySchema = z.object({
  cardId: id,
  minutes: z.number().int().min(1).max(ENTRY_MAX_MINUTES),
  /** The day the work was done (YYYY-MM-DD); today when left out. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().max(TIME_NOTE_MAX * 2).optional(),
});

/**
 * Logs time by hand. With a date, the entry starts at noon UTC of that day
 * (the panel only asks for the day), so it stays on that date in every time
 * zone a team is likely to be in.
 */
export async function addTimeEntryAction(input: { cardId: string; minutes: number; date?: string; note?: string }) {
  return safeAction(async () => {
    const data = entrySchema.parse(input);
    let startedAt: Date | undefined;
    if (data.date) {
      startedAt = new Date(`${data.date}T12:00:00.000Z`);
      if (Number.isNaN(startedAt.getTime())) throw new ActionError("invalid");
      // Not in the future: you log work that was done.
      if (startedAt.getTime() > Date.now() + 36 * 3600_000) throw new ActionError("invalid");
    }
    const { card, access } = await editableCard(data.cardId);
    await addTimeEntry(card, { minutes: data.minutes, startedAt, note: data.note }, { id: access.userId });
  });
}

/** Starts your timer on the card; a timer running elsewhere stops first. */
export async function startTimerAction(cardId: string) {
  return safeAction(async () => {
    const { card, access } = await editableCard(id.parse(cardId));
    const result = await startTimer(card, { id: access.userId });
    return { stoppedCardIds: result.stopped.map((s) => s.cardId) };
  });
}

/**
 * Stops your running timer and logs the time. Needs only read access to the
 * card's board: someone made an observer while their timer runs can still
 * stop it. Stopping when nothing runs is not an error.
 */
export async function stopTimerAction(cardId: string) {
  return safeAction(async () => {
    const card = await loadTimeCard(id.parse(cardId));
    if (!card) throw new ActionError("notFound");
    const access = await loadBoardAccess(card.boardId, "view");
    const stopped = await stopTimer({ id: access.userId });
    return { minutes: stopped.reduce((sum, s) => sum + s.minutes, 0) };
  });
}

/** Deletes a time entry: your own, or any as a board owner or admin. */
export async function deleteTimeEntryAction(entryId: string) {
  return safeAction(async () => {
    const entry = await loadTimeEntry(id.parse(entryId));
    if (!entry) throw new ActionError("notFound");
    const access = await loadBoardAccess(entry.boardId);
    if (!canDeleteTimeEntry(access, entry)) throw new ActionError("forbidden");
    await deleteTimeEntry(entry, { id: access.userId });
  });
}
