// Card archive: shared rules for archiving cards by hand and for the
// auto-archive job. Client-safe (no Prisma).
//
// An archived card keeps its row in TaskCard (with `archivedAt` set) and its
// column and position, so search, insights, exports and the REST API still
// see it and a restore puts it back where it was. Everything that shows or
// counts the cards of a board filters on LIVE_CARD.
//
// Auto-archive: a board can archive the cards that have been in its last
// column (the one with the highest position) for at least N days. When a card
// entered that column comes from its history (see `enteredColumnAt`).

/** The Prisma filter for cards that are on the board (not archived). */
export const LIVE_CARD = { archivedAt: null } as const;

/** Smallest and largest "archive after N days" a board can set. */
export const AUTO_ARCHIVE_MIN_DAYS = 1;
export const AUTO_ARCHIVE_MAX_DAYS = 365;

const DAY = 24 * 60 * 60 * 1000;

/**
 * Reads the board setting from a form or API value: empty, null or "off"
 * turns it off (null); otherwise a whole number of days in range. Returns
 * undefined for anything else (a validation error).
 */
export function parseAutoArchiveDays(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : null;
  if (raw === null) return undefined;
  if (raw === "" || raw === "off") return null;
  if (!/^\d+$/.test(raw)) return undefined;
  const days = Number(raw);
  return days >= AUTO_ARCHIVE_MIN_DAYS && days <= AUTO_ARCHIVE_MAX_DAYS ? days : undefined;
}

/** One history entry that matters for when a card entered its column. */
export interface EntryEvent {
  /** "created" (and the template and schedule variants), "moved" or "unarchived". */
  type: string;
  at: number;
  /** The column the card went to, when the entry records it (v1.4 and later). */
  toColumnId: string | null;
}

const ENTERS = new Set(["created", "createdFromTemplate", "createdBySchedule", "createdByEmail", "createdFromCard", "moved"]);

/**
 * When the card's stay in `columnId` started, for the auto-archive timer:
 * - the newest "created" or "moved" entry, when it put the card into this
 *   column (or does not say which column, as entries before v1.4 do);
 * - pushed forward by a later restore from the archive, so a restored card
 *   gets the full N days again;
 * - otherwise (no usable history, or the newest entry points elsewhere, as
 *   after a trash restore into another column) the card's `updatedAt`, which
 *   every move bumps, so the card is never archived too early.
 */
export function enteredColumnAt(columnId: string, events: EntryEvent[], updatedAt: number): number {
  let entered: EntryEvent | null = null;
  let restored: number | null = null;
  for (const e of events) {
    if (ENTERS.has(e.type)) {
      if (!entered || e.at > entered.at) entered = e;
    } else if (e.type === "unarchived" && (restored === null || e.at > restored)) {
      restored = e.at;
    }
  }
  const base = entered && (entered.toColumnId === null || entered.toColumnId === columnId) ? entered.at : updatedAt;
  return restored !== null && restored > base ? restored : base;
}

/** Whether a card that entered the last column at `enteredAt` is due for the archive. */
export function autoArchiveDue(enteredAt: number, days: number, now: number): boolean {
  return now - enteredAt >= days * DAY;
}
