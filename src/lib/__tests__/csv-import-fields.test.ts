import { describe, expect, it } from "vitest";
import { parseCsv, toCsv } from "@/lib/csv";
import type { FieldDef } from "@/lib/custom-fields";
import {
  guessFieldColumns,
  guessMapping,
  inferFieldType,
  isKanbunCsv,
  KANBUN_CSV_HEADERS,
  parseCsvNumber,
  planCsvImport,
  type CsvFieldColumn,
} from "@/lib/transfer/csv-import";

// Custom fields in the CSV import (Phase 9 item 2, docs/CUSTOM_FIELDS.md):
// mapping columns to fields, creating new ones, and coercing values per type.

const size: FieldDef = {
  id: "f_size",
  name: "Size",
  type: "dropdown",
  options: [
    { id: "o_s", name: "Small" },
    { id: "o_l", name: "Large" },
  ],
};
const estimate: FieldDef = { id: "f_est", name: "Estimate", type: "number", options: [] };
const golive: FieldDef = { id: "f_live", name: "Go-live", type: "date", options: [] };
const client: FieldDef = { id: "f_client", name: "Client", type: "text", options: [] };
const fields = [size, estimate, golive, client];
const ctx = { columns: ["To do"], tags: [], members: [], fields };

function plan(csv: string, columns?: CsvFieldColumn[], boardFields: FieldDef[] = fields) {
  const [headers, ...rows] = parseCsv(csv);
  const mapping = guessMapping(headers);
  const fieldColumns = columns ?? guessFieldColumns(headers, rows, mapping, boardFields);
  return planCsvImport(rows, mapping, { ...ctx, fields: boardFields }, { headers, columns: fieldColumns });
}

describe("parseCsvNumber", () => {
  it("reads plain, grouped and decimal-comma numbers", () => {
    expect(parseCsvNumber("8")).toBe("8");
    expect(parseCsvNumber(" -3.5 ")).toBe("-3.5");
    expect(parseCsvNumber("7,5")).toBe("7.5");
    expect(parseCsvNumber("1 234,5")).toBe("1234.5");
    expect(parseCsvNumber("1 234")).toBe("1234");
    expect(parseCsvNumber("1'234.5")).toBe("1234.5");
    expect(parseCsvNumber("1.234,5")).toBe("1234.5");
    expect(parseCsvNumber("1,234.5")).toBe("1234.5");
    expect(parseCsvNumber("1,234,567")).toBe("1234567");
    expect(parseCsvNumber("1.234.567")).toBe("1234567");
  });

  it("refuses what is not a number", () => {
    for (const bad of ["", "abc", "1,2,3", "1.2.3", "12a", "1e5", "--1", "€5"]) expect(parseCsvNumber(bad)).toBeNull();
  });
});

describe("inferFieldType", () => {
  it("picks number, date, dropdown or text from a column's values", () => {
    expect(inferFieldType(["1", "2,5", ""])).toBe("number");
    expect(inferFieldType(["2026-12-31", "01.02.2027"])).toBe("date");
    expect(inferFieldType(["Small", "Large", "small", "Large"])).toBe("dropdown");
    expect(inferFieldType(["Acme", "Globex"])).toBe("text");
    expect(inferFieldType(["", " "])).toBe("text");
  });
});

describe("guessFieldColumns", () => {
  it("maps columns named like a board field (ignoring case), never card detail columns", () => {
    const headers = ["Title", "size", "Notes", "ESTIMATE", "Column"];
    const mapping = guessMapping(headers);
    expect(guessFieldColumns(headers, [], mapping, fields)).toEqual([
      { column: 1, fieldId: "f_size", type: null },
      { column: 3, fieldId: "f_est", type: null },
    ]);
    // "Notes" is a description alias, so it is a card detail, not a field.
    expect(mapping.description).toBe(2);
  });

  it("turns the extra columns of Kanbun's own export into new fields of a fitting type", () => {
    const headers = [...KANBUN_CSV_HEADERS, "Size", "Points", "Launch", "Owner team"];
    expect(isKanbunCsv(headers)).toBe(true);
    expect(isKanbunCsv(["title", "description"])).toBe(false);
    const row = (...extra: string[]) => [...KANBUN_CSV_HEADERS.map(() => ""), ...extra];
    const rows = [row("Small", "3", "2026-12-31", "Web"), row("Large", "5", "", "Mobile"), row("Small", "1.5", "2027-01-15", "Ops")];
    expect(guessFieldColumns(headers, rows, guessMapping(headers), [size])).toEqual([
      { column: 10, fieldId: "f_size", type: null },
      { column: 11, fieldId: null, type: "number" },
      { column: 12, fieldId: null, type: "date" },
      { column: 13, fieldId: null, type: "text" },
    ]);
  });

  it("leaves unknown columns of other files out", () => {
    const headers = ["Title", "Sprint", "Story points"];
    expect(guessFieldColumns(headers, [["a", "1", "3"]], guessMapping(headers), fields)).toEqual([]);
  });
});

describe("planCsvImport with custom fields", () => {
  it("coerces values per type and warns about values that do not fit, row by row", () => {
    const p = plan(
      [
        "Title,Size,Estimate,Go-live,Client",
        "One,large,\"7,5\",31.12.2026,  Acme  ",
        "Two,Huge,lots,2026-02-30,",
        "Three,o_s,-2,2027-01-05T10:00:00Z,Globex",
      ].join("\n")
    );
    expect(p.errors).toEqual([]);
    expect(p.fields.map((f) => [f.key, f.name, f.type])).toEqual([
      ["f_size", "Size", "dropdown"],
      ["f_est", "Estimate", "number"],
      ["f_live", "Go-live", "date"],
      ["f_client", "Client", "text"],
    ]);
    expect(p.cards.map((c) => c.fields)).toEqual([
      { f_size: "Large", f_est: "7.5", f_live: "2026-12-31", f_client: "Acme" },
      {},
      { f_size: "Small", f_est: "-2", f_live: "2027-01-05", f_client: "Globex" },
    ]);
    // The rows are still imported: a bad value is a warning, not an error.
    expect(p.cards).toHaveLength(3);
    expect(p.warnings).toEqual([
      { line: 3, kind: "unknownOption", field: "Size", value: "Huge" },
      { line: 3, kind: "badFieldValue", field: "Estimate", value: "lots" },
      { line: 3, kind: "badFieldValue", field: "Go-live", value: "2026-02-30" },
    ]);
    expect(p.newFields).toEqual([]);
  });

  it("drops text longer than a field allows with a warning", () => {
    const long = "x".repeat(501);
    const p = plan(`Title,Client\nOne,${long}\n`);
    expect(p.cards[0].fields).toEqual({});
    expect(p.warnings).toEqual([{ line: 2, kind: "badFieldValue", field: "Client", value: long }]);
  });

  it("creates new fields named after the header, a dropdown with the column's values as options", () => {
    const p = plan("Title,Team,Points\nA,Web,3\nB,web,\nC,Ops,x\n", [
      { column: 1, fieldId: null, type: "dropdown" },
      { column: 2, fieldId: null, type: "number" },
    ]);
    expect(p.fields).toEqual([
      { key: "new:team", column: 1, fieldId: null, name: "Team", type: "dropdown", newOptions: ["Web", "Ops"] },
      { key: "new:points", column: 2, fieldId: null, name: "Points", type: "number", newOptions: [] },
    ]);
    expect(p.newFields).toEqual(["Team", "Points"]);
    expect(p.cards.map((c) => c.fields)).toEqual([
      { "new:team": "Web", "new:points": "3" },
      { "new:team": "Web" },
      { "new:team": "Ops" },
    ]);
    expect(p.warnings).toEqual([{ line: 4, kind: "badFieldValue", field: "Points", value: "x" }]);
  });

  it("uses an existing field when a new one has its name and type, and skips what can not be imported", () => {
    const p = plan("Title,estimate,Client,Size,,Empty,Client\nA,4,Acme,S,1,,Again\n", [
      { column: 1, fieldId: null, type: "number" }, // same name and type: the existing field
      { column: 2, fieldId: null, type: "number" }, // "Client" is a text field
      { column: 3, fieldId: "f_gone", type: null }, // deleted since the preview: left out
      { column: 4, fieldId: null, type: "text" }, // no header
      { column: 5, fieldId: null, type: "dropdown" }, // no values to make options of
      { column: 6, fieldId: "f_client", type: null },
      { column: 6, fieldId: "f_size", type: null }, // same column twice: the first wins
    ]);
    expect(p.fields.map((f) => [f.key, f.column])).toEqual([
      ["f_est", 1],
      ["f_client", 6],
    ]);
    expect(p.skippedFields).toEqual([
      { column: 2, name: "Client", reason: "nameTaken" },
      { column: 4, name: "", reason: "noName" },
      { column: 5, name: "Empty", reason: "noOptions" },
    ]);
    expect(p.cards[0].fields).toEqual({ f_est: "4", f_client: "Again" });
  });

  it("reads one field from one column only", () => {
    const p = plan("Title,Client,Customer\nA,Acme,Globex\n", [
      { column: 1, fieldId: "f_client", type: null },
      { column: 2, fieldId: "f_client", type: null },
    ]);
    expect(p.skippedFields).toEqual([{ column: 2, name: "Client", reason: "duplicate" }]);
    expect(p.cards[0].fields).toEqual({ f_client: "Acme" });
  });

  it("creates no more fields than the board has room for", () => {
    const many: FieldDef[] = Array.from({ length: 19 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: "text", options: [] }));
    const p = plan("Title,A,B\nx,1,2\n", [
      { column: 1, fieldId: null, type: "text" },
      { column: 2, fieldId: null, type: "text" },
    ], many);
    expect(p.newFields).toEqual(["A"]);
    expect(p.skippedFields).toEqual([{ column: 2, name: "B", reason: "limit" }]);
  });

  it("reads back what the CSV export writes (formula guards included)", () => {
    const headers = [...KANBUN_CSV_HEADERS, "Size", "Estimate", "Go-live", "Client"];
    const values = ["Large", 7.5, "2026-12-31", "=SUM(A1)"];
    const csv = toCsv([headers, ["Card", "", "To do", "high", "", "", "", "", "2026-12-01T00:00:00.000Z", "", ...values]]);
    const p = plan(csv);
    expect(p.warnings).toEqual([]);
    expect(p.cards[0].fields).toEqual({ f_size: "Large", f_est: "7.5", f_live: "2026-12-31", f_client: "=SUM(A1)" });
  });

  it("plans as before without field columns", () => {
    const [headers, ...rows] = parseCsv("Title,Size\nA,Large\n");
    const p = planCsvImport(rows, guessMapping(headers), ctx);
    expect(p.fields).toEqual([]);
    expect(p.cards[0].fields).toEqual({});
  });
});

// v1.9: checkbox, link and person columns.
describe("checkbox, link and person columns", () => {
  it("reads ticks, links and board members, and warns about the rest", () => {
    const owner: FieldDef = { id: "f_owner", name: "Lead", type: "person", options: [{ id: "u1", name: "Ada Lovelace", alias: "ada" }] };
    const [headers, ...rows] = parseCsv("Title,Done,Link,Lead,Reviewer\nA,yes,example.com/a,Ada Lovelace,BEN\nB,no,ftp://x,carl,zed\nC,maybe,,ada,\n");
    const mapping = guessMapping(headers);
    const p = planCsvImport(rows, mapping, { ...ctx, members: ["ada", "ben"], fields: [owner] }, {
      headers,
      columns: [
        { column: 1, fieldId: null, type: "checkbox" },
        { column: 2, fieldId: null, type: "link" },
        { column: 3, fieldId: "f_owner", type: null },
        { column: 4, fieldId: null, type: "person" },
      ],
    });
    expect(p.cards.map((c) => c.fields)).toEqual([
      { "new:done": "true", "new:link": "https://example.com/a", f_owner: "u1", "new:reviewer": "BEN" },
      {},
      { f_owner: "u1" },
    ]);
    expect(p.warnings).toEqual([
      { line: 3, kind: "badFieldValue", field: "Link", value: "ftp://x" },
      { line: 3, kind: "unknownOption", field: "Lead", value: "carl" },
      { line: 3, kind: "unknownOption", field: "Reviewer", value: "zed" },
      { line: 4, kind: "badFieldValue", field: "Done", value: "maybe" },
    ]);
  });
});
