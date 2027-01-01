import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exportBoardSchema } from "@/lib/transfer/format";
import {
  focalboardBoards,
  FocalboardFormatError,
  mapFocalboardBoard,
  readFocalboardLines,
  type FocalboardMapOptions,
} from "@/lib/transfer/focalboard";

// Focalboard archive mapping (docs/IMPORT_FOCALBOARD.md). The fixture is a
// board.jsonl in the shape Focalboard 7.x writes.

const fixture = (name: string) => readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const BOARD = fixture("focalboard-board.jsonl");
const OTHER = fixture("focalboard-other.jsonl");

const opts = (over: Partial<FocalboardMapOptions> = {}): FocalboardMapOptions => ({
  existingFieldNames: new Set(),
  fieldRoom: 20,
  text: { noValue: "No {name}", allCards: "Cards", fallbackName: "Focalboard board", author: "Focalboard" },
  ...over,
});

describe("readFocalboardLines", () => {
  it("reads boards and blocks and skips board members", () => {
    const archive = readFocalboardLines(BOARD);
    expect(archive.boards.map((b) => b.title)).toEqual(["Launch plan"]);
    expect(archive.blocks.some((b) => b.type === "card")).toBe(true);
  });

  it("collects several board files and lists the boards with their cards", () => {
    const archive = readFocalboardLines(OTHER, readFocalboardLines(BOARD));
    // Templates and deleted cards do not count.
    expect(focalboardBoards(archive)).toEqual([
      { id: "bfb1", title: "Launch plan", cards: 4 },
      { id: "bfb3", title: "Other board", cards: 1 },
    ]);
  });

  it("reads the version 1 format, where the board is a block", () => {
    const v1 = [
      '{"version":1,"date":1600000000000}',
      JSON.stringify({ type: "block", data: { id: "b", parentId: "", type: "board", title: "Old board", fields: { cardProperties: [] }, createAt: 1 } }),
      JSON.stringify({ type: "block", data: { id: "c", parentId: "b", type: "card", title: "Old card", fields: {}, createAt: 2 } }),
    ].join("\n");
    const archive = readFocalboardLines(v1);
    expect(focalboardBoards(archive)).toEqual([{ id: "b", title: "Old board", cards: 1 }]);
    const { board } = mapFocalboardBoard(archive, "b", opts());
    expect(board.columns).toEqual([{ name: "Cards", cards: [expect.objectContaining({ title: "Old card" })] }]);
  });

  it("refuses lines that are not JSON or not blocks", () => {
    expect(() => readFocalboardLines("nope")).toThrow(FocalboardFormatError);
    expect(() => readFocalboardLines('{"type":"block","data":{"title":"no id"}}')).toThrow(FocalboardFormatError);
  });
});

describe("mapFocalboardBoard", () => {
  const archive = readFocalboardLines(BOARD);
  const result = mapFocalboardBoard(archive, "bfb1", opts());
  const columns = exportBoardSchema.parse(result.board).columns;
  const cards = columns.flatMap((c) => c.cards);
  const card = (title: string) => cards.find((c) => c.title === title)!;

  it("makes a valid Kanbun board", () => {
    expect(exportBoardSchema.safeParse(result.board).success).toBe(true);
    expect(result.board).toMatchObject({ name: "Launch plan", description: "Everything for the launch.", members: [] });
  });

  it("groups cards by the board view's property, cards without a value first, in the view's order", () => {
    expect(columns.map((c) => [c.name, c.cards.map((x) => x.title)])).toEqual([
      ["No Status", ["Ship"]],
      ["To do", ["Write copy"]],
      ["Doing", ["Design"]],
      ["Done", ["Plan"]],
    ]);
    // The deleted card is left out.
    expect(cards.some((c) => c.title === "Old")).toBe(false);
  });

  it("maps the other properties to fields and tags, and lists what has no field type", () => {
    expect(result.board.fields).toEqual([
      { name: "Priority", type: "dropdown", options: ["High", "Low"], showOnCard: false },
      { name: "Estimate", type: "number", options: [], showOnCard: false },
      { name: "Due", type: "date", options: [], showOnCard: false },
      { name: "Approved", type: "checkbox", options: [], showOnCard: false },
      { name: "Spec", type: "link", options: [], showOnCard: false },
      { name: "Contact", type: "text", options: [], showOnCard: false },
    ]);
    expect(result.board.tags).toEqual([
      { name: "Frontend", color: "#7c3aed" },
      { name: "Backend", color: "#d97706" },
    ]);
    // The creation time is kept as the card's own, so it is not listed.
    expect(result.skippedProperties).toEqual(["Owner", "Updated by"]);
    expect(card("Write copy")).toMatchObject({
      tags: ["Frontend", "Backend"],
      assignees: [],
      createdAt: new Date(1000).toISOString(),
      fields: { Priority: "High", Estimate: 3, Due: "2026-01-01", Approved: true, Spec: "example.com/spec", Contact: "ada@example.com" },
    });
  });

  it("turns content into the description and checklist, in content order", () => {
    expect(card("Write copy").description).toBe("Intro with **bold** text\n\n## Details\n\n---");
    expect(card("Write copy").checklist).toEqual([
      { title: "Draft", done: true },
      { title: "Review", done: false },
    ]);
    expect(card("Ship").description).toBeNull();
  });

  it("keeps comments, posted as from Focalboard, without deleted ones", () => {
    expect(card("Write copy").comments).toEqual([
      { author: null, authorName: "Focalboard", body: "Looks good", createdAt: new Date(2000).toISOString() },
    ]);
  });

  it("returns images and attachments to store", () => {
    expect(result.files).toEqual([
      { cardId: "c2", fileId: "7gone.png", fileName: "7gone.png" },
      { cardId: "c1", fileId: "7img.png", fileName: "7img.png" },
      { cardId: "c1", fileId: "7att.pdf", fileName: "spec.pdf" },
    ]);
  });

  it("turns card templates into the board's templates", () => {
    expect(result.board.templates).toEqual([
      { name: "Bug report", title: "Bug report", description: "Steps to reproduce", priority: "normal", tags: [], checklist: ["Reproduce"] },
    ]);
    expect(result.stats).toMatchObject({ cards: 4, templates: 1, comments: 1, checklistItems: 2, files: 3, columns: 4 });
  });

  it("stops at the room left for fields and does not count fields the board has", () => {
    const tight = mapFocalboardBoard(archive, "bfb1", opts({ fieldRoom: 2, existingFieldNames: new Set(["estimate"]) }));
    expect(tight.board.fields?.map((f) => f.name)).toEqual(["Priority", "Estimate", "Due"]);
    expect(tight.skippedFields).toEqual(["Approved", "Spec", "Contact"]);
  });

  it("falls back to the first select property, or one column without any", () => {
    const noView = readFocalboardLines(BOARD.split("\n").filter((l) => !l.includes('"vBoard"')).join("\n"));
    expect(mapFocalboardBoard(noView, "bfb1", opts()).board.columns.map((c) => c.name)).toEqual(["No Status", "To do", "Doing", "Done"]);
    const other = mapFocalboardBoard(readFocalboardLines(OTHER), "bfb3", opts());
    expect(other.board.columns).toEqual([{ name: "Cards", cards: [expect.objectContaining({ title: "Lonely card" })] }]);
  });
});
