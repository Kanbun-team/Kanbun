import { describe, expect, it } from "vitest";
import { flattenMentions, mapPlankaBoard, plankaColor, PlankaFormatError, type PlankaBundle, type PlankaUser } from "@/lib/transfer/planka";
import { exportBoardSchema } from "@/lib/transfer/format";
import { plankaBoardAnswer } from "@/server/__tests__/fake-planka";

// PLANKA board mapping (docs/IMPORT_PLANKA.md).

const KANBUN = new Map([
  ["admin", "admin"],
  ["marta", "marta"],
]);
const match = (u: PlankaUser) => (u.username ? KANBUN.get(u.username) : undefined);

function bundle(over: Partial<PlankaBundle> = {}): PlankaBundle {
  return {
    board: plankaBoardAnswer(),
    baseGroups: [{ id: "bg1", name: "Planning" }],
    baseFields: [{ id: "bf1", baseCustomFieldGroupId: "bg1", position: 1, name: "Quarter" }],
    comments: [
      { cardId: "c1", userId: "102", text: "Sketches are in, @[Marta Nowak](101).", createdAt: "2026-11-05T10:00:00.000Z" },
      { cardId: "c1", userId: "101", text: "Started on this.", createdAt: "2026-11-04T10:00:00.000Z" },
    ],
    commentUsers: [],
    ...over,
  };
}

const options = {
  assignable: match,
  author: match,
  importer: "admin",
  existingFieldNames: new Set<string>(),
  fieldRoom: 20,
  text: { linksHeading: "Links from PLANKA:", stopwatchNote: "Stopwatch in PLANKA", fallbackName: "PLANKA import" },
  now: new Date("2026-12-21T10:00:00.000Z"),
};

describe("mapPlankaBoard", () => {
  it("maps lists, cards, labels, task lists, comments, fields and people", () => {
    const { board, stats, unmatchedUsers, skippedFields } = mapPlankaBoard(bundle(), options);
    expect(exportBoardSchema.safeParse(board).success).toBe(true);
    // The archive list is not a column.
    expect(board.columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
    expect(board.tags).toEqual([
      { name: "Design", color: "#0891b2" },
      { name: "berry-red", color: "#dc2626" },
    ]);
    expect(board.members).toEqual([
      { username: "admin", role: "member" },
      { username: "marta", role: "observer" },
    ]);
    expect(board.fields).toEqual([
      { name: "Contact", type: "text", options: [], showOnCard: true },
      { name: "Budget", type: "text", options: [], showOnCard: false },
      { name: "Quarter", type: "text", options: [], showOnCard: false },
    ]);
    expect(skippedFields).toEqual([]);

    const card = board.columns[0].cards![0];
    expect(card.title).toBe("Hero illustrations");
    expect(card.description).toBe("Ask @marta for sketches.\n\nLinks from PLANKA:\n\n- [Moodboard](https://example.com/mood)");
    expect(card.deadline).toBe("2027-01-15");
    expect(card.createdBy).toBe("marta");
    expect(card.tags).toEqual(["Design", "berry-red"]);
    // Olek has no Kanbun account.
    expect(card.assignees).toEqual(["marta"]);
    expect(card.checklist).toEqual([
      { title: "Sketches: Pencil", done: true, assignee: "marta" },
      { title: "Final: Colour", done: false, assignee: null },
    ]);
    expect(card.fields).toEqual({ Contact: "Jan Kowalski", Quarter: "Q1" });
    expect(card.timeEntries).toEqual([{ user: "admin", startedAt: "2026-12-21T10:00:00.000Z", minutes: 90, note: "Stopwatch in PLANKA" }]);
    // Oldest comment first; an unknown author keeps their name.
    expect(card.comments).toEqual([
      { author: "marta", authorName: "Marta Nowak (@marta)", body: "Started on this.", createdAt: "2026-11-04T10:00:00.000Z" },
      { author: null, authorName: "Olek Planka (@olek_planka)", body: "Sketches are in, @marta.", createdAt: "2026-11-05T10:00:00.000Z" },
    ]);
    expect(stats).toMatchObject({ columns: 3, cards: 3, comments: 2, checklistItems: 2, tags: 2, fields: 3, members: 2, files: 1 });
    expect(unmatchedUsers).toEqual(["Olek Planka (@olek_planka)"]);
  });

  it("leaves out fields that do not fit, except ones the board has", () => {
    const { board, skippedFields } = mapPlankaBoard(bundle(), { ...options, existingFieldNames: new Set(["budget"]), fieldRoom: 1 });
    expect(board.fields!.map((f) => f.name)).toEqual(["Contact", "Budget"]);
    expect(skippedFields).toEqual(["Quarter"]);
    expect(board.columns[0].cards![0].fields).toEqual({ Contact: "Jan Kowalski" });
  });

  it("names a field after its group when two groups share the name", () => {
    const answer = plankaBoardAnswer();
    answer.included.customFields.push({ id: "f3", customFieldGroupId: "g2", position: 2, name: "Contact", showOnFrontOfCard: false });
    const { board } = mapPlankaBoard(bundle({ board: answer }), options);
    expect(board.fields!.map((f) => f.name)).toEqual(["Client: Contact", "Budget", "Quarter", "Planning: Contact"]);
  });

  it("refuses something that is not a PLANKA board", () => {
    expect(() => mapPlankaBoard(bundle({ board: { hello: "world" } }), options)).toThrow(PlankaFormatError);
  });
});

describe("helpers", () => {
  it("maps every PLANKA color to the palette", () => {
    expect(plankaColor("lagoon-blue")).toBe("#0891b2");
    expect(plankaColor("pink-tulip")).toBe("#db2777");
    expect(plankaColor("unknown")).toBe("#475569");
  });
  it("flattens mentions", () => {
    expect(flattenMentions("Hi @[Ada](1) and @[Bo](2)", (id, label) => (id === "1" ? "ada" : label))).toBe("Hi @ada and @Bo");
  });
});
