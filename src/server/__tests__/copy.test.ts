import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Duplicating a card and copying a board, through the server actions.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  me: { id: "", username: "", displayName: "", role: "member" },
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;push;${url};307;` });
  },
  unstable_rethrow: (err: { digest?: string }) => {
    if (err.digest?.startsWith("NEXT_REDIRECT")) throw err;
  },
}));
vi.mock("@/auth", () => ({ auth: async () => ({ user: holder.me }), requireUser: async () => holder.me }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: () => {},
}));

const { duplicateCardAction, copyBoardAction } = await import("@/server/copy-actions");

let db: PrismaClient;
let cleanup: () => Promise<void>;
type Person = typeof holder.me;
let ada: Person;
let bob: Person;
let eve: Person;
let guest: Person;
let boardId: string;
let todo: string;
let done: string;
let tagId: string;
let fieldId: string;
let cardId: string;

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
};

/** Runs copyBoardAction and returns the new board's id from its redirect. */
async function copy(values: Record<string, string> = {}): Promise<string> {
  const err = await copyBoardAction(form({ boardId, name: "Copy", ...values })).then(
    (result) => {
      throw new Error(`expected a redirect, got ${JSON.stringify(result)}`);
    },
    (e: { digest?: string }) => e
  );
  return /\/tasks\/([^;]+);/.exec(err.digest ?? "")![1];
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const person = async (username: string, role = "member"): Promise<Person> => {
    const u = await db.user.create({ data: { username, displayName: username, passwordHash: "x", role } });
    return { id: u.id, username, displayName: username, role };
  };
  ada = await person("ada");
  bob = await person("bob");
  eve = await person("eve");
  guest = await person("guest", "guest");
}, 60_000);

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await db.board.deleteMany();
  await db.notification.deleteMany();
  await db.auditLog.deleteMany();
  holder.me = ada;
  const board = await db.board.create({
    data: {
      name: "Source",
      description: "About",
      color: "#16a34a",
      autoArchiveAfterDays: 14,
      members: { create: [{ userId: ada.id, role: "owner" }, { userId: bob.id }, { userId: eve.id, role: "observer" }] },
    },
  });
  boardId = board.id;
  todo = (await db.boardColumn.create({ data: { boardId, name: "Work", position: 0, wipLimit: 3 } })).id;
  // Same name on purpose: a copy must not mix the two up.
  done = (await db.boardColumn.create({ data: { boardId, name: "Work", position: 1 } })).id;
  tagId = (await db.boardTag.create({ data: { boardId, name: "Bug", color: "#dc2626" } })).id;
  fieldId = (
    await db.boardCustomField.create({
      data: { boardId, name: "Size", type: "dropdown", options: '[{"id":"o1","name":"Big"}]', showOnCard: true },
    })
  ).id;
  const card = await db.taskCard.create({
    data: {
      columnId: todo,
      title: "Ship it",
      description: "Details",
      priority: "high",
      coverColor: "#2563eb",
      deadline: new Date("2027-01-15T00:00:00.000Z"),
      estimateMinutes: 90,
      position: 0,
      createdById: bob.id,
      tags: { create: { tagId } },
      assignees: { create: [{ userId: ada.id }, { userId: bob.id }] },
      fieldValues: { create: { fieldId, value: "o1" } },
      subtasks: {
        create: [
          { title: "One", position: 0, done: true, completedAt: new Date(), completedById: bob.id, assigneeId: bob.id },
          { title: "Two", position: 1, dueDate: new Date("2027-01-10T00:00:00.000Z") },
        ],
      },
      comments: { create: { authorId: bob.id, body: "Hello" } },
      timeEntries: { create: { userId: bob.id, startedAt: new Date(), endedAt: new Date(), minutes: 5 } },
    },
  });
  cardId = card.id;
  await db.taskCard.create({ data: { columnId: todo, title: "Next", position: 1 } });
});

const full = {
  tags: true,
  assignees: true,
  fieldValues: true,
  subtasks: { orderBy: { position: "asc" } },
  comments: true,
  timeEntries: true,
} as const;

describe("duplicateCardAction", () => {
  it("puts a copy below the card, without its comments, time and ticks", async () => {
    const result = await duplicateCardAction(form({ cardId }));
    if (!result.ok) throw new Error(result.error);
    const titles = await db.taskCard.findMany({ where: { columnId: todo }, orderBy: { position: "asc" }, select: { id: true, title: true } });
    expect(titles.map((c) => c.title)).toEqual(["Ship it", "Ship it", "Next"]);
    expect(titles[1].id).toBe(result.data.cardId);

    const made = await db.taskCard.findUniqueOrThrow({ where: { id: result.data.cardId }, include: full });
    expect(made).toMatchObject({
      description: "Details",
      priority: "high",
      coverColor: "#2563eb",
      estimateMinutes: 90,
      createdById: ada.id,
      deadline: new Date("2027-01-15T00:00:00.000Z"),
    });
    expect(made.tags.map((x) => x.tagId)).toEqual([tagId]);
    expect(made.fieldValues.map((v) => v.value)).toEqual(["o1"]);
    expect(made.assignees.map((a) => a.userId).sort()).toEqual([ada.id, bob.id].sort());
    expect(made.subtasks.map((s) => [s.title, s.done, s.completedAt, s.assigneeId])).toEqual([
      ["One", false, null, bob.id],
      ["Two", false, null, null],
    ]);
    expect(made.comments).toEqual([]);
    expect(made.timeEntries).toEqual([]);

    const [entry] = await db.cardActivity.findMany({ where: { cardId: made.id } });
    expect([entry.type, JSON.parse(entry.data)]).toEqual(["createdFromCard", { column: "Work", columnId: todo, title: "Ship it" }]);
    // Bob is told once, though he also has a checklist item.
    const told = await db.notification.findMany({ where: { cardId: made.id } });
    expect(told.map((n) => [n.userId, n.type])).toEqual([[bob.id, "assigned"]]);
  });

  it("runs the column's rules on the copy", async () => {
    await db.automationRule.create({
      data: { boardId, name: "Low", trigger: "cardEntersColumn", columnId: todo, actions: '[{"type":"setPriority","priority":"low"}]' },
    });
    const result = await duplicateCardAction(form({ cardId }));
    if (!result.ok) throw new Error(result.error);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: result.data.cardId } })).priority).toBe("low");
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cardId } })).priority).toBe("high");
  });

  it("leaves out people who are no longer on the board", async () => {
    await db.boardMember.delete({ where: { boardId_userId: { boardId, userId: bob.id } } });
    const result = await duplicateCardAction(form({ cardId }));
    if (!result.ok) throw new Error(result.error);
    const made = await db.taskCard.findUniqueOrThrow({ where: { id: result.data.cardId }, include: full });
    expect(made.assignees.map((a) => a.userId)).toEqual([ada.id]);
    expect(made.subtasks.map((s) => s.assigneeId)).toEqual([null, null]);
  });

  it("refuses observers, outsiders and archived cards", async () => {
    holder.me = eve;
    expect(await duplicateCardAction(form({ cardId }))).toMatchObject({ ok: false, error: "forbidden" });
    holder.me = guest;
    expect(await duplicateCardAction(form({ cardId }))).toMatchObject({ ok: false, error: "forbidden" });
    holder.me = ada;
    await db.taskCard.update({ where: { id: cardId }, data: { archivedAt: new Date() } });
    expect(await duplicateCardAction(form({ cardId }))).toMatchObject({ ok: false, error: "notFound" });
    expect(await db.taskCard.count()).toBe(2);
  });
});

describe("copyBoardAction", () => {
  beforeEach(async () => {
    const rule = (name: string, actions: unknown[]) =>
      db.automationRule.create({
        data: { boardId, name, trigger: "cardEntersColumn", columnId: done, actions: JSON.stringify(actions) },
      });
    await rule("Finish", [{ type: "addTag", tagId }, { type: "assign", userIds: [ada.id, bob.id] }]);
    await rule("Only Bob", [{ type: "assign", userIds: [bob.id] }]);
    await db.cardTemplate.create({ data: { boardId, name: "T", title: "T", tagIds: JSON.stringify([tagId]), checklist: '["a"]' } });
    await db.webhook.create({ data: { boardId, url: "https://example.com", secret: "s", events: "[]" } });
    await db.boardShareLink.create({ data: { boardId, tokenHash: "h", prefix: "p" } });
  });

  it("copies the setup without cards, people or connections", async () => {
    const id = await copy({ name: "  New board " });
    const made = await db.board.findUniqueOrThrow({
      where: { id },
      include: {
        columns: { orderBy: { position: "asc" }, include: { cards: true } },
        tags: true,
        customFields: true,
        cardTemplates: true,
        automationRules: true,
        members: true,
        webhooks: true,
        shareLink: true,
      },
    });
    expect(made).toMatchObject({ name: "New board", description: "About", color: "#16a34a", autoArchiveAfterDays: 14, createdById: ada.id });
    expect(made.columns.map((c) => [c.name, c.wipLimit, c.cards.length])).toEqual([["Work", 3, 0], ["Work", null, 0]]);
    expect(made.members.map((m) => [m.userId, m.role])).toEqual([[ada.id, "owner"]]);
    expect(made.customFields.map((f) => [f.name, f.options, f.showOnCard])).toEqual([["Size", '[{"id":"o1","name":"Big"}]', true]]);
    const newTag = made.tags[0].id;
    expect(newTag).not.toBe(tagId);
    expect(JSON.parse(made.cardTemplates[0].tagIds)).toEqual([newTag]);
    // The rule points at the second of the two "Work" columns, the new tag
    // and only the person who is on the new board.
    expect(made.automationRules.map((r) => [r.name, r.columnId, JSON.parse(r.actions)])).toEqual([
      ["Finish", made.columns[1].id, [{ type: "addTag", tagId: newTag }, { type: "assign", userIds: [ada.id] }]],
    ]);
    expect(made.webhooks).toEqual([]);
    expect(made.shareLink).toBeNull();
    const [log] = await db.auditLog.findMany({ where: { action: "board.copy" } });
    expect(log.targetId).toBe(id);
  });

  it("copies the cards on request, with their blockers, and leaves the source alone", async () => {
    const other = await db.taskCard.create({ data: { columnId: done, title: "Last", position: 0 } });
    const gone = await db.taskCard.create({ data: { columnId: done, title: "Old", position: 1, archivedAt: new Date() } });
    await db.taskBlock.createMany({ data: [{ blockerId: cardId, blockedId: other.id }, { blockerId: cardId, blockedId: gone.id }] });

    const id = await copy({ withCards: "on" });
    const cards = await db.taskCard.findMany({
      where: { column: { boardId: id } },
      orderBy: [{ column: { position: "asc" } }, { position: "asc" }],
      include: { ...full, blocking: true },
    });
    expect(cards.map((c) => c.title)).toEqual(["Ship it", "Next", "Last"]);
    const [first, , last] = cards;
    expect(first.assignees.map((a) => a.userId)).toEqual([ada.id]);
    expect(first.subtasks.map((s) => [s.title, s.done, s.assigneeId])).toEqual([["One", true, null], ["Two", false, null]]);
    expect(first.fieldValues.map((v) => v.value)).toEqual(["o1"]);
    expect(first.fieldValues[0].fieldId).not.toBe(fieldId);
    expect(first.comments).toEqual([]);
    expect(first.timeEntries).toEqual([]);
    expect(first.blocking.map((b) => b.blockedId)).toEqual([last.id]);
    expect(await db.cardActivity.count({ where: { boardId: id, type: "created" } })).toBe(3);
    expect(await db.taskCard.count({ where: { column: { boardId } } })).toBe(4);
  });

  it("is for board owners, not members or guests", async () => {
    holder.me = bob;
    expect(await copyBoardAction(form({ boardId, name: "x" }))).toMatchObject({ ok: false, error: "forbidden" });
    await db.boardMember.create({ data: { boardId, userId: guest.id, role: "owner" } });
    holder.me = guest;
    expect(await copyBoardAction(form({ boardId, name: "x" }))).toMatchObject({ ok: false, error: "forbidden" });
    expect(await db.board.count()).toBe(1);
  });
});
