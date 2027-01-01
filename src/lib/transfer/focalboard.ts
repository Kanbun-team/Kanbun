import { z } from "zod";
import { PALETTE } from "@/lib/palette";
import { FIELD_LINK_MAX, FIELD_NAME_MAX, FIELD_OPTION_MAX, FIELD_TEXT_MAX, MAX_FIELD_OPTIONS } from "@/lib/custom-fields";
import type { ExportBoard, ExportCard, ExportField } from "./format";

// Maps a Focalboard archive (docs/IMPORT_FOCALBOARD.md) onto a Kanbun board.
// Pure, so it is testable: src/app/api/import/focalboard/route.ts unpacks the
// `.boardarchive` (a ZIP with `version.json` and one folder per board holding
// `board.jsonl` and the board's files), hands the JSON lines here and stores
// the files this returns.
//
// Focalboard keeps everything as blocks: the board, its views, cards, and
// each piece of a card's content (text, headings, checkboxes, dividers,
// images, attachments) and its comments. Decisions:
// - Cards are grouped into columns by the property the board view groups by,
//   else the first select property, in the property's option order; cards
//   without a value go to a "No <property>" column first, as Focalboard shows
//   them. Within a column, cards keep the board view's order.
// - The other select properties become dropdown fields; text, email and phone
//   text fields; number, date, checkbox and URL (as link) keep their type.
//   Multi-select options become tags, with their color.
// - People are not matched: an archive names users only by Focalboard id, with
//   no name or email. Person, created by and updated by properties are left
//   out (and listed), comments are posted by the importer as "Originally by
//   Focalboard", and nobody is added to the board but the importer.
// - Card content becomes the description (text as Markdown, headings, list
//   items, quotes, dividers) and the checklist (checkboxes), in the card's
//   content order. Images and attachments are returned for the caller to
//   store as attachments.
// - Card templates become the board's card templates.

export const MAX_FOCALBOARD_CARDS = 5000;
export const MAX_FOCALBOARD_BLOCKS = 100_000;

const str = z.string().nullish();
const millis = z.number().nullish();

const propertySchema = z.object({
  id: z.string(),
  name: z.string().default(""),
  type: z.string().default("text"),
  options: z.array(z.object({ id: z.string(), value: z.string().default(""), color: str })).nullish(),
});

const boardSchema = z.object({
  id: z.string(),
  title: z.string().default(""),
  description: str,
  isTemplate: z.boolean().nullish(),
  cardProperties: z.array(propertySchema).nullish(),
  deleteAt: millis,
});

const blockSchema = z.object({
  id: z.string(),
  parentId: str,
  boardId: str,
  type: z.string(),
  title: z.string().nullish().transform((s) => s ?? ""),
  fields: z.record(z.string(), z.unknown()).nullish().transform((f) => f ?? {}),
  createAt: millis,
  deleteAt: millis,
});

export type FocalboardProperty = z.output<typeof propertySchema>;
export type FocalboardBoard = z.output<typeof boardSchema>;
export type FocalboardBlock = z.output<typeof blockSchema>;

export interface FocalboardArchive {
  boards: FocalboardBoard[];
  blocks: FocalboardBlock[];
}

export class FocalboardFormatError extends Error {
  constructor(
    public readonly code: "notFocalboard" | "tooManyCards",
    public readonly issues: string[] = []
  ) {
    super(`Not a Focalboard archive: ${issues.join("; ")}`);
    this.name = "FocalboardFormatError";
  }
}

const issuesOf = (error: z.ZodError, where: string) =>
  error.issues.slice(0, 3).map((i) => `${where}${i.path.length ? `.${i.path.join(".")}` : ""}: ${i.message}`);

/**
 * Reads the JSON lines of one or more `board.jsonl` files into `into`.
 * Handles both archive versions: version 2 lines are `{type: "board" |
 * "block" | "boardMember", data}`; version 1 files start with a
 * `{"version":1}` line and keep the board as a block of type "board".
 * Throws FocalboardFormatError.
 */
export function readFocalboardLines(text: string, into: FocalboardArchive = { boards: [], blocks: [] }): FocalboardArchive {
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new FocalboardFormatError("notFocalboard", [`line ${index + 1}: not JSON`]);
    }
    if (!json || typeof json !== "object") throw new FocalboardFormatError("notFocalboard", [`line ${index + 1}: not an object`]);
    const { type, data, version } = json as { type?: unknown; data?: unknown; version?: unknown };
    if (version !== undefined && type === undefined) continue; // the version 1 header line
    if (type === "board") {
      const parsed = boardSchema.safeParse(data);
      if (!parsed.success) throw new FocalboardFormatError("notFocalboard", issuesOf(parsed.error, `line ${index + 1}`));
      into.boards.push(parsed.data);
    } else if (type === "block") {
      const parsed = blockSchema.safeParse(data);
      if (!parsed.success) throw new FocalboardFormatError("notFocalboard", issuesOf(parsed.error, `line ${index + 1}`));
      const block = parsed.data;
      if (block.type === "board") {
        // Version 1: the board is a block, its settings in `fields`.
        const props = z.array(propertySchema).safeParse(block.fields.cardProperties ?? []);
        into.boards.push({
          id: block.id,
          title: block.title,
          description: typeof block.fields.description === "string" ? block.fields.description : null,
          isTemplate: block.fields.isTemplate === true,
          cardProperties: props.success ? props.data : [],
          deleteAt: block.deleteAt,
        });
      } else into.blocks.push(block);
      if (into.blocks.length > MAX_FOCALBOARD_BLOCKS) throw new FocalboardFormatError("tooManyCards");
    }
    // boardMember lines (and anything newer) are skipped: people are not matched.
  }
  return into;
}

/** The boards of an archive that can be imported (not templates, not deleted), with their card counts. */
export function focalboardBoards(archive: FocalboardArchive): { id: string; title: string; cards: number }[] {
  return archive.boards
    .filter((b) => !b.isTemplate && !b.deleteAt)
    .map((b) => ({
      id: b.id,
      title: b.title.trim() || "-",
      cards: archive.blocks.filter((x) => x.type === "card" && !x.deleteAt && cardBoard(x) === b.id && x.fields.isTemplate !== true).length,
    }));
}

const cardBoard = (card: FocalboardBlock) => card.boardId || card.parentId || "";

/** Focalboard's option colors, matched to the closest palette hue. */
const COLORS: Record<string, (typeof PALETTE)[number]> = {
  propColorBlue: "#2563eb",
  propColorPurple: "#7c3aed",
  propColorGreen: "#16a34a",
  propColorRed: "#dc2626",
  propColorOrange: "#ea580c",
  propColorBrown: "#ea580c",
  propColorPink: "#db2777",
  propColorYellow: "#d97706",
  propColorGray: "#475569",
  propColorDefault: "#475569",
};
export const focalboardColor = (name: string | null | undefined) => (name && COLORS[name]) || PALETTE[9];

export interface FocalboardFile {
  /** The Focalboard card's id (the card's `id` in the mapped board). */
  cardId: string;
  /** The file's name inside the archive folder. */
  fileId: string;
  /** The name to show: an attachment's title, else the file id. */
  fileName: string;
}

export interface FocalboardMapOptions {
  /** Lower-cased names of the target board's fields (they take no room). */
  existingFieldNames: Set<string>;
  /** How many new fields fit. */
  fieldRoom: number;
  text: {
    /** "No {name}": the column of cards without a value. */
    noValue: string;
    /** The one column when the board has no select property. */
    allCards: string;
    fallbackName: string;
    /** Shown as the author of comments. */
    author: string;
  };
}

export interface FocalboardMapResult {
  board: ExportBoard;
  files: FocalboardFile[];
  stats: {
    columns: number;
    cards: number;
    comments: number;
    checklistItems: number;
    tags: number;
    fields: number;
    templates: number;
    files: number;
  };
  /** Field names that did not fit on the board. */
  skippedFields: string[];
  /** Properties with no Kanbun equivalent (people, created and updated by, updated time, files). */
  skippedProperties: string[];
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const byCreated = (a: FocalboardBlock, b: FocalboardBlock) => (a.createAt ?? 0) - (b.createAt ?? 0);

function dateOnly(ms: unknown): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}
const isoOf = (ms: number | null | undefined) => (typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : undefined);

/** A date property's value: a JSON string `{"from": ms, "to": ms}`. The start is kept. */
function dateValue(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const json = JSON.parse(raw) as { from?: unknown };
    return dateOnly(json?.from);
  } catch {
    return null;
  }
}

type FieldTarget = { field: ExportField; prop: FocalboardProperty };

/** Flattens a card's contentOrder (ids, or rows of ids side by side). */
function contentIds(order: unknown): string[] {
  if (!Array.isArray(order)) return [];
  return order.flatMap((x) => (typeof x === "string" ? [x] : Array.isArray(x) ? x.filter((y): y is string => typeof y === "string") : []));
}

/** Maps one board of an archive. */
export function mapFocalboardBoard(archive: FocalboardArchive, boardId: string, opts: FocalboardMapOptions): FocalboardMapResult {
  const source = archive.boards.find((b) => b.id === boardId);
  if (!source) throw new FocalboardFormatError("notFocalboard", ["board not found"]);
  const props = source.cardProperties ?? [];
  const live = archive.blocks.filter((b) => !b.deleteAt);
  const allCards = live.filter((b) => b.type === "card" && cardBoard(b) === source.id);
  if (allCards.length > MAX_FOCALBOARD_CARDS) throw new FocalboardFormatError("tooManyCards");
  const cardIds = new Set(allCards.map((c) => c.id));
  const children = new Map<string, FocalboardBlock[]>();
  for (const b of live) {
    if (!b.parentId || !cardIds.has(b.parentId)) continue;
    const list = children.get(b.parentId);
    if (list) list.push(b);
    else children.set(b.parentId, [b]);
  }

  // The board view: the property it groups by, and its card order.
  const view = live.find((b) => b.type === "view" && (b.parentId === source.id || b.boardId === source.id) && b.fields.viewType === "board");
  const selects = props.filter((p) => p.type === "select");
  const groupBy = selects.find((p) => p.id === view?.fields.groupById) ?? selects[0] ?? null;
  const order = new Map(contentIds(view?.fields.cardOrder).map((id, i) => [id, i]));

  // Tags from multi-select options, unique by name.
  const tags: { name: string; color: string }[] = [];
  const tagOf = new Map<string, string>(); // option id -> tag name
  for (const p of props.filter((x) => x.type === "multiSelect")) {
    for (const o of p.options ?? []) {
      const name = clip(o.value.trim(), 40).trim();
      if (!name) continue;
      const existing = tags.find((t) => t.name.toLowerCase() === name.toLowerCase());
      if (!existing) tags.push({ name, color: focalboardColor(o.color) });
      tagOf.set(o.id, existing?.name ?? name);
    }
  }

  // Fields from the other properties.
  const fields: ExportField[] = [];
  const targets: FieldTarget[] = [];
  const skippedFields: string[] = [];
  const skippedProperties: string[] = [];
  let room = opts.fieldRoom;
  for (const p of props) {
    if (p === groupBy || p.type === "multiSelect") continue;
    const type: ExportField["type"] | null =
      p.type === "select"
        ? "dropdown"
        : p.type === "text" || p.type === "email" || p.type === "phone"
          ? "text"
          : p.type === "number" || p.type === "date" || p.type === "checkbox"
            ? p.type
            : p.type === "url"
              ? "link"
              : null;
    const name = clip(p.name.trim(), FIELD_NAME_MAX).trim();
    if (!name) continue;
    if (!type) {
      // The creation time is kept as the card's own; the rest is listed as left out.
      if (p.type !== "createdTime") skippedProperties.push(name);
      continue;
    }
    const options =
      type === "dropdown"
        ? Array.from(new Set((p.options ?? []).map((o) => clip(o.value.trim(), FIELD_OPTION_MAX).trim()).filter(Boolean))).slice(0, MAX_FIELD_OPTIONS)
        : [];
    if (type === "dropdown" && options.length === 0) continue;
    const key = name.toLowerCase();
    const same = fields.find((f) => f.name.toLowerCase() === key);
    if (same) {
      if (same.type === type) targets.push({ field: same, prop: p });
      continue;
    }
    if (!opts.existingFieldNames.has(key)) {
      if (room <= 0) {
        skippedFields.push(name);
        continue;
      }
      room -= 1;
    }
    const field: ExportField = { name, type, options, showOnCard: false };
    fields.push(field);
    targets.push({ field, prop: p });
  }

  const optionName = (p: FocalboardProperty, id: unknown) =>
    typeof id === "string" ? (p.options?.find((o) => o.id === id)?.value.trim() ?? null) : null;
  const valueOf = (t: FieldTarget, raw: unknown): string | number | boolean | null => {
    if (raw === null || raw === undefined || raw === "") return null;
    switch (t.field.type) {
      case "dropdown": {
        const name = optionName(t.prop, raw);
        return name ? clip(name, FIELD_OPTION_MAX).trim() : null;
      }
      case "number": {
        const n = typeof raw === "number" ? raw : Number(String(raw).replace(",", "."));
        return Number.isFinite(n) ? n : null;
      }
      case "date":
        return dateValue(raw);
      case "checkbox":
        return raw === true || raw === "true" ? true : null;
      case "link":
        return typeof raw === "string" && raw.trim() ? clip(raw.trim(), FIELD_LINK_MAX) : null;
      default:
        return typeof raw === "string" || typeof raw === "number" ? clip(String(raw).trim(), FIELD_TEXT_MAX) || null : null;
    }
  };

  const files: FocalboardFile[] = [];
  const stats = { columns: 0, cards: 0, comments: 0, checklistItems: 0, tags: tags.length, fields: fields.length, templates: 0, files: 0 };

  /** A card's description, checklist and files from its content blocks. */
  const content = (card: FocalboardBlock) => {
    const kids = children.get(card.id) ?? [];
    const byId = new Map(kids.map((k) => [k.id, k]));
    const ordered: FocalboardBlock[] = [];
    const seen = new Set<string>();
    for (const id of contentIds(card.fields.contentOrder)) {
      const block = byId.get(id);
      if (block && !seen.has(id)) {
        ordered.push(block);
        seen.add(id);
      }
    }
    for (const k of [...kids].sort(byCreated)) if (!seen.has(k.id) && k.type !== "comment") ordered.push(k);

    const parts: string[] = [];
    const checklist: { title: string; done: boolean }[] = [];
    const cardFiles: FocalboardFile[] = [];
    for (const b of ordered) {
      const text = b.title.trim();
      switch (b.type) {
        case "text":
          if (text) parts.push(text);
          break;
        case "h1":
        case "h2":
        case "h3":
          if (text) parts.push(`${"#".repeat(Number(b.type[1]))} ${text}`);
          break;
        case "list-item":
          if (text) parts.push(`- ${text}`);
          break;
        case "quote":
          if (text) parts.push(`> ${text}`);
          break;
        case "divider":
          parts.push("---");
          break;
        case "checkbox":
          if (text) checklist.push({ title: clip(text, 500), done: b.fields.value === true });
          break;
        case "image":
        case "attachment": {
          const fileId = [b.fields.fileId, b.fields.attachmentId].find((v): v is string => typeof v === "string" && !!v.trim());
          // Only a plain file name: it is looked up in the archive folder.
          if (fileId && !/[\\/]/.test(fileId) && fileId !== "." && fileId !== "..") {
            cardFiles.push({ cardId: card.id, fileId, fileName: (b.type === "attachment" && text) || fileId });
          }
          break;
        }
      }
    }
    const description = parts.join("\n\n").trim();
    return { description: description ? clip(description, 50_000) : null, checklist, files: cardFiles };
  };

  const cards = allCards.filter((c) => c.fields.isTemplate !== true);
  const templates = allCards
    .filter((c) => c.fields.isTemplate === true)
    .sort(byCreated)
    .map((c) => {
      const { description, checklist } = content(c);
      const title = clip(c.title.trim() || "Untitled", 500);
      return { name: clip(title, 80), title, description, priority: "normal" as const, tags: [], checklist: checklist.map((i) => i.title) };
    });
  stats.templates = templates.length;

  // Columns: "No <property>" first when some card has no value, then the options.
  type Column = { key: string; name: string; cards: ExportCard[] };
  const columns: Column[] = [];
  const names = new Set<string>();
  const addColumn = (key: string, base: string) => {
    let name = clip(base.trim() || "-", 80).trim();
    for (let n = 2; names.has(name.toLowerCase()); n++) name = clip(`${base.trim() || "-"} (${n})`, 80);
    names.add(name.toLowerCase());
    columns.push({ key, name, cards: [] });
  };
  const propsOf = (c: FocalboardBlock) => (c.fields.properties && typeof c.fields.properties === "object" ? (c.fields.properties as Record<string, unknown>) : {});
  const optionIds = new Set((groupBy?.options ?? []).map((o) => o.id));
  const columnKey = (c: FocalboardBlock) => {
    if (!groupBy) return "";
    const v = propsOf(c)[groupBy.id];
    return typeof v === "string" && optionIds.has(v) ? v : "";
  };
  if (!groupBy) addColumn("", opts.text.allCards);
  else {
    if (cards.some((c) => columnKey(c) === "")) addColumn("", opts.text.noValue.replace("{name}", groupBy.name.trim() || "-"));
    for (const o of groupBy.options ?? []) addColumn(o.id, o.value);
  }

  const sorted = [...cards].sort(
    (a, b) => (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) || byCreated(a, b)
  );
  for (const card of sorted) {
    const values = propsOf(card);
    const { description, checklist, files: cardFiles } = content(card);
    const fieldValues: Record<string, string | number | boolean> = {};
    for (const t of targets) {
      if (t.field.name in fieldValues) continue;
      const v = valueOf(t, values[t.prop.id]);
      if (v !== null) fieldValues[t.field.name] = v;
    }
    const cardTags = new Set<string>();
    for (const p of props.filter((x) => x.type === "multiSelect")) {
      const v = values[p.id];
      for (const id of Array.isArray(v) ? v : []) {
        const tag = typeof id === "string" ? tagOf.get(id) : undefined;
        if (tag) cardTags.add(tag);
      }
    }
    const comments = (children.get(card.id) ?? [])
      .filter((b) => b.type === "comment" && b.title.trim())
      .sort(byCreated)
      .map((b) => ({
        author: null,
        authorName: opts.text.author,
        body: clip(b.title.trim(), 20_000),
        createdAt: isoOf(b.createAt) ?? new Date(0).toISOString(),
      }));
    const column = columns.find((c) => c.key === columnKey(card)) ?? columns[0];
    column.cards.push({
      id: card.id,
      title: clip(card.title.trim() || "Untitled", 500),
      description,
      priority: "normal",
      createdAt: isoOf(card.createAt),
      tags: Array.from(cardTags),
      assignees: [],
      checklist,
      comments,
      blocks: [],
      attachments: [],
      ...(Object.keys(fieldValues).length ? { fields: fieldValues } : {}),
    });
    files.push(...cardFiles);
    stats.cards += 1;
    stats.comments += comments.length;
    stats.checklistItems += checklist.length;
  }
  stats.columns = columns.length;
  stats.files = files.length;

  const board: ExportBoard = {
    name: clip(source.title.trim() || opts.text.fallbackName, 120),
    description: source.description?.trim() ? clip(source.description.trim(), 2000) : null,
    color: PALETTE[0],
    archived: false,
    members: [],
    tags,
    fields,
    templates,
    automations: [],
    columns: columns.map((c) => ({ name: c.name, cards: c.cards })),
  };
  return { board, files, stats, skippedFields, skippedProperties };
}
