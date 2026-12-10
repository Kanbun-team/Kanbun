import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  userId: "",
  events: [] as { boardId: string; event: string; cardId: string; extra?: Record<string, unknown> }[],
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
// createTestDb() is always SQLite, whatever DATABASE_URL says (the PostgreSQL
// CI job sets it to Postgres): keep code that picks its SQL by engine, like
// search, on the SQLite path.
vi.mock("@/lib/db-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-provider")>()),
  dbProvider: () => "sqlite",
  isPostgres: () => false,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The API service resolves access from the token's user; no session needed.
vi.mock("@/auth", () => ({
  auth: async () => null,
  requireUser: async () => ({ id: holder.userId, username: "ada", displayName: "Ada", role: "admin" }),
  requirePageUser: async () => null,
}));
vi.mock("@/server/attachment-storage", () => ({ removeAttachmentFiles: async () => {} }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: (boardId: string, event: string, input: { cardId: string; extra?: Record<string, unknown> }) => {
    holder.events.push({ boardId, event, cardId: input.cardId, extra: input.extra });
  },
}));

const { archiveCard, unarchiveCard, runAutoArchive } = await import("@/server/card-archive");
const { runAutoArchiveJob } = await import("@/server/jobs/auto-archive");
const { trashCard, restoreTrashItem } = await import("@/server/trash");
const { boardTileCounts } = await import("@/server/board-counts");
const { listCards, getCard, updateCard } = await import("@/server/api/service");
const { exportBoard, boardCardsCsv } = await import("@/server/transfer/export");
const { importBoards } = await import("@/server/transfer/import");
const { exportBoardSchema } = await import("@/lib/transfer/format");
const { searchAction } = await import("@/server/search-actions");

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-30T12:00:00.000Z");

let db: PrismaClient;
let cleanup: () => Promise<void>;
let userId: string;
let boardId: string;
let todo: string;
let doing: string;
let done: string;

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const user = await db.user.create({ data: { username: "ada", passwordHash: "x", displayName: "Ada", role: "admin" } });
  userId = user.id;
  holder.userId = user.id;
}, 60_000);

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  holder.events.length = 0;
  await db.trashItem.deleteMany();
  await db.board.deleteMany();
  await db.cardActivity.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Ops",
      members: { create: [{ userId, role: "owner" }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Doing", position: 1 }, { name: "Done", position: 2 }] },
    },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  boardId = board.id;
  [todo, doing, done] = board.columns.map((c) => c.id);
});

/** A card whose history says it entered `columnId` `daysAgo` days before NOW. */
async function card(columnId: string, daysAgo: number, title = "Ship it", position = 0) {
  const at = new Date(NOW.getTime() - daysAgo * DAY);
  const row = await db.taskCard.create({ data: { columnId, title, position, createdAt: at, updatedAt: at } });
  await db.cardActivity.create({
    data: { cardId: row.id, boardId, type: "created", data: JSON.stringify({ column: "x", columnId }), createdAt: at },
  });
  return row.id;
}

async function move(cardId: string, from: string, to: string, daysAgo: number) {
  const at = new Date(NOW.getTime() - daysAgo * DAY);
  await db.taskCard.update({ where: { id: cardId }, data: { columnId: to, updatedAt: at } });
  await db.cardActivity.create({
    data: { cardId, boardId, type: "moved", data: JSON.stringify({ from: "a", to: "b", fromId: from, toId: to }), createdAt: at },
  });
}

const archivedAt = async (id: string) => (await db.taskCard.findUniqueOrThrow({ where: { id } })).archivedAt;

const apiCtx = () => ({
  user: { id: userId, username: "ada", displayName: "Ada", role: "admin" },
  token: { id: "t", name: "test", scopes: "write", expiresAt: null },
});

describe("archive and restore", () => {
  it("archives a card, keeps its row and column, and records the history once", async () => {
    const id = await card(done, 1);
    const first = await archiveCard(id, userId);
    expect(first).toMatchObject({ changed: true, boardId, columnId: done, columnName: "Done" });
    expect(await archivedAt(id)).not.toBeNull();
    const again = await archiveCard(id, userId);
    expect(again.changed).toBe(false);
    const types = (await db.cardActivity.findMany({ where: { cardId: id }, orderBy: { createdAt: "asc" } })).map((a) => a.type);
    expect(types.filter((t) => t === "archived")).toHaveLength(1);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id } })).columnId).toBe(done);
  });

  it("restores into the same column and place, moving the cards below it down", async () => {
    const a = await card(done, 1, "A", 0);
    const b = await card(done, 1, "B", 1);
    const c = await card(done, 1, "C", 2);
    await archiveCard(b, userId);
    // The board renumbers its live cards on the next move.
    await db.taskCard.update({ where: { id: c }, data: { position: 1 } });
    const restored = await unarchiveCard(b, userId);
    expect(restored.changed).toBe(true);
    const order = await db.taskCard.findMany({ where: { columnId: done, archivedAt: null }, orderBy: { position: "asc" } });
    expect(order.map((x) => x.title)).toEqual(["A", "B", "C"]);
    expect((await unarchiveCard(b, userId)).changed).toBe(false);
    void a;
    const last = await db.cardActivity.findFirstOrThrow({ where: { cardId: b, type: "unarchived" } });
    expect(JSON.parse(last.data)).toEqual({ column: "Done", columnId: done });
  });

  it("can not archive a card in the trash, and a trashed archived card comes back archived", async () => {
    const id = await card(done, 1);
    await archiveCard(id, userId);
    const trashId = await trashCard(id, userId);
    await expect(archiveCard(id, userId)).rejects.toMatchObject({ code: "notFound" });
    const item = await db.trashItem.findUniqueOrThrow({ where: { id: trashId } });
    expect(JSON.parse(item.payload).archivedAt).not.toBeNull();
    await restoreTrashItem(item);
    expect(await archivedAt(id)).not.toBeNull();
    // A live card's snapshot restores live.
    const live = await card(todo, 1, "Live");
    const liveTrash = await trashCard(live, userId);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: liveTrash } }));
    expect(await archivedAt(live)).toBeNull();
  });

  it("keeps the board setting in the board trash snapshot", async () => {
    await db.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: 21 } });
    const { trashBoard } = await import("@/server/trash");
    const id = await trashBoard(boardId, userId);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id } }));
    expect((await db.board.findUniqueOrThrow({ where: { id: boardId } })).autoArchiveAfterDays).toBe(21);
  });
});

describe("auto-archive job", () => {
  it("does nothing while the setting is off", async () => {
    await card(done, 90);
    expect(await runAutoArchive(NOW)).toEqual([]);
  });

  it("archives cards in the last column after N days, only there, and only once", async () => {
    await db.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: 14 } });
    const old = await card(done, 20, "Old");
    const fresh = await card(done, 13, "Fresh");
    const elsewhere = await card(doing, 60, "Still working");
    const already = await card(done, 40, "Already");
    await archiveCard(already, userId);

    const first = await runAutoArchive(NOW);
    expect(first.map((a) => a.cardId)).toEqual([old]);
    expect(await archivedAt(old)).toEqual(NOW);
    expect(await archivedAt(fresh)).toBeNull();
    expect(await archivedAt(elsewhere)).toBeNull();
    const entry = await db.cardActivity.findFirstOrThrow({ where: { cardId: old, type: "archived" } });
    expect(entry.actorId).toBeNull();
    expect(JSON.parse(entry.data)).toEqual({ column: "Done", columnId: done, auto: true, days: 14 });

    // Idempotent: a second run (or another instance) archives nothing new.
    expect(await runAutoArchive(NOW)).toEqual([]);
    expect(await db.cardActivity.count({ where: { cardId: old, type: "archived" } })).toBe(1);
    // A day later the fresh card is due too.
    expect((await runAutoArchive(new Date(NOW.getTime() + DAY))).map((a) => a.cardId)).toEqual([fresh]);
  });

  it("starts the timer again when a card re-enters the last column or is restored", async () => {
    await db.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: 7 } });
    const back = await card(done, 30, "Came back");
    await move(back, done, doing, 20);
    await move(back, doing, done, 3);
    const restored = await card(done, 30, "Restored");
    await archiveCard(restored, userId);
    await unarchiveCard(restored, userId);
    expect(await runAutoArchive(NOW)).toEqual([]);
    expect((await runAutoArchive(new Date(NOW.getTime() + 5 * DAY))).map((a) => a.cardId)).toEqual([back]);
  });

  it("follows the current last column and skips archived boards", async () => {
    await db.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: 7 } });
    const inDone = await card(done, 30, "In done");
    // A new column at the end becomes the last one: Done is now a work column.
    const shipped = await db.boardColumn.create({ data: { boardId, name: "Shipped", position: 3 } });
    expect(await runAutoArchive(NOW)).toEqual([]);
    await move(inDone, done, shipped.id, 10);
    await db.board.update({ where: { id: boardId }, data: { archived: true } });
    expect(await runAutoArchive(NOW)).toEqual([]);
    await db.board.update({ where: { id: boardId }, data: { archived: false } });
    expect((await runAutoArchive(NOW)).map((a) => a.cardId)).toEqual([inDone]);
  });

  it("sends card.archived webhooks from the job", async () => {
    await db.board.update({ where: { id: boardId }, data: { autoArchiveAfterDays: 7 } });
    const id = await card(done, 9);
    expect(await runAutoArchiveJob(NOW, db)).toBe(1);
    expect(holder.events).toEqual([{ boardId, event: "card.archived", cardId: id, extra: { reason: "autoArchive", days: 7 } }]);
  });
});

describe("archived cards leave the board counts", () => {
  it("counts only live cards on the board tile", async () => {
    const yesterday = new Date(NOW.getTime() - 2 * DAY);
    await card(todo, 1, "Open");
    const lateOpen = await card(doing, 1, "Late");
    await db.taskCard.update({ where: { id: lateOpen }, data: { deadline: yesterday } });
    const lateArchived = await card(doing, 1, "Late but archived");
    await db.taskCard.update({ where: { id: lateArchived }, data: { deadline: yesterday } });
    await archiveCard(lateArchived, userId);
    await card(done, 1, "Done");
    await archiveCard(await card(done, 1, "Done and archived"), userId);
    const columns = await db.boardColumn.findMany({ where: { boardId }, orderBy: { position: "desc" }, select: { id: true } });
    const counts = await boardTileCounts([{ id: boardId, columns }], NOW, db);
    expect(counts.get(boardId)).toEqual({ open: 2, overdue: 1, done: 1, total: 3 });
  });
});

describe("REST API", () => {
  it("lists cards on the board by default, archived ones with a filter, and reads one by id", async () => {
    const live = await card(todo, 1, "Live");
    const gone = await card(done, 1, "Gone");
    await archiveCard(gone, userId);
    const page = { skip: 0, take: 50 };
    const ids = async (query: string) => (await listCards(apiCtx(), boardId, new URLSearchParams(query), page)).map((c) => c.id);
    expect(await ids("")).toEqual([live]);
    expect(await ids("archived=false")).toEqual([live]);
    expect(await ids("archived=true")).toEqual([gone]);
    expect(await ids("archived=all")).toEqual([live, gone]);
    await expect(ids("archived=yes")).rejects.toThrow();
    const one = await getCard(apiCtx(), gone);
    expect(one.archived).toBe(true);
    expect(one.archivedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("archives and restores with PATCH, and refuses to move an archived card", async () => {
    const id = await card(done, 1);
    const archived = await updateCard(apiCtx(), id, { archived: true });
    expect(archived.archived).toBe(true);
    await expect(updateCard(apiCtx(), id, { columnId: todo })).rejects.toMatchObject({ status: 409, code: "card_archived" });
    const back = await updateCard(apiCtx(), id, { archived: false, columnId: todo });
    expect(back).toMatchObject({ archived: false, archivedAt: null, columnId: todo });
    expect(holder.events.map((e) => e.event)).toEqual(["card.archived", "card.unarchived", "card.moved"]);
  });
});

describe("search", () => {
  it("still finds archived cards and marks them", async () => {
    await card(todo, 1, "Quarterly report draft");
    const gone = await card(done, 1, "Quarterly report final");
    await archiveCard(gone, userId);
    const res = await searchAction("quarterly");
    expect(res.ok).toBe(true);
    const hits = res.ok ? res.data.cards : [];
    expect(hits.map((h) => [h.title, h.archived]).sort()).toEqual([
      ["Quarterly report draft", false],
      ["Quarterly report final", true],
    ]);
  });
});

describe("export and import", () => {
  it("exports archived cards marked, and imports them back archived", async () => {
    await card(todo, 1, "Live");
    const gone = await card(done, 1, "Gone");
    await archiveCard(gone, userId);
    const data = await exportBoard(boardId);
    const cards = data!.boards[0].columns.flatMap((c) => c.cards ?? []);
    expect(cards.find((c) => c.title === "Gone")?.archivedAt).toMatch(/^\d{4}-/);
    expect(cards.find((c) => c.title === "Live")?.archivedAt).toBeNull();
    const csv = boardCardsCsv(data!).split("\r\n");
    expect(csv[0].endsWith(",archived,estimate_minutes,spent_minutes")).toBe(true);
    expect(csv.find((l) => l.startsWith("Gone"))).toMatch(/,\d{4}-\d{2}-\d{2},,$/);

    const [copy] = await importBoards([exportBoardSchema.parse({ ...data!.boards[0], name: "Copy" })], { id: userId, username: "ada" }, (n) => n);
    const imported = await db.taskCard.findMany({ where: { column: { boardId: copy.boardId } }, orderBy: { title: "asc" } });
    expect(imported.map((c) => [c.title, c.archivedAt !== null])).toEqual([
      ["Gone", true],
      ["Live", false],
    ]);
  });
});
