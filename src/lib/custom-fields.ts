import { intlLocale, t, type Locale } from "@/lib/i18n";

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
//   checkbox  "true" (an unticked box is no value)
//   link      an http or https URL, as the URL parser writes it
//   person    the id of a user who is a member of the board
// No row (or null on input) means the card has no value for the field.
//
// A person field stores no options: its choices are the board's members,
// added to the definition where it is loaded (withPeople). From there on it
// works like a dropdown whose option ids are user ids, so validating,
// showing, sorting and filtering share one path.

export const FIELD_TYPES = ["text", "number", "date", "dropdown", "checkbox", "link", "person"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const MAX_FIELDS_PER_BOARD = 20;
export const MAX_FIELD_OPTIONS = 50;
export const FIELD_NAME_MAX = 40;
export const FIELD_OPTION_MAX = 60;
export const FIELD_TEXT_MAX = 500;
export const FIELD_LINK_MAX = 2000;
/** The stored value of a ticked checkbox. */
export const FIELD_CHECKED = "true";

export interface FieldOption {
  id: string;
  name: string;
  /** Person fields: the user name, also accepted as a value. */
  alias?: string;
}

/** A board member as a person field choice. */
export interface FieldPerson {
  id: string;
  name: string;
  username?: string;
}

export interface FieldDef {
  id: string;
  name: string;
  type: FieldType;
  /** Dropdown options in order; for a person field, the board's members (withPeople); empty otherwise. */
  options: FieldOption[];
  /**
   * Shown as a pill on the card face (board, share link, offline view). Only
   * set when true, so definitions built elsewhere (import, tests) stay short.
   */
  showOnCard?: boolean;
}

/** A stored field row: what toFieldDef needs. */
export interface FieldRow {
  id: string;
  name: string;
  type: string;
  options: string;
  showOnCard?: boolean;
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
export function toFieldDef(row: FieldRow): FieldDef | null {
  if (!isFieldType(row.type)) return null;
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    options: row.type === "dropdown" ? parseFieldOptions(row.options) : [],
    ...(row.showOnCard ? { showOnCard: true } : {}),
  };
}

/** Field rows (already in board order) as definitions, unknown types left out. */
export function toFieldDefs(rows: FieldRow[]): FieldDef[] {
  return rows.map(toFieldDef).filter((f): f is FieldDef => f !== null);
}

/** Whether a board has a person field, i.e. whether its members need loading. */
export function hasPersonField(fields: { type: string }[]): boolean {
  return fields.some((f) => f.type === "person");
}

/** Users (board members) as person field choices: the display name, else the user name. */
export function fieldPeople(users: { id: string; username: string; displayName?: string | null }[]): FieldPerson[] {
  return users.map((u) => ({ id: u.id, name: u.displayName || u.username, username: u.username }));
}

/**
 * Gives person fields their choices: the board's members, sorted by name.
 * Other fields are returned as they are.
 */
export function withPeople(fields: FieldDef[], people: FieldPerson[]): FieldDef[] {
  if (!hasPersonField(fields)) return fields;
  const options: FieldOption[] = [...people]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ id: p.id, name: p.name, ...(p.username && p.username !== p.name ? { alias: p.username } : {}) }));
  return fields.map((f) => (f.type === "person" ? { ...f, options } : f));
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
const TRUE_WORDS = new Set(["true", "1", "yes", "y", "on", "x", "\u2713", "\u2714"]);
const FALSE_WORDS = new Set(["false", "0", "no", "n", "off"]);
// "example.com/page": a host name with a dot and no spaces, given no scheme.
const BARE_HOST_RE = /^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+(:\d+)?([/?#]\S*)?$/u;

/** An http or https URL as the URL parser writes it, or null. Bare host names get https://. */
export function normalizeLink(input: string): string | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : BARE_HOST_RE.test(text) ? `https://${text}` : null;
  if (!candidate) return null;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname || url.username || url.password) return null;
  return url.href.length > FIELD_LINK_MAX ? null : url.href;
}

/** A link for people: without the scheme, "www." and a lone trailing slash. */
export function linkLabel(stored: string): string {
  return stored.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/^([^/?#]*)\/$/, "$1");
}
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
    case "checkbox": {
      if (typeof input === "boolean") return { ok: true, value: input ? FIELD_CHECKED : null };
      if (input === 1 || input === 0) return { ok: true, value: input === 1 ? FIELD_CHECKED : null };
      if (typeof input !== "string") return { ok: false, error: "Expected true or false." };
      const word = input.trim().toLowerCase();
      if (TRUE_WORDS.has(word)) return { ok: true, value: FIELD_CHECKED };
      if (FALSE_WORDS.has(word)) return { ok: true, value: null };
      return { ok: false, error: "Expected true or false." };
    }
    case "link": {
      if (typeof input !== "string") return { ok: false, error: "Expected an http or https link." };
      if (input.trim().length > FIELD_LINK_MAX) return { ok: false, error: `At most ${FIELD_LINK_MAX} characters.` };
      const link = normalizeLink(input);
      if (!link) return { ok: false, error: "Expected an http or https link." };
      return { ok: true, value: link };
    }
    case "person": {
      if (typeof input !== "string") return { ok: false, error: "Expected a board member." };
      const key = input.trim();
      const lower = key.toLowerCase();
      const person =
        field.options.find((o) => o.id === key) ??
        field.options.find((o) => o.alias?.toLowerCase() === lower) ??
        field.options.find((o) => o.name.toLowerCase() === lower);
      if (!person) return { ok: false, error: "Not a member of this board." };
      return { ok: true, value: person.id };
    }
  }
}

/** Whether a stored value is still valid for the field (an option may have been removed). */
export function isStoredValueValid(field: FieldDef, stored: string): boolean {
  const result = normalizeFieldValue(field, stored);
  return result.ok && result.value === stored;
}

/** A stored value as JSON for the REST API: numbers as numbers, a ticked box as true, the rest as stored. */
export function fieldValueJson(field: FieldDef, stored: string): string | number | boolean {
  if (field.type === "number") return Number(stored);
  if (field.type === "checkbox") return stored === FIELD_CHECKED;
  return stored;
}

/** A stored value as plain text for people (and exports): the option name for dropdowns. */
export function fieldValueText(field: FieldDef, stored: string | null | undefined): string {
  if (stored === null || stored === undefined || stored === "") return "";
  if (field.type === "dropdown" || field.type === "person") return field.options.find((o) => o.id === stored)?.name ?? "";
  return stored;
}

/** A stored value formatted for the UI in the viewer's language. */
export function formatFieldValue(field: FieldDef, stored: string | null | undefined, locale: Locale): string {
  if (stored === null || stored === undefined || stored === "") return "";
  switch (field.type) {
    case "checkbox":
      return stored === FIELD_CHECKED ? t("customFieldChecked", locale) : "";
    case "link":
      return linkLabel(stored);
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

// The card face (DESIGN.md 4.1, docs/CUSTOM_FIELDS.md "On the card face"):
// the fields a board owner marked "Show on card" appear as small pills in the
// tag row, in board order. Empty values are left out, at most
// CARD_FACE_MAX_PILLS show and the rest collapse into a "+N" pill, and long
// values are clipped (the full text is in the pill's tooltip).
export const CARD_FACE_MAX_PILLS = 3;
export const CARD_FACE_VALUE_MAX = 24;

export interface CardFacePill {
  fieldId: string;
  name: string;
  /** The value formatted for the viewer, clipped to CARD_FACE_VALUE_MAX. */
  text: string;
  /** The whole formatted value, for the tooltip and screen readers. */
  full: string;
}

/** The fields shown on the card face, in board order. */
export function cardFaceFields(fields: FieldDef[]): FieldDef[] {
  return fields.filter((f) => f.showOnCard === true);
}

/** Clips text to `max` characters with an ellipsis (code points, so emoji stay whole). */
export function clipText(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "\u2026";
}

/**
 * The pills for one card: only fields marked "Show on card" with a value that
 * still makes sense (a removed dropdown option shows nothing), formatted like
 * the card panel. `shown` holds at most `max`; `hidden` the rest, for "+N".
 */
export function cardFacePills(
  fields: FieldDef[],
  values: Record<string, string> | undefined,
  locale: Locale,
  max: number = CARD_FACE_MAX_PILLS
): { shown: CardFacePill[]; hidden: CardFacePill[] } {
  const pills: CardFacePill[] = [];
  if (values) {
    for (const field of cardFaceFields(fields)) {
      const full = formatFieldValue(field, values[field.id], locale);
      if (!full) continue;
      pills.push({ fieldId: field.id, name: field.name, text: clipText(full, CARD_FACE_VALUE_MAX), full });
    }
  }
  const limit = Math.max(0, max);
  return { shown: pills.slice(0, limit), hidden: pills.slice(limit) };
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
  if (field.type === "person") return field.options.find((o) => o.id === stored)?.name.toLowerCase() ?? null;
  if (field.type === "checkbox") return stored === FIELD_CHECKED ? 0 : null;
  return stored;
}

// Filtering by a custom field (the board filter). The filter value is
//   FIELD_FILTER_SET    the card has a value
//   FIELD_FILTER_EMPTY  the card has no value
//   anything else       dropdown and person: that option (user) id; text and
//                       link: contains it (ignoring case); number and date:
//                       exactly that value. A checkbox only has the two above.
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
    case "link":
      return stored.toLowerCase().includes(filter.trim().toLowerCase());
    case "checkbox":
      return false;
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
