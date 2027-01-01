import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { createTestDb } from "./test-db";
import { makeZip } from "./zip-fixture";

// Focalboard import route (docs/IMPORT_FOCALBOARD.md): permissions, archive
// checks, preview, the write into a new or an existing board with the
// archive's files as attachments, and the audit entry. Real SQLite and a
// temporary attachments folder, a fake session per call.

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

const route = await import("@/app/api/import/focalboard/route");
const { setLimiter, MemoryLimiter } = await import("@/lib/limiter");

const fixture = (name: string) => readFileSync(path.join(__dirname, "..", "..", "lib", "__tests__", "fixtures", name), "utf8");
const PNG = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#2563eb" } }).png().toBuffer();
const PDF = Buffer.from("%PDF-1.4\n% a small pdf\n");
const ARCHIVE = makeZip([
  { name: "version.json", data: '{"version":2,"date":1767225600000}' },
  { name: "bfb1/board.jsonl", data: fixture("focalboard-board.jsonl") },
  { name: "bfb1/7img.png", data: PNG, method: 0 },
  { name: "bfb1/7att.pdf", data: PDF },
  { name: "bfb3/board.jsonl", data: fixture("focalboard-other.jsonl") },
]);

let db: PrismaClient;
let cleanup: () => Promise<void>;
let attachmentsDir: string;
type Who = "owner" | "member" | "guest";
const users = {} as Record<Who, SessionUser>;
let boardId: string;

function as(who: Who | null) {
  holder.user = who ? users[who] : null;
}

async function post(body: Buffer, query: Record<string, string> = {}) {
  const q = new URLSearchParams(query).toString();
  const res = await route.POST(
    new NextRequest(`http://localhost/api/import/focalboard${q ? `?${q}` : ""}`, {
      method: "POST",
      body: new Uint8Array(body),
      headers: { host: "localhost", "content-type": "application/zip" },
    })
  );
  return { status: res.status, json: await res.json() };
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  attachmentsDir = mkdtempSync(path.join(tmpdir(), "kanbun-fb-att-"));
  process.env.ATTACHMENTS_DIR = attachmentsDir;
  for (const [who, role] of [
    ["owner", "member"],
    ["member", "member"],
    ["guest", "guest"],
  ] as [Who, string][]) {
    const u = await db.user.create({ data: { username: who, passwordHash: "x", displayName: who, role } });
    users[who] = { id: u.id, username: u.username, displayName: who, role };
  }
}, 60_000);

afterAll(async () => {
  await cleanup();
  delete process.env.ATTACHMENTS_DIR;
  delete process.env.ATTACHMENT_MAX_MB;
  rmSync(attachmentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  setLimiter(new MemoryLimiter());
  delete process.env.ATTACHMENT_MAX_MB;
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
        ],
      },
      columns: { create: [{ name: "to do", position: 0 }] },
      customFields: { create: [{ name: "Estimate", type: "number", position: 0 }] },
    },
  });
  boardId = board.id;
});

describe("Focalboard import permissions and checks", () => {
  it("needs a session, and guests cannot create boards", async () => {
    expect((await post(ARCHIVE)).status).toBe(401);
    as("guest");
    expect((await post(ARCHIVE)).json).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("only lets owners and admins import into an existing board", async () => {
    as("member");
    expect((await post(ARCHIVE, { boardId, preview: "1" })).status).toBe(403);
    as("owner");
    expect((await post(ARCHIVE, { boardId, preview: "1" })).status).toBe(200);
  });

  it("refuses files that are not Focalboard archives", async () => {
    as("member");
    expect((await post(Buffer.alloc(0), { preview: "1" })).json).toMatchObject({ error: "empty" });
    expect((await post(Buffer.from("hello"), { preview: "1" })).json).toMatchObject({ error: "notFocalboard" });
    const newer = makeZip([{ name: "version.json", data: '{"version":3}' }]);
    expect((await post(newer, { preview: "1" })).json).toMatchObject({ error: "notFocalboard", issues: ["archive version 3"] });
    const empty = makeZip([{ name: "version.json", data: '{"version":2}' }]);
    expect((await post(empty, { preview: "1" })).json).toMatchObject({ error: "notFocalboard" });
    expect((await post(ARCHIVE, { preview: "1", board: "nope" })).json).toMatchObject({ error: "notFocalboard" });
  });
});

describe("Focalboard import", () => {
  it("previews without writing anything, with the archive's boards to choose from", async () => {
    as("member");
    const { status, json } = await post(ARCHIVE, { preview: "1" });
    expect(status).toBe(200);
    expect(json).toMatchObject({
      ok: true,
      preview: true,
      name: "Launch plan",
      board: "bfb1",
      boards: [
        { id: "bfb1", title: "Launch plan", cards: 4 },
        { id: "bfb3", title: "Other board", cards: 1 },
      ],
      stats: { columns: 4, cards: 4, comments: 1, checklistItems: 2, tags: 2 },
      skippedProperties: ["Owner", "Updated by"],
      templates: 1,
      files: 2,
      filesTooLarge: 0,
      filesMissing: 1,
    });
    expect(await db.board.count()).toBe(1);

    const other = await post(ARCHIVE, { preview: "1", board: "bfb3" });
    expect(other.json).toMatchObject({ name: "Other board", board: "bfb3", stats: { cards: 1 } });
  });

  it("imports into a new board with files as attachments and writes the audit log", async () => {
    as("member");
    const res = await post(ARCHIVE);
    expect(res.json).toMatchObject({ ok: true, board: { name: "Launch plan" }, stats: { cards: 4, comments: 1 }, files: 2, filesSkipped: 1 });
    const board = await db.board.findUniqueOrThrow({
      where: { id: res.json.board.id },
      include: {
        members: true,
        columns: { orderBy: { position: "asc" }, include: { cards: { orderBy: { position: "asc" } } } },
        customFields: { orderBy: { position: "asc" } },
        cardTemplates: true,
      },
    });
    expect(board.columns.map((c) => [c.name, c.cards.map((x) => x.title)])).toEqual([
      ["No Status", ["Ship"]],
      ["To do", ["Write copy"]],
      ["Doing", ["Design"]],
      ["Done", ["Plan"]],
    ]);
    expect(board.customFields.map((f) => `${f.name}:${f.type}`)).toEqual([
      "Priority:dropdown",
      "Estimate:number",
      "Due:date",
      "Approved:checkbox",
      "Spec:link",
      "Contact:text",
    ]);
    expect(board.members.map((m) => [m.userId, m.role])).toEqual([[users.member.id, "owner"]]);
    expect(board.cardTemplates.map((t) => t.name)).toEqual(["Bug report"]);

    const card = await db.taskCard.findFirstOrThrow({
      where: { title: "Write copy", column: { boardId: board.id } },
      include: {
        attachments: { orderBy: { fileName: "asc" } },
        comments: true,
        subtasks: { orderBy: { position: "asc" } },
        fieldValues: { include: { field: true } },
        tags: { include: { tag: true } },
      },
    });
    expect(card.attachments.map((a) => [a.fileName, a.mimeType, a.size, a.uploaderId])).toEqual([
      ["7img.png", "image/png", PNG.length, users.member.id],
      ["spec.pdf", "application/pdf", PDF.length, users.member.id],
    ]);
    expect(readFileSync(path.join(attachmentsDir, card.attachments[1].storageKey.slice(0, 2), card.attachments[1].storageKey))).toEqual(PDF);
    expect(card.comments.map((c) => [c.authorId, c.body.split("\n\n")[1]])).toEqual([[users.member.id, "Looks good"]]);
    expect(card.comments[0].body).toMatch(/Focalboard/);
    expect(card.subtasks.map((s) => [s.title, s.done])).toEqual([
      ["Draft", true],
      ["Review", false],
    ]);
    expect(card.tags.map((t) => t.tag.name).sort()).toEqual(["Backend", "Frontend"]);
    expect(Object.fromEntries(card.fieldValues.map((v) => [v.field.name, v.value]))).toMatchObject({
      Priority: expect.any(String),
      Estimate: "3",
      Due: "2026-01-01",
      Approved: "true",
      Spec: "https://example.com/spec",
      Contact: "ada@example.com",
    });
    // Files that come with the card are no history entries.
    expect(await db.cardActivity.count({ where: { cardId: card.id, type: "attachmentAdded" } })).toBe(0);

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import.focalboard" } });
    expect(JSON.parse(audit.details ?? "{}")).toMatchObject({ into: false, cards: 4, templates: 1, files: 2, filesSkipped: 1 });
  });

  it("adds to an existing board, matching columns and fields by name", async () => {
    as("owner");
    const res = await post(ARCHIVE, { boardId });
    expect(res.json).toMatchObject({ ok: true, board: { id: boardId, name: "Existing" } });
    const columns = await db.boardColumn.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    expect(columns.map((c) => c.name)).toEqual(["to do", "No Status", "Doing", "Done"]);
    const fields = await db.boardCustomField.findMany({ where: { boardId } });
    expect(fields.filter((f) => f.name === "Estimate")).toHaveLength(1);
  });

  it("leaves out files larger than ATTACHMENT_MAX_MB", async () => {
    process.env.ATTACHMENT_MAX_MB = "0.00001"; // about 10 bytes
    as("member");
    expect((await post(ARCHIVE, { preview: "1" })).json).toMatchObject({ files: 0, filesTooLarge: 2, filesMissing: 1 });
    const res = await post(ARCHIVE);
    expect(res.json).toMatchObject({ ok: true, files: 0, filesSkipped: 3 });
    expect(await db.cardAttachment.count()).toBe(0);
  });
});
