import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";
import { PLANKA_API_KEY, PLANKA_PASSWORD, PLANKA_PDF, PLANKA_PNG, PLANKA_TOTP, startFakePlanka, type FakePlanka } from "./fake-planka";

// PLANKA import route (docs/IMPORT_PLANKA.md) against a fake PLANKA server
// on localhost: sign-in steps, the sealed pass, preview, the write into a
// new or an existing board, the files downloaded onto the cards, sign-out
// and the audit entry.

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

process.env.AUTH_SECRET ??= "test-secret-for-planka-import-only";
const route = await import("@/app/api/import/planka/route");
const { setLimiter, MemoryLimiter } = await import("@/lib/limiter");

let db: PrismaClient;
let cleanup: () => Promise<void>;
type Who = "admin" | "marta" | "owner" | "member" | "guest";
const users = {} as Record<Who, SessionUser>;
let boardId: string;
let planka: FakePlanka;
let attachmentsDir: string;

function as(who: Who | null) {
  holder.user = who ? users[who] : null;
}

async function post(body: Record<string, unknown>) {
  const res = await route.POST(
    new NextRequest("http://localhost/api/import/planka", { method: "POST", body: JSON.stringify(body), headers: { host: "localhost" } })
  );
  return { status: res.status, json: await res.json() };
}

async function connect(extra: Record<string, unknown> = {}) {
  return post({ action: "connect", url: `${planka.url}/boards/1`, login: "admin", password: PLANKA_PASSWORD, ...extra });
}

beforeAll(async () => {
  attachmentsDir = mkdtempSync(path.join(tmpdir(), "kanbun-planka-att-"));
  process.env.ATTACHMENTS_DIR = attachmentsDir;
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  const people: [Who, string, string | null][] = [
    ["admin", "admin", "admin@example.com"],
    ["marta", "member", "marta@example.com"],
    ["owner", "member", null],
    ["member", "member", null],
    ["guest", "guest", null],
  ];
  for (const [who, role, email] of people) {
    const u = await db.user.create({ data: { username: who, passwordHash: "x", displayName: who, role, email } });
    users[who] = { id: u.id, username: u.username, displayName: who, role };
  }
}, 60_000);

afterAll(async () => {
  await cleanup();
  delete process.env.ATTACHMENTS_DIR;
  rmSync(attachmentsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  setLimiter(new MemoryLimiter());
  as("admin");
  planka = await startFakePlanka({ totpFor: "totp-user", termsFor: "terms-user" });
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
    },
  });
  boardId = board.id;
});

afterEach(async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  await planka.close();
});

describe("signing in to PLANKA", () => {
  it("needs a session and refuses guests", async () => {
    as(null);
    expect((await connect()).status).toBe(401);
    as("guest");
    expect((await connect()).json).toMatchObject({ ok: false, error: "forbidden" });
  });

  it("signs in with a password and lists the boards", async () => {
    const res = await connect();
    expect(res.json).toMatchObject({
      ok: true,
      version: "2.3.1",
      boards: [
        { id: "1", name: "Website relaunch", project: "Marketing" },
        { id: "2", name: "Newsletter", project: "Marketing" },
      ],
    });
    // The pass is sealed: the PLANKA token is not in it as plain text.
    expect(typeof res.json.pass).toBe("string");
    expect(res.json.pass).not.toContain("token-");
  });

  it("signs in with an API key", async () => {
    const res = await post({ action: "connect", url: planka.url, apiKey: PLANKA_API_KEY });
    expect(res.json).toMatchObject({ ok: true, boards: [{ id: "1" }, { id: "2" }] });
    expect(planka.calls).not.toContain("POST /api/access-tokens");
  });

  it("asks for the two-factor code, then signs in", async () => {
    const first = await connect({ login: "totp-user" });
    expect(first.json).toMatchObject({ ok: true, step: "totp" });
    expect((await post({ action: "totp", pending: first.json.pending, code: "000000" })).json).toMatchObject({ error: "plankaTotp" });
    const second = await post({ action: "totp", pending: first.json.pending, code: PLANKA_TOTP });
    expect(second.json).toMatchObject({ ok: true, boards: [{ id: "1" }, { id: "2" }] });
  });

  it("explains wrong passwords, PLANKA's terms, PLANKA 1 and other sites", async () => {
    expect((await connect({ password: "nope" })).json).toMatchObject({ ok: false, error: "plankaLogin" });
    expect((await connect({ login: "terms-user" })).json).toMatchObject({ ok: false, error: "plankaTerms" });
    expect(planka.calls).toContain("POST /api/access-tokens/revoke-pending-token");
    expect((await connect({ url: "ftp://example.com" })).json).toMatchObject({ error: "plankaUrl" });

    const v1 = await startFakePlanka({ v1: true });
    try {
      expect((await post({ action: "connect", url: v1.url, login: "admin", password: PLANKA_PASSWORD })).json).toMatchObject({ error: "plankaV1" });
    } finally {
      await v1.close();
    }
  });

  it("does not connect to private addresses unless allowed", async () => {
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    expect((await connect()).json).toMatchObject({ ok: false, error: "plankaBlocked" });
    expect(planka.calls).toEqual([]);
  });

  it("binds the pass to the Kanbun user who signed in", async () => {
    const { json } = await connect();
    as("marta");
    expect((await post({ action: "preview", pass: json.pass, board: "1" })).json).toMatchObject({ error: "plankaPass" });
    expect((await post({ action: "preview", pass: "v1:forged", board: "1" })).status).toBe(401);
  });

  it("signs out of PLANKA on cancel", async () => {
    const { json } = await connect();
    expect((await post({ action: "cancel", pass: json.pass })).json).toEqual({ ok: true });
    expect(planka.signedOut).toEqual(["token-1"]);
    // The token is gone in PLANKA, so the pass no longer works.
    expect((await post({ action: "preview", pass: json.pass, board: "1" })).json).toMatchObject({ error: "plankaPass" });
  });
});

describe("importing a PLANKA board", () => {
  it("previews without writing anything", async () => {
    const { json } = await connect();
    const res = await post({ action: "preview", pass: json.pass, board: "1" });
    expect(res.json).toMatchObject({
      ok: true,
      preview: true,
      name: "Website relaunch",
      stats: { columns: 3, cards: 3, comments: 2, checklistItems: 2, tags: 2 },
      columns: [
        { name: "To do", cards: 1, exists: false },
        { name: "Doing", cards: 1, exists: false },
        { name: "Done", cards: 1, exists: false },
      ],
      fields: [{ name: "Contact" }, { name: "Budget" }, { name: "Quarter" }],
      skippedFields: [],
      members: 2,
      // The preview does not download: the file PLANKA lost still counts.
      files: 3,
      filesTooLarge: 1,
      maxFileMb: 10,
      unmatchedUsers: ["Olek Planka (@olek_planka)"],
    });
    expect(await db.board.count()).toBe(1);
    expect(planka.signedOut).toEqual([]);
  });

  it("imports into a new board, signs out and writes the audit log", async () => {
    const { json } = await connect();
    const res = await post({ action: "import", pass: json.pass, board: "1" });
    // Two files stored; left out: the one over the limit and the one PLANKA lost.
    expect(res.json).toMatchObject({ ok: true, board: { name: "Website relaunch" }, stats: { cards: 3, comments: 2 }, files: 2, filesSkipped: 2 });
    expect(planka.signedOut).toEqual(["token-1"]);
    // Downloaded with the token as PLANKA's cookie, before signing out; the
    // file over the limit is not asked for.
    const downloads = planka.calls.filter((c) => c.startsWith("GET /attachments/"));
    expect(downloads).toEqual(["GET /attachments/901/download/logo.png", "GET /attachments/902/download/brief.pdf", "GET /attachments/904/download/old.txt"]);
    expect(planka.calls.indexOf("DELETE /api/access-tokens/me")).toBeGreaterThan(planka.calls.indexOf(downloads[2]));

    const board = await db.board.findUniqueOrThrow({
      where: { id: res.json.board.id },
      include: {
        members: { include: { user: true } },
        columns: {
          orderBy: { position: "asc" },
          include: {
            cards: {
              include: {
                assignees: { include: { user: true } },
                comments: true,
                fieldValues: { include: { field: true } },
                timeEntries: true,
                attachments: { orderBy: { createdAt: "asc" } },
              },
            },
          },
        },
        customFields: { orderBy: { position: "asc" } },
      },
    });
    expect(board.columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
    // Marta is a viewer in PLANKA, but assigned to a card, so a member here.
    expect(board.members.map((m) => [m.user.username, m.role]).sort()).toEqual([
      ["admin", "owner"],
      ["marta", "member"],
    ]);
    expect(board.customFields.map((f) => [f.name, f.type, f.showOnCard])).toEqual([
      ["Contact", "text", true],
      ["Budget", "text", false],
      ["Quarter", "text", false],
    ]);
    const card = board.columns[0].cards[0];
    expect(card.title).toBe("Hero illustrations");
    expect(card.assignees.map((a) => a.user.username)).toEqual(["marta"]);
    expect(card.comments).toHaveLength(2);
    expect(card.timeEntries.map((e) => e.minutes)).toEqual([90]);
    expect(card.fieldValues.map((v) => [v.field.name, v.value])).toEqual(
      expect.arrayContaining([["Contact", "Jan Kowalski"]])
    );
    // The cover first, then the other file; stored by the importer.
    expect(card.attachments.map((a) => [a.fileName, a.mimeType, a.size, a.uploaderId])).toEqual([
      ["logo.png", "image/png", PLANKA_PNG.length, users.admin.id],
      ["Brief.pdf", "application/pdf", PLANKA_PDF.length, users.admin.id],
    ]);
    const stored = card.attachments[1].storageKey;
    expect(readFileSync(path.join(attachmentsDir, stored.slice(0, 2), stored))).toEqual(PLANKA_PDF);
    // The file over the limit is named on its card.
    const copy = board.columns[1].cards[0];
    expect(copy.description).toBe("Files left out of the import (larger than 10 MB):\n\n- Walkthrough.mp4 (900 MB)");

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import.planka" } });
    const details = JSON.parse(audit.details ?? "{}");
    expect(details).toMatchObject({ access: "token", into: false, cards: 3, files: 2, filesSkipped: 2, unmatchedUsers: 1 });
    // The audit log has the host, never the token.
    expect(audit.details).not.toContain("token-");
  });

  it("imports into an existing board for its owner, without changing who is on it", async () => {
    as("owner");
    const { json } = await connect();
    as("member");
    // A member of the board who did not sign in can not use the pass.
    expect((await post({ action: "import", pass: json.pass, board: "1", boardId })).json).toMatchObject({ error: "forbidden" });
    as("owner");
    const res = await post({ action: "import", pass: json.pass, board: "1", boardId });
    expect(res.json).toMatchObject({ ok: true, board: { id: boardId, name: "Existing" } });
    const members = await db.boardMember.findMany({ where: { boardId } });
    expect(members).toHaveLength(2);
    // "To do" matches the board's "to do" column.
    expect(await db.boardColumn.count({ where: { boardId } })).toBe(3);
  });

  it("reports a board PLANKA does not have", async () => {
    const { json } = await connect();
    expect((await post({ action: "preview", pass: json.pass, board: "99" })).json).toMatchObject({ error: "plankaBoardMissing" });
    expect((await post({ action: "preview", pass: json.pass, board: "../users" })).json).toMatchObject({ error: "plankaBoardMissing" });
  });
});
