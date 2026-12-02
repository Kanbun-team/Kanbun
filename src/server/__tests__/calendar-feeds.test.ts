import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

const holder = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/auth", () => ({ auth: async () => null, requireUser: async () => null }));

const { issueFeed, revokeFeed, renderFeed, getFeedInfo } = await import("@/server/calendar-feeds");
const { GET } = await import("@/app/api/calendar/[token]/route");

let db: PrismaClient;
let cleanup: () => Promise<void>;

type U = { id: string; username: string; role: string };
let ada: U;
let bob: U;
let admin: U;
let web: string; // board Ada and Bob are on
let ops: string; // board only Bob is on
let webTodo: string;
let opsTodo: string;

const unfold = (s: string) => s.replace(/\r\n[ \t]/g, "");
const uids = (ics: string | undefined) =>
  [...unfold(ics ?? "").matchAll(/^UID:card-([^@]+)@/gm)].map((m) => m[1]).sort();

async function card(columnId: string, title: string, opts: { deadline?: string | null; assignees?: string[]; archived?: boolean } = {}) {
  const row = await db.taskCard.create({
    data: {
      columnId,
      title,
      position: 0,
      deadline: opts.deadline === undefined ? new Date("2026-12-10T00:00:00.000Z") : opts.deadline ? new Date(opts.deadline) : null,
      archivedAt: opts.archived ? new Date() : null,
      assignees: { create: (opts.assignees ?? []).map((userId) => ({ userId })) },
    },
  });
  return row.id;
}

function request(token: string, headers: Record<string, string> = {}) {
  const req = new Request(`http://localhost/api/calendar/${token}`, { headers: { "x-forwarded-for": "203.0.113.7", ...headers } });
  return GET(req as unknown as NextRequest, { params: Promise.resolve({ token }) });
}

const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const mk = (username: string, role = "member", email: string | null = null) =>
    db.user.create({ data: { username, passwordHash: "x", role, displayName: username.toUpperCase(), email } });
  const [a, b, c] = await Promise.all([mk("ada", "member", "ada@example.com"), mk("bob", "member", "bob@example.com"), mk("root", "admin")]);
  ada = { id: a.id, username: a.username, role: a.role };
  bob = { id: b.id, username: b.username, role: b.role };
  admin = { id: c.id, username: c.username, role: c.role };
  const w = await db.board.create({
    data: {
      name: "Web, site",
      members: { create: [{ userId: ada.id, role: "owner" }, { userId: bob.id }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: true },
  });
  const o = await db.board.create({
    data: { name: "Ops", members: { create: [{ userId: bob.id, role: "owner" }] }, columns: { create: [{ name: "Queue", position: 0 }] } },
    include: { columns: true },
  });
  web = w.id;
  ops = o.id;
  webTodo = w.columns.find((c) => c.name === "To do")!.id;
  opsTodo = o.columns[0].id;
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await db.calendarFeed.deleteMany();
  await db.taskCard.deleteMany();
  await db.auditLog.deleteMany();
  await db.boardMember.upsert({
    where: { boardId_userId: { boardId: web, userId: bob.id } },
    create: { boardId: web, userId: bob.id },
    update: {},
  });
  await db.user.updateMany({ data: { deactivatedAt: null } });
  await db.board.updateMany({ data: { archived: false } });
});

describe("personal feed", () => {
  it("lists live cards assigned to the user that have a deadline, on boards they can open", async () => {
    const mine = await card(webTodo, "Mine", { assignees: [bob.id] });
    await card(webTodo, "Someone else's", { assignees: [ada.id] });
    await card(webTodo, "No deadline", { assignees: [bob.id], deadline: null });
    await card(webTodo, "Archived", { assignees: [bob.id], archived: true });
    const onOps = await card(opsTodo, "Ops task", { assignees: [bob.id] });

    const { urls } = await issueFeed(bob, null);
    const feed = await renderFeed(tokenOf(urls.https));
    expect(uids(feed?.body)).toEqual([mine, onOps].sort());
    expect(feed!.body).toContain("SUMMARY:Mine");
  });

  it("drops a board's cards as soon as the user loses access to it", async () => {
    const mine = await card(webTodo, "Mine", { assignees: [bob.id] });
    const onOps = await card(opsTodo, "Ops task", { assignees: [bob.id] });
    const { urls } = await issueFeed(bob, null);
    await db.boardMember.delete({ where: { boardId_userId: { boardId: web, userId: bob.id } } });
    const feed = await renderFeed(tokenOf(urls.https));
    expect(uids(feed?.body)).toEqual([onOps]);
    expect(feed!.body).not.toContain(mine);
  });

  it("leaves out archived boards, like My work", async () => {
    await card(webTodo, "Mine", { assignees: [bob.id] });
    const onOps = await card(opsTodo, "Ops task", { assignees: [bob.id] });
    await db.board.update({ where: { id: web }, data: { archived: true } });
    const { urls } = await issueFeed(bob, null);
    expect(uids((await renderFeed(tokenOf(urls.https)))?.body)).toEqual([onOps]);
  });

  it("drops a card once it is archived or deleted", async () => {
    const a = await card(webTodo, "A", { assignees: [bob.id] });
    const b = await card(webTodo, "B", { assignees: [bob.id] });
    const { urls } = await issueFeed(bob, null);
    const token = tokenOf(urls.https);
    expect(uids((await renderFeed(token))?.body)).toEqual([a, b].sort());
    await db.taskCard.update({ where: { id: a }, data: { archivedAt: new Date() } });
    await db.taskCard.delete({ where: { id: b } });
    expect(uids((await renderFeed(token))?.body)).toEqual([]);
  });

  it("has no email addresses, usernames of others or descriptions", async () => {
    await db.taskCard.create({
      data: {
        columnId: webTodo,
        title: "Shared",
        description: "secret notes",
        position: 0,
        deadline: new Date("2026-12-10T00:00:00.000Z"),
        assignees: { create: [{ userId: bob.id }, { userId: ada.id }] },
      },
    });
    const { urls } = await issueFeed(bob, null);
    const body = (await renderFeed(tokenOf(urls.https)))!.body;
    expect(body).not.toMatch(/@example\.com/);
    expect(body).not.toMatch(/ATTENDEE|ORGANIZER/);
    expect(body).not.toContain("secret notes");
    expect(body).not.toContain("ADA");
  });
});

describe("board feed", () => {
  it("lists every live card with a deadline on the board", async () => {
    const a = await card(webTodo, "A");
    const b = await card(webTodo, "B", { assignees: [ada.id] });
    await card(webTodo, "Undated", { deadline: null });
    await card(webTodo, "Archived", { archived: true });
    await card(opsTodo, "Other board");
    const { urls } = await issueFeed(bob, web);
    const feed = await renderFeed(tokenOf(urls.https));
    expect(uids(feed?.body)).toEqual([a, b].sort());
    expect(unfold(feed!.body)).toContain("X-WR-CALNAME:Kanbun: Web\\, site");
    expect(unfold(feed!.body)).toContain("Board: Web\\, site\\nColumn: To do");
  });

  it("shows every deadline as an all-day event on the date the board shows", async () => {
    await card(webTodo, "Midnight", { deadline: "2026-12-10T00:00:00.000Z" });
    await card(webTodo, "Late evening", { deadline: "2026-12-11T23:30:00.000Z" });
    const { urls } = await issueFeed(bob, web);
    const body = unfold((await renderFeed(tokenOf(urls.https)))!.body);
    expect(body).toContain("DTSTART;VALUE=DATE:20261210\r\nDTEND;VALUE=DATE:20261211");
    expect(body).toContain("DTSTART;VALUE=DATE:20261211\r\nDTEND;VALUE=DATE:20261212");
    expect(body).not.toMatch(/DTSTART:\d/);
  });

  it("can not be created for a board the user can not open", async () => {
    await expect(issueFeed(ada, ops)).rejects.toMatchObject({ code: "forbidden" });
    await expect(issueFeed(ada, "nope")).rejects.toMatchObject({ code: "notFound" });
  });

  it("answers null (404) once the user leaves the board, and again when re-added", async () => {
    await card(webTodo, "A");
    const { urls } = await issueFeed(bob, web);
    const token = tokenOf(urls.https);
    await db.boardMember.delete({ where: { boardId_userId: { boardId: web, userId: bob.id } } });
    expect(await renderFeed(token)).toBeNull();
    await db.boardMember.create({ data: { boardId: web, userId: bob.id } });
    expect(await renderFeed(token)).not.toBeNull();
  });

  it("works for an admin who is not a member", async () => {
    const a = await card(opsTodo, "Ops");
    const { urls } = await issueFeed(admin, ops);
    expect(uids((await renderFeed(tokenOf(urls.https)))?.body)).toEqual([a]);
  });

  it("is deleted with its board", async () => {
    const b = await db.board.create({ data: { name: "Temp", members: { create: [{ userId: bob.id }] } } });
    const { urls } = await issueFeed(bob, b.id);
    await db.board.delete({ where: { id: b.id } });
    expect(await renderFeed(tokenOf(urls.https))).toBeNull();
    expect(await db.calendarFeed.count({ where: { boardId: b.id } })).toBe(0);
  });
});

describe("tokens", () => {
  it("stores only the hash and a short prefix", async () => {
    const { urls } = await issueFeed(bob, null);
    const token = tokenOf(urls.https).replace(/\.ics$/, "");
    const row = await db.calendarFeed.findFirstOrThrow({ where: { userId: bob.id } });
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(token.startsWith(row.prefix)).toBe(true);
    expect(urls.webcal).toBe(urls.https.replace(/^https?:/, "webcal:"));
  });

  it("revoking stops the URL; regenerating replaces it", async () => {
    const first = tokenOf((await issueFeed(bob, null)).urls.https);
    expect(await renderFeed(first)).not.toBeNull();

    const second = await issueFeed(bob, null);
    expect(second.replaced).toBe(true);
    expect(await renderFeed(first)).toBeNull();
    expect(await renderFeed(tokenOf(second.urls.https))).not.toBeNull();
    expect(await db.calendarFeed.count({ where: { userId: bob.id } })).toBe(1);

    expect(await revokeFeed(bob, null)).toBe(true);
    expect(await renderFeed(tokenOf(second.urls.https))).toBeNull();
    expect(await getFeedInfo(bob.id, null)).toBeNull();
    expect(await revokeFeed(bob, null)).toBe(false);
  });

  it("keeps personal and board feeds apart", async () => {
    const personal = await issueFeed(bob, null);
    await issueFeed(bob, web);
    await revokeFeed(bob, web);
    expect(await renderFeed(tokenOf(personal.urls.https))).not.toBeNull();
  });

  it("stops working for a deactivated user", async () => {
    const { urls } = await issueFeed(bob, null);
    await db.user.update({ where: { id: bob.id }, data: { deactivatedAt: new Date() } });
    expect(await renderFeed(tokenOf(urls.https))).toBeNull();
  });

  it("rejects malformed and unknown tokens", async () => {
    expect(await renderFeed("kcal_" + "0".repeat(64) + ".ics")).toBeNull();
    expect(await renderFeed("not-a-token")).toBeNull();
    expect(await renderFeed("")).toBeNull();
  });

  it("records creation and revocation in the audit log", async () => {
    await issueFeed(bob, null);
    await issueFeed(bob, null);
    await issueFeed(bob, web);
    await revokeFeed(bob, web);
    const rows = await db.auditLog.findMany();
    // Same-millisecond rows have no reliable order, so compare as a sorted list.
    expect(rows.map((r) => `${r.action} ${r.targetType}`).sort()).toEqual([
      "calendarFeed.create board",
      "calendarFeed.create user",
      "calendarFeed.create user",
      "calendarFeed.revoke board",
    ]);
    const replaced = rows.filter((r) => JSON.parse(r.details).replaced);
    expect(replaced).toHaveLength(1);
    expect(JSON.parse(replaced[0].details)).toMatchObject({ feed: "personal" });
    for (const r of rows) expect(r.details).not.toMatch(/kcal_/);
  });

  it("records when the feed was last fetched", async () => {
    const { urls } = await issueFeed(bob, null);
    const now = new Date("2026-12-02T12:00:00.000Z");
    await renderFeed(tokenOf(urls.https), now);
    expect((await getFeedInfo(bob.id, null))?.lastUsedAt?.toISOString()).toBe(now.toISOString());
  });
});

describe("GET /api/calendar/[token]", () => {
  it("serves text/calendar with private caching and an ETag", async () => {
    await card(webTodo, "Mine", { assignees: [bob.id] });
    const token = tokenOf((await issueFeed(bob, null)).urls.https);
    const res = await request(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(res.headers.get("cache-control")).toMatch(/^private/);
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    const body = await res.text();
    expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);

    const etag = res.headers.get("etag")!;
    const again = await request(token, { "if-none-match": etag });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe("");
  });

  it("answers the same 404 for an unknown token and for a board the user left", async () => {
    const token = tokenOf((await issueFeed(bob, web)).urls.https);
    await db.boardMember.delete({ where: { boardId_userId: { boardId: web, userId: bob.id } } });
    const lost = await request(token, { "x-forwarded-for": "198.51.100.1" });
    const unknown = await request("kcal_" + "f".repeat(64) + ".ics", { "x-forwarded-for": "198.51.100.1" });
    expect(lost.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await lost.text()).toBe(await unknown.text());
    expect(lost.headers.get("cache-control")).toBe("no-store");
  });

  it("rate-limits an address that keeps missing", async () => {
    const ip = { "x-forwarded-for": "198.51.100.99" };
    const statuses: number[] = [];
    for (let i = 0; i < 32; i++) statuses.push((await request(`kcal_${String(i).padStart(64, "0")}.ics`, ip)).status);
    expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    const limited = await request(`kcal_${"1".repeat(64)}.ics`, ip);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
  });
});
