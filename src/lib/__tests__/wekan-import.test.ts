import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { exportBoardSchema } from "@/lib/transfer/format";
import { base64Size, mapWekanBoard, parseWekanFile, WekanFormatError, wekanColor, type WekanMapOptions } from "@/lib/transfer/wekan";

// The WeKan mapper (docs/IMPORT_WEKAN.md) on a file shaped like WeKan's own
// board export (models/exporter.js), including the parts Kanbun ignores.

const RAW = readFileSync(path.join(__dirname, "fixtures", "wekan-board.json"), "utf8");
const KNOWN = new Set(["anna", "bob", "carl"]);

function opts(over: Partial<WekanMapOptions> = {}): WekanMapOptions {
  return {
    assignable: (u) => (u.username && KNOWN.has(u.username.toLowerCase()) ? u.username.toLowerCase() : undefined),
    author: (u) => (u.username && KNOWN.has(u.username.toLowerCase()) ? u.username.toLowerCase() : undefined),
    importer: "importer",
    existingFieldNames: new Set(),
    fieldRoom: 20,
    maxFileBytes: 10 * 1024 * 1024,
    text: { fallbackName: "WeKan board", swimlaneTag: "Swimlane: {name}", spentNote: "From WeKan", filesLeftOut: "Files left out (over {mb} MB):" },
    now: new Date("2026-12-24T10:00:00.000Z"),
    ...over,
  };
}

/** Mapped and checked against the export schema, as the route does. */
function run(file: ReturnType<typeof parseWekanFile>, over: Partial<WekanMapOptions> = {}) {
  const result = mapWekanBoard(file, opts(over));
  return { ...result, board: exportBoardSchema.parse(result.board) };
}
const map = (over: Partial<WekanMapOptions> = {}) => run(parseWekanFile(RAW), over);

describe("parseWekanFile", () => {
  it("refuses what is not a WeKan board", () => {
    for (const raw of ["not json", "[]", "{}", JSON.stringify({ name: "Trello", lists: [], cards: [] })]) {
      expect(() => parseWekanFile(raw)).toThrow(WekanFormatError);
    }
  });

  it("accepts an older export without _format", () => {
    const old = { title: "Old", lists: [], cards: [], members: [], labels: [] };
    expect(parseWekanFile(JSON.stringify(old)).title).toBe("Old");
  });

  it("refuses more than 5,000 cards", () => {
    const big = { _format: "wekan-board-1.0.0", title: "Big", cards: Array.from({ length: 5001 }, (_, i) => ({ _id: `c${i}`, title: "x" })) };
    try {
      parseWekanFile(JSON.stringify(big));
      expect.unreachable();
    } catch (err) {
      expect((err as WekanFormatError).code).toBe("tooManyCards");
    }
  });
});

describe("mapWekanBoard", () => {
  it("gives a valid Kanbun board", () => {
    const result = mapWekanBoard(parseWekanFile(RAW), opts());
    expect(exportBoardSchema.safeParse(result.board).success).toBe(true);
  });

  it("maps lists to columns in order with their WIP limit, leaving archived ones out", () => {
    const { board, stats } = map();
    expect(board.name).toBe("Office move");
    expect(board.columns.map((c) => [c.name, c.wipLimit])).toEqual([
      ["To do", null],
      ["Doing", 2],
    ]);
    // An archived list, an archived swimlane, an archived card, a card in the
    // archived list and one in the archived swimlane.
    expect(stats.archived).toBe(5);
    expect(stats.cards).toBe(3);
  });

  it("orders cards by swimlane, then place, and tags them with their swimlane", () => {
    const todo = map().board.columns[0].cards;
    expect(todo.map((c) => c.title)).toEqual(["Move servers", "Order desks"]);
    expect(todo[0].tags).toEqual(["sky", "Swimlane: Default"]);
    expect(todo[1].tags).toEqual(["Urgent", "IT", "Swimlane: Furniture"]);
  });

  it("does not tag swimlanes when there is only one", () => {
    const file = parseWekanFile(RAW);
    file.swimlanes = file.swimlanes.filter((s) => s._id === "s1");
    const { board } = run(file);
    expect(board.tags.map((t) => t.name)).toEqual(["Urgent", "sky", "IT"]);
  });

  it("maps label and card colors to the palette", () => {
    const { board } = map();
    expect(board.tags.find((t) => t.name === "Urgent")?.color).toBe(wekanColor("red"));
    expect(wekanColor("red")).toBe("#dc2626");
    expect(wekanColor("not-a-color")).toBe("#475569");
    expect(board.columns[0].cards[1].coverColor).toBe("#16a34a");
  });

  it("keeps the card's details, checklist and comments", () => {
    const card = map().board.columns[0].cards[1];
    expect(card).toMatchObject({
      title: "Order desks",
      description: "Ten **standing** desks.",
      deadline: "2027-01-15",
      createdBy: "anna",
      assignees: ["anna", "carl"],
    });
    expect(card.checklist).toEqual([
      { title: "Pick: Choose model", done: true },
      { title: "Pick: Get quotes", done: false },
      { title: "Delivery: Clear the room", done: false },
    ]);
    expect(card.comments).toEqual([
      { author: "anna", authorName: "Anna Nowak (@anna)", body: "First, @anna please check", createdAt: "2026-03-13T09:30:00.000Z" },
      { author: null, authorName: "Zed Unknown (@zed)", body: "Second", createdAt: "2026-04-14T09:30:00.000Z" },
    ]);
    expect(card.timeEntries).toEqual([{ user: "importer", startedAt: "2026-12-24T10:00:00.000Z", minutes: 90, note: "From WeKan" }]);
  });

  it("keeps custom field types Kanbun has and turns the others into text", () => {
    const { board } = map();
    expect(board.fields).toEqual([
      { name: "Budget", type: "number", options: [], showOnCard: true },
      { name: "Room", type: "dropdown", options: ["A1", "B2"], showOnCard: false },
      { name: "Approved", type: "checkbox", options: [], showOnCard: false },
      { name: "Delivery", type: "date", options: [], showOnCard: false },
      { name: "Rooms", type: "text", options: [], showOnCard: false },
      { name: "Cost", type: "text", options: [], showOnCard: false },
    ]);
    expect(board.columns[0].cards[1].fields).toEqual({
      Budget: 1200,
      Room: "B2",
      Approved: true,
      Delivery: "2027-02-01",
      Rooms: "A1, B2",
      Cost: "250 EUR",
    });
  });

  it("leaves out fields that do not fit and keeps existing ones", () => {
    const { board, skippedFields } = map({ existingFieldNames: new Set(["budget"]), fieldRoom: 2 });
    expect(board.fields.map((f) => f.name)).toEqual(["Budget", "Room", "Approved"]);
    expect(skippedFields).toEqual(["Delivery", "Rooms", "Cost"]);
  });

  it("matches people, makes comment-only members observers and lists the unmatched", () => {
    const { board, stats, unmatchedUsers } = map();
    expect(board.members).toEqual([
      { username: "anna", role: "member" },
      { username: "bob", role: "observer" },
      { username: "carl", role: "member" },
    ]);
    expect(stats.members).toBe(3);
    expect(unmatchedUsers).toEqual(["Zed Unknown (@zed)"]);
  });

  it("lists the files in the export, the cover first, and counts the ones without contents", () => {
    const { files, stats } = map();
    // t4 is on an archived card, t5 is the board's background.
    expect(files.map((f) => [f.cardId, f.fileName])).toEqual([
      ["c1", "desk.png"],
      ["c1", "plan.pdf"],
    ]);
    expect(Buffer.from(files[1].base64, "base64").toString()).toBe("%PDF-");
    expect(stats).toMatchObject({ files: 2, filesTooLarge: 0, filesMissing: 1 });
  });

  it("names files over the size limit on their card", () => {
    const { files, stats, board } = map({ maxFileBytes: 10 });
    expect(files.map((f) => f.fileName)).toEqual(["plan.pdf"]);
    expect(stats.filesTooLarge).toBe(1);
    const card = board.columns[0].cards.find((c) => c.title === "Order desks")!;
    expect(card.description).toMatch(/\n\nFiles left out \(over \{mb\} MB\):\n\n- desk\.png \(0 MB\)$/);
    expect(base64Size("JVBERi0=")).toBe(5);
    expect(base64Size("aGk=")).toBe(2);
  });

  it("gives an empty board one column", () => {
    const { board } = run(parseWekanFile(JSON.stringify({ title: "", lists: [], cards: [], members: [], labels: [] })));
    expect(board.name).toBe("WeKan board");
    expect(board.columns).toEqual([{ name: "WeKan board", wipLimit: null, cards: [] }]);
  });
});
