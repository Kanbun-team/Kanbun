import { describe, expect, it } from "vitest";
import {
  cleanOptionNames,
  FIELD_FILTER_EMPTY,
  FIELD_FILTER_SET,
  FIELD_TEXT_MAX,
  fieldSortValue,
  fieldValueJson,
  fieldValueText,
  formatFieldValue,
  isCalendarDate,
  isStoredValueValid,
  matchesFieldFilter,
  newOptionId,
  normalizeFieldValue,
  parseFieldOptions,
  toFieldDef,
  type FieldDef,
} from "@/lib/custom-fields";
import { formatActivity } from "@/lib/activity";
import { sortRows, type ListRow } from "@/lib/board-views";
import { isFiltering, sameFilters, EMPTY_FILTERS } from "@/lib/board-filters";
import { parseFilters } from "@/lib/board-filters-schema";
import { exportBoardSchema } from "@/lib/transfer/format";
import type { CardDTO } from "@/components/board/types";

// Custom fields (docs/CUSTOM_FIELDS.md): value validation per type, display,
// filtering, sorting, history text and the export format.

const text: FieldDef = { id: "f1", name: "Client", type: "text", options: [] };
const number: FieldDef = { id: "f2", name: "Estimate", type: "number", options: [] };
const date: FieldDef = { id: "f3", name: "Go-live", type: "date", options: [] };
const dropdown: FieldDef = {
  id: "f4",
  name: "Size",
  type: "dropdown",
  options: [
    { id: "s", name: "Small" },
    { id: "m", name: "Medium" },
    { id: "l", name: "Large" },
  ],
};

const ok = (value: string | null) => ({ ok: true, value });

describe("normalizeFieldValue", () => {
  it("clears with null, undefined and blank strings for every type", () => {
    for (const field of [text, number, date, dropdown]) {
      expect(normalizeFieldValue(field, null)).toEqual(ok(null));
      expect(normalizeFieldValue(field, undefined)).toEqual(ok(null));
      expect(normalizeFieldValue(field, "   ")).toEqual(ok(null));
    }
  });

  it("trims text and enforces its length", () => {
    expect(normalizeFieldValue(text, "  ACME Corp ")).toEqual(ok("ACME Corp"));
    expect(normalizeFieldValue(text, "x".repeat(FIELD_TEXT_MAX))).toEqual(ok("x".repeat(FIELD_TEXT_MAX)));
    expect(normalizeFieldValue(text, "x".repeat(FIELD_TEXT_MAX + 1)).ok).toBe(false);
    expect(normalizeFieldValue(text, 12).ok).toBe(false);
  });

  it("stores numbers in one canonical decimal form", () => {
    expect(normalizeFieldValue(number, 8)).toEqual(ok("8"));
    expect(normalizeFieldValue(number, "007.50")).toEqual(ok("7.5"));
    expect(normalizeFieldValue(number, "-3")).toEqual(ok("-3"));
    expect(normalizeFieldValue(number, "-0")).toEqual(ok("0"));
    expect(normalizeFieldValue(number, ".25")).toEqual(ok("0.25"));
    expect(normalizeFieldValue(number, 0.1 + 0.2)).toEqual(ok("0.3"));
    for (const bad of ["12abc", "1e5", "NaN", "Infinity", "1,5", Number.NaN, Number.POSITIVE_INFINITY, 1e16, true]) {
      expect([bad, normalizeFieldValue(number, bad).ok]).toEqual([bad, false]);
    }
  });

  it("accepts real calendar dates only", () => {
    expect(normalizeFieldValue(date, "2026-12-31")).toEqual(ok("2026-12-31"));
    expect(normalizeFieldValue(date, "2026-12-31T10:00:00Z")).toEqual(ok("2026-12-31"));
    for (const bad of ["2026-02-30", "2026-13-01", "31.12.2026", "2026-12-31x", 20261231]) {
      expect([bad, normalizeFieldValue(date, bad).ok]).toEqual([bad, false]);
    }
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2025-02-29")).toBe(false);
  });

  it("takes a dropdown option by id or by name, ignoring case", () => {
    expect(normalizeFieldValue(dropdown, "m")).toEqual(ok("m"));
    expect(normalizeFieldValue(dropdown, "large")).toEqual(ok("l"));
    expect(normalizeFieldValue(dropdown, "Huge").ok).toBe(false);
    expect(normalizeFieldValue(dropdown, 1).ok).toBe(false);
  });

  it("knows when a stored value no longer fits its field", () => {
    expect(isStoredValueValid(dropdown, "s")).toBe(true);
    expect(isStoredValueValid(dropdown, "gone")).toBe(false);
    expect(isStoredValueValid(number, "7.50")).toBe(false);
    expect(isStoredValueValid(number, "7.5")).toBe(true);
  });
});

describe("definitions", () => {
  it("parses stored options defensively", () => {
    expect(parseFieldOptions('[{"id":"a","name":"A"},{"id":"a","name":"dup"},{"id":"","name":"x"},3,null]')).toEqual([
      { id: "a", name: "A" },
    ]);
    expect(parseFieldOptions("nope")).toEqual([]);
    expect(parseFieldOptions('{"id":"a"}')).toEqual([]);
  });

  it("drops unknown types and ignores options outside dropdowns", () => {
    expect(toFieldDef({ id: "x", name: "X", type: "formula", options: "[]" })).toBeNull();
    expect(toFieldDef({ id: "x", name: "X", type: "text", options: '[{"id":"a","name":"A"}]' })?.options).toEqual([]);
  });

  it("cleans option names", () => {
    expect(cleanOptionNames([" Small ", "", "small", "Large", "x".repeat(80)])).toEqual(["Small", "Large", "x".repeat(60)]);
  });

  it("makes option ids that do not collide", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 200; i++) ids.add(newOptionId(ids));
    expect(ids.size).toBe(200);
  });
});

describe("display", () => {
  it("formats values for people and for the API", () => {
    expect(formatFieldValue(number, "1234.5", "en")).toBe("1,234.5");
    expect(formatFieldValue(number, "1234.5", "de")).toBe("1.234,5");
    expect(formatFieldValue(date, "2026-12-31", "en")).toBe("31 Dec 2026");
    expect(formatFieldValue(dropdown, "m", "en")).toBe("Medium");
    expect(formatFieldValue(dropdown, "gone", "en")).toBe("");
    expect(formatFieldValue(text, undefined, "en")).toBe("");
    expect(fieldValueJson(number, "7.5")).toBe(7.5);
    expect(fieldValueJson(dropdown, "m")).toBe("m");
    expect(fieldValueText(dropdown, "l")).toBe("Large");
  });

  it("describes a change in the card history", () => {
    expect(formatActivity("fieldChanged", { field: "Size", kind: "dropdown", to: "Large" }, "Marta", "en")).toBe(
      "Marta set Size to Large"
    );
    expect(formatActivity("fieldChanged", { field: "Go-live", kind: "date", to: "2026-12-31" }, "Marta", "en")).toBe(
      "Marta set Go-live to 31 Dec 2026"
    );
    expect(formatActivity("fieldChanged", { field: "Client", kind: "text", to: null }, "Marta", "en")).toBe("Marta cleared Client");
  });
});

describe("filtering", () => {
  it("matches set, empty, options, text and exact values", () => {
    expect(matchesFieldFilter(text, "ACME Corp", FIELD_FILTER_SET)).toBe(true);
    expect(matchesFieldFilter(text, undefined, FIELD_FILTER_SET)).toBe(false);
    expect(matchesFieldFilter(text, undefined, FIELD_FILTER_EMPTY)).toBe(true);
    expect(matchesFieldFilter(text, "ACME Corp", FIELD_FILTER_EMPTY)).toBe(false);
    expect(matchesFieldFilter(text, "ACME Corp", "acme")).toBe(true);
    expect(matchesFieldFilter(text, "ACME Corp", "globex")).toBe(false);
    expect(matchesFieldFilter(number, "7.5", "7.50")).toBe(true);
    expect(matchesFieldFilter(number, "7.5", "7")).toBe(false);
    expect(matchesFieldFilter(date, "2026-12-31", "2026-12-31")).toBe(true);
    expect(matchesFieldFilter(dropdown, "m", "m")).toBe(true);
    expect(matchesFieldFilter(dropdown, "m", "l")).toBe(false);
    expect(matchesFieldFilter(dropdown, undefined, "m")).toBe(false);
    expect(matchesFieldFilter(dropdown, undefined, "")).toBe(true);
  });

  it("is part of the board filter only once a value is picked, and survives saving", () => {
    expect(isFiltering({ ...EMPTY_FILTERS, fieldId: "f4" })).toBe(false);
    expect(isFiltering({ ...EMPTY_FILTERS, fieldId: "f4", fieldValue: "m" })).toBe(true);
    expect(sameFilters({ ...EMPTY_FILTERS, fieldId: "f4" }, EMPTY_FILTERS)).toBe(true);
    expect(sameFilters({ ...EMPTY_FILTERS, fieldId: "f4", fieldValue: "m" }, { ...EMPTY_FILTERS, fieldId: "f4", fieldValue: "l" })).toBe(false);
    expect(parseFilters('{"fieldId":"f4","fieldValue":"m"}')).toEqual({ ...EMPTY_FILTERS, fieldId: "f4", fieldValue: "m" });
  });
});

describe("list view sorting", () => {
  const card = (id: string, fields?: Record<string, string>): CardDTO => ({
    id,
    title: id,
    priority: "normal",
    coverColor: null,
    deadline: null,
    position: Number(id.slice(1)),
    assignees: [],
    tags: [],
    subtasksTotal: 0,
    subtasksDone: 0,
    commentsCount: 0,
    blockedByCount: 0,
    attachmentsCount: 0,
    ...(fields ? { fields } : {}),
  });
  const rows: ListRow[] = [
    card("c0", { f2: "10", f4: "l" }),
    card("c1"),
    card("c2", { f2: "9", f4: "s" }),
    card("c3", { f2: "-1", f4: "m" }),
  ].map((c) => ({ card: c, columnName: "To do", columnIndex: 0 }));
  const ids = (r: ListRow[]) => r.map((x) => x.card.id);

  it("sorts numbers numerically and dropdowns by option order, empty values last", () => {
    expect(ids(sortRows(rows, "field:f2", "ascending", "en", [number, dropdown]))).toEqual(["c3", "c2", "c0", "c1"]);
    expect(ids(sortRows(rows, "field:f2", "descending", "en", [number, dropdown]))).toEqual(["c0", "c2", "c3", "c1"]);
    expect(ids(sortRows(rows, "field:f4", "ascending", "en", [number, dropdown]))).toEqual(["c2", "c3", "c0", "c1"]);
    expect(fieldSortValue(dropdown, "gone")).toBeNull();
  });

  it("keeps board order for a field that is gone", () => {
    expect(ids(sortRows(rows, "field:nope", "ascending", "en", [number]))).toEqual(["c0", "c1", "c2", "c3"]);
  });
});

describe("export format", () => {
  it("accepts boards with and without fields", () => {
    const base = { name: "B", columns: [{ name: "To do", cards: [{ id: "1", title: "T" }] }] };
    expect(exportBoardSchema.parse(base).fields).toEqual([]);
    const withFields = exportBoardSchema.parse({
      ...base,
      fields: [{ name: "Size", type: "dropdown", options: ["S", "M"] }, { name: "Estimate", type: "number" }],
      columns: [{ name: "To do", cards: [{ id: "1", title: "T", fields: { Size: "M", Estimate: 3 } }] }],
    });
    expect(withFields.fields[1]).toEqual({ name: "Estimate", type: "number", options: [] });
    expect(withFields.columns[0].cards[0].fields).toEqual({ Size: "M", Estimate: 3 });
    expect(exportBoardSchema.safeParse({ ...base, fields: [{ name: "F", type: "formula" }] }).success).toBe(false);
  });
});
