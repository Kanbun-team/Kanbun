import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";
import { parseCsv } from "@/lib/csv";
import { guessMapping, planCsvImport } from "@/lib/transfer/csv-import";
import { kanbunExportSchema } from "@/lib/transfer/format";

// Time tracking (Phase 9 item 6, docs/TIME_TRACKING.md): who may set the
// estimate, log time, run the timer and delete entries (server actions and
// REST API), the one-timer-per-person rule and its edge cases, card history,
// webhooks, the trash and share links. Real SQLite, a fake session per call.

type SessionUser = { id: string; username: string; displayName: string; role: string };
const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; displayName: string; role: string },
  events: [] as { event: string; cardId?: string; extra?: Record<string, unknown> }[],
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("@/lib/db-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-provider")>()),
  dbProvider: () => "sqlite",
  isPostgres: () => false,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/auth", async () => {
  const { ActionError } = await import("@/lib/action-result");
  const current = () => {
    if (!holder.user) throw new ActionError("unauthorized");
    return holder.user;
  };
  return {
    auth: async () => (holder.user ? { user: holder.user } : null),
    requireUser: async () => current(),
    requirePageUser: async () => current(),
  };
});
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => "en" }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: (_boardId: string, event: string, input: { cardId?: string; extra?: Record<string, unknown> }) => {
    holder.events.push({ event, cardId: input.cardId, extra: input.extra });
  },
}));

const actions = await import("@/server/time-tracking-actions");
const tracking = await import("@/server/time-tracking");
const { generateToken, hashToken, tokenPrefix } = await import("@/lib/api-tokens");
const entriesRoute = await import("@/app/api/v1/cards/[cardId]/time-entries/route");
const entryRoute = await import("@/app/api/v1/time-entries/[entryId]/route");
const cardRoute = await import("@/app/api/v1/cards/[cardId]/route");
const boardCardsRoute = await import("@/app/api/v1/boards/[boardId]/cards/route");
const { trashCard, restoreTrashItem } = await import("@/server/trash");
const { loadSharedBoard } = await import("@/server/share-links");
const { boardCardsCsv, exportBoard } = await import("@/server/transfer/export");
const { importBoards, writeCsvPlan } = await import("@/server/transfer/import");

let db: PrismaClient;
let cleanup: () => Promise<void>;

type Who = "owner" | "member" | "observer" | "guest" | "guestObserver" | "admin" | "outsider";
const WHO: Who[] = ["owner", "member", "observer", "guest", "guestObserver", "admin", "outsider"];
const users = {} as Record<Who, SessionUser>;
const tokens = {} as Record<Who, string>;
let readToken: string;

let boardId: string;
let todo: string;
let cardId: string;
let otherCardId: string;

function as(who: Who) {
  holder.user = users[who];
}

type RouteHandler<P> = (req: NextRequest, route: { params: Promise<P> }) => Promise<Response>;

async function call<P>(handler: RouteHandler<P>, method: string, url: string, params: P, token: string, json?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  let body: string | undefined;
  if (json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(json);
  }
  return handler(new NextRequest(`http://localhost/api/v1${url}`, { method, headers, body }), { params: Promise.resolve(params) });
}

async function entries(card = cardId) {
  return db.taskTimeEntry.findMany({ where: { cardId: card }, orderBy: { createdAt: "asc" } });
}

async function history(card = cardId) {
  const rows = await db.cardActivity.findMany({ where: { cardId: card }, orderBy: { createdAt: "asc" } });
  return rows.map((r) => ({ type: r.type, data: JSON.parse(r.data) as Record<string, unknown> }));
}

/** Logs `minutes` by hand as `who` and returns the entry id. */
async function log(who: Who, minutes: number, card = cardId): Promise<string> {
  as(who);
  expect(await actions.addTimeEntryAction({ cardId: card, minutes })).toEqual({ ok: true, data: undefined });
  const entry = await db.taskTimeEntry.findFirstOrThrow({ where: { cardId: card, userId: users[who].id }, orderBy: { createdAt: "desc" } });
  return entry.id;
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  process.env.API_RATE_LIMIT = "100000";
  const roles: Record<Who, string> = {
    owner: "member",
    member: "member",
    observer: "member",
    guest: "guest",
    guestObserver: "guest",
    admin: "admin",
    outsider: "member",
  };
  for (const who of WHO) {
    const u = await db.user.create({ data: { username: who.toLowerCase(), passwordHash: "x", displayName: who, role: roles[who] } });
    users[who] = { id: u.id, username: u.username, displayName: who, role: roles[who] };
    const raw = generateToken();
    await db.apiToken.create({ data: { userId: u.id, name: "w", tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes: "write" } });
    tokens[who] = raw;
  }
  readToken = generateToken();
  await db.apiToken.create({
    data: { userId: users.member.id, name: "r", tokenHash: hashToken(readToken), prefix: tokenPrefix(readToken), scopes: "read" },
  });
}, 60_000);

afterAll(async () => {
  delete process.env.API_RATE_LIMIT;
  await cleanup();
});

beforeEach(async () => {
  holder.user = null;
  holder.events = [];
  await db.board.deleteMany();
  await db.trashItem.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Client work",
      members: {
        create: [
          { userId: users.owner.id, role: "owner" },
          { userId: users.member.id, role: "member" },
          { userId: users.observer.id, role: "observer" },
          // A guest is never an owner, even with an owner row.
          { userId: users.guest.id, role: "owner" },
          { userId: users.guestObserver.id, role: "observer" },
        ],
      },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  boardId = board.id;
  todo = board.columns[0].id;
  cardId = (await db.taskCard.create({ data: { columnId: todo, title: "Landing page", position: 0 } })).id;
  otherCardId = (await db.taskCard.create({ data: { columnId: todo, title: "Pricing page", position: 1 } })).id;
});

describe("roles", () => {
  it("lets everyone who can edit the card set the estimate, log time and run the timer; nobody else", async () => {
    const editors: Who[] = ["owner", "member", "guest", "admin"];
    for (const who of WHO) {
      as(who);
      const expected = editors.includes(who) ? { ok: true } : { ok: false, error: "forbidden" };
      expect([who, await actions.setCardEstimateAction({ cardId, minutes: 60 })]).toMatchObject([who, expected]);
      expect([who, await actions.addTimeEntryAction({ cardId, minutes: 15 })]).toMatchObject([who, expected]);
      expect([who, await actions.startTimerAction(cardId)]).toMatchObject([who, expected]);
    }
    const rows = await entries();
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set(editors.map((w) => users[w].id)));
  });

  it("lets you delete your own entries, and board owners and admins any entry", async () => {
    const byMember = await log("member", 30);
    const byGuest = await log("guest", 20);
    const byOwner = await log("owner", 10);

    // Observers, outsiders and other members (guests included) cannot.
    for (const who of ["observer", "guestObserver", "outsider", "guest"] as Who[]) {
      as(who);
      expect([who, await actions.deleteTimeEntryAction(byMember)]).toEqual([who, { ok: false, error: "forbidden" }]);
    }
    as("member");
    expect(await actions.deleteTimeEntryAction(byOwner)).toEqual({ ok: false, error: "forbidden" });
    // The guest's owner row gives no owner rights.
    as("guest");
    expect(await actions.deleteTimeEntryAction(byOwner)).toEqual({ ok: false, error: "forbidden" });
    expect(await actions.deleteTimeEntryAction(byGuest)).toEqual({ ok: true, data: undefined });

    as("owner");
    expect(await actions.deleteTimeEntryAction(byMember)).toEqual({ ok: true, data: undefined });
    as("admin");
    expect(await actions.deleteTimeEntryAction(byOwner)).toEqual({ ok: true, data: undefined });
    expect(await entries()).toEqual([]);
    expect(await actions.deleteTimeEntryAction("missing")).toEqual({ ok: false, error: "notFound" });
  });

  it("validates estimates and entries", async () => {
    as("member");
    for (const minutes of [0, -5, 1.5, 10_000 * 60 + 1]) {
      expect(await actions.setCardEstimateAction({ cardId, minutes })).toEqual({ ok: false, error: "invalid" });
    }
    for (const minutes of [0, 24 * 60 + 1, 2.5]) {
      expect(await actions.addTimeEntryAction({ cardId, minutes })).toEqual({ ok: false, error: "invalid" });
    }
    expect(await actions.addTimeEntryAction({ cardId, minutes: 30, date: "2026-13-45" })).toEqual({ ok: false, error: "invalid" });
    expect(await actions.addTimeEntryAction({ cardId, minutes: 30, date: "2999-01-01" })).toEqual({ ok: false, error: "invalid" });
    expect(await actions.addTimeEntryAction({ cardId: "missing", minutes: 30 })).toEqual({ ok: false, error: "notFound" });
    expect(await entries()).toEqual([]);
  });
});

describe("estimate and entries", () => {
  it("records the estimate, entries and deletions in the card history and as webhooks", async () => {
    as("member");
    await actions.setCardEstimateAction({ cardId, minutes: 240 });
    // The same estimate again changes nothing.
    await actions.setCardEstimateAction({ cardId, minutes: 240 });
    await actions.addTimeEntryAction({ cardId, minutes: 90, date: "2026-12-01", note: "  Wireframes \n v2  " });
    const entry = (await entries())[0];
    expect(entry).toMatchObject({ minutes: 90, note: "Wireframes v2", userId: users.member.id });
    expect(entry.startedAt.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(entry.endedAt!.getTime() - entry.startedAt.getTime()).toBe(90 * 60_000);
    as("owner");
    await actions.deleteTimeEntryAction(entry.id);
    await actions.setCardEstimateAction({ cardId, minutes: null });

    expect(await history()).toEqual([
      { type: "estimate", data: { to: 240 } },
      { type: "timeLogged", data: { minutes: 90 } },
      { type: "timeRemoved", data: { minutes: 90, name: "member" } },
      { type: "estimate", data: { to: null } },
    ]);
    expect(holder.events.map((e) => [e.event, e.extra?.changes])).toEqual([
      ["card.updated", ["estimateMinutes"]],
      ["card.updated", ["timeEntries"]],
      ["card.updated", ["timeEntries"]],
      ["card.updated", ["estimateMinutes"]],
    ]);
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cardId } })).estimateMinutes).toBeNull();
  });
});

describe("timer", () => {
  it("keeps one running timer per person: starting a new one stops the old one and logs its time", async () => {
    as("member");
    expect(await actions.startTimerAction(cardId)).toEqual({ ok: true, data: { stoppedCardIds: [] } });
    // Twenty minutes pass.
    await db.taskTimeEntry.updateMany({ where: { cardId }, data: { startedAt: new Date(Date.now() - 20 * 60_000) } });
    expect(await actions.startTimerAction(otherCardId)).toEqual({ ok: true, data: { stoppedCardIds: [cardId] } });

    const [first] = await entries(cardId);
    expect(first).toMatchObject({ minutes: 20 });
    expect(first.endedAt).not.toBeNull();
    const [second] = await entries(otherCardId);
    expect(second).toMatchObject({ endedAt: null, minutes: 0 });
    expect(await history(cardId)).toEqual([{ type: "timeLogged", data: { minutes: 20, timer: true } }]);

    // Other people's timers are their own.
    as("owner");
    await actions.startTimerAction(cardId);
    expect(await db.taskTimeEntry.count({ where: { endedAt: null } })).toBe(2);
    expect((await tracking.runningTimer(users.member.id))?.cardId).toBe(otherCardId);
  });

  it("does nothing when the timer already runs on the card, and stopping with none running is fine", async () => {
    as("member");
    await actions.startTimerAction(cardId);
    const before = await entries();
    expect(await actions.startTimerAction(cardId)).toEqual({ ok: true, data: { stoppedCardIds: [] } });
    expect(await entries()).toEqual(before);

    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: true, data: { minutes: 1 } });
    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: true, data: { minutes: 0 } });
    expect(await tracking.runningTimer(users.member.id)).toBeNull();
  });

  it("logs at least a minute and at most a day", async () => {
    as("member");
    const card = (await tracking.loadTimeCard(cardId))!;
    const start = new Date("2026-12-07T09:00:00Z");
    await tracking.startTimer(card, { id: users.member.id }, start);
    await tracking.stopTimer({ id: users.member.id }, new Date(start.getTime() + 10_000));
    await tracking.startTimer(card, { id: users.member.id }, start);
    // Left running over the weekend.
    await tracking.stopTimer({ id: users.member.id }, new Date(start.getTime() + 3 * 24 * 3600_000));
    const rows = await entries();
    expect(rows.map((r) => r.minutes)).toEqual([1, 24 * 60]);
    expect(rows[1].endedAt!.getTime() - rows[1].startedAt.getTime()).toBe(24 * 3600_000);
  });

  it("stops every running timer even after a race left two, and never counts one twice", async () => {
    const start = new Date(Date.now() - 30 * 60_000);
    await db.taskTimeEntry.createMany({
      data: [
        { cardId, userId: users.member.id, startedAt: start },
        { cardId: otherCardId, userId: users.member.id, startedAt: start },
      ],
    });
    as("member");
    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: true, data: { minutes: 60 } });
    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: true, data: { minutes: 0 } });
    expect((await history(cardId)).length + (await history(otherCardId)).length).toBe(2);
  });

  it("lets someone made an observer stop their own timer, but not start one", async () => {
    as("member");
    await actions.startTimerAction(cardId);
    await db.boardMember.update({ where: { boardId_userId: { boardId, userId: users.member.id } }, data: { role: "observer" } });
    expect(await actions.startTimerAction(otherCardId)).toEqual({ ok: false, error: "forbidden" });
    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: true, data: { minutes: 1 } });
    as("outsider");
    expect(await actions.stopTimerAction(cardId)).toEqual({ ok: false, error: "forbidden" });
  });

  it("deletes a running timer without a history entry", async () => {
    as("member");
    await actions.startTimerAction(cardId);
    const [running] = await entries();
    expect(await actions.deleteTimeEntryAction(running.id)).toEqual({ ok: true, data: undefined });
    expect(await history()).toEqual([]);
    expect(await tracking.runningTimer(users.member.id)).toBeNull();
  });
});

describe("totals", () => {
  it("adds up finished entries per card and leaves out cards without time or estimate", async () => {
    await log("member", 30);
    await log("owner", 45);
    as("member");
    await actions.startTimerAction(cardId); // running: not counted yet
    await db.taskCard.update({ where: { id: otherCardId }, data: { estimateMinutes: 120 } });
    const third = (await db.taskCard.create({ data: { columnId: todo, title: "Nothing", position: 2 } })).id;
    const times = await tracking.boardCardTimes(
      boardId,
      new Map([
        [cardId, null],
        [otherCardId, 120],
        [third, null],
      ])
    );
    expect(Object.fromEntries(times)).toEqual({
      [cardId]: { spent: 75, estimate: null },
      [otherCardId]: { spent: 0, estimate: 120 },
    });
    expect(await tracking.cardSpentMinutes(cardId)).toBe(75);
  });

  it("shows totals on share links, without who logged them", async () => {
    await log("member", 50);
    await db.taskCard.update({ where: { id: cardId }, data: { estimateMinutes: 60 } });
    const board = await loadSharedBoard(boardId, "Team member");
    const card = board!.columns[0].cards.find((c) => c.id === cardId)!;
    expect(card.time).toEqual({ spent: 50, estimate: 60 });
    expect(board!.columns[0].cards.find((c) => c.id === otherCardId)!.time).toBeUndefined();
    expect(JSON.stringify(board)).not.toContain(users.member.id);
  });
});

describe("trash", () => {
  it("brings the estimate and the entries back with a restored card", async () => {
    await log("member", 30);
    await db.taskCard.update({ where: { id: cardId }, data: { estimateMinutes: 90 } });
    const trashed = await trashCard(cardId, users.owner.id);
    expect(await db.taskTimeEntry.count()).toBe(0);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: trashed } }));
    expect((await db.taskCard.findUniqueOrThrow({ where: { id: cardId } })).estimateMinutes).toBe(90);
    expect(await entries()).toMatchObject([{ minutes: 30, userId: users.member.id }]);
  });
});

describe("REST API", () => {
  it("reads and writes the estimate on the card", async () => {
    let res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens.member, { estimateMinutes: 150 });
    expect(res.status).toBe(200);
    expect((await res.json()).estimateMinutes).toBe(150);
    res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens.member, { estimateMinutes: 0 });
    expect(res.status).toBe(422);
    res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens.observer, { estimateMinutes: 10 });
    expect(res.status).toBe(403);
    res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens.owner, { estimateMinutes: null });
    expect((await res.json()).estimateMinutes).toBeNull();
    expect((await history()).map((h) => h.data)).toEqual([{ to: 150 }, { to: null }]);

    res = await call(boardCardsRoute.POST, "POST", `/boards/${boardId}/cards`, { boardId }, tokens.member, {
      columnId: todo,
      title: "Estimated",
      estimateMinutes: 30,
    });
    expect(res.status).toBe(201);
    expect((await res.json()).estimateMinutes).toBe(30);
  });

  it("lists, creates and deletes time entries with the same rules as the panel", async () => {
    const url = `/cards/${cardId}/time-entries`;
    let res = await call(entriesRoute.POST, "POST", url, { cardId }, tokens.member, { minutes: 45, note: "Review" });
    expect(res.status).toBe(201);
    const created = await res.json();
    expect(created).toMatchObject({
      cardId,
      boardId,
      minutes: 45,
      note: "Review",
      running: false,
      user: { id: users.member.id, username: "member" },
    });

    res = await call(entriesRoute.POST, "POST", url, { cardId }, tokens.guest, {
      minutes: 30,
      startedAt: "2026-12-01T09:00:00+01:00",
    });
    expect(res.status).toBe(201);
    expect((await res.json()).startedAt).toBe("2026-12-01T08:00:00.000Z");

    for (const [body, status] of [
      [{ minutes: 0 }, 422],
      [{ minutes: 24 * 60 + 1 }, 422],
      [{ minutes: 30, startedAt: "yesterday" }, 422],
      [{ minutes: 30, startedAt: new Date(Date.now() + 3600_000).toISOString() }, 422],
    ] as const) {
      res = await call(entriesRoute.POST, "POST", url, { cardId }, tokens.member, body);
      expect([body, res.status]).toEqual([body, status]);
    }
    for (const who of ["observer", "guestObserver", "outsider"] as Who[]) {
      res = await call(entriesRoute.POST, "POST", url, { cardId }, tokens[who], { minutes: 5 });
      expect([who, res.status]).toEqual([who, 403]);
    }
    res = await call(entriesRoute.POST, "POST", url, { cardId }, readToken, { minutes: 5 });
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("insufficient_scope");

    await db.taskCard.update({ where: { id: cardId }, data: { estimateMinutes: 60 } });
    res = await call(entriesRoute.GET, "GET", url, { cardId }, tokens.observer);
    expect(res.status).toBe(200);
    const list = await res.json();
    expect(list).toMatchObject({ spentMinutes: 75, estimateMinutes: 60 });
    expect(list.data.map((e: { minutes: number }) => e.minutes)).toEqual([45, 30]);
    res = await call(entriesRoute.GET, "GET", url, { cardId }, tokens.outsider);
    expect(res.status).toBe(403);
    res = await call(entriesRoute.GET, "GET", `/cards/missing/time-entries`, { cardId: "missing" }, tokens.member);
    expect(res.status).toBe(404);

    const del = (id: string, who: Who) => call(entryRoute.DELETE, "DELETE", `/time-entries/${id}`, { entryId: id }, tokens[who]);
    expect((await del(created.id, "guest")).status).toBe(403);
    expect((await del(created.id, "observer")).status).toBe(403);
    expect((await del(created.id, "owner")).status).toBe(204);
    expect((await del(created.id, "owner")).status).toBe(404);
    expect(await db.taskTimeEntry.count({ where: { cardId } })).toBe(1);
  });
});

describe("board summary and exports", () => {
  /** An estimate and three entries on two cards, one of them archived, and a running timer. */
  async function seedTime() {
    await db.taskCard.update({ where: { id: cardId }, data: { estimateMinutes: 60 } });
    await db.taskCard.update({ where: { id: otherCardId }, data: { archivedAt: new Date() } });
    const at = new Date("2026-12-01T08:00:00.000Z");
    const entry = (card: string, userId: string | null, minutes: number, note: string | null = null) => ({
      cardId: card,
      userId,
      startedAt: at,
      endedAt: new Date(at.getTime() + minutes * 60_000),
      minutes,
      note,
    });
    await db.taskTimeEntry.createMany({
      data: [
        entry(cardId, users.member.id, 90, "Wireframes"),
        entry(cardId, null, 15),
        entry(otherCardId, users.owner.id, 30),
        { cardId, userId: users.owner.id, startedAt: at },
      ],
    });
  }

  it("totals the board by column and person, archived cards too, without running timers", async () => {
    await seedTime();
    const summary = await tracking.boardTimeSummary(boardId);
    expect(summary).toMatchObject({ spent: 135, estimate: 60, cards: 2, over: 1 });
    expect([...summary.byColumn]).toEqual([[todo, { spent: 135, estimate: 60 }]]);
    expect(summary.byPerson.map((p) => [p.name, p.spent])).toEqual([
      ["member", 90],
      ["owner", 30],
      [null, 15],
    ]);
  });

  it("keeps estimates and finished entries through a JSON export and import", async () => {
    await seedTime();
    const exported = (await exportBoard(boardId))!;
    const file = kanbunExportSchema.parse(JSON.parse(JSON.stringify(exported)));
    const cards = file.boards[0].columns[0].cards;
    expect(cards[0].estimateMinutes).toBe(60);
    expect(cards[0].timeEntries?.map((e) => [e.user, e.minutes, e.note])).toEqual(
      expect.arrayContaining([
        ["member", 90, "Wireframes"],
        [null, 15, null],
      ])
    );
    expect(cards[0].timeEntries).toHaveLength(2);

    // A person who is not a user here: the importer logs it, naming them.
    cards[1].timeEntries![0].user = "stranger";
    const originallyBy = (name: string, date: string) => `Originally by ${name} on ${date}`;
    const [copy] = await importBoards(file.boards, { id: users.admin.id, username: "admin" }, originallyBy);
    const imported = await db.taskCard.findMany({
      where: { column: { boardId: copy.boardId } },
      orderBy: { position: "asc" },
      include: { timeEntries: { orderBy: { minutes: "asc" } } },
    });
    expect(imported.map((c) => c.estimateMinutes)).toEqual([60, null]);
    expect(imported[0].timeEntries.map((e) => [e.userId, e.minutes, e.note])).toEqual([
      [null, 15, null],
      [users.member.id, 90, "Wireframes"],
    ]);
    expect(imported[1].timeEntries.map((e) => [e.userId, e.minutes, e.note])).toEqual([
      [users.admin.id, 30, "Originally by stranger on 2026-12-01"],
    ]);
    expect(imported[0].timeEntries.every((e) => e.endedAt !== null)).toBe(true);
  });

  it("writes minutes to CSV and reads them back", async () => {
    await seedTime();
    // A custom field with a name the time columns could be confused with.
    await db.boardCustomField.create({ data: { boardId, name: "Time spent", type: "text", position: 0 } });
    const [headers, ...rows] = parseCsv(boardCardsCsv((await exportBoard(boardId))!));
    expect(headers.slice(10)).toEqual(["estimate_minutes", "spent_minutes", "Time spent"]);
    expect(rows.map((r) => r.slice(10, 12))).toEqual([
      ["60", "105"],
      ["", "30"],
    ]);

    const mapping = guessMapping(headers, ["Time spent"]);
    expect([mapping.estimate, mapping.spent]).toEqual([10, 11]);
    const plan = planCsvImport(rows, mapping, { columns: ["To do"], tags: [], members: [] });
    await db.board.update({ where: { id: boardId }, data: { columns: { create: { name: "Imported", position: 2 } } } });
    await writeCsvPlan(boardId, { ...plan, cards: plan.cards.map((c) => ({ ...c, column: "Imported" })) }, users.owner, "Imported from CSV");
    const imported = await db.taskCard.findMany({
      where: { column: { boardId, name: "Imported" } },
      orderBy: { position: "asc" },
      include: { timeEntries: true },
    });
    expect(imported.map((c) => [c.estimateMinutes, c.timeEntries.map((e) => [e.userId, e.minutes, e.note])])).toEqual([
      [60, [[users.owner.id, 105, "Imported from CSV"]]],
      [null, [[users.owner.id, 30, "Imported from CSV"]]],
    ]);
  });
});
