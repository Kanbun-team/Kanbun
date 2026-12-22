import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Several cards at once (docs/BULK_EDIT.md), through the server actions:
// each kind of change, the undo, and who may do it.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  me: { id: "", username: "", displayName: "", role: "member" },
  events: [] as string[],
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: holder.me }), requireUser: async () => holder.me }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: (_board: string, event: string) => {
    holder.events.push(event);
  },
}));

process.env.AUTH_SECRET ??= "test-secret-for-bulk-cards-only";
const { bulkCardsAction, undoBulkCardsAction } = await import("@/server/bulk-card-actions");

let db: PrismaClient;
let cleanup: () => Promise<void>;
type Person = typeof holder.me;
let ada: Person;
let bob: Person;
let olga: Person;
let eve: Person;
let boardId: string;
let todo: string;
let done: string;
let tagId: string;
let cards: string[];

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const person = async (username: string): Promise<Person> => {
    const u = await db.user.create({ data: { username, displayName: username, passwordHash: "x", role: "member" } });
    return { id: u.id, username, displayName: username, role: "member" };
  };
  ada = await person("ada");
  bob = await person("bob");
  olga = await person("olga");
  eve = await person("eve");
}, 60_000);

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  holder.me = ada;
  holder.events = [];
  await db.board.deleteMany();
  await db.trashItem.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Launch",
      members: {
        create: [
          { userId: ada.id, role: "owner" },
          { userId: bob.id, role: "member" },
          { userId: olga.id, role: "observer" },
        ],
      },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
      tags: { create: [{ name: "Bug", color: "#dc2626", position: 0 }] },
    },
    include: { columns: { orderBy: { position: "asc" } }, tags: true },
  });
  boardId = board.id;
  [todo, done] = board.columns.map((c) => c.id);
  tagId = board.tags[0].id;
  await db.taskCard.create({ data: { columnId: done, title: "Already done", position: 0 } });
  cards = [];
  for (const [i, title] of ["One", "Two", "Three", "Four"].entries()) {
    cards.push((await db.taskCard.create({ data: { columnId: todo, title, position: i } })).id);
  }
});

const titles = async (columnId: string) =>
  (await db.taskCard.findMany({ where: { columnId, archivedAt: null }, orderBy: { position: "asc" }, select: { title: true } })).map((c) => c.title);

async function run(op: Parameters<typeof bulkCardsAction>[0]["op"], ids = [cards[1], cards[3]]) {
  const result = await bulkCardsAction({ boardId, cardIds: ids, op });
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

describe("bulk edit", () => {
  it("moves the cards in board order and puts them back with undo", async () => {
    const result = await run({ kind: "move", columnId: done });
    expect(result.count).toBe(2);
    expect(await titles(todo)).toEqual(["One", "Three"]);
    expect(await titles(done)).toEqual(["Already done", "Two", "Four"]);
    expect(holder.events).toEqual(["card.moved", "card.moved"]);
    const history = await db.cardActivity.findMany({ where: { cardId: cards[1] }, select: { type: true, actorId: true } });
    expect(history).toEqual([{ type: "moved", actorId: ada.id }]);

    expect((await undoBulkCardsAction(result.undo!)).ok).toBe(true);
    expect(await titles(todo)).toEqual(["One", "Two", "Three", "Four"]);
    expect(await titles(done)).toEqual(["Already done"]);
  });

  it("assigns and unassigns, and only board members who are active", async () => {
    await run({ kind: "assign", userId: bob.id, on: true });
    expect(await db.taskCardAssignee.count({ where: { userId: bob.id } })).toBe(2);
    expect(await db.notification.count({ where: { userId: bob.id, type: "assigned" } })).toBe(2);
    // Eve is not on the board.
    expect(await bulkCardsAction({ boardId, cardIds: cards, op: { kind: "assign", userId: eve.id, on: true } })).toEqual({ ok: false, error: "forbidden" });

    const off = await run({ kind: "assign", userId: bob.id, on: false }, cards);
    // Only the two cards Bob was on changed.
    expect(off.count).toBe(2);
    await undoBulkCardsAction(off.undo!);
    expect(await db.taskCardAssignee.count({ where: { userId: bob.id } })).toBe(2);
  });

  it("tags, sets the priority and the deadline, and undoes only what still shows", async () => {
    const tagged = await run({ kind: "tag", tagId, on: true });
    expect(await db.taskCardTag.count({ where: { tagId } })).toBe(2);
    const prio = await run({ kind: "priority", priority: "high" });
    const due = await run({ kind: "deadline", deadline: "2027-01-15" });
    const card = await db.taskCard.findUniqueOrThrow({ where: { id: cards[1] } });
    expect([card.priority, card.deadline?.toISOString()]).toEqual(["high", "2027-01-15T00:00:00.000Z"]);

    // Someone changes one card's priority by hand: undo keeps that.
    await db.taskCard.update({ where: { id: cards[3] }, data: { priority: "low" } });
    await undoBulkCardsAction(prio.undo!);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cards[1] } })).priority).toBe("normal");
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cards[3] } })).priority).toBe("low");

    await undoBulkCardsAction(due.undo!);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cards[1] } })).deadline).toBeNull();
    await undoBulkCardsAction(tagged.undo!);
    expect(await db.taskCardTag.count({ where: { tagId } })).toBe(0);
  });

  it("archives and restores the cards to their places", async () => {
    const result = await run({ kind: "archive" });
    expect(await titles(todo)).toEqual(["One", "Three"]);
    expect(holder.events).toEqual(["card.archived", "card.archived"]);
    await undoBulkCardsAction(result.undo!);
    expect(await titles(todo)).toEqual(["One", "Two", "Three", "Four"]);
  });

  it("deletes into the trash and restores with undo", async () => {
    const result = await run({ kind: "delete" });
    expect(await titles(todo)).toEqual(["One", "Three"]);
    expect(await db.trashItem.count()).toBe(2);
    await undoBulkCardsAction(result.undo!);
    expect(await titles(todo)).toEqual(["One", "Two", "Three", "Four"]);
    // A second undo finds nothing left to restore.
    expect(await undoBulkCardsAction(result.undo!)).toEqual({ ok: true, data: { count: 0 } });
  });

  it("runs the rules of the column the cards enter", async () => {
    await db.automationRule.create({
      data: {
        boardId,
        name: "Done is high",
        trigger: "cardEntersColumn",
        columnId: done,
        actions: JSON.stringify([{ type: "setPriority", priority: "critical" }]),
        createdById: ada.id,
      },
    });
    const result = await run({ kind: "move", columnId: done });
    expect(result.automation).toHaveLength(2);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cards[1] } })).priority).toBe("critical");
  });
});

describe("who may", () => {
  it("refuses observers and other boards' cards, and binds the undo to its user", async () => {
    holder.me = olga;
    expect(await bulkCardsAction({ boardId, cardIds: cards, op: { kind: "archive" } })).toMatchObject({ ok: false });
    holder.me = eve;
    expect(await bulkCardsAction({ boardId, cardIds: cards, op: { kind: "archive" } })).toMatchObject({ ok: false });

    holder.me = ada;
    const other = await db.board.create({ data: { name: "Other", members: { create: [{ userId: ada.id, role: "owner" }] }, columns: { create: [{ name: "X", position: 0 }] } }, include: { columns: true } });
    const foreign = await db.taskCard.create({ data: { columnId: other.columns[0].id, title: "Foreign", position: 0 } });
    const result = await run({ kind: "archive" }, [cards[0], foreign.id]);
    expect(result.count).toBe(1);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: foreign.id } })).archivedAt).toBeNull();

    holder.me = bob;
    expect(await undoBulkCardsAction(result.undo!)).toEqual({ ok: false, error: "undoExpired" });
    expect(await undoBulkCardsAction("v1:forged")).toEqual({ ok: false, error: "undoExpired" });
  });

  it("limits a step to 200 cards", async () => {
    const many = Array.from({ length: 201 }, (_, i) => `c${i}`);
    expect(await bulkCardsAction({ boardId, cardIds: many, op: { kind: "archive" } })).toMatchObject({ ok: false, error: "invalid" });
  });
});
