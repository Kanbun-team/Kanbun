import { intlLocale, type Locale } from "@/lib/i18n";

// Time tracking (docs/TIME_TRACKING.md): limits, parsing what people type
// ("1h 30m", "1:30", "90", "1.5h") and formatting minutes for the card
// panel and the card face. Client-safe: no Prisma here; the writes are in
// src/server/time-tracking.ts.

/** Longest estimate: 10,000 hours. */
export const ESTIMATE_MAX_MINUTES = 10_000 * 60;
/** Longest manual entry: one day. */
export const ENTRY_MAX_MINUTES = 24 * 60;
/**
 * A timer counts at most one day: a timer left running over a weekend is
 * stopped at 24 hours instead of logging three days.
 */
export const TIMER_MAX_MINUTES = 24 * 60;
export const TIME_NOTE_MAX = 200;

/**
 * Minutes from what a person typed, or null when it is not a duration.
 * Accepts "90" (minutes), "1:30", "1h 30m", "1h30", "2h", "45m", "45 min",
 * "1.5h" and "1,5h" (decimal comma). Zero is a valid result; callers decide
 * whether they accept it.
 */
export function parseDuration(input: string): number | null {
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  if (!text) return null;
  let m = /^(\d{1,6})$/.exec(text);
  if (m) return Number(m[1]);
  m = /^(\d{1,5}):([0-5]\d)$/.exec(text);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  m = /^(\d{1,5}(?:[.,]\d{1,2})?) ?h(?:ours?|rs?)?(?: ?(\d{1,4}) ?(?:m|min|mins|minutes?)?)?$/.exec(text);
  if (m) {
    const hours = Number(m[1].replace(",", "."));
    // "1.5h 10m" mixes two ways of saying the same thing: refuse it.
    if (m[2] !== undefined && !Number.isInteger(hours)) return null;
    return Math.round(hours * 60) + (m[2] ? Number(m[2]) : 0);
  }
  m = /^(\d{1,6}) ?(?:m|min|mins|minutes?)$/.exec(text);
  if (m) return Number(m[1]);
  return null;
}

/**
 * Minutes as hours and minutes in the locale's narrow units ("1h 30m" in
 * English), joined with a space. Zero is "0m".
 */
export function formatDuration(minutes: number, locale: Locale): string {
  const total = Math.max(0, Math.round(minutes));
  const h = Math.floor(total / 60);
  const min = total % 60;
  const tag = intlLocale(locale);
  const unit = (value: number, u: "hour" | "minute") =>
    new Intl.NumberFormat(tag, { style: "unit", unit: u, unitDisplay: "narrow" }).format(value);
  if (h === 0) return unit(min, "minute");
  if (min === 0) return unit(h, "hour");
  return `${unit(h, "hour")} ${unit(min, "minute")}`;
}

/** Minutes for the duration input: "1:30", the format parseDuration reads back. */
export function durationInput(minutes: number | null): string {
  if (minutes === null) return "";
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * The minutes a timer logs when it is stopped: rounded to the nearest
 * minute, at least 1 (a timer someone started counts) and at most
 * TIMER_MAX_MINUTES.
 */
export function timerMinutes(startedAt: Date, endedAt: Date): number {
  const ms = Math.max(0, endedAt.getTime() - startedAt.getTime());
  return Math.min(TIMER_MAX_MINUTES, Math.max(1, Math.round(ms / 60_000)));
}

/** "1:05:09" (or "5:09" under an hour), for the running timer. */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Time on a card: finished entries summed, and the estimate. */
export interface CardTime {
  spent: number;
  estimate: number | null;
}

/**
 * The card face pill ("1 h 30 min / 4 h"), or null when the card has no
 * time logged and no estimate. `over` is true once the time spent passes
 * the estimate.
 */
export function timePill(time: CardTime | undefined, locale: Locale): { text: string; over: boolean } | null {
  if (!time) return null;
  const { spent, estimate } = time;
  if (spent <= 0 && !estimate) return null;
  if (!estimate) return { text: formatDuration(spent, locale), over: false };
  return { text: `${formatDuration(spent, locale)} / ${formatDuration(estimate, locale)}`, over: spent > estimate };
}

/** One card's time, with the column it is in. */
export interface CardTimeRow extends CardTime {
  columnId: string;
}

export interface TimeTotals {
  spent: number;
  estimate: number;
}

export interface TimeSummary extends TimeTotals {
  /** Cards with time logged or an estimate. */
  cards: number;
  /** Cards whose time spent passed their estimate. */
  over: number;
  /** By column id; columns without any time are left out. */
  byColumn: Map<string, TimeTotals>;
}

/** Totals over cards, for the list view's footer and the board summary. */
export function summarizeTime(rows: CardTimeRow[]): TimeSummary {
  const out: TimeSummary = { spent: 0, estimate: 0, cards: 0, over: 0, byColumn: new Map() };
  for (const row of rows) {
    const estimate = row.estimate ?? 0;
    if (row.spent <= 0 && estimate <= 0) continue;
    out.cards += 1;
    out.spent += row.spent;
    out.estimate += estimate;
    if (estimate > 0 && row.spent > estimate) out.over += 1;
    const column = out.byColumn.get(row.columnId) ?? { spent: 0, estimate: 0 };
    column.spent += row.spent;
    column.estimate += estimate;
    out.byColumn.set(row.columnId, column);
  }
  return out;
}
