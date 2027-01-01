import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// WeKan import route (docs/IMPORT_WEKAN.md): permissions, preview, the write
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

const route = await import("@/app/api/import/wekan/route");
const { setLimiter, MemoryLimiter } = await import("@/lib/limiter");

const FILE = readFileSync(path.join(__dirname, "..", "..", "lib", "__tests__", "fixtures", "wekan-board.json"), "utf8");

let db: PrismaClient;
let cleanup: () => Promise<void>;
let attachmentsDir: string;
type Who = "owner" | "member" | "observer" | "guest" | "anna" | "bob" | "carl";
const users = {} as Record<Who, SessionUser>;
let boardId: string;

function as(who: Who | null) {
  holder.user = who ? users[who] : null;
}

async function post(body: string, query: Record<string, string> = {}) {
  const q = new URLSearchParams(query).toString();
  const res = await route.POST(
    new NextRequest(`http://localhost/api/import/wekan${q ? `?${q}` : ""}`, { method: "POST", body, headers: { host: "localhost" } })
  );
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => {
  attachmentsDir = mkdtempSync(path.join(tmpdir(), "kanbun-wekan-att-"));
  process.env.ATTACHMENTS_DIR = attachmentsDir;
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const people: [Who, string][] = [
    ["owner", "member"],
    ["member", "member"],
    ["observer", "member"],
    ["guest", "guest"],
    ["anna", "member"],
    ["bob", "member"],
    ["carl", "guest"],
  ];
  for (const [who, role] of people) {
    const u = await db.user.create({ data: { username: who, passwordHash: "x", displayName: who, role } });
    users[who] = { id: u.id, username: u.username, displayName: who, role };
  }
}, 60_000);

afterAll(async () => {
  delete process.env.ATTACHMENTS_DIR;
  rmSync(attachmentsDir, { recursive: true, force: true });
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
          { userId: users.anna.id, role: "member" },
        ],
      },
      columns: { create: [{ name: "to do", position: 0 }] },
      customFields: { create: [{ name: "Budget", type: "number", position: 0 }] },
    },
  });
  boardId = board.id;
});

describe("WeKan import permissions", () => {
  it("needs a session", async () => {
    expect((await post(FILE)).status).toBe(401);
  });

  it("lets guests not create boards", async () => {
    as("guest");
    expect((await post(FILE)).json).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("only lets owners and admins import into an existing board", async () => {
    for (const who of ["member", "observer", "bob"] as const) {
      as(who);
      const res = await post(FILE, { boardId, preview: "1" });
      expect([who, res.status]).toEqual([who, 403]);
    }
    as("owner");
    expect((await post(FILE, { boardId, preview: "1" })).status).toBe(200);
  });

  it("refuses files that are not WeKan boards", async () => {
    as("member");
    expect((await post("{}", { preview: "1" })).json).toMatchObject({ ok: false, error: "notWekan" });
    expect((await post("", { preview: "1" })).json).toMatchObject({ ok: false, error: "empty" });
  });
});

describe("WeKan import", () => {
  it("previews without writing anything", async () => {
    as("member");
    const { status, json } = await post(FILE, { preview: "1" });
    expect(status).toBe(200);
    expect(json).toMatchObject({
      ok: true,
      preview: true,
      name: "Office move",
      stats: { columns: 2, cards: 3, comments: 2, checklistItems: 3, tags: 5 },
      columns: [
        { name: "To do", cards: 2, exists: false },
        { name: "Doing", cards: 1, exists: false },
      ],
      skippedFields: [],
      // anna and bob; carl is a guest, so not let onto a new board.
      members: 2,
      archived: 5,
      files: 2,
      filesTooLarge: 0,
      filesMissing: 1,
      maxFileMb: 10,
      unmatchedUsers: ["@carl", "Zed Unknown (@zed)"],
    });
    expect(json.fields.map((f: { name: string; type: string }) => [f.name, f.type])).toEqual([
      ["Budget", "number"],
      ["Room", "dropdown"],
      ["Approved", "checkbox"],
      ["Delivery", "date"],
      ["Rooms", "text"],
      ["Cost", "text"],
    ]);
    expect(await db.board.count()).toBe(1);
  });

  it("imports into a new board and writes the audit log", async () => {
    as("member");
    const res = await post(FILE);
    expect(res.json).toMatchObject({ ok: true, board: { name: "Office move" }, stats: { cards: 3, comments: 2 }, files: 2, filesSkipped: 1 });

    const board = await db.board.findUniqueOrThrow({
      where: { id: res.json.board.id },
      include: {
        members: { include: { user: true } },
        columns: {
          orderBy: { position: "asc" },
          include: {
            cards: {
              orderBy: { position: "asc" },
              include: {
                assignees: { include: { user: true } },
                tags: { include: { tag: true } },
                comments: { orderBy: { createdAt: "asc" } },
                subtasks: { orderBy: { position: "asc" } },
                fieldValues: { include: { field: true } },
                attachments: { orderBy: { createdAt: "asc" } },
              },
            },
          },
        },
      },
    });
    expect(board.columns.map((c) => [c.name, c.wipLimit])).toEqual([
      ["To do", null],
      ["Doing", 2],
    ]);
    expect(board.members.map((m) => [m.user.username, m.role]).sort()).toEqual([
      ["anna", "member"],
      ["bob", "observer"],
      ["member", "owner"],
    ]);
    const card = board.columns[0].cards[1];
    expect(card.title).toBe("Order desks");
    expect(card.assignees.map((a) => a.user.username)).toEqual(["anna"]);
    expect(card.tags.map((t) => t.tag.name).sort()).toEqual(["IT", "Swimlane: Furniture", "Urgent"]);
    expect(card.subtasks.map((s) => [s.title, s.done])).toEqual([
      ["Pick: Choose model", true],
      ["Pick: Get quotes", false],
      ["Delivery: Clear the room", false],
    ]);
    expect(card.comments.map((c) => c.body)).toEqual([
      "First, @anna please check",
      expect.stringContaining("Second"),
    ]);
    expect(Object.fromEntries(card.fieldValues.map((v) => [v.field.name, v.value]))).toMatchObject({
      Budget: "1200",
      Approved: "true",
      Delivery: "2027-02-01",
    });

    // The files in the export, the cover first.
    expect(card.attachments.map((a) => [a.fileName, a.mimeType, a.uploaderId])).toEqual([
      ["desk.png", "image/png", users.member.id],
      ["plan.pdf", "application/pdf", users.member.id],
    ]);
    const pdf = card.attachments[1].storageKey;
    expect(readFileSync(path.join(attachmentsDir, pdf.slice(0, 2), pdf)).toString()).toBe("%PDF-");

    // Dropdowns keep the option's id.
    const room = card.fieldValues.find((v) => v.field.name === "Room")!;
    const options = JSON.parse(room.field.options ?? "[]") as { id: string; name: string }[];
    expect(options.find((o) => o.id === room.value)?.name).toBe("B2");

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import.wekan" } });
    expect(JSON.parse(audit.details ?? "{}")).toMatchObject({ into: false, cards: 3, archived: 5, files: 2, filesSkipped: 1, unmatchedUsers: 2 });
  });

  it("imports into an existing board for its owner, without changing who is on it", async () => {
    as("owner");
    const before = await db.boardMember.count({ where: { boardId } });
    const res = await post(FILE, { boardId });
    expect(res.json).toMatchObject({ ok: true, board: { id: boardId, name: "Existing" } });
    expect(await db.boardMember.count({ where: { boardId } })).toBe(before);
    const fields = await db.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    // The board's own Budget field is used, not a second one.
    expect(fields.filter((f) => f.name === "Budget")).toHaveLength(1);
    const cards = await db.taskCard.findMany({ where: { column: { boardId } }, include: { assignees: { include: { user: true } } } });
    expect(cards).toHaveLength(3);
    // Only the board's members are assigned: anna is one, carl is not.
    expect(cards.flatMap((c) => c.assignees.map((a) => a.user.username))).toEqual(["anna"]);
  });
});
