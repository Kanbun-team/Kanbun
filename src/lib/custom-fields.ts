import { intlLocale, type Locale } from "@/lib/i18n";

// Custom fields of a board (docs/CUSTOM_FIELDS.md): a few typed fields a
// board owner adds in board settings. Client-safe (no Prisma): the card
// panel, the list view, the filter, the REST API, the export and the tests
// all use these helpers.
//
// Values are stored as text in one canonical form per type (CardFieldValue):
//   text      the text, trimmed, 1 to FIELD_TEXT_MAX characters
//   number    a finite decimal, e.g. "12" or "-3.5" (no exponent)
//   date      a calendar date, "YYYY-MM-DD"
//   dropdown  the id of one of the field's options
// No row (or null on input) means the card has no value for the field.

export const FIELD_TYPES = ["text", "number", "date", "dropdown"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const MAX_FIELDS_PER_BOARD = 20;
export const MAX_FIELD_OPTIONS = 50;
export const FIELD_NAME_MAX = 40;
export const FIELD_OPTION_MAX = 60;
export const FIELD_TEXT_MAX = 500;

export interface FieldOption {
  id: string;
  name: string;
}

export interface FieldDef {
  id: string;
  name: string;
  type: FieldType;
  /** Dropdown options in order; empty for the other types. */
  options: FieldOption[];
}

export function isFieldType(value: unknown): value is FieldType {
  return typeof value === "string" && (FIELD_TYPES as readonly string[]).includes(value);
}

/** Parses the stored options JSON; anything malformed becomes no options. */
export function parseFieldOptions(raw: string | null | undefined): FieldOption[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const out: FieldOption[] = [];
    for (const o of value) {
      if (!o || typeof o !== "object") continue;
      const { id, name } = o as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || !id || typeof name !== "string" || !name || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name });
    }
    return out;
  } catch {
    return [];
  }
}

/** A stored field row as a definition; null for an unknown type. */
export function toFieldDef(row: { id: string; name: string; type: string; options: string }): FieldDef | null {
  if (!isFieldType(row.type)) return null;
  return { id: row.id, name: row.name, type: row.type, options: row.type === "dropdown" ? parseFieldOptions(row.options) : [] };
}

/** Field rows (already in board order) as definitions, unknown types left out. */
export function toFieldDefs(rows: { id: string; name: string; type: string; options: string }[]): FieldDef[] {
  return rows.map(toFieldDef).filter((f): f is FieldDef => f !== null);
}

/** Option names: trimmed, clipped, blank and duplicate (ignoring case) names dropped. */
export function cleanOptionNames(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const name = raw.trim().slice(0, FIELD_OPTION_MAX);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in YYYY-MM-DD form (2026-02-30 is not). */
export function isCalendarDate(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

/** "007.50" -> "7.5", "-0" -> "0": one stored form per number. */
function canonicalNumber(n: number): string {
  if (Object.is(n, -0)) return "0";
  // Plain decimal notation, never an exponent, up to 10 decimals.
  const fixed = n.toFixed(10).replace(/\.?0+$/, "");
  return fixed === "-0" ? "0" : fixed;
}

export type FieldValueResult = { ok: true; value: string | null } | { ok: false; error: string };

/**
 * Validates an input value for a field and returns its stored form, or null
 * to clear it. Accepts what the card panel sends (strings) and what the REST
 * API and the importer send (numbers for number fields; an option id or,
 * ignoring case, an option name for dropdowns). Empty strings and null clear.
 */
export function normalizeFieldValue(field: FieldDef, input: unknown): FieldValueResult {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input === "string" && input.trim() === "") return { ok: true, value: null };
  switch (field.type) {
    case "text": {
      if (typeof input !== "string") return { ok: false, error: "Expected text." };
      const text = input.trim();
      if (text.length > FIELD_TEXT_MAX) return { ok: false, error: `At most ${FIELD_TEXT_MAX} characters.` };
      return { ok: true, value: text };
    }
    case "number": {
      let n: number;
      if (typeof input === "number") n = input;
      else if (typeof input === "string" && NUMBER_RE.test(input.trim())) n = Number(input.trim());
      else return { ok: false, error: "Expected a number." };
      if (!Number.isFinite(n) || Math.abs(n) >= 1e15) return { ok: false, error: "Expected a number." };
      return { ok: true, value: canonicalNumber(n) };
    }
    case "date": {
      if (typeof input !== "string") return { ok: false, error: "Expected a date (YYYY-MM-DD)." };
      const value = input.trim().slice(0, 10);
      if (!isCalendarDate(value) || (input.trim().length > 10 && input.trim()[10] !== "T")) {
        return { ok: false, error: "Expected a date (YYYY-MM-DD)." };
      }
      return { ok: true, value };
    }
    case "dropdown": {
      if (typeof input !== "string") return { ok: false, error: "Expected an option." };
      const key = input.trim();
      const option =
        field.options.find((o) => o.id === key) ?? field.options.find((o) => o.name.toLowerCase() === key.toLowerCase());
      if (!option) return { ok: false, error: "Not one of the field's options." };
      return { ok: true, value: option.id };
    }
  }
}

/** Whether a stored value is still valid for the field (an option may have been removed). */
export function isStoredValueValid(field: FieldDef, stored: string): boolean {
  const result = normalizeFieldValue(field, stored);
  return result.ok && result.value === stored;
}

/** A stored value as JSON for the REST API: numbers as numbers, the rest as stored. */
export function fieldValueJson(field: FieldDef, stored: string): string | number {
  return field.type === "number" ? Number(stored) : stored;
}

/** A stored value as plain text for people (and exports): the option name for dropdowns. */
export function fieldValueText(field: FieldDef, stored: string | null | undefined): string {
  if (stored === null || stored === undefined || stored === "") return "";
  if (field.type === "dropdown") return field.options.find((o) => o.id === stored)?.name ?? "";
  return stored;
}

/** A stored value formatted for the UI in the viewer's language. */
export function formatFieldValue(field: FieldDef, stored: string | null | undefined, locale: Locale): string {
  if (stored === null || stored === undefined || stored === "") return "";
  switch (field.type) {
    case "number": {
      const n = Number(stored);
      return Number.isFinite(n) ? new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 10 }).format(n) : stored;
    }
    case "date": {
      if (!isCalendarDate(stored)) return stored;
      const [y, m, d] = stored.split("-").map(Number);
      return new Intl.DateTimeFormat(intlLocale(locale), {
        year: "numeric",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      }).format(new Date(Date.UTC(y, m - 1, d)));
    }
    default:
      return fieldValueText(field, stored);
  }
}

/** A value to sort by: numbers for number fields, option order for dropdowns, text otherwise; null when empty. */
export function fieldSortValue(field: FieldDef, stored: string | null | undefined): string | number | null {
  if (stored === null || stored === undefined || stored === "") return null;
  if (field.type === "number") {
    const n = Number(stored);
    return Number.isFinite(n) ? n : null;
  }
  if (field.type === "dropdown") {
    const index = field.options.findIndex((o) => o.id === stored);
    return index === -1 ? null : index;
  }
  return stored;
}

// Filtering by a custom field (the board filter). The filter value is
//   FIELD_FILTER_SET    the card has a value
//   FIELD_FILTER_EMPTY  the card has no value
//   anything else       dropdown: that option id; text: contains it (ignoring
//                       case); number and date: exactly that value
export const FIELD_FILTER_SET = "__set";
export const FIELD_FILTER_EMPTY = "__empty";

export function matchesFieldFilter(field: FieldDef, stored: string | null | undefined, filter: string): boolean {
  const has = stored !== null && stored !== undefined && stored !== "";
  if (!filter) return true;
  if (filter === FIELD_FILTER_SET) return has;
  if (filter === FIELD_FILTER_EMPTY) return !has;
  if (!has) return false;
  switch (field.type) {
    case "text":
      return stored.toLowerCase().includes(filter.trim().toLowerCase());
    case "number": {
      const want = normalizeFieldValue(field, filter);
      return want.ok && want.value === stored;
    }
    default:
      return stored === filter.trim();
  }
}

/** A short random id for a new dropdown option (unique within its field). */
export function newOptionId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  for (;;) {
    const bytes = new Uint8Array(6);
    globalThis.crypto.getRandomValues(bytes);
    const id = "o" + Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 10);
    if (!used.has(id)) return id;
  }
}
