import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// The MCP endpoint (docs/MCP.md): off by default, signs in with a personal
// access token, read-only tokens only read, observers only read and comment,
// both protocol eras, and the tools change cards like the REST API does.
// Real SQLite.

const holder = vi.hoisted(() => ({ db: null as unknown as PrismaClient, events: [] as string[] }));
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
// The endpoint never uses the session; this only keeps next-auth out of the test.
vi.mock("@/auth", () => ({ auth: async () => null, requireUser: async () => null }));
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => "en" }));
vi.mock("@/server/webhooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/webhooks")>()),
  emitBoardEvent: (_board: string, event: string) => {
    holder.events.push(event);
  },
}));

const route = await import("@/app/api/mcp/route");
const { generateToken, hashToken, tokenPrefix } = await import("@/lib/api-tokens");

let db: PrismaClient;
let cleanup: () => Promise<void>;
const tok = {} as Record<"read" | "write" | "observer" | "outsider", string>;
let ownerId: string;
let boardId: string;
let todo: string;
let done: string;
let cardId: string;
let nextId = 0;

async function makeToken(userId: string, scopes: "read" | "write") {
  const raw = generateToken();
  await db.apiToken.create({ data: { userId, name: scopes, tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes } });
  return raw;
}

// JSON-RPC replies are read loosely here; the shapes are what the test checks.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type Body = { result?: Record<string, Loose>; error?: { code: number; message: string; data?: Loose } } & Record<string, Loose>;

async function post(token: string | null, message: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...headers,
  };
  if (token) h.authorization = `Bearer ${token}`;
  const res = await route.POST(new NextRequest("http://localhost/api/mcp", { method: "POST", headers: h, body: JSON.stringify(message) }));
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as Body };
}

/** A request the way a 2025-06-18 client sends it. */
const legacy = (token: string, method: string, params: Record<string, unknown> = {}) =>
  post(token, { jsonrpc: "2.0", id: ++nextId, method, params }, { "mcp-protocol-version": "2025-06-18" });

/** A request the way a 2026-07-28 client sends it. */
function modern(token: string, method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}) {
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  };
  const headers: Record<string, string> = { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...extra };
  if (method === "tools/call") headers["mcp-name"] ??= String(params.name);
  return post(token, { jsonrpc: "2.0", id: ++nextId, method, params: { ...params, _meta: meta } }, headers);
}

const tool = (token: string, name: string, args: Record<string, unknown>) => legacy(token, "tools/call", { name, arguments: args });

beforeAll(async () => {
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  process.env.API_RATE_LIMIT = "100000";
  const owner = await db.user.create({ data: { username: "ada", passwordHash: "x", displayName: "Ada" } });
  const observer = await db.user.create({ data: { username: "olive", passwordHash: "x", displayName: "Olive" } });
  const outsider = await db.user.create({ data: { username: "otto", passwordHash: "x", displayName: "Otto" } });
  ownerId = owner.id;
  tok.read = await makeToken(owner.id, "read");
  tok.write = await makeToken(owner.id, "write");
  tok.observer = await makeToken(observer.id, "write");
  tok.outsider = await makeToken(outsider.id, "write");
  const board = await db.board.create({
    data: {
      name: "Launch",
      members: { create: [{ userId: owner.id, role: "owner" }, { userId: observer.id, role: "observer" }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: { orderBy: { position: "asc" } } },
  });
  boardId = board.id;
  [todo, done] = board.columns.map((c) => c.id);
}, 60_000);

afterAll(async () => {
  delete process.env.API_RATE_LIMIT;
  vi.unstubAllEnvs();
  await cleanup();
});

beforeEach(async () => {
  vi.stubEnv("MCP_ENABLED", "1");
  vi.stubEnv("NEXTAUTH_URL", "https://kanbun.test");
  holder.events = [];
  await db.taskCard.deleteMany();
  cardId = (await db.taskCard.create({ data: { columnId: todo, title: "Write the release notes", position: 0 } })).id;
});

describe("endpoint", () => {
  it("is off until an admin turns it on", async () => {
    vi.stubEnv("MCP_ENABLED", "");
    expect((await legacy(tok.read, "tools/list")).status).toBe(404);
    expect((await route.GET()).status).toBe(404);
  });

  it("needs a valid token", async () => {
    const none = await post(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toMatch(/Bearer/);
    expect((await legacy("kbn_" + "0".repeat(64), "tools/list")).status).toBe(401);
  });

  it("refuses requests from other sites' pages", async () => {
    const res = await post(tok.read, { jsonrpc: "2.0", id: 1, method: "ping" }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("has no stream or session to open or close", async () => {
    expect((await route.GET()).status).toBe(405);
    expect((await route.DELETE()).status).toBe(405);
  });

  it("accepts notifications and refuses batches", async () => {
    const note = await post(tok.read, { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(note.status).toBe(202);
    const batch = await post(tok.read, [{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(batch.status).toBe(400);
    expect(batch.body.error?.code).toBe(-32600);
  });
});

describe("initialize-based clients", () => {
  it("answers initialize with the version asked for and the tools capability", async () => {
    const res = await post(tok.read, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
    });
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "kanbun" } });
    expect(res.headers.get("mcp-session-id")).toBeNull();
  });

  it("treats a request without the version header as 2025-03-26", async () => {
    const res = await post(tok.read, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(200);
    expect(res.body.result?.tools.length).toBeGreaterThan(0);
    expect(res.body.result?.resultType).toBeUndefined();
  });

  it("answers an unknown method with a JSON-RPC error", async () => {
    const res = await legacy(tok.read, "sampling/createMessage");
    expect(res.body.error?.code).toBe(-32601);
  });
});

describe("2026-07-28 clients", () => {
  it("answers server/discover", async () => {
    const res = await modern(tok.read, "server/discover");
    expect(res.status).toBe(200);
    expect(res.body.result).toMatchObject({
      resultType: "complete",
      supportedVersions: expect.arrayContaining(["2026-07-28", "2025-06-18"]),
      capabilities: { tools: {} },
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "kanbun" } },
    });
  });

  it("refuses an unknown version with the supported ones", async () => {
    const res = await post(tok.read, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "1900-01-01" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: -32022, data: { requested: "1900-01-01", supported: expect.arrayContaining(["2026-07-28"]) } });
  });

  it("refuses headers that do not match the body", async () => {
    const res = await modern(tok.read, "tools/call", { name: "list_boards", arguments: {} }, { "mcp-name": "create_card" });
    expect(res.status).toBe(400);
    expect(res.body.error?.code).toBe(-32020);
    const missing = await post(tok.read, { jsonrpc: "2.0", id: 1, method: "tools/list" }, { "mcp-protocol-version": "2026-07-28" });
    expect(missing.body.error?.code).toBe(-32020);
  });

  it("answers an unknown method with 404 and -32601", async () => {
    const res = await modern(tok.read, "subscriptions/listen");
    expect(res.status).toBe(404);
    expect(res.body.error?.code).toBe(-32601);
  });

  it("calls tools", async () => {
    const res = await modern(tok.read, "tools/call", { name: "list_boards", arguments: {} });
    expect(res.body.result).toMatchObject({ resultType: "complete", isError: false });
    expect(res.body.result?.structuredContent.boards.map((b: { name: string }) => b.name)).toEqual(["Launch"]);
  });
});

describe("scopes and roles", () => {
  it("gives a read-only token only the read tools, all of them marked read-only", async () => {
    const read = (await legacy(tok.read, "tools/list")).body.result!.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(read.map((t) => t.name)).toEqual(["list_boards", "get_board", "search_cards", "list_cards", "get_card"]);
    expect(read.every((t) => t.annotations.readOnlyHint)).toBe(true);
    const write = (await legacy(tok.write, "tools/list")).body.result!.tools as { name: string; annotations: Record<string, boolean> }[];
    expect(write.map((t) => t.name)).toEqual(expect.arrayContaining(["create_card", "move_card", "update_card", "add_comment"]));
    expect(write.some((t) => t.annotations.destructiveHint)).toBe(false);
  });

  it("refuses a write tool to a read-only token", async () => {
    const res = await tool(tok.read, "create_card", { boardId, columnId: todo, title: "Nope" });
    expect(res.body.error?.message).toMatch(/write scope/);
    expect(await db.taskCard.count()).toBe(1);
  });

  it("lets an observer read and comment, not change cards", async () => {
    expect((await tool(tok.observer, "get_card", { cardId })).body.result?.isError).toBe(false);
    const move = await tool(tok.observer, "move_card", { cardId, columnId: done });
    expect(move.body.result).toMatchObject({ isError: true });
    expect(move.body.result?.content[0].text).toMatch(/Observers/);
    expect((await tool(tok.observer, "add_comment", { cardId, body: "Looks good" })).body.result?.isError).toBe(false);
  });

  it("does not show boards the token's owner is not on", async () => {
    const boards = (await tool(tok.outsider, "list_boards", {})).body.result?.structuredContent.boards;
    expect(boards).toEqual([]);
    const card = await tool(tok.outsider, "get_card", { cardId });
    expect(card.body.result?.isError).toBe(true);
    const hits = (await tool(tok.outsider, "search_cards", { query: "release" })).body.result?.structuredContent.cards;
    expect(hits).toEqual([]);
  });
});

describe("tools", () => {
  it("finds a board, its columns and members", async () => {
    const board = (await tool(tok.read, "get_board", { boardId })).body.result?.structuredContent;
    expect(board.columns.map((c: { name: string }) => c.name)).toEqual(["To do", "Done"]);
    expect(board.members.map((m: { username: string; role: string }) => [m.username, m.role])).toEqual([
      ["ada", "owner"],
      ["olive", "observer"],
    ]);
  });

  it("searches and lists cards, with links", async () => {
    const hits = (await tool(tok.read, "search_cards", { query: "release" })).body.result?.structuredContent;
    expect(hits.cards.map((c: { id: string }) => c.id)).toEqual([cardId]);
    expect(hits.cards[0].url).toBe(`https://kanbun.test/tasks/${boardId}/cards/${cardId}`);
    const list = (await tool(tok.read, "list_cards", { boardId, columnId: todo })).body.result?.structuredContent;
    expect(list.cards.map((c: { title: string }) => c.title)).toEqual(["Write the release notes"]);
    expect(list.nextCursor).toBeNull();
  });

  it("pages through cards", async () => {
    await db.taskCard.create({ data: { columnId: todo, title: "Second", position: 1 } });
    const first = (await tool(tok.read, "list_cards", { boardId, limit: 1 })).body.result?.structuredContent;
    expect(first.cards).toHaveLength(1);
    const second = (await tool(tok.read, "list_cards", { boardId, limit: 1, cursor: first.nextCursor })).body.result?.structuredContent;
    expect(second.cards.map((c: { title: string }) => c.title)).toEqual(["Second"]);
  });

  it("creates, moves, changes and comments on a card, with history and webhooks", async () => {
    const created = await tool(tok.write, "create_card", { boardId, columnId: todo, title: "Ship it", priority: "high", deadline: "2027-01-15" });
    expect(created.body.result?.isError).toBe(false);
    const card = created.body.result?.structuredContent;
    expect(card).toMatchObject({ title: "Ship it", priority: "high", deadline: "2027-01-15", columnId: todo });

    const moved = (await tool(tok.write, "move_card", { cardId: card.id, columnId: done })).body.result?.structuredContent;
    expect(moved.columnId).toBe(done);

    const changed = (await tool(tok.write, "update_card", { cardId: card.id, title: "Ship it today", archived: true })).body.result
      ?.structuredContent;
    expect(changed).toMatchObject({ title: "Ship it today", archived: true });

    const comment = (await tool(tok.write, "add_comment", { cardId: card.id, body: "Done on Friday." })).body.result?.structuredContent;
    expect(comment).toMatchObject({ body: "Done on Friday.", author: { username: "ada" } });

    const history = await db.cardActivity.findMany({ where: { cardId: card.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => h.type)).toEqual(expect.arrayContaining(["created", "moved", "renamed"]));
    expect(history.every((h) => h.actorId === ownerId)).toBe(true);
    expect(holder.events).toEqual(expect.arrayContaining(["card.created", "card.moved", "card.updated", "card.archived", "comment.created"]));

    const read = (await tool(tok.read, "get_card", { cardId: card.id })).body.result?.structuredContent;
    expect(read.comments.map((c: { body: string }) => c.body)).toEqual(["Done on Friday."]);
    expect(read.commentCount).toBe(1);
  });

  it("reports invalid arguments to the assistant as a tool error", async () => {
    const res = await tool(tok.write, "create_card", { boardId, columnId: "nope", title: "X" });
    expect(res.body.result).toMatchObject({ isError: true });
    expect(res.body.result?.content[0].text).toMatch(/columnId/);
    const extra = await tool(tok.write, "move_card", { cardId, columnId: done, delete: true });
    expect(extra.body.result?.isError).toBe(true);
    const unknown = await tool(tok.write, "delete_card", { cardId });
    expect(unknown.body.error).toMatchObject({ code: -32602, message: "Unknown tool: delete_card" });
  });
});
