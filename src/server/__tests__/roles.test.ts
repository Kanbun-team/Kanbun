import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// Observer and guest roles (Phase 8 item 4, docs/ROLES.md): the permission
// matrix for owner, member, observer, guest and admin on server actions and
// REST API routes, and guest isolation in board lists, search, calendar feeds
// and notifications. Real SQLite, a fake session per call.

type SessionUser = { id: string; username: string; displayName: string; role: string };
const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; displayName: string; role: string },
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
// createTestDb() is always SQLite, whatever DATABASE_URL says.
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
    requireRole: async (role: string) => {
      const u = current();
      if (u.role !== role) throw new ActionError("forbidden");
      return u;
    },
    refreshSession: async () => {},
  };
});
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => "en" }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: () => {},
}));

const tasks = await import("@/server/tasks-actions");
const { archiveCardAction } = await import("@/server/archive-actions");
const { toggleCardWatchAction } = await import("@/server/watch-actions");
const { setBoardPinAction } = await import("@/server/board-pins-actions");
const { createSavedFilterAction } = await import("@/server/saved-filter-actions");
const { searchAction } = await import("@/server/search-actions");
const { adminCreateUserAction, adminUpdateUserAction } = await import("@/server/actions");
const { resolveBoardAccess, canSeeUser } = await import("@/server/board-access");
const { issueFeed, renderFeed } = await import("@/server/calendar-feeds");
const { notify } = await import("@/lib/notifications");
const { generateToken, hashToken, tokenPrefix } = await import("@/lib/api-tokens");
const boardsRoute = await import("@/app/api/v1/boards/route");
const boardRoute = await import("@/app/api/v1/boards/[boardId]/route");
const boardCardsRoute = await import("@/app/api/v1/boards/[boardId]/cards/route");
const cardRoute = await import("@/app/api/v1/cards/[cardId]/route");
const commentsRoute = await import("@/app/api/v1/cards/[cardId]/comments/route");
const checklistRoute = await import("@/app/api/v1/cards/[cardId]/checklist/route");
const columnsRoute = await import("@/app/api/v1/boards/[boardId]/columns/route");
const searchRoute = await import("@/app/api/v1/search/route");

let db: PrismaClient;
let cleanup: () => Promise<void>;

type Who = "owner" | "member" | "observer" | "guest" | "guestObserver" | "admin" | "outsider";
const users = {} as Record<Who, SessionUser>;
const tokens = {} as Record<Who, { read: string; write: string }>;

let boardId: string;
let todo: string;
let done: string;
let cardId: string;
let otherBoardId: string;

function as(who: Who) {
  holder.user = users[who];
}

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

async function makeToken(userId: string, scopes: "read" | "write"): Promise<string> {
  const raw = generateToken();
  await db.apiToken.create({ data: { userId, name: scopes, tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes } });
  return raw;
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  process.env.API_RATE_LIMIT = "100000";
  const people: [Who, string][] = [
    ["owner", "member"],
    ["member", "member"],
    ["observer", "member"],
    ["guest", "guest"],
    ["guestObserver", "guest"],
    ["admin", "admin"],
    ["outsider", "member"],
  ];
  for (const [who, role] of people) {
    const u = await db.user.create({ data: { username: who.toLowerCase(), passwordHash: "x", displayName: who, role } });
    users[who] = { id: u.id, username: u.username, displayName: who, role };
    tokens[who] = { read: await makeToken(u.id, "read"), write: await makeToken(u.id, "write") };
  }
}, 60_000);

afterAll(async () => {
  delete process.env.API_RATE_LIMIT;
  await cleanup();
});

beforeEach(async () => {
  holder.user = null;
  await db.board.deleteMany();
  await db.auditLog.deleteMany();
  await db.notification.deleteMany();
  await db.calendarFeed.deleteMany();
  // Undo role changes made by a test.
  for (const who of Object.keys(users) as Who[]) {
    await db.user.update({ where: { id: users[who].id }, data: { role: users[who].role } });
  }
  const board = await db.board.create({
    data: {
      name: "Client portal",
      members: {
        create: [
          { userId: users.owner.id, role: "owner" },
          { userId: users.member.id, role: "member" },
          { userId: users.observer.id, role: "observer" },
          { userId: users.guest.id, role: "member" },
          { userId: users.guestObserver.id, role: "observer" },
        ],
      },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  boardId = board.id;
  [todo, done] = board.columns.map((c) => c.id);
  cardId = (
    await db.taskCard.create({
      data: { columnId: todo, title: "Portal navigation", position: 0, deadline: new Date("2026-12-24T00:00:00.000Z") },
    })
  ).id;
  // A board the guests are not on.
  const other = await db.board.create({
    data: {
      name: "Payroll",
      members: { create: [{ userId: users.owner.id, role: "owner" }, { userId: users.outsider.id, role: "member" }] },
      columns: { create: [{ name: "Inbox", position: 0 }] },
    },
    include: { columns: true },
  });
  otherBoardId = other.id;
  await db.taskCard.create({
    data: {
      columnId: other.columns[0].id,
      title: "Salaries navigation",
      position: 0,
      deadline: new Date("2026-12-24T00:00:00.000Z"),
      assignees: { create: [{ userId: users.guest.id }] },
    },
  });
});

// ---------------------------------------------------------------------------
// Access helper
// ---------------------------------------------------------------------------

describe("resolveBoardAccess", () => {
  it("gives each role its board role and edit right", async () => {
    const expected: Record<string, [string, boolean]> = {
      owner: ["owner", true],
      member: ["member", true],
      observer: ["observer", false],
      guest: ["member", true],
      guestObserver: ["observer", false],
      admin: ["admin", true],
    };
    for (const [who, [boardRole, canEdit]] of Object.entries(expected)) {
      const a = await resolveBoardAccess(users[who as Who], boardId, "view");
      expect([who, a.boardRole, a.canEdit]).toEqual([who, boardRole, canEdit]);
    }
  });

  it("refuses edit access to observers and any access to people not on the board", async () => {
    await expect(resolveBoardAccess(users.observer, boardId)).rejects.toMatchObject({ code: "forbidden" });
    await expect(resolveBoardAccess(users.outsider, boardId, "view")).rejects.toMatchObject({ code: "forbidden" });
    await expect(resolveBoardAccess(users.guest, otherBoardId, "view")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("never treats a guest as an owner, even with an old owner row", async () => {
    await db.boardMember.update({ where: { boardId_userId: { boardId, userId: users.guest.id } }, data: { role: "owner" } });
    const a = await resolveBoardAccess(users.guest, boardId);
    expect(a.boardRole).toBe("member");
  });

  it("lets a guest see only people who share a board with them", async () => {
    expect(await canSeeUser(users.guest, users.owner.id)).toBe(true);
    expect(await canSeeUser(users.guest, users.outsider.id)).toBe(false);
    expect(await canSeeUser(users.member, users.outsider.id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Server actions
// ---------------------------------------------------------------------------

describe("server actions", () => {
  type Attempt = () => Promise<{ ok: boolean; error?: string }>;
  const editors: Who[] = ["owner", "member", "guest", "admin"];
  const readers: Who[] = ["observer", "guestObserver"];

  const writes: Record<string, Attempt> = {
    moveCard: () => tasks.moveCardAction({ cardId, toColumnId: done, position: 0 }),
    updateCard: () => tasks.updateCardAction(fd({ cardId, title: "Renamed" })),
    addCard: () => tasks.addCardAction(fd({ columnId: todo, title: "New card" })),
    addColumn: () => tasks.addColumnAction(fd({ boardId, name: "Review" })),
    addChecklistItem: () => tasks.addSubtaskAction(fd({ cardId, title: "Check" })),
    archiveCard: () => archiveCardAction(fd({ cardId })),
    deleteCard: () => tasks.deleteCardAction(fd({ cardId })),
    saveFilter: () => createSavedFilterAction({ boardId, name: "Mine", filters: { mine: true } }),
  };

  for (const [name, attempt] of Object.entries(writes)) {
    it(`${name}: owners, members, guest members and admins can; observers can not`, async () => {
      for (const who of readers) {
        as(who);
        expect([who, await attempt()]).toEqual([who, { ok: false, error: "forbidden" }]);
      }
      as("outsider");
      expect((await attempt()).ok).toBe(false);
      for (const who of editors) {
        as(who);
        const res = await attempt();
        expect([who, res.ok]).toEqual([who, true]);
        // deleteCard and archiveCard take the card away: put a fresh one back.
        if (name === "deleteCard" || name === "archiveCard") {
          cardId = (await db.taskCard.create({ data: { columnId: todo, title: "Portal navigation", position: 0 } })).id;
        }
      }
    });
  }

  it("lets observers comment, watch and pin, and delete only their own comments", async () => {
    for (const who of readers) {
      as(who);
      const comment = await tasks.addCommentAction(fd({ cardId, body: `Looks good from ${who}` }));
      expect([who, comment.ok]).toEqual([who, true]);
      expect((await toggleCardWatchAction(cardId)).ok).toBe(true);
      expect((await setBoardPinAction({ boardId, pinned: true })).ok).toBe(true);
      const id = (comment as { ok: true; data: { id: string } }).data.id;
      expect((await tasks.deleteCommentAction(fd({ commentId: id }))).ok).toBe(true);
    }
    as("member");
    const theirs = await tasks.addCommentAction(fd({ cardId, body: "By a member" }));
    as("observer");
    const id = (theirs as { ok: true; data: { id: string } }).data.id;
    expect(await tasks.deleteCommentAction(fd({ commentId: id }))).toEqual({ ok: false, error: "forbidden" });
  });

  it("keeps board settings with owners and admins", async () => {
    for (const who of ["member", "observer", "guest"] as Who[]) {
      as(who);
      expect(await tasks.updateBoardAction(fd({ boardId, name: "Renamed" }))).toEqual({ ok: false, error: "forbidden" });
      expect(await tasks.createBoardTagAction(fd({ boardId, name: "x", color: "#123456" }))).toMatchObject({ ok: false });
    }
    as("owner");
    expect((await tasks.updateBoardAction(fd({ boardId, name: "Renamed" }))).ok).toBe(true);
  });

  it("adds members and observers, and audits a guest invite as such", async () => {
    await db.boardMember.delete({ where: { boardId_userId: { boardId, userId: users.guest.id } } });
    as("owner");
    expect((await tasks.addBoardMemberAction(fd({ boardId, username: "guest", role: "observer" }))).ok).toBe(true);
    expect((await tasks.addBoardMemberAction(fd({ boardId, username: "outsider" }))).ok).toBe(true);
    const rows = await db.boardMember.findMany({ where: { boardId, userId: { in: [users.guest.id, users.outsider.id] } } });
    expect(Object.fromEntries(rows.map((r) => [r.userId, r.role]))).toEqual({
      [users.guest.id]: "observer",
      [users.outsider.id]: "member",
    });
    const log = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(log.map((l) => [l.action, JSON.parse(l.details ?? "{}")])).toEqual([
      ["board.guestInvite", { user: "guest", role: "observer" }],
      ["board.memberAdd", { user: "outsider", role: "member" }],
    ]);
    // Owners can not be added directly, and members can not invite.
    expect((await tasks.addBoardMemberAction(fd({ boardId, username: "admin", role: "owner" }))).ok).toBe(false);
    as("member");
    expect(await tasks.addBoardMemberAction(fd({ boardId, username: "admin" }))).toEqual({ ok: false, error: "forbidden" });
  });

  it("changes board roles with an audit entry, and never makes a guest an owner", async () => {
    as("owner");
    expect((await tasks.updateBoardMemberAction(fd({ boardId, userId: users.member.id, role: "observer" }))).ok).toBe(true);
    expect(await tasks.updateBoardMemberAction(fd({ boardId, userId: users.guest.id, role: "owner" }))).toEqual({
      ok: false,
      error: "guestRole",
    });
    expect((await tasks.updateBoardMemberAction(fd({ boardId, userId: users.guest.id, role: "observer" }))).ok).toBe(true);
    const log = await db.auditLog.findMany({ where: { action: "board.memberRole" }, orderBy: { createdAt: "asc" } });
    expect(log.map((l) => JSON.parse(l.details ?? "{}"))).toEqual([
      { user: "member", from: "member", to: "observer" },
      { user: "guest", from: "member", to: "observer" },
    ]);
    // The demoted member is read only now.
    as("member");
    expect(await tasks.moveCardAction({ cardId, toColumnId: done, position: 0 })).toEqual({ ok: false, error: "forbidden" });
  });

  it("keeps guests out of instance-wide actions", async () => {
    as("guest");
    expect(await tasks.createBoardAction(fd({ name: "Mine" }))).toEqual({ ok: false, error: "forbidden" });
    expect(await tasks.createBoardCategoryAction(fd({ name: "Clients" }))).toEqual({ ok: false, error: "forbidden" });
    expect(await tasks.moveBoardAction({ boardId, toCategoryId: null, position: 0 })).toEqual({ ok: false, error: "forbidden" });
    as("observer");
    expect(await tasks.moveBoardAction({ boardId, toCategoryId: null, position: 0 })).toEqual({ ok: false, error: "forbidden" });
  });

  it("lets admins mark a guest, which drops their board ownership, and audits it", async () => {
    as("admin");
    expect((await adminUpdateUserAction(fd({ userId: users.owner.id, role: "guest" }))).ok).toBe(true);
    const owned = await db.boardMember.findMany({ where: { userId: users.owner.id } });
    expect(owned.map((m) => m.role)).toEqual(["member", "member"]);
    const log = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(log.map((l) => l.action)).toEqual(["user.role", "board.memberRole", "board.memberRole"]);
    expect(JSON.parse(log[0].details ?? "{}")).toEqual({ from: "member", to: "guest" });
    // And unmark them.
    expect((await adminUpdateUserAction(fd({ userId: users.owner.id, role: "member" }))).ok).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { id: users.owner.id } })).role).toBe("member");
    // Only admins.
    as("owner");
    expect(await adminUpdateUserAction(fd({ userId: users.member.id, role: "guest" }))).toEqual({ ok: false, error: "forbidden" });
  });

  it("creates a guest account invited to one board", async () => {
    as("admin");
    const res = await adminCreateUserAction(
      fd({ username: "client", password: "secret123", role: "guest", boardId, boardRole: "observer" })
    );
    expect(res.ok).toBe(true);
    const client = await db.user.findUniqueOrThrow({ where: { username: "client" }, include: { boards: true } });
    expect(client.role).toBe("guest");
    expect(client.boards.map((b) => [b.boardId, b.role])).toEqual([[boardId, "observer"]]);
    const log = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(log.map((l) => l.action)).toEqual(["user.create", "board.guestInvite"]);
    await db.user.delete({ where: { id: client.id } });
  });
});

// ---------------------------------------------------------------------------
// Guest isolation
// ---------------------------------------------------------------------------

describe("guest isolation", () => {
  it("finds only cards and boards on the guest's own boards in search", async () => {
    as("guest");
    const res = await searchAction("navigation");
    expect(res.ok).toBe(true);
    const data = (res as { ok: true; data: { boards: { id: string }[]; cards: { title: string }[] } }).data;
    expect(data.cards.map((c) => c.title)).toEqual(["Portal navigation"]);
    const boards = await searchAction("payroll");
    expect((boards as { ok: true; data: { boards: unknown[] } }).data.boards).toEqual([]);
    as("owner");
    const all = (await searchAction("navigation")) as { ok: true; data: { cards: { title: string }[] } };
    expect(all.data.cards.map((c) => c.title).sort()).toEqual(["Portal navigation", "Salaries navigation"]);
  });

  it("keeps the guest's personal calendar feed to boards they are on", async () => {
    // Assigned on both boards, but only on the client portal as a guest.
    await db.taskCardAssignee.create({ data: { cardId, userId: users.guest.id } });
    const { urls } = await issueFeed(users.guest, null);
    const feed = await renderFeed(urls.https.split("/").pop()!.replace(/\.ics$/, ""));
    expect(feed?.body).toContain("Portal navigation");
    expect(feed?.body).not.toContain("Salaries");
    // An observer can subscribe to the board feed; nobody to a board they are not on.
    expect((await issueFeed(users.observer, boardId)).token).toBeTruthy();
    await expect(issueFeed(users.guest, otherBoardId)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("sends guests no notifications about boards they are not on", async () => {
    const event = { cardTitle: "Salaries navigation", actorId: users.owner.id, actorName: "owner" };
    await notify({ ...event, recipientId: users.guest.id, type: "assigned", boardId: otherBoardId });
    await notify({ ...event, recipientId: users.outsider.id, type: "assigned", boardId: otherBoardId });
    await notify({ ...event, recipientId: users.guest.id, type: "assigned", boardId });
    const notes = await db.notification.findMany({ select: { userId: true, boardId: true } });
    expect(notes).toEqual(
      expect.arrayContaining([
        { userId: users.outsider.id, boardId: otherBoardId },
        { userId: users.guest.id, boardId },
      ])
    );
    expect(notes).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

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

describe("REST API", () => {
  it("limits an observer's write token to reading and commenting", async () => {
    for (const who of ["observer", "guestObserver"] as Who[]) {
      const tok = tokens[who].write;
      expect((await call(boardRoute.GET, "GET", `/boards/${boardId}`, { boardId }, tok)).status).toBe(200);
      expect((await call(boardCardsRoute.GET, "GET", `/boards/${boardId}/cards`, { boardId }, tok)).status).toBe(200);
      expect((await call(cardRoute.GET, "GET", `/cards/${cardId}`, { cardId }, tok)).status).toBe(200);
      expect((await call(checklistRoute.GET, "GET", `/cards/${cardId}/checklist`, { cardId }, tok)).status).toBe(200);
      const comment = await call(commentsRoute.POST, "POST", `/cards/${cardId}/comments`, { cardId }, tok, { body: "Fine by me" });
      expect([who, comment.status]).toEqual([who, 201]);

      const denied = [
        await call(boardCardsRoute.POST, "POST", `/boards/${boardId}/cards`, { boardId }, tok, { columnId: todo, title: "Nope" }),
        await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tok, { columnId: done }),
        await call(cardRoute.DELETE, "DELETE", `/cards/${cardId}`, { cardId }, tok),
        await call(checklistRoute.POST, "POST", `/cards/${cardId}/checklist`, { cardId }, tok, { title: "Nope" }),
        await call(columnsRoute.POST, "POST", `/boards/${boardId}/columns`, { boardId }, tok, { name: "Nope" }),
      ];
      expect([who, denied.map((r) => r.status)]).toEqual([who, [403, 403, 403, 403, 403]]);
    }
    expect(await db.taskCard.count({ where: { column: { boardId } } })).toBe(1);
  });

  it("lets owners, members, guest members and admins write", async () => {
    for (const who of ["owner", "member", "guest", "admin"] as Who[]) {
      const res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens[who].write, { title: `By ${who}` });
      expect([who, res.status]).toEqual([who, 200]);
    }
  });

  it("lists and searches only the guest's boards", async () => {
    const list = await call(boardsRoute.GET, "GET", "/boards", {}, tokens.guest.read);
    expect(((await list.json()) as { data: { id: string }[] }).data.map((b) => b.id)).toEqual([boardId]);
    expect((await call(boardRoute.GET, "GET", `/boards/${otherBoardId}`, { boardId: otherBoardId }, tokens.guest.read)).status).toBe(
      403
    );
    const hits = await call(searchRoute.GET, "GET", "/search?q=navigation", {}, tokens.guest.read);
    expect(((await hits.json()) as { data: { title: string }[] }).data.map((h) => h.title)).toEqual(["Portal navigation"]);
    const adminList = await call(boardsRoute.GET, "GET", "/boards", {}, tokens.admin.read);
    expect(((await adminList.json()) as { data: unknown[] }).data).toHaveLength(2);
  });
});
