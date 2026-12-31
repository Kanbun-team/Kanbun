import { unguardField } from "@/lib/csv";
import { ESTIMATE_MAX_MINUTES, parseDuration } from "@/lib/time-tracking";
import { PRIORITIES, type Priority } from "@/lib/labels";
import {
  cleanOptionNames,
  FIELD_NAME_MAX,
  FIELD_OPTION_MAX,
  FIELD_TYPES,
  MAX_FIELD_OPTIONS,
  MAX_FIELDS_PER_BOARD,
  normalizeFieldValue,
  type FieldDef,
  type FieldType,
} from "@/lib/custom-fields";

// CSV import into an existing board: header mapping, row validation and the
// preview. Pure and client-safe, so the preview in the browser and the import
// on the server run exactly the same checks.

export const CSV_FIELDS = ["title", "description", "column", "priority", "deadline", "tags", "assignees", "archived", "estimate", "spent"] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
/** Field -> index of the CSV column it is read from, or null when not imported. */
export type CsvMapping = Record<CsvField, number | null>;

export const MAX_CSV_ROWS = 5000;

/**
 * The header row of Kanbun's own CSV export (src/server/transfer/export.ts),
 * before the time columns and one column per custom field. "checklist" and
 * "created" are written for people reading the file and are not read back.
 */
export const KANBUN_CSV_HEADERS = ["title", "description", "column", "priority", "deadline", "tags", "assignees", "checklist", "created", "archived"];

/**
 * The time columns of the export, right after KANBUN_CSV_HEADERS: minutes.
 * Files from v1.6 and older do not have them (their custom fields start
 * there), so they count only with exactly these names.
 */
export const KANBUN_CSV_TIME_HEADERS = ["estimate_minutes", "spent_minutes"];

/**
 * A CSV column read into a custom field (docs/CUSTOM_FIELDS.md): an existing
 * field of the board (`fieldId`), or a new field of `type` named after the
 * column's header.
 */
export interface CsvFieldColumn {
  column: number;
  fieldId: string | null;
  type: FieldType | null;
}

// Header names recognized automatically (lowercase, compared without spaces,
// dashes and underscores). Includes the headers of Kanbun's own CSV export and
// the common translations. Vietnamese headers are often typed with combining
// accents (NFD), so both sides are compared in NFC.
const ALIASES: Record<CsvField, string[]> = {
  title: ["title", "name", "card", "cardname", "task", "summary", "titolo", "tytul", "tytuł", "titel", "nome", "nazwa", "titre", "título", "název", "назва", "tiêuđề", "tên"],
  description: ["description", "desc", "details", "notes", "body", "descrizione", "opis", "beschreibung", "descripción", "descrição", "beschrijving", "popis", "опис", "môtả"],
  column: ["column", "list", "status", "stage", "listname", "colonna", "kolumna", "spalte", "stato", "colonne", "columna", "coluna", "kolom", "sloupec", "колонка", "cột", "trạngthái"],
  priority: ["priority", "priorita", "priorità", "priorytet", "prioritat", "priorität", "priorité", "prioridad", "prioridade", "prioriteit", "пріоритет", "độưutiên", "ưutiên"],
  deadline: ["deadline", "due", "duedate", "dueon", "scadenza", "termin", "fällig", "fallig", "fälligkeit", "échéance", "fechalímite", "prazo", "vervaldatum", "termín", "термін", "hạnchót", "thờihạn", "hạn"],
  tags: ["tags", "tag", "labels", "label", "etichette", "tagi", "etykiety", "schlagwörter", "schlagworter", "étiquettes", "etiquetas", "štítky", "мітки", "nhãn"],
  assignees: ["assignees", "assignee", "members", "assignedto", "owner", "assegnatari", "przypisani", "zuständig", "zustandig", "responsables", "asignados", "responsáveis", "uitvoerders", "řešitelé", "виконавці", "ngườiphụtrách", "ngườithựchiện"],
  // Kanbun's export writes the day a card was archived; "yes", "x" or a date all mean archived.
  // Narrow on purpose: a bare "estimate" is often story points or a custom
  // field, and other tools count time spent in seconds.
  estimate: ["estimateminutes", "timeestimate", "estimatedtime"],
  spent: ["spentminutes", "timespent", "timelogged"],
  archived: ["archived", "archive", "archivedat", "archivedon", "archiviata", "archiviato", "zarchiwizowana", "archiwum", "archiviert", "archivé", "archivée", "archivado", "archivada", "arquivado", "gearchiveerd", "archivováno", "archivovaná", "архівовано", "архів", "lưutrữ", "đãlưutrữ"],
};

const norm = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/[\s_\-.]+/g, "");

/** Whether a Kanbun export has the time columns (v1.7 and later). */
function hasTimeColumns(headers: string[]): boolean {
  const from = KANBUN_CSV_HEADERS.length;
  return KANBUN_CSV_TIME_HEADERS.every((h, i) => (headers[from + i] ?? "").trim().toLowerCase() === h);
}

/** How many leading columns of a Kanbun export are card details, not custom fields. */
function kanbunColumns(headers: string[]): number {
  return KANBUN_CSV_HEADERS.length + (hasTimeColumns(headers) ? KANBUN_CSV_TIME_HEADERS.length : 0);
}

/**
 * Guesses which CSV column feeds each field from the header row. A column
 * named like one of the board's custom fields (`fieldNames`) is left for
 * that field when it could be read as time. In Kanbun's own export only the
 * built-in columns are card details, whatever the custom fields are called.
 */
export function guessMapping(headers: string[], fieldNames: string[] = []): CsvMapping {
  const builtIn = isKanbunCsv(headers) ? kanbunColumns(headers) : headers.length;
  const custom = new Set(fieldNames.map(norm));
  const mapping = Object.fromEntries(CSV_FIELDS.map((f) => [f, null])) as CsvMapping;
  const used = new Set<number>();
  for (const field of CSV_FIELDS) {
    const time = field === "estimate" || field === "spent";
    const index = headers.findIndex(
      (h, i) => i < builtIn && !used.has(i) && ALIASES[field].includes(norm(h)) && !(time && custom.has(norm(h)))
    );
    if (index >= 0) {
      mapping[field] = index;
      used.add(index);
    }
  }
  return mapping;
}

export interface CsvBoardContext {
  columns: string[];
  tags: string[];
  /** Usernames that can be assigned on this board (its members). */
  members: string[];
  /** The board's custom fields, in board order. */
  fields?: FieldDef[];
}

export interface PlannedCard {
  /** 1-based line in the file (the header is line 1). */
  line: number;
  title: string;
  description: string | null;
  column: string;
  priority: Priority;
  deadline: string | null;
  tags: string[];
  assignees: string[];
  /** Imported as archived (off the board). */
  archived: boolean;
  /** The day it was archived, when the cell held a date (YYYY-MM-DD). */
  archivedOn: string | null;
  /** Estimate in minutes, null for none. */
  estimateMinutes: number | null;
  /** Time spent in minutes, imported as one time entry; 0 for none. */
  spentMinutes: number;
  /**
   * Custom field values by PlannedField.key, already checked: the stored
   * form for text, numbers and dates, the option's name for dropdowns.
   */
  fields: Record<string, string>;
}

/** A custom field the import writes values to. */
export interface PlannedField {
  /** The existing field's id, or "new:" and the lowercase name. */
  key: string;
  column: number;
  /** Null for a field the import creates. */
  fieldId: string | null;
  name: string;
  type: FieldType;
  /** Options a new dropdown field is created with, in order of first use. */
  newOptions: string[];
}

/** A field column that is not imported, and why. */
export interface SkippedFieldColumn {
  column: number;
  name: string;
  reason: "limit" | "duplicate" | "noName" | "nameTaken" | "noOptions";
}

export type CsvIssue =
  | { line: number; kind: "missingTitle" }
  | { line: number; kind: "badPriority"; value: string }
  | { line: number; kind: "badDeadline"; value: string }
  | { line: number; kind: "unknownUser"; value: string }
  | { line: number; kind: "badDuration"; value: string }
  | { line: number; kind: "badFieldValue"; field: string; value: string }
  | { line: number; kind: "unknownOption"; field: string; value: string };

export interface CsvPlan {
  cards: PlannedCard[];
  /** Rows that are skipped. */
  errors: CsvIssue[];
  /** Rows that are imported with a value dropped or defaulted. */
  warnings: CsvIssue[];
  newColumns: string[];
  newTags: string[];
  /** Custom fields that get values, existing and new, in file order. */
  fields: PlannedField[];
  /** Names of the fields the import creates. */
  newFields: string[];
  skippedFields: SkippedFieldColumn[];
  tooManyRows: boolean;
}

// English plus the priority labels of every UI language (and common synonyms).
const PRIORITY_WORDS: Record<string, Priority> = {
  low: "low", bassa: "low", niska: "low", niedrig: "low", basse: "low", baja: "low", baixa: "low", laag: "low", "nízká": "low", "низький": "low", "thấp": "low",
  normal: "normal", medium: "normal", normale: "normal", media: "normal", normalna: "normal", mittel: "normal", moyenne: "normal", "média": "normal", normaal: "normal", "normální": "normal", "звичайний": "normal", "bình thường": "normal", "": "normal",
  high: "high", alta: "high", wysoka: "high", hoch: "high", haute: "high", hoog: "high", "vysoká": "high", "високий": "high", cao: "high",
  critical: "critical", urgent: "critical", critica: "critical", urgente: "critical", krytyczna: "critical", kritisch: "critical", dringend: "critical", critique: "critical", "crítica": "critical", kritiek: "critical", "kritická": "critical", "критичний": "critical", "khẩn cấp": "critical",
};

function parsePriority(value: string): Priority | null {
  const v = value.normalize("NFC").trim().toLowerCase();
  if ((PRIORITIES as readonly string[]).includes(v)) return v as Priority;
  return PRIORITY_WORDS[v] ?? null;
}

// Cell values that mean "not archived" (an empty cell does too).
const NOT_ARCHIVED = new Set(["no", "n", "false", "0", "-", "nein", "non", "nie", "nee", "ne", "ні", "không"]);

/** An "archived" cell: empty or "no" means on the board; a date or any other value means archived. */
export function parseArchived(value: string): { archived: boolean; on: string | null } {
  const v = value.normalize("NFC").trim().toLowerCase();
  if (!v || NOT_ARCHIVED.has(v)) return { archived: false, on: null };
  return { archived: true, on: parseCsvDate(v) };
}

/** Accepts YYYY-MM-DD (optionally with a time), DD.MM.YYYY and DD/MM/YYYY. */
export function parseCsvDate(value: string): string | null {
  const v = value.trim();
  let y: number, m: number, d: number;
  let match = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else if ((match = v.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/))) [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Splits a list cell ("design, urgent" or "design; urgent"). */
export function splitList(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[,;|\n]/)
        .map((s) => s.trim().replace(/^@/, ""))
        .filter(Boolean)
    )
  );
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);

/**
 * A duration cell ("90" minutes, "1h 30m", "1:30") in minutes: null for an
 * empty cell or zero, "bad" when it is not a duration or over the limit.
 */
export function parseCsvDuration(value: string): number | null | "bad" {
  if (!value.trim()) return null;
  const minutes = parseDuration(value);
  if (minutes === null || minutes > ESTIMATE_MAX_MINUTES) return "bad";
  return minutes || null;
}

// ---------------------------------------------------------------------------
// Custom fields
// ---------------------------------------------------------------------------

const NUMBER_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

/**
 * A number cell in the form normalizeFieldValue reads ("1234.5"), or null.
 * Spaces and apostrophes group digits ("1 234", "1'234"). With both "." and
 * "," the later one is the decimal mark ("1.234,5", "1,234.5"); a lone ","
 * is a decimal comma ("7,5"), several in groups of three are thousands
 * ("1,234,567"), and so are several "." ("1.234.567").
 */
export function parseCsvNumber(value: string): string | null {
  let v = value.trim().replace(/[\s\u00a0\u202f']/g, "");
  if (!v) return null;
  const dots = (v.match(/\./g) ?? []).length;
  const commas = (v.match(/,/g) ?? []).length;
  if (dots && commas) {
    v = v.lastIndexOf(",") > v.lastIndexOf(".") ? v.replace(/\./g, "").replace(",", ".") : v.replace(/,/g, "");
  } else if (commas === 1) {
    v = v.replace(",", ".");
  } else if (commas > 1) {
    if (!/^[+-]?\d{1,3}(,\d{3})+$/.test(v)) return null;
    v = v.replace(/,/g, "");
  } else if (dots > 1) {
    if (!/^[+-]?\d{1,3}(\.\d{3})+$/.test(v)) return null;
    v = v.replace(/\./g, "");
  }
  return NUMBER_RE.test(v) ? v : null;
}

/**
 * The type a new field gets for a column's values: number or date when every
 * value is one, a dropdown when a few values repeat, text otherwise.
 */
export function inferFieldType(values: string[]): FieldType {
  const filled = values.map((v) => unguardField(v.trim())).filter(Boolean);
  if (filled.length === 0) return "text";
  if (filled.every((v) => parseCsvNumber(v) !== null)) return "number";
  if (filled.every((v) => parseCsvDate(v) !== null)) return "date";
  const distinct = new Set(filled.map((v) => v.toLowerCase()));
  if (distinct.size <= Math.min(MAX_FIELD_OPTIONS, 20) && filled.length >= distinct.size * 2 && filled.every((v) => v.length <= FIELD_OPTION_MAX)) {
    return "dropdown";
  }
  return "text";
}

const fieldKey = (name: string) => name.normalize("NFC").trim().toLowerCase();

/** The name a new field gets from a CSV header. */
export function csvFieldName(header: string | undefined): string {
  return clip(unguardField((header ?? "").replace(/\s+/g, " ").trim()), FIELD_NAME_MAX).trim();
}

/** Whether the header row is the one of Kanbun's own CSV export. */
export function isKanbunCsv(headers: string[]): boolean {
  return KANBUN_CSV_HEADERS.every((h, i) => norm(headers[i] ?? "") === h);
}

/**
 * Guesses which CSV columns feed custom fields: a column whose header is the
 * name of one of the board's fields (ignoring case) is read into it. In a file
 * from Kanbun's own export, every column after the built-in ones is a field,
 * so the others become new fields with the type their values suggest.
 */
export function guessFieldColumns(
  headers: string[],
  rows: string[][],
  mapping: CsvMapping,
  fields: FieldDef[]
): CsvFieldColumn[] {
  const used = new Set(Object.values(mapping).filter((i): i is number => i !== null));
  const kanbun = isKanbunCsv(headers);
  const out: CsvFieldColumn[] = [];
  const taken = new Set<string>();
  headers.forEach((header, column) => {
    if (used.has(column) || (kanbun && column < kanbunColumns(headers))) return;
    const name = csvFieldName(header);
    const key = fieldKey(name);
    if (!key || taken.has(key)) return;
    const existing = fields.find((f) => fieldKey(f.name) === key);
    if (existing) {
      taken.add(key);
      out.push({ column, fieldId: existing.id, type: null });
    } else if (kanbun) {
      taken.add(key);
      out.push({ column, fieldId: null, type: inferFieldType(rows.map((r) => r[column] ?? "")) });
    }
  });
  return out;
}

/**
 * Resolves the field columns against the board: existing fields by id, new
 * ones by name (a new field named like an existing field of the same type is
 * that field). Columns that can not be imported are reported, not fatal.
 */
function planFields(
  headers: string[],
  rows: string[][],
  fieldColumns: CsvFieldColumn[],
  boardFields: FieldDef[]
): { fields: PlannedField[]; skipped: SkippedFieldColumn[] } {
  const fields: PlannedField[] = [];
  const skipped: SkippedFieldColumn[] = [];
  const seenKeys = new Set<string>();
  const seenColumns = new Set<number>();
  let room = Math.max(0, MAX_FIELDS_PER_BOARD - boardFields.length);
  for (const fc of fieldColumns) {
    if (!Number.isInteger(fc.column) || fc.column < 0 || seenColumns.has(fc.column)) continue;
    seenColumns.add(fc.column);
    const header = csvFieldName(headers[fc.column]);
    let def = fc.fieldId ? boardFields.find((f) => f.id === fc.fieldId) : undefined;
    // A field deleted since the preview: the column is left out.
    if (fc.fieldId && !def) continue;
    if (!def) {
      if (!fc.type || !(FIELD_TYPES as readonly string[]).includes(fc.type)) continue;
      if (!header) {
        skipped.push({ column: fc.column, name: "", reason: "noName" });
        continue;
      }
      const sameName = boardFields.find((f) => fieldKey(f.name) === fieldKey(header));
      if (sameName && sameName.type !== fc.type) {
        skipped.push({ column: fc.column, name: header, reason: "nameTaken" });
        continue;
      }
      def = sameName;
    }
    const name = def?.name ?? header;
    const key = def ? def.id : `new:${fieldKey(name)}`;
    if (seenKeys.has(key)) {
      skipped.push({ column: fc.column, name, reason: "duplicate" });
      continue;
    }
    if (def) {
      seenKeys.add(key);
      fields.push({ key, column: fc.column, fieldId: def.id, name: def.name, type: def.type, newOptions: [] });
      continue;
    }
    const type = fc.type as FieldType;
    let newOptions: string[] = [];
    if (type === "dropdown") {
      newOptions = cleanOptionNames(rows.map((r) => unguardField((r[fc.column] ?? "").trim()))).slice(0, MAX_FIELD_OPTIONS);
      if (newOptions.length === 0) {
        skipped.push({ column: fc.column, name, reason: "noOptions" });
        continue;
      }
    }
    if (room <= 0) {
      skipped.push({ column: fc.column, name, reason: "limit" });
      continue;
    }
    room -= 1;
    seenKeys.add(key);
    fields.push({ key, column: fc.column, fieldId: null, name, type, newOptions });
  }
  return { fields, skipped };
}

/**
 * One cell for a planned field: its stored form (the option's name for a
 * dropdown, the user id or user name for a person), null for an empty cell,
 * or the issue that drops it. `members` are the board's user names
 * (lowercase), the choices of a new person field.
 */
function fieldCell(
  field: PlannedField,
  def: FieldDef | undefined,
  raw: string,
  members: Set<string>
): { value: string | null } | { issue: "badFieldValue" | "unknownOption" } {
  if (!raw) return { value: null };
  const plain = (type: FieldType) => {
    const result = normalizeFieldValue({ id: field.key, name: field.name, type, options: [] }, raw);
    return result.ok ? { value: result.value } : { issue: "badFieldValue" as const };
  };
  switch (field.type) {
    case "checkbox":
    case "link":
      return plain(field.type);
    case "person": {
      if (def) {
        const result = normalizeFieldValue(def, raw);
        return result.ok ? { value: result.value } : { issue: "unknownOption" };
      }
      return members.has(raw.trim().toLowerCase()) ? { value: raw.trim() } : { issue: "unknownOption" };
    }
    case "number": {
      const n = parseCsvNumber(raw);
      const result = n === null ? null : normalizeFieldValue({ id: field.key, name: field.name, type: "number", options: [] }, n);
      return result?.ok ? { value: result.value } : { issue: "badFieldValue" };
    }
    case "date": {
      const d = parseCsvDate(raw);
      return d ? { value: d } : { issue: "badFieldValue" };
    }
    case "text": {
      const result = normalizeFieldValue({ id: field.key, name: field.name, type: "text", options: [] }, raw);
      return result.ok ? { value: result.value } : { issue: "badFieldValue" };
    }
    case "dropdown": {
      const key = clip(raw, FIELD_OPTION_MAX).trim().toLowerCase();
      const name = def
        ? (def.options.find((o) => o.id === raw) ?? def.options.find((o) => o.name.toLowerCase() === key))?.name
        : field.newOptions.find((o) => o.toLowerCase() === key);
      return name ? { value: name } : { issue: "unknownOption" };
    }
  }
}

/**
 * Validates the data rows (header row excluded) against the mapping. Values
 * matching existing columns and tags ignore case; anything new is created.
 */
export function planCsvImport(
  rows: string[][],
  mapping: CsvMapping,
  ctx: CsvBoardContext,
  custom?: { headers: string[]; columns: CsvFieldColumn[] }
): CsvPlan {
  const columnByKey = new Map(ctx.columns.map((c) => [c.toLowerCase(), c]));
  const tagByKey = new Map(ctx.tags.map((t) => [t.toLowerCase(), t]));
  const members = new Set(ctx.members.map((m) => m.toLowerCase()));
  const newColumns: string[] = [];
  const newTags: string[] = [];
  const defaultColumn = ctx.columns[0] ?? "To do";
  const boardFields = ctx.fields ?? [];
  const { fields, skipped } = custom
    ? planFields(custom.headers, rows.slice(0, MAX_CSV_ROWS), custom.columns, boardFields)
    : { fields: [], skipped: [] };
  const defs = new Map(boardFields.map((f) => [f.id, f]));
  const plan: CsvPlan = {
    cards: [],
    errors: [],
    warnings: [],
    newColumns,
    newTags,
    fields,
    newFields: fields.filter((f) => f.fieldId === null).map((f) => f.name),
    skippedFields: skipped,
    tooManyRows: rows.length > MAX_CSV_ROWS,
  };

  const cell = (row: string[], field: CsvField) => {
    const index = mapping[field];
    return index === null || index === undefined ? "" : unguardField((row[index] ?? "").trim());
  };

  rows.slice(0, MAX_CSV_ROWS).forEach((row, i) => {
    const line = i + 2;
    const title = clip(cell(row, "title").replace(/\s+/g, " "), 200);
    if (!title) {
      plan.errors.push({ line, kind: "missingTitle" });
      return;
    }

    const rawPriority = cell(row, "priority");
    let priority = parsePriority(rawPriority);
    if (!priority) {
      plan.warnings.push({ line, kind: "badPriority", value: rawPriority });
      priority = "normal";
    }

    const rawDeadline = cell(row, "deadline");
    let deadline: string | null = null;
    if (rawDeadline) {
      deadline = parseCsvDate(rawDeadline);
      if (!deadline) plan.warnings.push({ line, kind: "badDeadline", value: rawDeadline });
    }

    let column = clip(cell(row, "column"), 80) || defaultColumn;
    const existingColumn = columnByKey.get(column.toLowerCase());
    if (existingColumn) column = existingColumn;
    else {
      columnByKey.set(column.toLowerCase(), column);
      newColumns.push(column);
    }

    const tags = splitList(cell(row, "tags")).map((raw) => {
      const name = clip(raw, 40);
      const existing = tagByKey.get(name.toLowerCase());
      if (existing) return existing;
      tagByKey.set(name.toLowerCase(), name);
      newTags.push(name);
      return name;
    });

    const assignees: string[] = [];
    for (const name of splitList(cell(row, "assignees"))) {
      const username = name.toLowerCase();
      if (members.has(username)) assignees.push(username);
      else plan.warnings.push({ line, kind: "unknownUser", value: name });
    }

    // Custom fields: a value that does not fit is dropped with a warning.
    const values: Record<string, string> = {};
    for (const field of fields) {
      const raw = unguardField((row[field.column] ?? "").trim());
      const result = fieldCell(field, field.fieldId ? defs.get(field.fieldId) : undefined, raw, members);
      if ("issue" in result) plan.warnings.push({ line, kind: result.issue, field: field.name, value: raw });
      else if (result.value !== null) values[field.key] = result.value;
    }

    const duration = (field: "estimate" | "spent") => {
      const raw = cell(row, field);
      const minutes = parseCsvDuration(raw);
      if (minutes !== "bad") return minutes;
      plan.warnings.push({ line, kind: "badDuration", value: raw });
      return null;
    };
    const estimateMinutes = duration("estimate");
    const spentMinutes = duration("spent") ?? 0;

    const description = cell(row, "description");
    const archived = parseArchived(cell(row, "archived"));
    plan.cards.push({
      line,
      title,
      description: description ? clip(description, 20_000) : null,
      column,
      priority,
      deadline,
      tags: Array.from(new Set(tags)),
      assignees,
      archived: archived.archived,
      archivedOn: archived.on,
      estimateMinutes,
      spentMinutes,
      fields: values,
    });
  });
  return plan;
}
