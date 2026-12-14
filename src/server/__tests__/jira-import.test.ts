import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// Jira import route (docs/IMPORT_JIRA.md): permissions, preview, the write
// into a new or an existing board, and the audit entry. Real SQLite, a fake
// session per call.

type SessionUser = { id: string; username: string; displayName: string; role: string };
const holder = vi.hoisted(() => ({ db: null as unknown as PrismaClient, user: null as null | SessionUser }));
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
vi.mock("@/auth", () => ({ auth: async () => (holder.user ? { user: holder.user } : null) }));
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => "en" }));

const route = await import("@/app/api/import/jira/route");
const { setLimiter, MemoryLimiter } = await import("@/lib/limiter");

const FIXTURES = path.join(__dirname, "..", "..", "lib", "__tests__", "fixtures");
const XML = readFileSync(path.join(FIXTURES, "jira-export.xml"), "utf8");
const JSON_TEXT = readFileSync(path.join(FIXTURES, "jira-search.json"), "utf8");
const AGILE = readFileSync(path.join(FIXTURES, "jira-agile.json"), "utf8");

let db: PrismaClient;
let cleanup: () => Promise<void>;
type Who = "owner" | "member" | "observer" | "guest" | "admin" | "marta";
const users = {} as Record<Who, SessionUser>;
let boardId: string;

function as(who: Who | null) {
  holder.user = who ? users[who] : null;
}

async function post(body: string, query: Record<string, string> = {}) {
  const q = new URLSearchParams(query).toString();
  const res = await route.POST(
    new NextRequest(`http://localhost/api/import/jira${q ? `?${q}` : ""}`, { method: "POST", body, headers: { host: "localhost" } })
  );
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const people: [Who, string, string | null][] = [
    ["owner", "member", "owner@example.com"],
    ["member", "member", null],
    ["observer", "member", null],
    ["guest", "guest", "guest@example.com"],
    ["admin", "admin", "admin@example.com"],
    ["marta", "member", "Marta@Example.com"],
  ];
  for (const [who, role, email] of people) {
    const u = await db.user.create({ data: { username: who, passwordHash: "x", displayName: who, role, email } });
    users[who] = { id: u.id, username: u.username, displayName: who, role };
  }
}, 60_000);

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  setLimiter(new MemoryLimiter());
  as(null);
  await db.board.deleteMany();
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Existing",
      members: {
        create: [
          { userId: users.owner.id, role: "owner" },
          { userId: users.member.id, role: "member" },
          { userId: users.observer.id, role: "observer" },
          { userId: users.guest.id, role: "member" },
        ],
      },
      columns: { create: [{ name: "to do", position: 0 }, { name: "Later", position: 1 }] },
      tags: { create: [{ name: "Bug", color: "#dc2626", position: 0 }] },
    },
    include: { columns: true },
  });
  boardId = board.id;
  await db.taskCard.create({ data: { columnId: board.columns[0].id, title: "Already here", position: 0 } });
});

describe("Jira import permissions", () => {
  it("needs a session", async () => {
    expect((await post(XML)).status).toBe(401);
  });

  it("lets guests not create boards", async () => {
    as("guest");
    expect((await post(XML)).json).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("only lets owners and admins import into an existing board", async () => {
    for (const who of ["member", "observer", "guest"] as const) {
      as(who);
      const res = await post(XML, { boardId });
      expect([who, res.status, res.json.error]).toEqual([who, 403, "forbidden"]);
    }
    as("marta"); // not on the board at all
    expect((await post(XML, { boardId, preview: "1" })).status).toBe(403);
    as("admin");
    expect((await post(XML, { boardId, preview: "1" })).status).toBe(200);
    as("owner");
    expect((await post(XML, { boardId, preview: "1" })).status).toBe(200);
    expect(await db.taskCard.count()).toBe(1);
  });

  it("is rate limited per user", async () => {
    as("member");
    for (let i = 0; i < 30; i++) expect((await post("{}", { preview: "1" })).status).toBe(400);
    const res = await post(XML, { preview: "1" });
    expect(res.status).toBe(429);
    expect(res.json.error).toBe("rateLimited");
  });
});

describe("Jira import", () => {
  it("previews without writing anything", async () => {
    as("member");
    const { status, json } = await post(JSON_TEXT, { preview: "1" });
    expect(status).toBe(200);
    expect(json).toMatchObject({
      ok: true,
      preview: true,
      format: "json",
      name: "Customer Portal",
      stats: { columns: 3, cards: 3, comments: 2, checklistItems: 2, tags: 3 },
    });
    // admin and marta match by email; the others are listed.
    expect(json.unmatchedUsers).toEqual(["Former Colleague <gone@example.com>", "Outside Contractor <contractor@elsewhere.test>"]);
    expect(await db.board.count()).toBe(1);
  });

  it("creates a new board in one go, with fields, checklist, comments and blockers", async () => {
    as("member");
    const { status, json } = await post(JSON_TEXT);
    expect(status).toBe(200);
    expect(json.stats).toMatchObject({ columns: 3, cards: 3, comments: 2, checklistItems: 2 });
    const board = await db.board.findUniqueOrThrow({
      where: { id: json.board.id },
      include: { columns: { orderBy: { position: "asc" } }, members: { include: { user: true } }, customFields: true },
    });
    expect(board.name).toBe("Customer Portal");
    expect(board.columns.map((c) => c.name)).toEqual(["Selected for Development", "In Review", "Won't Do"]);
    // The issue type goes into a new dropdown by default.
    expect(board.customFields.map((f) => [f.name, f.type])).toEqual([
      ["Jira key", "text"],
      ["Issue type", "dropdown"],
    ]);
    // The importer owns it; marta is assigned so she joins; admin only authored.
    expect(board.members.map((m) => [m.user.username, m.role]).sort()).toEqual([
      ["marta", "member"],
      ["member", "owner"],
    ]);

    const bug = await db.taskCard.findFirstOrThrow({
      where: { title: "Login fails on Safari" },
      include: {
        assignees: { include: { user: true } },
        subtasks: { orderBy: { position: "asc" } },
        comments: { orderBy: { createdAt: "asc" } },
        fieldValues: true,
        blocking: true,
        tags: { include: { tag: true } },
      },
    });
    expect(bug.priority).toBe("high");
    expect(bug.deadline?.toISOString()).toBe("2026-12-24T00:00:00.000Z");
    expect(bug.createdAt.toISOString()).toBe("2026-11-01T08:00:00.000Z");
    expect(bug.createdById).toBe(users.admin.id);
    expect(bug.assignees.map((a) => a.user.username)).toEqual(["marta"]);
    expect(bug.subtasks.map((s) => [s.title, s.done])).toEqual([
      ["PRJ-11 Reproduce", true],
      ["PRJ-12 Fix the cookie flag", false],
    ]);
    expect(bug.fieldValues.map((v) => v.value)).toContain("PRJ-10");
    expect(bug.fieldValues).toHaveLength(2);
    expect(bug.tags.map((t) => t.tag.name).sort()).toEqual(["bug", "safari"]);
    expect(bug.blocking).toHaveLength(1);
    expect(bug.comments.map((c) => [c.authorId, c.createdAt.toISOString()])).toEqual([
      [users.marta.id, "2026-11-01T09:00:00.000Z"],
      [users.member.id, "2026-11-02T08:00:00.000Z"],
    ]);
    expect(bug.comments[1].body).toBe("Originally by Outside Contractor on 2026-11-02\n\nFixed in **build 42**.");

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import.jira" } });
    expect(audit.targetId).toBe(board.id);
    expect(JSON.parse(audit.details ?? "{}")).toMatchObject({ format: "json", into: false, cards: 3 });
  });

  it("adds to an existing board without touching its members", async () => {
    as("owner");
    const { status, json } = await post(XML, { boardId });
    expect(status).toBe(200);
    expect(json.board).toEqual({ id: boardId, name: "Existing" });
    const columns = await db.boardColumn.findMany({
      where: { boardId },
      orderBy: { position: "asc" },
      include: { cards: { orderBy: { position: "asc" }, include: { assignees: true } } },
    });
    // "To Do" matches the existing "to do" column; the others are new, at the end.
    expect(columns.map((c) => [c.name, c.cards.map((card) => card.title)])).toEqual([
      ["to do", ["Already here", "Write the docs"]],
      ["Later", []],
      ["In Progress", ["Design the landing page"]],
      ["Done", ["Set up CI & deploys"]],
    ]);
    expect(json.stats.columns).toBe(2);
    // marta matches by email but is not on this board: not assigned, not added, named in the card.
    const ci = columns[3].cards[0];
    expect(ci.assignees).toEqual([]);
    expect(ci.description).toContain("Assignee in Jira: Marta Nowak <marta@example.com> (not assigned in Kanbun)");
    expect(await db.boardMember.count({ where: { boardId } })).toBe(4);
    expect(json.unmatchedUsers).toContain("Marta Nowak <marta@example.com>");
  });

  it("refuses unsafe and foreign files", async () => {
    as("member");
    const xxe = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><rss><channel><item><key>A-1</key></item></channel></rss>`;
    expect((await post(xxe)).json).toMatchObject({ ok: false, error: "xmlDoctype" });
    expect((await post('{"format":"kanbun-export"}')).json).toMatchObject({ ok: false, error: "notJira" });
    expect((await post("")).json).toMatchObject({ ok: false, error: "empty" });
    expect(await db.board.count()).toBe(1);
  });
});

describe("Jira import into custom fields", () => {
  it("previews the Jira data with a suggestion per kind", async () => {
    as("owner");
    await db.boardCustomField.create({
      data: { boardId, name: "sprint", type: "dropdown", options: JSON.stringify([{ id: "o1", name: "Sprint 1" }]), position: 0 },
    });
    await db.boardCustomField.create({ data: { boardId, name: "Epic", type: "number", options: "[]", position: 1 } });
    const { status, json } = await post(AGILE, { boardId, preview: "1" });
    expect(status).toBe(200);
    const plan = Object.fromEntries(json.fields.map((f: { attr: string }) => [f.attr, f]));
    expect(Object.keys(plan)).toEqual(["issueType", "epic", "sprint", "storyPoints", "components", "fixVersions"]);
    // The board's "sprint" dropdown fits; its "Epic" is a number field, so a new field gets another name.
    const sprintField = await db.boardCustomField.findFirstOrThrow({ where: { boardId, name: "sprint" } });
    expect(plan.sprint).toMatchObject({ suggestion: sprintField.id, type: "dropdown", cards: 3 });
    expect(plan.epic).toMatchObject({ suggestion: "new", newName: "Epic (Jira)", type: "dropdown", cards: 3 });
    expect(plan.components).toMatchObject({ suggestion: "new", type: "text", compatible: ["text"] });
    expect(json.fieldRoom).toBe(17);
    expect(json.boardFields.map((f: { name: string }) => f.name)).toEqual(["sprint", "Epic"]);
  });

  it("fills new and existing fields, adding missing dropdown options", async () => {
    as("owner");
    const sprint = await db.boardCustomField.create({
      data: { boardId, name: "Sprint", type: "dropdown", options: JSON.stringify([{ id: "o1", name: "sprint 1" }]), position: 0 },
    });
    const fields = { sprint: sprint.id, storyPoints: "new", issueType: "skip", epic: "new", components: "skip", fixVersions: "new" };
    const { status } = await post(AGILE, { boardId, fields: JSON.stringify(fields) });
    expect(status).toBe(200);
    const defs = await db.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    expect(defs.map((f) => [f.name, f.type])).toEqual([
      ["Sprint", "dropdown"],
      ["Jira key", "text"],
      ["Epic", "dropdown"],
      ["Story points", "number"],
      ["Fix versions", "text"],
    ]);
    const sprintOptions = JSON.parse(defs[0].options) as { id: string; name: string }[];
    expect(sprintOptions.map((o) => o.name)).toEqual(["sprint 1", "Sprint 2", "Sprint 3"]);

    const valuesOf = async (title: string) => {
      const card = await db.taskCard.findFirstOrThrow({ where: { title }, include: { fieldValues: { include: { field: true } } } });
      return Object.fromEntries(card.fieldValues.map((v) => [v.field.name, v.value]));
    };
    const epicOptions = JSON.parse(defs[2].options) as { id: string; name: string }[];
    const option = (list: { id: string; name: string }[], name: string) => list.find((o) => o.name === name)?.id;
    expect(await valuesOf("Card form")).toEqual({
      "Jira key": "SHOP-2",
      Sprint: option(sprintOptions, "Sprint 2"),
      Epic: option(epicOptions, "Checkout redesign"),
      "Story points": "5",
      "Fix versions": "2.0, 2.1",
    });
    // Sprint 1 matches the existing option ignoring case.
    expect((await valuesOf("Old ticket")).Sprint).toBe("o1");
    expect((await valuesOf("Payment errors"))["Story points"]).toBe("2.5");

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import.jira" } });
    expect(JSON.parse(audit.details ?? "{}").fields).toContainEqual({ jira: "sprint", field: "Sprint", type: "dropdown" });
  });

  it("refuses field choices that do not fit", async () => {
    as("owner");
    const num = await db.boardCustomField.create({ data: { boardId, name: "Points", type: "number", options: "[]", position: 0 } });
    const text = await db.boardCustomField.create({ data: { boardId, name: "Notes", type: "text", options: "[]", position: 18 } });
    for (const fields of [
      { sprint: num.id }, // a sprint does not go into a number field
      { components: text.id, fixVersions: text.id }, // one field, two kinds
      { sprint: "nope" },
      { colour: "new" },
    ]) {
      const res = await post(AGILE, { boardId, fields: JSON.stringify(fields) });
      expect([fields, res.status, res.json.error]).toEqual([fields, 400, "invalidFieldMap"]);
    }
    expect((await post(AGILE, { boardId, fields: "{" })).json.error).toBe("invalidFieldMap");
    for (let i = 1; i < 17; i++) {
      await db.boardCustomField.create({ data: { boardId, name: `F${i}`, type: "text", options: "[]", position: i } });
    }
    // 18 fields + Jira key: room for one more.
    const res = await post(AGILE, { boardId, fields: JSON.stringify({ sprint: "new", epic: "new" }) });
    expect(res.json).toMatchObject({ ok: false, error: "tooManyFields", max: 20 });
    expect(await db.taskCard.count()).toBe(1);
  });
});
