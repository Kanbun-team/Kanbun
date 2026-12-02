import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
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

const { issueShareLink, revokeShareLink, openShareLink, getShareLinkInfo, loadSharedBoard, loadSharedCard, SHARE_MISSES_PER_WINDOW } =
  await import("@/server/share-links");
const { proxy } = await import("@/proxy");

let db: PrismaClient;
let cleanup: () => Promise<void>;

type U = { id: string; username: string; role: string };
let owner: U;
let member: U;
let admin: U;
let web: string;
let ops: string;
let todo: string;
let opsQueue: string;
let ipCounter = 0;
/** A fresh client address per call, so the miss limiter does not carry over. */
const ip = () => `192.0.2.${++ipCounter}`;

const tokenOf = (url: string) => url.slice(url.lastIndexOf("/") + 1);

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const mk = (username: string, role: string, displayName: string | null, email: string) =>
    db.user.create({ data: { username, passwordHash: "x", role, displayName, email, avatarUrl: "https://avatars.example.com/a.png" } });
  const [o, m, a] = await Promise.all([
    mk("olga", "member", "Olga Owner", "olga@example.com"),
    mk("mike", "member", null, "mike@example.com"),
    mk("root", "admin", "Root", "root@example.com"),
  ]);
  owner = { id: o.id, username: o.username, role: o.role };
  member = { id: m.id, username: m.username, role: m.role };
  admin = { id: a.id, username: a.username, role: a.role };
  const w = await db.board.create({
    data: {
      name: "Website",
      description: "Client project",
      members: { create: [{ userId: owner.id, role: "owner" }, { userId: member.id }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
      tags: { create: [{ name: "Frontend", color: "#2563eb" }] },
    },
    include: { columns: true },
  });
  const o2 = await db.board.create({
    data: { name: "Ops", members: { create: [{ userId: owner.id, role: "owner" }] }, columns: { create: [{ name: "Queue", position: 0 }] } },
    include: { columns: true },
  });
  web = w.id;
  ops = o2.id;
  todo = w.columns.find((c) => c.name === "To do")!.id;
  opsQueue = o2.columns[0].id;
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await db.boardShareLink.deleteMany();
  await db.taskCard.deleteMany();
  await db.auditLog.deleteMany();
});

describe("managing the link", () => {
  it("lets board owners and admins turn it on, not members", async () => {
    await expect(issueShareLink(member, web)).rejects.toMatchObject({ code: "forbidden" });
    await expect(issueShareLink(member, ops)).rejects.toMatchObject({ code: "forbidden" });
    await expect(revokeShareLink(member, web)).rejects.toMatchObject({ code: "forbidden" });
    const byOwner = await issueShareLink(owner, web);
    expect(byOwner.url).toMatch(/\/share\/ksh_[0-9a-f]{64}$/);
    expect(byOwner.replaced).toBe(false);
    const byAdmin = await issueShareLink(admin, ops);
    expect(byAdmin.replaced).toBe(false);
  });

  it("stores only the hash and a short prefix", async () => {
    const { url } = await issueShareLink(owner, web);
    const token = tokenOf(url);
    const row = await db.boardShareLink.findUniqueOrThrow({ where: { boardId: web } });
    expect(JSON.stringify(row)).not.toContain(token);
    expect(token.startsWith(row.prefix)).toBe(true);
    expect(row.createdById).toBe(owner.id);
  });

  it("kills the old URL at once on New link and on Turn off", async () => {
    const first = tokenOf((await issueShareLink(owner, web)).url);
    expect(await openShareLink(first, ip())).toMatchObject({ boardId: web });

    const second = await issueShareLink(owner, web);
    expect(second.replaced).toBe(true);
    expect(await openShareLink(first, ip())).toBeNull();
    expect(await openShareLink(tokenOf(second.url), ip())).toMatchObject({ boardId: web });
    expect(await db.boardShareLink.count({ where: { boardId: web } })).toBe(1);

    expect(await revokeShareLink(owner, web)).toBe(true);
    expect(await openShareLink(tokenOf(second.url), ip())).toBeNull();
    expect(await getShareLinkInfo(web)).toBeNull();
    expect(await revokeShareLink(owner, web)).toBe(false);
  });

  it("expires, and New link keeps the expiry it was made with", async () => {
    const now = new Date("2026-12-03T10:00:00.000Z");
    const { url, expiresAt } = await issueShareLink(owner, web, 7, now);
    expect(expiresAt?.toISOString()).toBe("2026-12-10T10:00:00.000Z");
    expect(await openShareLink(tokenOf(url), ip(), new Date("2026-12-10T09:59:59.000Z"))).not.toBeNull();
    expect(await openShareLink(tokenOf(url), ip(), new Date("2026-12-10T10:00:00.000Z"))).toBeNull();

    const later = new Date("2026-12-20T10:00:00.000Z");
    const renewed = await issueShareLink(owner, web, undefined, later);
    expect(renewed.expiresAt?.toISOString()).toBe("2026-12-27T10:00:00.000Z");
    expect(await openShareLink(tokenOf(renewed.url), ip(), later)).not.toBeNull();

    const forever = await issueShareLink(owner, web, 0, later);
    expect(forever.expiresAt).toBeNull();
  });

  it("is deleted with its board", async () => {
    const b = await db.board.create({ data: { name: "Temp", members: { create: [{ userId: owner.id, role: "owner" }] } } });
    const { url } = await issueShareLink(owner, b.id);
    await db.board.delete({ where: { id: b.id } });
    expect(await openShareLink(tokenOf(url), ip())).toBeNull();
    expect(await db.boardShareLink.count({ where: { boardId: b.id } })).toBe(0);
  });

  it("records turning on, replacing and turning off in the audit log, without the token", async () => {
    const { url } = await issueShareLink(owner, web, 30);
    await issueShareLink(owner, web);
    await revokeShareLink(owner, web);
    const rows = await db.auditLog.findMany();
    expect(rows.map((r) => `${r.action} ${r.targetType} ${r.targetId}`).sort()).toEqual([
      `shareLink.disable board ${web}`,
      `shareLink.enable board ${web}`,
      `shareLink.rotate board ${web}`,
    ]);
    for (const r of rows) {
      expect(r.details).not.toContain(tokenOf(url));
      expect(r.details).not.toMatch(/ksh_/);
    }
    const enabled = rows.find((r) => r.action === "shareLink.enable")!;
    expect(JSON.parse(enabled.details).expiresAt).toMatch(/^\d{4}-/);
  });

  it("records when the link was last opened", async () => {
    const { url } = await issueShareLink(owner, web);
    const now = new Date("2026-12-03T12:00:00.000Z");
    await openShareLink(tokenOf(url), ip(), now);
    expect((await getShareLinkInfo(web))?.lastUsedAt?.toISOString()).toBe(now.toISOString());
  });
});

describe("opening a link", () => {
  it("answers null for malformed, unknown and other kinds of tokens", async () => {
    expect(await openShareLink("ksh_" + "0".repeat(64), ip())).toBeNull();
    expect(await openShareLink("kcal_" + "0".repeat(64), ip())).toBeNull();
    expect(await openShareLink("not-a-token", ip())).toBeNull();
    expect(await openShareLink("", ip())).toBeNull();
  });

  it("stops answering, even for a valid link, after too many misses from one address", async () => {
    const { url } = await issueShareLink(owner, web);
    const addr = ip();
    for (let i = 0; i < SHARE_MISSES_PER_WINDOW; i++) {
      expect(await openShareLink(`ksh_${String(i).padStart(64, "0")}`, addr)).toBeNull();
    }
    expect(await openShareLink(tokenOf(url), addr)).toBeNull();
    // Another address is not affected.
    expect(await openShareLink(tokenOf(url), ip())).not.toBeNull();
  });
});

describe("what the share view contains", () => {
  async function seedCard() {
    const tag = await db.boardTag.findFirstOrThrow({ where: { boardId: web } });
    const blocker = await db.taskCard.create({ data: { columnId: todo, title: "Blocker", position: 0 } });
    const elsewhere = await db.taskCard.create({ data: { columnId: opsQueue, title: "Secret ops card", position: 0 } });
    const card = await db.taskCard.create({
      data: {
        columnId: todo,
        title: "Landing page",
        description: "Ship it, ask mike@example.com",
        position: 1,
        priority: "critical",
        coverColor: "#16a34a",
        deadline: new Date("2026-12-10T00:00:00.000Z"),
        assignees: { create: [{ userId: owner.id }, { userId: member.id }] },
        tags: { create: [{ tagId: tag.id }] },
        subtasks: { create: [{ title: "Copy", done: true, position: 0, assigneeId: member.id }, { title: "Images", position: 1 }] },
        attachments: { create: [{ fileName: "brief.pdf", mimeType: "application/pdf", size: 2048, storageKey: `k-${Date.now()}`, uploaderId: owner.id }] },
        comments: { create: [{ body: "Internal: the client is late paying", authorId: owner.id }] },
        blockedBy: { create: [{ blockerId: blocker.id }, { blockerId: elsewhere.id }] },
      },
    });
    const archived = await db.taskCard.create({ data: { columnId: todo, title: "Old card", position: 2, archivedAt: new Date() } });
    return { card: card.id, archived: archived.id, elsewhere: elsewhere.id };
  }

  it("shows live cards with their face, people by display name only", async () => {
    await seedCard();
    const board = await loadSharedBoard(web, "Team member");
    expect(board).not.toBeNull();
    expect(board!.name).toBe("Website");
    expect(board!.columns.map((c) => c.name)).toEqual(["To do", "Done"]);
    const titles = board!.columns.flatMap((c) => c.cards.map((card) => card.title));
    expect(titles).toEqual(["Blocker", "Landing page"]);
    const landing = board!.columns[0].cards.find((c) => c.title === "Landing page")!;
    expect(landing).toMatchObject({
      priority: "critical",
      coverColor: "#16a34a",
      subtasksTotal: 2,
      subtasksDone: 1,
      attachmentsCount: 1,
      blockedByCount: 2,
      commentsCount: 0,
    });
    expect(landing.tags.map((tg) => tg.name)).toEqual(["Frontend"]);
    // Assignees come back in user id order; the users are created in parallel.
    expect(landing.assignees.map((a) => a.displayName).sort()).toEqual(["Olga Owner", "Team member"]);
    const json = JSON.stringify(board);
    for (const secret of ["@example.com", "olga", "mike", "avatars.example.com", owner.id, member.id, "Secret ops card", "Old card"]) {
      expect(json).not.toContain(secret);
    }
  });

  it("shows one card read only, without comments, emails or cards from other boards", async () => {
    const { card, archived, elsewhere } = await seedCard();
    const shared = await loadSharedCard(web, card, "Team member");
    expect(shared?.assignees).toHaveLength(2);
    expect(shared).toMatchObject({
      title: "Landing page",
      columnName: "To do",
      priority: "critical",
      assignees: expect.arrayContaining(["Olga Owner", "Team member"]),
      checklist: [
        { title: "Copy", done: true, dueDate: null },
        { title: "Images", done: false, dueDate: null },
      ],
      attachments: [{ fileName: "brief.pdf", mimeType: "application/pdf", size: 2048 }],
      blockedBy: ["Blocker"],
    });
    const json = JSON.stringify(shared);
    for (const secret of ["Internal", "storageKey", "olga@", "Secret ops card", owner.id, member.id]) {
      expect(json).not.toContain(secret);
    }
    // The description is the card's own text, as written.
    expect(shared!.description).toContain("Ship it");

    expect(await loadSharedCard(web, archived, "x")).toBeNull();
    expect(await loadSharedCard(web, elsewhere, "x")).toBeNull();
    expect(await loadSharedCard(web, "missing", "x")).toBeNull();
    expect(await loadSharedCard(web, "x".repeat(200), "x")).toBeNull();
  });
});

describe("the share path", () => {
  it("is not sent to the login page and gets a CSP", () => {
    const res = proxy(new NextRequest(`http://localhost/share/ksh_${"0".repeat(64)}`));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // Anything else still needs a session.
    const other = proxy(new NextRequest("http://localhost/tasks"));
    expect(other.headers.get("location")).toMatch(/\/login/);
  });

  it("is kept out of search engines, Referer headers and caches", async () => {
    // @ts-expect-error -- a plain JavaScript config without type declarations
    const config = (await import("../../../next.config.mjs")).default as { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    const rules = await config.headers();
    const share = rules.find((r) => r.source === "/share/:path*");
    expect(share).toBeDefined();
    const byKey = Object.fromEntries(share!.headers.map((h) => [h.key, h.value]));
    expect(byKey["X-Robots-Tag"]).toBe("noindex, nofollow");
    expect(byKey["Referrer-Policy"]).toBe("no-referrer");
    expect(byKey["Cache-Control"]).toMatch(/no-store/);
    // It comes after the catch-all rule, so its Referrer-Policy wins.
    expect(rules.indexOf(share!)).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
  });
});
