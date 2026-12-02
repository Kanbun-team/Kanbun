// iCalendar (RFC 5545) output for the calendar subscription feeds. Pure (no
// database, no clock unless passed in), so the unit tests can check escaping,
// line folding and dates byte for byte.
//
// Only what a read-only published feed needs: one VCALENDAR with VEVENTs.
// Every date-time is written in UTC ("Z" form), so no VTIMEZONE is needed and
// the calendar app shows it in the viewer's own time zone. All-day events
// use VALUE=DATE, which has no time zone at all.

const CRLF = "\r\n";
/** RFC 5545 3.1: lines SHOULD NOT be longer than 75 octets, excluding the line break. */
const MAX_OCTETS = 75;
const DAY = 24 * 60 * 60 * 1000;

export interface IcalEvent {
  /** Globally unique and stable across requests, e.g. "card-<id>@host". */
  uid: string;
  summary: string;
  /** Plain text; line breaks are kept. */
  description?: string;
  url?: string;
  /**
   * When the event starts. For an all-day event only its UTC calendar date
   * counts (deadlines are stored as UTC midnight).
   */
  start: Date;
  allDay: boolean;
  /** When this card last changed: DTSTAMP and LAST-MODIFIED. */
  updatedAt: Date;
  createdAt?: Date;
  categories?: string[];
}

export interface IcalCalendar {
  /** PRODID, e.g. "-//Kanbun//Kanbun 1.6.0//EN". */
  prodId: string;
  /** Calendar name shown by the subscribing app (X-WR-CALNAME, NAME). */
  name: string;
  description?: string;
  /** How often clients should refresh, in minutes. */
  refreshMinutes?: number;
  events: IcalEvent[];
}

/**
 * Escapes a TEXT value (RFC 5545 3.3.11): backslash, semicolon, comma and
 * line breaks. Other control characters are not allowed in a content line
 * and are dropped; a tab is kept.
 */
export function escapeText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/**
 * Folds a content line to at most 75 octets per physical line (RFC 5545
 * 3.1): CRLF followed by one space starts each continuation. Splits only
 * between characters, never inside a UTF-8 sequence or a surrogate pair.
 */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= MAX_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let octets = 0;
  // The first line may hold 75 octets; continuation lines start with a space,
  // which counts, so they hold 74 more.
  let limit = MAX_OCTETS;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (octets + size > limit) {
      parts.push(current);
      current = "";
      octets = 0;
      limit = MAX_OCTETS - 1;
    }
    current += char;
    octets += size;
  }
  parts.push(current);
  return parts.join(CRLF + " ");
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A DATE value from the UTC calendar date: 20261203. */
export function formatDate(date: Date): string {
  return `${pad(date.getUTCFullYear(), 4)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`;
}

/** A DATE-TIME in UTC: 20261203T143000Z. */
export function formatDateTime(date: Date): string {
  return `${formatDate(date)}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
}

function property(name: string, value: string): string {
  return foldLine(`${name}:${value}`);
}

function eventLines(event: IcalEvent): string[] {
  const lines = [
    "BEGIN:VEVENT",
    property("UID", escapeText(event.uid)),
    property("DTSTAMP", formatDateTime(event.updatedAt)),
  ];
  if (event.allDay) {
    const day = new Date(Date.UTC(event.start.getUTCFullYear(), event.start.getUTCMonth(), event.start.getUTCDate()));
    lines.push(property("DTSTART;VALUE=DATE", formatDate(day)));
    // DTEND is exclusive: an all-day event on one day ends the next day.
    lines.push(property("DTEND;VALUE=DATE", formatDate(new Date(day.getTime() + DAY))));
  } else {
    // A deadline is a moment: without DTEND or DURATION the event ends when
    // it starts (RFC 5545 3.6.1).
    lines.push(property("DTSTART", formatDateTime(event.start)));
  }
  lines.push(property("SUMMARY", escapeText(event.summary)));
  if (event.description) lines.push(property("DESCRIPTION", escapeText(event.description)));
  // URI values are not TEXT: no backslash escaping (RFC 5545 3.3.13).
  if (event.url) lines.push(property("URL;VALUE=URI", event.url));
  if (event.categories?.length) lines.push(property("CATEGORIES", event.categories.map(escapeText).join(",")));
  if (event.createdAt) lines.push(property("CREATED", formatDateTime(event.createdAt)));
  lines.push(property("LAST-MODIFIED", formatDateTime(event.updatedAt)));
  // A deadline does not block time in the calendar.
  lines.push("TRANSP:TRANSPARENT");
  lines.push("END:VEVENT");
  return lines;
}

/** The whole feed, CRLF line endings, ending with a line break. */
export function buildCalendar(cal: IcalCalendar): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    property("PRODID", cal.prodId),
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    property("NAME", escapeText(cal.name)),
    property("X-WR-CALNAME", escapeText(cal.name)),
  ];
  if (cal.description) {
    lines.push(property("DESCRIPTION", escapeText(cal.description)));
    lines.push(property("X-WR-CALDESC", escapeText(cal.description)));
  }
  if (cal.refreshMinutes) {
    const duration = `PT${Math.max(1, Math.round(cal.refreshMinutes))}M`;
    lines.push(`REFRESH-INTERVAL;VALUE=DURATION:${duration}`);
    lines.push(`X-PUBLISHED-TTL:${duration}`);
  }
  for (const event of cal.events) lines.push(...eventLines(event));
  lines.push("END:VCALENDAR");
  return lines.join(CRLF) + CRLF;
}
