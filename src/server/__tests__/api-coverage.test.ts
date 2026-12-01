import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { createTestDb } from "./test-db";

// The REST API routes added for Phase 7 item 8 (checklists, tag creation,
// attachments, search, automation rule writes), called like Next.js calls
// them: real bearer tokens, scopes, the error shape, a real SQLite database
// with the FTS5 index, and attachment files on disk or in a small S3.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  events: [] as { boardId: string; event: string; cardId: string; extra?: Record<string, unknown> }[],
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
// createTestDb() is always SQLite, whatever DATABASE_URL says (the PostgreSQL
// CI job sets it to Postgres): keep search on the FTS5 path.
vi.mock("@/lib/db-provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-provider")>()),
  dbProvider: () => "sqlite",
  isPostgres: () => false,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The API never reads the session.
vi.mock("@/auth", () => ({ auth: async () => null, requireUser: async () => null, requirePageUser: async () => null }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: (boardId: string, event: string, input: { cardId: string; extra?: Record<string, unknown> }) => {
    holder.events.push({ boardId, event, cardId: input.cardId, extra: input.extra });
  },
}));

const { generateToken, hashToken, tokenPrefix } = await import("@/lib/api-tokens");
const checklistRoute = await import("@/app/api/v1/cards/[cardId]/checklist/route");
const checklistItemRoute = await import("@/app/api/v1/checklist/[itemId]/route");
const tagsRoute = await import("@/app/api/v1/boards/[boardId]/tags/route");
const attachmentsRoute = await import("@/app/api/v1/cards/[cardId]/attachments/route");
const attachmentRoute = await import("@/app/api/v1/attachments/[attachmentId]/route");
const attachmentContentRoute = await import("@/app/api/v1/attachments/[attachmentId]/content/route");
const searchRoute = await import("@/app/api/v1/search/route");
const boardAutomationsRoute = await import("@/app/api/v1/boards/[boardId]/automations/route");
const automationRoute = await import("@/app/api/v1/automations/[ruleId]/route");
const { snippetJson } = await import("@/server/api/search");
const { thumbnailKey } = await import("@/server/attachment-storage");
const { MARK_END, MARK_START } = await import("@/lib/search-query");

let db: PrismaClient;
let cleanup: () => Promise<void>;
let filesDir: string;

// People: an instance admin who is on no board, the board owner, a member,
// and someone who is not on the board.
let owner: string;
let member: string;
let outsider: string;
const tokens: Record<string, { read: string; write: string }> = {};

let boardId: string;
let todo: string;
let done: string;
let cardId: string;
let otherBoardId: string;
let otherCardId: string;

async function makeToken(userId: string, scopes: "read" | "write"): Promise<string> {
  const raw = generateToken();
  await db.apiToken.create({ data: { userId, name: `${scopes} token`, tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes } });
  return raw;
}

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  process.env.API_RATE_LIMIT = "100000";
  filesDir = mkdtempSync(path.join(tmpdir(), "kanbun-api-files-"));
  process.env.ATTACHMENTS_DIR = filesDir;
  for (const [name, role] of [
    ["ada", "admin"],
    ["olga", "member"],
    ["max", "member"],
    ["otto", "member"],
  ] as const) {
    const user = await db.user.create({ data: { username: name, passwordHash: "x", displayName: name.toUpperCase(), role } });
    tokens[name] = { read: await makeToken(user.id, "read"), write: await makeToken(user.id, "write") };
    if (name === "olga") owner = user.id;
    if (name === "max") member = user.id;
    if (name === "otto") outsider = user.id;
  }
}, 60_000);

afterAll(async () => {
  delete process.env.ATTACHMENTS_DIR;
  delete process.env.API_RATE_LIMIT;
  rmSync(filesDir, { recursive: true, force: true });
  await cleanup();
});

beforeEach(async () => {
  holder.events.length = 0;
  await db.board.deleteMany();
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Website relaunch",
      members: { create: [{ userId: owner, role: "owner" }, { userId: member, role: "member" }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  boardId = board.id;
  [todo, done] = board.columns.map((c) => c.id);
  cardId = (await db.taskCard.create({ data: { columnId: todo, title: "Responsive navigation", position: 0 } })).id;
  const other = await db.board.create({
    data: {
      name: "Payroll",
      members: { create: [{ userId: outsider, role: "owner" }] },
      columns: { create: [{ name: "Inbox", position: 0 }] },
    },
    include: { columns: true },
  });
  otherBoardId = other.id;
  otherCardId = (await db.taskCard.create({ data: { columnId: other.columns[0].id, title: "Salaries navigation", position: 0 } })).id;
});

// ---------------------------------------------------------------------------
// Calling route handlers
// ---------------------------------------------------------------------------

type RouteHandler<P> = (req: NextRequest, route: { params: Promise<P> }) => Promise<Response>;

interface CallOptions {
  token?: string;
  json?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
}

async function call<P>(handler: RouteHandler<P>, method: string, url: string, params: P, opts: CallOptions = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(opts.json);
  } else if (opts.form) {
    body = opts.form;
  }
  const req = new NextRequest(`http://localhost/api/v1${url}`, { method, headers, body });
  const res = await handler(req, { params: Promise.resolve(params) });
  return res;
}

async function jsonOf(res: Response) {
  return res.status === 204 ? null : res.json();
}

const errorCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

// ---------------------------------------------------------------------------
// Checklist items (#18)
// ---------------------------------------------------------------------------

describe("checklist items", () => {
  const list = (token: string, id = cardId) => call(checklistRoute.GET, "GET", `/cards/${id}/checklist`, { cardId: id }, { token });
  const add = (token: string, json: unknown, id = cardId) =>
    call(checklistRoute.POST, "POST", `/cards/${id}/checklist`, { cardId: id }, { token, json });
  const patch = (token: string, itemId: string, json: unknown) =>
    call(checklistItemRoute.PATCH, "PATCH", `/checklist/${itemId}`, { itemId }, { token, json });
  const remove = (token: string, itemId: string) =>
    call(checklistItemRoute.DELETE, "DELETE", `/checklist/${itemId}`, { itemId }, { token });

  it("lets a member add, list, tick, untick, reorder and delete items", async () => {
    const a = await add(tokens.max.write, { title: "  Burger menu  " });
    expect(a.status).toBe(201);
    const first = await a.json();
    expect(first).toMatchObject({ cardId, title: "Burger menu", done: false, position: 0, assignee: null, dueDate: null });

    const b = await jsonOf(await add(tokens.max.write, { title: "Keyboard focus", assigneeId: owner, dueDate: "2026-12-24" }));
    expect(b).toMatchObject({ position: 1, assignee: { id: owner, username: "olga" }, dueDate: "2026-12-24" });
    // Insert at the top.
    const c = await jsonOf(await add(tokens.max.write, { title: "Audit", position: 0 }));

    let items = (await jsonOf(await list(tokens.max.read))).data;
    expect(items.map((i: { title: string }) => i.title)).toEqual(["Audit", "Burger menu", "Keyboard focus"]);
    expect(items.map((i: { position: number }) => i.position)).toEqual([0, 1, 2]);

    const ticked = await patch(tokens.max.write, first.id, { done: true });
    expect(ticked.status).toBe(200);
    const tickedJson = await ticked.json();
    expect(tickedJson).toMatchObject({ done: true, completedBy: { id: member } });
    expect(tickedJson.completedAt).toEqual(expect.any(String));
    // Ticking is in the card history, like the checkbox.
    const history = await db.cardActivity.findMany({ where: { cardId, type: "subtaskDone" } });
    expect(history.map((h) => JSON.parse(h.data))).toEqual([{ title: "Burger menu" }]);

    const unticked = await jsonOf(await patch(tokens.max.write, first.id, { done: false }));
    expect(unticked).toMatchObject({ done: false, completedAt: null, completedBy: null });

    // Reorder: move "Audit" to the end.
    await patch(tokens.max.write, c.id, { position: 5 });
    items = (await jsonOf(await list(tokens.max.read))).data;
    expect(items.map((i: { title: string }) => i.title)).toEqual(["Burger menu", "Keyboard focus", "Audit"]);

    // Rename, reassign, clear the due date in one request.
    const renamed = await jsonOf(await patch(tokens.max.write, b.id, { title: "Focus ring", assigneeId: null, dueDate: null }));
    expect(renamed).toMatchObject({ title: "Focus ring", assignee: null, dueDate: null });

    const deleted = await remove(tokens.max.write, c.id);
    expect(deleted.status).toBe(204);
    expect(await db.taskSubtask.count({ where: { cardId } })).toBe(2);
    expect((await remove(tokens.max.write, c.id)).status).toBe(404);

    // Every change is a card.updated webhook with "checklist".
    const updates = holder.events.filter((e) => e.event === "card.updated");
    expect(updates.length).toBeGreaterThanOrEqual(7);
    expect(updates.every((e) => e.cardId === cardId && (e.extra?.changes as string[]).includes("checklist"))).toBe(true);
  });

  it("notifies a new assignee, but not someone assigning themselves", async () => {
    await add(tokens.max.write, { title: "Self", assigneeId: member });
    await add(tokens.max.write, { title: "For Olga", assigneeId: owner });
    const notes = await db.notification.findMany({ where: { type: "subtaskAssigned", cardId } });
    expect(notes.map((n) => n.userId)).toEqual([owner]);
    expect(JSON.parse(notes[0].data ?? "{}")).toMatchObject({ item: "For Olga" });
  });

  it("reorders by place in the list, even when stored positions have gaps", async () => {
    const [a, b, c] = await Promise.all(
      [
        ["A", 0],
        ["B", 2],
        ["C", 5],
      ].map(([title, position]) => db.taskSubtask.create({ data: { cardId, title: title as string, position: position as number } }))
    );
    // B is second (index 1) but stored at 2: moving it to index 2 must still move it.
    await patch(tokens.max.write, b.id, { position: 2 });
    const items = (await jsonOf(await list(tokens.max.read))).data;
    expect(items.map((i: { id: string }) => i.id)).toEqual([a.id, c.id, b.id]);
    expect(items.map((i: { position: number }) => i.position)).toEqual([0, 1, 2]);
  });

  it("sends nothing when a change changes nothing", async () => {
    const item = await jsonOf(await add(tokens.max.write, { title: "Once" }));
    holder.events.length = 0;
    const res = await patch(tokens.max.write, item.id, { title: "Once", done: false, position: 0 });
    expect(res.status).toBe(200);
    expect(holder.events).toEqual([]);
  });

  it("refuses assignees who are not active board members", async () => {
    const res = await add(tokens.max.write, { title: "X", assigneeId: outsider });
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe("validation_failed");
    const item = await jsonOf(await add(tokens.max.write, { title: "Y" }));
    expect((await patch(tokens.max.write, item.id, { assigneeId: outsider })).status).toBe(422);
  });

  it("validates titles, positions and due dates", async () => {
    expect((await add(tokens.max.write, { title: "   " })).status).toBe(422);
    expect((await add(tokens.max.write, { title: "x".repeat(201) })).status).toBe(422);
    expect((await add(tokens.max.write, { title: "x", position: -1 })).status).toBe(422);
    expect((await add(tokens.max.write, { title: "x", dueDate: "next week" })).status).toBe(422);
  });

  it("needs the write scope to change anything, but a read token can list", async () => {
    expect((await list(tokens.max.read)).status).toBe(200);
    const res = await add(tokens.max.read, { title: "Nope" });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("insufficient_scope");
    const item = await jsonOf(await add(tokens.max.write, { title: "Mine" }));
    expect(await errorCode(await patch(tokens.max.read, item.id, { done: true }))).toBe("insufficient_scope");
    expect(await errorCode(await remove(tokens.max.read, item.id))).toBe("insufficient_scope");
  });

  it("answers 403 without board access and 404 for unknown cards and items, like the card endpoints", async () => {
    const res = await list(tokens.otto.read);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("forbidden");
    expect((await add(tokens.otto.write, { title: "Sneaky" })).status).toBe(403);
    const item = await jsonOf(await add(tokens.max.write, { title: "Private" }));
    expect((await patch(tokens.otto.write, item.id, { done: true })).status).toBe(403);
    expect((await remove(tokens.otto.write, item.id)).status).toBe(403);
    expect((await db.taskSubtask.findUniqueOrThrow({ where: { id: item.id } })).done).toBe(false);

    expect((await list(tokens.max.read, "nope")).status).toBe(404);
    expect((await patch(tokens.max.write, "nope", { done: true })).status).toBe(404);
    // Admins reach every board.
    expect((await list(tokens.ada.read)).status).toBe(200);
  });

  it("answers 401 without a token", async () => {
    const res = await list("");
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe("unauthorized");
  });
});

// ---------------------------------------------------------------------------
// Tags (#19)
// ---------------------------------------------------------------------------

describe("creating tags", () => {
  const create = (token: string, json: unknown, id = boardId) =>
    call(tagsRoute.POST, "POST", `/boards/${id}/tags`, { boardId: id }, { token, json });
  const list = (token: string) => call(tagsRoute.GET, "GET", `/boards/${boardId}/tags`, { boardId }, { token });

  it("lets the board owner create a tag that the list then shows", async () => {
    const res = await create(tokens.olga.write, { name: " Bug ", color: "dc2626" });
    expect(res.status).toBe(201);
    const tag = await res.json();
    expect(tag).toEqual({ id: expect.any(String), boardId, name: "Bug", color: "#dc2626" });
    await create(tokens.olga.write, { name: "Feature", color: "#2563eb" });
    const listed = (await jsonOf(await list(tokens.max.read))).data;
    expect(listed.map((t: { name: string }) => t.name)).toEqual(["Bug", "Feature"]);
  });

  it("answers 409 tag_exists with the existing id for a name already on the board (any case)", async () => {
    const first = await jsonOf(await create(tokens.olga.write, { name: "Bug", color: "#dc2626" }));
    const res = await create(tokens.olga.write, { name: "bug", color: "#000000" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatchObject({ code: "tag_exists", details: { tagId: first.id } });
    expect(await db.boardTag.count({ where: { boardId } })).toBe(1);
  });

  it("validates name and colour like board settings", async () => {
    expect((await create(tokens.olga.write, { name: "", color: "#dc2626" })).status).toBe(422);
    expect((await create(tokens.olga.write, { name: "x".repeat(41), color: "#dc2626" })).status).toBe(422);
    expect((await create(tokens.olga.write, { name: "Bug", color: "red" })).status).toBe(422);
    expect((await create(tokens.olga.write, { name: "Bug" })).status).toBe(422);
  });

  it("is for board owners and admins with a write token", async () => {
    const member = await create(tokens.max.write, { name: "Bug", color: "#dc2626" });
    expect(member.status).toBe(403);
    expect(await errorCode(member)).toBe("forbidden");
    expect(await errorCode(await create(tokens.olga.read, { name: "Bug", color: "#dc2626" }))).toBe("insufficient_scope");
    expect((await create(tokens.otto.write, { name: "Bug", color: "#dc2626" })).status).toBe(403);
    expect((await create(tokens.ada.write, { name: "Bug", color: "#dc2626" })).status).toBe(201);
    expect(await db.boardTag.count({ where: { boardId } })).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Attachments (#20)
// ---------------------------------------------------------------------------

function fileForm(bytes: Uint8Array | string, name: string, type: string): FormData {
  const form = new FormData();
  form.set("file", new File([typeof bytes === "string" ? bytes : Buffer.from(bytes)], name, { type }));
  return form;
}

async function widePng(): Promise<Buffer> {
  return sharp({ create: { width: 800, height: 400, channels: 3, background: { r: 37, g: 99, b: 235 } } }).png().toBuffer();
}

describe("attachments", () => {
  const upload = (token: string, form: FormData, id = cardId) =>
    call(attachmentsRoute.POST, "POST", `/cards/${id}/attachments`, { cardId: id }, { token, form });
  const list = (token: string, id = cardId) =>
    call(attachmentsRoute.GET, "GET", `/cards/${id}/attachments`, { cardId: id }, { token });
  const get = (token: string, attachmentId: string) =>
    call(attachmentRoute.GET, "GET", `/attachments/${attachmentId}`, { attachmentId }, { token });
  const download = (token: string, attachmentId: string, query = "") =>
    call(attachmentContentRoute.GET, "GET", `/attachments/${attachmentId}/content${query}`, { attachmentId }, { token });
  const remove = (token: string, attachmentId: string) =>
    call(attachmentRoute.DELETE, "DELETE", `/attachments/${attachmentId}`, { attachmentId }, { token });

  afterEach(() => {
    delete process.env.ATTACHMENT_MAX_MB;
  });

  it("uploads to the local store, lists, reads and downloads the file", async () => {
    const res = await upload(tokens.max.write, fileForm("hello, world\n", "notes.txt", "text/plain"));
    expect(res.status).toBe(201);
    const attachment = await res.json();
    expect(attachment).toMatchObject({
      cardId,
      fileName: "notes.txt",
      mimeType: "text/plain",
      size: 13,
      width: null,
      uploader: { id: member, username: "max" },
      downloadUrl: `/api/v1/attachments/${attachment.id}/content`,
      thumbnailUrl: null,
    });
    const row = await db.cardAttachment.findUniqueOrThrow({ where: { id: attachment.id } });
    const onDisk = path.join(filesDir, row.storageKey.slice(0, 2), row.storageKey);
    expect((await import("node:fs")).readFileSync(onDisk, "utf8")).toBe("hello, world\n");

    expect((await jsonOf(await list(tokens.max.read))).data.map((a: { id: string }) => a.id)).toEqual([attachment.id]);
    expect(await jsonOf(await get(tokens.olga.read, attachment.id))).toEqual(attachment);

    const file = await download(tokens.olga.read, attachment.id);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("hello, world\n");
    expect(file.headers.get("content-type")).toBe("text/plain");
    expect(file.headers.get("content-disposition")).toMatch(/^attachment; filename="notes.txt"/);
    expect(file.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file.headers.get("cache-control")).toBe("no-store");
    expect(file.headers.get("x-ratelimit-limit")).toBe("100000");

    // Card history and a card.updated webhook with "attachments".
    expect(await db.cardActivity.count({ where: { cardId, type: "attachmentAdded" } })).toBe(1);
    expect(holder.events).toContainEqual(expect.objectContaining({ event: "card.updated", cardId, extra: { changes: ["attachments"] } }));
  });

  it("makes a WebP thumbnail of a large image, like uploads from the app", async () => {
    const png = await widePng();
    const attachment = await jsonOf(await upload(tokens.max.write, fileForm(png, "screen.png", "image/png")));
    expect(attachment).toMatchObject({ mimeType: "image/png", width: 800, height: 400 });
    expect(attachment.thumbnailUrl).toBe(`/api/v1/attachments/${attachment.id}/content?thumb=1`);
    const row = await db.cardAttachment.findUniqueOrThrow({ where: { id: attachment.id } });
    const thumbPath = path.join(filesDir, row.storageKey.slice(0, 2), thumbnailKey(row.storageKey));
    expect((await import("node:fs")).existsSync(thumbPath)).toBe(true);

    const thumb = await download(tokens.max.read, attachment.id, "?thumb=1");
    expect(thumb.headers.get("content-type")).toBe("image/webp");
    const meta = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata();
    expect(meta.width).toBe(480);
    const original = await download(tokens.max.read, attachment.id);
    expect(original.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await original.arrayBuffer()).equals(png)).toBe(true);
  });

  it("serves active types as opaque bytes and never trusts a claimed image type", async () => {
    const svg = await jsonOf(await upload(tokens.max.write, fileForm("<svg onload=alert(1)>", "x.svg", "image/svg+xml")));
    expect(svg.mimeType).toBe("image/svg+xml");
    expect((await download(tokens.max.read, svg.id)).headers.get("content-type")).toBe("application/octet-stream");
    const fake = await jsonOf(await upload(tokens.max.write, fileForm("not a png", "x.png", "image/png")));
    expect(fake.mimeType).toBe("application/octet-stream");
  });

  it("honours ATTACHMENT_MAX_MB and refuses empty, missing and non-multipart uploads", async () => {
    process.env.ATTACHMENT_MAX_MB = "0.001"; // 1 KiB (rounded to 1049 bytes)
    const big = await upload(tokens.max.write, fileForm("x".repeat(2000), "big.txt", "text/plain"));
    expect(big.status).toBe(413);
    expect(await errorCode(big)).toBe("payload_too_large");
    // Far over the limit (beyond the multipart slack) is refused too.
    const huge = await upload(tokens.max.write, fileForm("x".repeat(200_000), "huge.txt", "text/plain"));
    expect(huge.status).toBe(413);
    expect(await db.cardAttachment.count()).toBe(0);

    const empty = await upload(tokens.max.write, fileForm("", "empty.txt", "text/plain"));
    expect(empty.status).toBe(422);
    const noFile = new FormData();
    noFile.set("other", "x");
    const missing = await upload(tokens.max.write, noFile);
    expect(missing.status).toBe(400);
    expect(await errorCode(missing)).toBe("bad_request");
    const asJson = await call(attachmentsRoute.POST, "POST", `/cards/${cardId}/attachments`, { cardId }, { token: tokens.max.write, json: { file: "x" } });
    expect(asJson.status).toBe(415);
    expect(await errorCode(asJson)).toBe("unsupported_media_type");
  });

  it("lets a read token list and download but not upload or delete", async () => {
    const attachment = await jsonOf(await upload(tokens.max.write, fileForm("a", "a.txt", "text/plain")));
    expect((await list(tokens.max.read)).status).toBe(200);
    expect((await download(tokens.max.read, attachment.id)).status).toBe(200);
    expect(await errorCode(await upload(tokens.max.read, fileForm("b", "b.txt", "text/plain")))).toBe("insufficient_scope");
    expect(await errorCode(await remove(tokens.max.read, attachment.id))).toBe("insufficient_scope");
    expect(await db.cardAttachment.count()).toBe(1);
  });

  it("keeps people without board access out", async () => {
    const attachment = await jsonOf(await upload(tokens.max.write, fileForm("secret", "s.txt", "text/plain")));
    expect((await list(tokens.otto.read)).status).toBe(403);
    expect((await get(tokens.otto.read, attachment.id)).status).toBe(403);
    expect((await download(tokens.otto.read, attachment.id)).status).toBe(403);
    expect((await upload(tokens.otto.write, fileForm("x", "x.txt", "text/plain"))).status).toBe(403);
    expect((await remove(tokens.otto.write, attachment.id)).status).toBe(403);
    expect((await get(tokens.max.read, "nope")).status).toBe(404);
    expect((await download(tokens.max.read, "nope")).status).toBe(404);
  });

  it("lets the uploader or a board owner delete, not another member", async () => {
    const mine = await jsonOf(await upload(tokens.olga.write, fileForm("o", "o.txt", "text/plain")));
    const forbidden = await remove(tokens.max.write, mine.id);
    expect(forbidden.status).toBe(403);
    const theirs = await jsonOf(await upload(tokens.max.write, fileForm("m", "m.txt", "text/plain")));
    expect((await remove(tokens.max.write, theirs.id)).status).toBe(204);
    expect((await remove(tokens.olga.write, mine.id)).status).toBe(204);
    expect(await db.cardAttachment.count()).toBe(0);
    expect(await db.cardActivity.count({ where: { cardId, type: "attachmentRemoved" } })).toBe(2);
    expect((await download(tokens.max.read, mine.id)).status).toBe(404);
  });

  describe("with S3 storage", () => {
    let server: Server;
    const objects = new Map<string, Buffer>();
    const readBody = (req: IncomingMessage) =>
      new Promise<Buffer>((resolve) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => resolve(Buffer.concat(chunks)));
      });

    beforeAll(async () => {
      // A minimal path-style S3: PUT, GET and DELETE objects (signatures are
      // checked in s3.test.ts).
      server = createServer(async (req, res) => {
        const body = await readBody(req);
        const key = decodeURIComponent(new URL(`http://x${req.url}`).pathname);
        if (req.method === "PUT") {
          objects.set(key, body);
          res.writeHead(200, { etag: '"x"' }).end();
        } else if (req.method === "GET") {
          const obj = objects.get(key);
          if (!obj) {
            res.writeHead(404, { "content-type": "application/xml" }).end("<Error><Code>NoSuchKey</Code></Error>");
          } else res.writeHead(200, { "content-length": String(obj.length) }).end(obj);
        } else if (req.method === "DELETE") {
          objects.delete(key);
          res.writeHead(204).end();
        } else res.writeHead(405).end();
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as AddressInfo).port;
      Object.assign(process.env, {
        ATTACHMENTS_S3_BUCKET: "kanbun",
        ATTACHMENTS_S3_ENDPOINT: `http://127.0.0.1:${port}`,
        ATTACHMENTS_S3_ACCESS_KEY_ID: "test",
        ATTACHMENTS_S3_SECRET_ACCESS_KEY: "test-secret",
        ATTACHMENTS_S3_PREFIX: "files",
      });
    });

    afterAll(async () => {
      for (const k of ["ATTACHMENTS_S3_BUCKET", "ATTACHMENTS_S3_ENDPOINT", "ATTACHMENTS_S3_ACCESS_KEY_ID", "ATTACHMENTS_S3_SECRET_ACCESS_KEY", "ATTACHMENTS_S3_PREFIX"]) {
        delete process.env[k];
      }
      await new Promise((resolve) => server.close(resolve));
    });

    it("stores uploads, thumbnails included, in the bucket and downloads them from there", async () => {
      const png = await widePng();
      const attachment = await jsonOf(await upload(tokens.max.write, fileForm(png, "s3.png", "image/png")));
      const row = await db.cardAttachment.findUniqueOrThrow({ where: { id: attachment.id } });
      expect(objects.get(`/kanbun/files/${row.storageKey}`)?.equals(png)).toBe(true);
      expect(objects.has(`/kanbun/files/${thumbnailKey(row.storageKey)}`)).toBe(true);

      const file = await download(tokens.max.read, attachment.id);
      expect(Buffer.from(await file.arrayBuffer()).equals(png)).toBe(true);
      expect((await download(tokens.max.read, attachment.id, "?thumb=1")).headers.get("content-type")).toBe("image/webp");

      expect((await remove(tokens.max.write, attachment.id)).status).toBe(204);
      expect(objects.has(`/kanbun/files/${row.storageKey}`)).toBe(false);
      expect(objects.has(`/kanbun/files/${thumbnailKey(row.storageKey)}`)).toBe(false);
    });

    it("answers 503 storage_unavailable when the bucket refuses the file", async () => {
      process.env.ATTACHMENTS_S3_ENDPOINT = "http://127.0.0.1:1";
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const res = await upload(tokens.max.write, fileForm("x", "x.txt", "text/plain"));
        expect(res.status).toBe(503);
        expect(await errorCode(res)).toBe("storage_unavailable");
        expect(await db.cardAttachment.count()).toBe(0);
      } finally {
        quiet.mockRestore();
        process.env.ATTACHMENTS_S3_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      }
    });
  });
});

// ---------------------------------------------------------------------------
// Search (#21)
// ---------------------------------------------------------------------------

describe("GET /search", () => {
  const search = (token: string, query: string) => call(searchRoute.GET, "GET", `/search${query}`, {}, { token });

  it("finds cards by title, description and comment, only on boards the user can open", async () => {
    await db.taskCard.update({ where: { id: cardId }, data: { description: "Collapse the navigation into a menu on phones." } });
    const other = await db.taskCard.create({ data: { columnId: done, title: "Footer links", position: 0 } });
    await db.taskCardComment.create({ data: { cardId: other.id, body: "Check the navigation in the footer too" } });

    const page = await jsonOf(await search(tokens.max.read, "?q=navigation"));
    expect(page.next).toBeNull();
    const ids = page.data.map((h: { id: string }) => h.id);
    // Title match first; the outsider's board is not searched.
    expect(ids).toEqual([cardId, other.id]);
    expect(ids).not.toContain(otherCardId);
    expect(page.data[0]).toMatchObject({
      boardId,
      boardName: "Website relaunch",
      columnId: todo,
      columnName: "To do",
      title: "Responsive navigation",
      archived: false,
    });
    const commentHit = page.data[1];
    expect(commentHit.snippet).toContain("navigation");
    expect(commentHit.highlights).toHaveLength(1);
    const { start, end } = commentHit.highlights[0];
    expect(commentHit.snippet.slice(start, end).toLowerCase()).toBe("navigation");

    // The outsider sees only their own board; an admin sees both.
    const outsider = (await jsonOf(await search(tokens.otto.read, "?q=navigation"))).data;
    expect(outsider.map((h: { id: string }) => h.id)).toEqual([otherCardId]);
    const admin = (await jsonOf(await search(tokens.ada.read, "?q=navigation"))).data;
    expect(admin.map((h: { id: string }) => h.id).sort()).toEqual([cardId, other.id, otherCardId].sort());
  });

  it("matches without accents, including Polish ł", async () => {
    await db.taskCard.create({ data: { columnId: todo, title: "Żółta łódź", position: 1 } });
    const hits = (await jsonOf(await search(tokens.max.read, "?q=lodz"))).data;
    expect(hits.map((h: { title: string }) => h.title)).toEqual(["Żółta łódź"]);
  });

  it("finds archived cards and marks them, but leaves archived boards out", async () => {
    await db.taskCard.update({ where: { id: cardId }, data: { archivedAt: new Date() } });
    const hit = (await jsonOf(await search(tokens.max.read, "?q=responsive"))).data[0];
    expect(hit).toMatchObject({ id: cardId, archived: true });
    await db.board.update({ where: { id: boardId }, data: { archived: true } });
    expect((await jsonOf(await search(tokens.max.read, "?q=responsive"))).data).toEqual([]);
  });

  it("paginates with limit and cursor without repeating cards", async () => {
    for (let i = 0; i < 5; i += 1) await db.taskCard.create({ data: { columnId: todo, title: `Release ${i}`, position: i + 1 } });
    const seen: string[] = [];
    let cursor: string | null = "";
    let pages = 0;
    while (cursor !== null) {
      const query: string = `?q=release&limit=2${cursor ? `&cursor=${cursor}` : ""}`;
      const page: { data: { id: string }[]; next: string | null } = await jsonOf(await search(tokens.max.read, query));
      seen.push(...page.data.map((h) => h.id));
      cursor = page.next;
      pages += 1;
    }
    expect(pages).toBe(3);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
  });

  it("answers 422 for a missing, empty or too long q, and an empty page when q has no words", async () => {
    for (const query of ["", "?q=", "?q=%20%20", `?q=${"a".repeat(201)}`]) {
      const res = await search(tokens.max.read, query);
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe("validation_failed");
    }
    expect(await jsonOf(await search(tokens.max.read, "?q=%21%21%21"))).toEqual({ data: [], next: null });
    expect((await search(tokens.max.read, "?q=x&limit=0")).status).toBe(422);
  });

  it("works with a read token and needs one", async () => {
    expect((await search(tokens.max.read, "?q=navigation")).status).toBe(200);
    expect((await search("", "?q=navigation")).status).toBe(401);
  });

  it("turns snippet markers into plain text with highlight offsets", () => {
    expect(snippetJson(null)).toEqual({ snippet: null, highlights: [] });
    expect(snippetJson(`a  ${MARK_START}łódź${MARK_END}\n and ${MARK_START}more${MARK_END}`)).toEqual({
      snippet: "a łódź and more",
      highlights: [
        { start: 2, end: 6 },
        { start: 11, end: 15 },
      ],
    });
  });
});

// ---------------------------------------------------------------------------
// Automation rules (#22)
// ---------------------------------------------------------------------------

describe("automation rule writes", () => {
  const create = (token: string, json: unknown, id = boardId) =>
    call(boardAutomationsRoute.POST, "POST", `/boards/${id}/automations`, { boardId: id }, { token, json });
  const list = (token: string) => call(boardAutomationsRoute.GET, "GET", `/boards/${boardId}/automations`, { boardId }, { token });
  const patch = (token: string, ruleId: string, json: unknown) =>
    call(automationRoute.PATCH, "PATCH", `/automations/${ruleId}`, { ruleId }, { token, json });
  const remove = (token: string, ruleId: string) =>
    call(automationRoute.DELETE, "DELETE", `/automations/${ruleId}`, { ruleId }, { token });

  const doneRule = () => ({
    name: "Done cleanup",
    trigger: "cardEntersColumn",
    columnId: done,
    actions: [{ type: "completeChecklist" }, { type: "setPriority", priority: "low" }],
  });

  it("lets an owner create, update, disable and delete a rule, seen by the GET and the audit log", async () => {
    const res = await create(tokens.olga.write, doneRule());
    expect(res.status).toBe(201);
    const rule = await res.json();
    expect(rule).toMatchObject({ boardId, name: "Done cleanup", trigger: "cardEntersColumn", columnId: done, enabled: true });
    expect(rule.actions).toEqual(doneRule().actions);
    expect((await jsonOf(await list(tokens.max.read))).data).toEqual([rule]);

    const renamed = await jsonOf(await patch(tokens.olga.write, rule.id, { name: "Tidy up" }));
    expect(renamed).toMatchObject({ name: "Tidy up", trigger: "cardEntersColumn", columnId: done, actions: rule.actions });
    const disabled = await jsonOf(await patch(tokens.olga.write, rule.id, { enabled: false }));
    expect(disabled.enabled).toBe(false);

    // Switching the trigger: the rest must fit the new trigger.
    const bad = await patch(tokens.olga.write, rule.id, { trigger: "deadlinePassed" });
    expect(bad.status).toBe(422);
    const switched = await jsonOf(
      await patch(tokens.olga.write, rule.id, { trigger: "deadlinePassed", actions: [{ type: "moveToColumn", columnId: todo }] })
    );
    expect(switched).toMatchObject({ trigger: "deadlinePassed", columnId: null, actions: [{ type: "moveToColumn", columnId: todo }] });

    expect((await remove(tokens.olga.write, rule.id)).status).toBe(204);
    expect((await jsonOf(await list(tokens.max.read))).data).toEqual([]);
    expect((await remove(tokens.olga.write, rule.id)).status).toBe(404);

    const log = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(log.map((l) => l.action)).toEqual([
      "automation.create",
      "automation.update",
      "automation.update",
      "automation.update",
      "automation.delete",
    ]);
    expect(log.every((l) => l.actorId === owner && l.targetId === rule.id)).toBe(true);
    expect(JSON.parse(log[0].details)).toMatchObject({ boardId, trigger: "cardEntersColumn", via: "api" });
  });

  it("runs a rule created through the API", async () => {
    const tagId = (await db.boardTag.create({ data: { boardId, name: "Shipped", color: "#16a34a" } })).id;
    await create(tokens.olga.write, { ...doneRule(), actions: [{ type: "addTag", tagId }] });
    const { updateCard } = await import("@/server/api/service");
    const ctx = { user: { id: member, username: "max", displayName: "MAX", role: "member" }, token: { id: "t", name: "t", scopes: "write", expiresAt: null } };
    const moved = await updateCard(ctx, cardId, { columnId: done });
    expect(moved.tags.map((t) => t.name)).toEqual(["Shipped"]);
  });

  it("lets an admin write and keeps members and read tokens out", async () => {
    const asMember = await create(tokens.max.write, doneRule());
    expect(asMember.status).toBe(403);
    expect(await errorCode(asMember)).toBe("forbidden");
    expect(await errorCode(await create(tokens.olga.read, doneRule()))).toBe("insufficient_scope");
    expect((await create(tokens.otto.write, doneRule())).status).toBe(403);

    const rule = await jsonOf(await create(tokens.ada.write, doneRule()));
    expect(rule.id).toEqual(expect.any(String));
    expect((await patch(tokens.max.write, rule.id, { enabled: false })).status).toBe(403);
    expect(await errorCode(await patch(tokens.olga.read, rule.id, { enabled: false }))).toBe("insufficient_scope");
    expect((await remove(tokens.max.write, rule.id)).status).toBe(403);
    expect(await errorCode(await remove(tokens.olga.read, rule.id))).toBe("insufficient_scope");
    expect((await db.automationRule.findUniqueOrThrow({ where: { id: rule.id } })).enabled).toBe(true);
    expect(await db.auditLog.count()).toBe(1);
  });

  it("rejects invalid triggers, actions and references with 422", async () => {
    const cases: unknown[] = [
      { ...doneRule(), trigger: "cardCreated" },
      { ...doneRule(), columnId: undefined },
      { ...doneRule(), actions: [] },
      { ...doneRule(), actions: [{ type: "explode" }] },
      { ...doneRule(), actions: [{ type: "moveToColumn", columnId: todo }] },
      { ...doneRule(), actions: [{ type: "setDeadline", days: 9999 }] },
      { ...doneRule(), name: "" },
    ];
    for (const body of cases) {
      const res = await create(tokens.olga.write, body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect(await errorCode(res)).toBe("validation_failed");
    }
    const otherColumn = (await db.boardColumn.findFirstOrThrow({ where: { boardId: otherBoardId } })).id;
    const refs = await create(tokens.olga.write, {
      ...doneRule(),
      columnId: otherColumn,
      actions: [{ type: "assign", userIds: [outsider] }, { type: "addTag", tagId: "nope" }],
    });
    expect(refs.status).toBe(422);
    expect((await refs.json()).error.details).toEqual({ columnIds: [otherColumn], tagIds: ["nope"], userIds: [outsider] });
    expect(await db.automationRule.count()).toBe(0);
  });

  it("answers 409 limit_reached at 50 rules per board", async () => {
    await db.automationRule.createMany({
      data: Array.from({ length: 50 }, (_, i) => ({ boardId, name: `R${i}`, trigger: "deadlinePassed", actions: "[]" })),
    });
    const res = await create(tokens.olga.write, doneRule());
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("limit_reached");
  });
});
