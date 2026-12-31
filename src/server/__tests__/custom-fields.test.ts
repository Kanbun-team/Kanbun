import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { createTestDb } from "./test-db";

// Custom fields (Phase 8 item 5, docs/CUSTOM_FIELDS.md): who may manage the
// definitions and set values (server actions and REST API), validation,
// deleting a field or an option, card history, export and import, CSV and
// the trash. Real SQLite, a fake session per call.

type SessionUser = { id: string; username: string; displayName: string; role: string };
const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; displayName: string; role: string },
  events: [] as { event: string; extra?: Record<string, unknown> }[],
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
  emitBoardEvent: (_boardId: string, event: string, input: { extra?: Record<string, unknown> }) => {
    holder.events.push({ event, extra: input.extra });
  },
}));

const actions = await import("@/server/custom-field-actions");
const { generateToken, hashToken, tokenPrefix } = await import("@/lib/api-tokens");
const fieldsRoute = await import("@/app/api/v1/boards/[boardId]/fields/route");
const fieldRoute = await import("@/app/api/v1/fields/[fieldId]/route");
const boardCardsRoute = await import("@/app/api/v1/boards/[boardId]/cards/route");
const cardRoute = await import("@/app/api/v1/cards/[cardId]/route");
const { exportBoard, boardCardsCsv } = await import("@/server/transfer/export");
const { importBoards } = await import("@/server/transfer/import");
const { kanbunExportSchema } = await import("@/lib/transfer/format");
const { trashBoard, trashCard, restoreTrashItem } = await import("@/server/trash");
const { parseFieldOptions } = await import("@/lib/custom-fields");
const { loadSharedBoard, loadSharedCard } = await import("@/server/share-links");

let db: PrismaClient;
let cleanup: () => Promise<void>;

type Who = "owner" | "member" | "observer" | "guest" | "guestObserver" | "admin" | "outsider";
const users = {} as Record<Who, SessionUser>;
const tokens = {} as Record<Who, string>;

let boardId: string;
let todo: string;
let cardId: string;

function as(who: Who) {
  holder.user = users[who];
}

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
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

/** Adds a field as the board owner and returns its row. */
async function addField(name: string, type: string, options = "") {
  as("owner");
  const res = await actions.createCustomFieldAction(fd({ boardId, name, type, options }));
  expect(res).toMatchObject({ ok: true });
  return db.boardCustomField.findFirstOrThrow({ where: { boardId, name } });
}

async function values(card = cardId) {
  const rows = await db.cardFieldValue.findMany({ where: { cardId: card }, include: { field: { select: { name: true } } } });
  return Object.fromEntries(rows.map((r) => [r.field.name, r.value]));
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
    const raw = generateToken();
    await db.apiToken.create({ data: { userId: u.id, name: "w", tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes: "write" } });
    tokens[who] = raw;
  }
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
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Client work",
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
  todo = board.columns[0].id;
  cardId = (await db.taskCard.create({ data: { columnId: todo, title: "Landing page", position: 0 } })).id;
});

describe("managing fields", () => {
  it("lets owners and admins add, rename, reorder and delete fields; nobody else", async () => {
    for (const who of ["member", "observer", "guest", "guestObserver", "outsider"] as Who[]) {
      as(who);
      const res = await actions.createCustomFieldAction(fd({ boardId, name: `By ${who}`, type: "text" }));
      expect([who, res]).toEqual([who, { ok: false, error: "forbidden" }]);
    }
    const client = await addField("Client", "text");
    as("admin");
    expect(await actions.createCustomFieldAction(fd({ boardId, name: "Estimate", type: "number" }))).toMatchObject({ ok: true });

    as("member");
    expect(await actions.updateCustomFieldAction(fd({ fieldId: client.id, name: "Customer" }))).toEqual({ ok: false, error: "forbidden" });
    expect(await actions.moveCustomFieldAction(fd({ fieldId: client.id, direction: "down" }))).toEqual({ ok: false, error: "forbidden" });
    expect(await actions.deleteCustomFieldAction(fd({ fieldId: client.id }))).toEqual({ ok: false, error: "forbidden" });

    as("owner");
    expect(await actions.updateCustomFieldAction(fd({ fieldId: client.id, name: "Customer" }))).toEqual({ ok: true, data: undefined });
    expect(await actions.moveCustomFieldAction(fd({ fieldId: client.id, direction: "down" }))).toMatchObject({ ok: true });
    const order = await db.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    expect(order.map((f) => f.name)).toEqual(["Estimate", "Customer"]);

    const audit = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    // Renaming and reordering are both definition changes.
    expect(audit.map((a) => a.action)).toEqual(["customField.create", "customField.create", "customField.update", "customField.update"]);
    expect(JSON.parse(audit[3].details)).toEqual({ boardId, position: 1 });
  });

  it("rejects duplicate names, bad types, empty dropdowns and more than the limit", async () => {
    await addField("Client", "text");
    as("owner");
    expect(await actions.createCustomFieldAction(fd({ boardId, name: "client", type: "number" }))).toEqual({ ok: false, error: "fieldExists" });
    expect(await actions.createCustomFieldAction(fd({ boardId, name: "Total", type: "formula" }))).toEqual({ ok: false, error: "invalid" });
    expect(await actions.createCustomFieldAction(fd({ boardId, name: "Size", type: "dropdown", options: "\n \n" }))).toEqual({
      ok: false,
      error: "invalid",
    });
    for (let i = 1; i < 20; i++) await addField(`Field ${i}`, "text");
    as("owner");
    expect(await actions.createCustomFieldAction(fd({ boardId, name: "One more", type: "text" }))).toEqual({ ok: false, error: "limitReached" });
  });

  it("deleting a field deletes its values", async () => {
    const client = await addField("Client", "text");
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: "ACME" }));
    expect(await db.cardFieldValue.count()).toBe(1);
    as("owner");
    expect(await actions.deleteCustomFieldAction(fd({ fieldId: client.id }))).toMatchObject({ ok: true });
    expect(await db.cardFieldValue.count()).toBe(0);
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "customField.delete" } });
    expect(JSON.parse(entry.details)).toMatchObject({ boardId, type: "text", values: 1 });
  });

  it("renames dropdown options in place, adds new ones and drops the values of removed ones", async () => {
    const size = await addField("Size", "dropdown", "Small\nMedium\nmedium\nLarge");
    const [small, medium, large] = parseFieldOptions(size.options);
    expect([small.name, medium.name, large.name]).toEqual(["Small", "Medium", "Large"]);
    const other = (await db.taskCard.create({ data: { columnId: todo, title: "Other", position: 1 } })).id;
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: size.id, value: medium.id }));
    await actions.setCardFieldValueAction(fd({ cardId: other, fieldId: size.id, value: "large" }));
    expect(await values(other)).toEqual({ Size: large.id });

    as("owner");
    const res = await actions.updateCustomFieldAction(
      fd({ fieldId: size.id, name: "Size", [`option:${small.id}`]: "S", [`option:${medium.id}`]: "M", [`option:${large.id}`]: "", newOptions: "XL\nm" })
    );
    expect(res).toMatchObject({ ok: true });
    const options = parseFieldOptions((await db.boardCustomField.findUniqueOrThrow({ where: { id: size.id } })).options);
    expect(options.map((o) => o.name)).toEqual(["S", "M", "XL"]);
    expect(options[1].id).toBe(medium.id);
    expect(await values()).toEqual({ Size: medium.id });
    expect(await values(other)).toEqual({});
  });
});

describe("showing fields on the card face", () => {
  const show = (fieldId: string, on: boolean) => actions.setCustomFieldShowOnCardAction(fd({ fieldId, showOnCard: String(on) }));

  it("starts hidden; only owners and admins can show or hide a field", async () => {
    const client = await addField("Client", "text");
    expect(client.showOnCard).toBe(false);
    for (const who of ["member", "observer", "guest", "guestObserver", "outsider"] as Who[]) {
      as(who);
      expect([who, await show(client.id, true)]).toEqual([who, { ok: false, error: "forbidden" }]);
    }
    expect((await db.boardCustomField.findUniqueOrThrow({ where: { id: client.id } })).showOnCard).toBe(false);

    as("owner");
    expect(await show(client.id, true)).toMatchObject({ ok: true });
    expect((await db.boardCustomField.findUniqueOrThrow({ where: { id: client.id } })).showOnCard).toBe(true);
    as("admin");
    expect(await show(client.id, false)).toMatchObject({ ok: true });
    expect((await db.boardCustomField.findUniqueOrThrow({ where: { id: client.id } })).showOnCard).toBe(false);
    // No change, no audit entry.
    expect(await show(client.id, false)).toMatchObject({ ok: true });
    as("owner");
    expect(await actions.setCustomFieldShowOnCardAction(fd({ fieldId: client.id, showOnCard: "yes" }))).toMatchObject({ ok: false });

    const entries = await db.auditLog.findMany({ where: { action: "customField.update" }, orderBy: { createdAt: "asc" } });
    expect(entries.map((e) => JSON.parse(e.details).showOnCard)).toEqual([true, false]);
  });

  it("is in the REST API, the export and the trash", async () => {
    const client = await addField("Client", "text");
    await addField("Budget", "number");
    as("owner");
    await show(client.id, true);
    const res = await call(fieldsRoute.GET, "GET", `/boards/${boardId}/fields`, { boardId }, tokens.member);
    const { data } = (await res.json()) as { data: { name: string; showOnCard: boolean }[] };
    expect(data.map((f) => [f.name, f.showOnCard])).toEqual([
      ["Client", true],
      ["Budget", false],
    ]);

    const exported = await exportBoard(boardId);
    expect(exported!.boards[0].fields).toEqual([
      { name: "Client", type: "text", options: [], showOnCard: true },
      { name: "Budget", type: "number", options: [] },
    ]);
    const parsed = kanbunExportSchema.parse(JSON.parse(JSON.stringify(exported)));
    const [result] = await importBoards(parsed.boards, { id: users.admin.id, username: "admin" }, (n) => n);
    const imported = await db.boardCustomField.findMany({ where: { boardId: result.boardId }, orderBy: { position: "asc" } });
    expect(imported.map((f) => [f.name, f.showOnCard])).toEqual([
      ["Client", true],
      ["Budget", false],
    ]);

    const trashed = await trashBoard(boardId, users.owner.id);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: trashed } }));
    const restored = await db.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } });
    expect(restored.map((f) => [f.name, f.showOnCard])).toEqual([
      ["Client", true],
      ["Budget", false],
    ]);
  });

  it("share links get only the fields marked to show, and only their values", async () => {
    const client = await addField("Client", "text");
    const budget = await addField("Secret budget", "number");
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: "ACME" }));
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: budget.id, value: "987654" }));

    // Nothing is marked: no fields and no values at all.
    let board = await loadSharedBoard(boardId, "Team member");
    expect(board!.fields).toEqual([]);
    expect(board!.columns[0].cards[0].fields).toBeUndefined();
    expect((await loadSharedCard(boardId, cardId, "Team member"))!.fields).toEqual([]);

    as("owner");
    await show(client.id, true);
    board = await loadSharedBoard(boardId, "Team member");
    expect(board!.fields.map((f) => f.name)).toEqual(["Client"]);
    expect(board!.columns[0].cards[0].fields).toEqual({ [client.id]: "ACME" });
    const shared = await loadSharedCard(boardId, cardId, "Team member");
    expect(shared!.fields!.map((f) => [f.field.name, f.value])).toEqual([["Client", "ACME"]]);
    for (const json of [JSON.stringify(board), JSON.stringify(shared)]) {
      expect(json).not.toContain("987654");
      expect(json).not.toContain("Secret budget");
      expect(json).not.toContain(budget.id);
    }
  });
});

describe("setting values from the card panel", () => {
  it("lets owners, members, guests and admins set values; observers and outsiders get forbidden", async () => {
    const client = await addField("Client", "text");
    for (const who of ["observer", "guestObserver", "outsider"] as Who[]) {
      as(who);
      expect([who, await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: who }))]).toEqual([
        who,
        { ok: false, error: "forbidden" },
      ]);
    }
    for (const who of ["owner", "member", "guest", "admin"] as Who[]) {
      as(who);
      expect([who, await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: `Set by ${who}` }))]).toEqual([
        who,
        { ok: true, data: undefined },
      ]);
    }
    expect(await values()).toEqual({ Client: "Set by admin" });
  });

  it("validates by type, records history and a card.updated event, and clears with an empty value", async () => {
    const estimate = await addField("Estimate", "number");
    as("member");
    expect(await actions.setCardFieldValueAction(fd({ cardId, fieldId: estimate.id, value: "lots" }))).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(await actions.setCardFieldValueAction(fd({ cardId, fieldId: "nope", value: "1" }))).toEqual({ ok: false, error: "invalid" });
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: estimate.id, value: "08.50" }));
    expect(await values()).toEqual({ Estimate: "8.5" });
    // The same value again changes nothing.
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: estimate.id, value: "8.5" }));
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: estimate.id, value: "" }));
    expect(await values()).toEqual({});

    const history = await db.cardActivity.findMany({ where: { cardId, type: "fieldChanged" }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => JSON.parse(h.data))).toEqual([
      { field: "Estimate", kind: "number", to: "8.5" },
      { field: "Estimate", kind: "number", to: null },
    ]);
    expect(holder.events).toEqual([
      { event: "card.updated", extra: { changes: ["customFields"] } },
      { event: "card.updated", extra: { changes: ["customFields"] } },
    ]);
  });

  it("refuses a field of another board", async () => {
    const other = await db.board.create({
      data: { name: "Other", members: { create: [{ userId: users.owner.id, role: "owner" }] }, customFields: { create: [{ name: "X", type: "text" }] } },
      include: { customFields: true },
    });
    as("owner");
    expect(await actions.setCardFieldValueAction(fd({ cardId, fieldId: other.customFields[0].id, value: "x" }))).toEqual({
      ok: false,
      error: "invalid",
    });
  });
});

describe("REST API", () => {
  it("lists definitions, returns values on cards and writes them with validation", async () => {
    const client = await addField("Client", "text");
    const estimate = await addField("Estimate", "number");
    const size = await addField("Size", "dropdown", "Small\nLarge");
    const [small, large] = parseFieldOptions(size.options);

    const list = await call(fieldsRoute.GET, "GET", `/boards/${boardId}/fields`, { boardId }, tokens.guestObserver);
    expect(list.status).toBe(200);
    const defs = (await list.json()).data;
    expect(defs.map((d: { name: string; type: string }) => [d.name, d.type])).toEqual([
      ["Client", "text"],
      ["Estimate", "number"],
      ["Size", "dropdown"],
    ]);
    expect(defs[2].options).toEqual([small, large]);
    expect((await call(fieldsRoute.GET, "GET", `/boards/${boardId}/fields`, { boardId }, tokens.outsider)).status).toBe(403);

    const created = await call(boardCardsRoute.POST, "POST", `/boards/${boardId}/cards`, { boardId }, tokens.member, {
      columnId: todo,
      title: "From the API",
      customFields: { [client.id]: "Globex", [estimate.id]: "3", [size.id]: "large" },
    });
    expect(created.status).toBe(201);
    const card = await created.json();
    expect(card.customFields).toEqual({ [client.id]: "Globex", [estimate.id]: 3, [size.id]: large.id });

    const patched = await call(cardRoute.PATCH, "PATCH", `/cards/${card.id}`, { cardId: card.id }, tokens.member, {
      customFields: { [client.id]: null, [estimate.id]: 5.25 },
    });
    expect(patched.status).toBe(200);
    expect((await patched.json()).customFields).toEqual({ [estimate.id]: 5.25, [size.id]: large.id });
    expect(holder.events.at(-1)).toEqual({ event: "card.updated", extra: { changes: ["customFields"] } });

    const bad = await call(cardRoute.PATCH, "PATCH", `/cards/${card.id}`, { cardId: card.id }, tokens.member, {
      title: "Renamed",
      customFields: { [estimate.id]: 6, [size.id]: "Huge" },
    });
    expect(bad.status).toBe(422);
    const error = (await bad.json()).error;
    expect(error).toMatchObject({ code: "validation_failed", details: { fieldId: size.id } });
    // Nothing of a rejected request is written.
    const after = await call(cardRoute.GET, "GET", `/cards/${card.id}`, { cardId: card.id }, tokens.member);
    expect(await after.json()).toMatchObject({ title: "From the API", customFields: { [estimate.id]: 5.25 } });

    const unknown = await call(cardRoute.PATCH, "PATCH", `/cards/${card.id}`, { cardId: card.id }, tokens.member, {
      customFields: { nope: "x" },
    });
    expect(unknown.status).toBe(422);
  });

  it("gives observers read access to values but 403 on writes", async () => {
    const client = await addField("Client", "text");
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: "ACME" }));
    for (const who of ["observer", "guestObserver"] as Who[]) {
      const read = await call(cardRoute.GET, "GET", `/cards/${cardId}`, { cardId }, tokens[who]);
      expect((await read.json()).customFields).toEqual({ [client.id]: "ACME" });
      const write = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens[who], { customFields: { [client.id]: "x" } });
      expect([who, write.status]).toEqual([who, 403]);
    }
    expect(await values()).toEqual({ Client: "ACME" });
  });
});

describe("REST API: field definitions", () => {
  const create = (who: Who, json: unknown) => call(fieldsRoute.POST, "POST", `/boards/${boardId}/fields`, { boardId }, tokens[who], json);
  const patch = (who: Who, fieldId: string, json: unknown) =>
    call(fieldRoute.PATCH, "PATCH", `/fields/${fieldId}`, { fieldId }, tokens[who], json);
  const remove = (who: Who, fieldId: string) => call(fieldRoute.DELETE, "DELETE", `/fields/${fieldId}`, { fieldId }, tokens[who]);
  const get = (who: Who, fieldId: string) => call(fieldRoute.GET, "GET", `/fields/${fieldId}`, { fieldId }, tokens[who]);
  const code = async (res: Response) => (await res.json()).error.code;

  it("creates, reads, renames, reorders, shows and deletes fields, with audit entries", async () => {
    const res = await create("owner", { name: "  Size ", type: "dropdown", options: ["Small", { name: "Large" }], showOnCard: true });
    expect(res.status).toBe(201);
    const size = await res.json();
    expect(size).toMatchObject({ boardId, name: "Size", type: "dropdown", position: 0, showOnCard: true });
    expect(size.options.map((o: { name: string }) => o.name)).toEqual(["Small", "Large"]);
    const estimate = await (await create("admin", { name: "Estimate", type: "number" })).json();
    expect(estimate).toMatchObject({ position: 1, showOnCard: false, options: [] });

    expect(await (await get("observer", size.id)).json()).toEqual(size);

    const renamed = await patch("owner", estimate.id, { name: "Points", position: 0, showOnCard: true });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: "Points", position: 0, showOnCard: true });
    const list = (await (await call(fieldsRoute.GET, "GET", `/boards/${boardId}/fields`, { boardId }, tokens.member)).json()).data;
    expect(list.map((f: { name: string }) => f.name)).toEqual(["Points", "Size"]);
    // Nothing changes, nothing is written.
    expect((await patch("owner", estimate.id, { name: "Points" })).status).toBe(200);

    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: estimate.id, value: "8" }));
    const deleted = await remove("owner", estimate.id);
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ id: estimate.id, deletedValues: 1 });
    expect(await values()).toEqual({});
    expect((await get("owner", estimate.id)).status).toBe(404);

    const audit = await db.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(audit.map((a) => [a.action, a.targetName])).toEqual([
      ["customField.create", "Size"],
      ["customField.create", "Estimate"],
      ["customField.update", "Points"],
      ["customField.delete", "Points"],
    ]);
    const tokenId = (await db.apiToken.findFirstOrThrow({ where: { userId: users.owner.id } })).id;
    expect(JSON.parse(audit[0].details)).toEqual({ boardId, type: "dropdown", showOnCard: true, via: "api", tokenId });
    expect(JSON.parse(audit[2].details)).toMatchObject({ boardId, from: "Estimate", showOnCard: true, position: 0, via: "api" });
    expect(JSON.parse(audit[3].details)).toMatchObject({ boardId, type: "number", values: 1, via: "api" });
  });

  it("replaces dropdown options: renames keep values, removed options drop theirs", async () => {
    const size = await (await create("owner", { name: "Size", type: "dropdown", options: ["Small", "Medium", "Large"] })).json();
    const [small, medium, large] = size.options as { id: string; name: string }[];
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: size.id, value: medium.id }));
    const other = (await db.taskCard.create({ data: { columnId: todo, title: "Other", position: 1 } })).id;
    await actions.setCardFieldValueAction(fd({ cardId: other, fieldId: size.id, value: large.id }));

    const res = await patch("owner", size.id, {
      options: [{ id: large.id, name: "L" }, { id: small.id, name: "Small" }, { name: "XL" }],
    });
    expect(res.status).toBe(200);
    const after = await res.json();
    expect(after.options.map((o: { name: string }) => o.name)).toEqual(["L", "Small", "XL"]);
    expect(after.options[0].id).toBe(large.id);
    expect(await values(cardId)).toEqual({});
    expect(await values(other)).toEqual({ Size: large.id });
    const entry = await db.auditLog.findFirstOrThrow({ where: { action: "customField.update" } });
    expect(JSON.parse(entry.details)).toMatchObject({ removedOptions: 1, addedOptions: 1 });

    for (const options of [
      [],
      [{ name: "A" }, { name: "a" }],
      [{ id: "not-an-option", name: "A" }],
      [{ id: large.id, name: "A" }, { id: large.id, name: "B" }],
    ]) {
      const bad = await patch("owner", size.id, { options });
      expect([options, bad.status, await code(bad)]).toEqual([options, 422, "validation_failed"]);
    }
  });

  it("validates input: types, names, limits, unknown keys", async () => {
    const client = await (await create("owner", { name: "Client", type: "text" })).json();
    const dup = await create("owner", { name: "CLIENT", type: "number" });
    expect(dup.status).toBe(409);
    expect((await dup.json()).error).toMatchObject({ code: "field_exists", details: { fieldId: client.id } });
    expect((await patch("owner", client.id, { type: "number" })).status).toBe(422);
    expect((await patch("owner", client.id, { type: "text", name: "Customer" })).status).toBe(200);
    expect((await patch("owner", client.id, { options: [{ name: "A" }] })).status).toBe(422);
    expect((await patch("owner", client.id, { color: "red" })).status).toBe(422);
    expect((await create("owner", { name: "Size", type: "dropdown" })).status).toBe(422);
    expect((await create("owner", { name: "Size", type: "dropdown", options: ["A", "a"] })).status).toBe(422);
    expect((await create("owner", { name: "Points", type: "number", options: ["1"] })).status).toBe(422);
    expect((await create("owner", { name: "", type: "text" })).status).toBe(422);
    expect((await create("owner", { name: "Formula", type: "formula" })).status).toBe(422);
    for (let i = 1; i < 20; i++) expect((await create("owner", { name: `F${i}`, type: "text" })).status).toBe(201);
    const full = await create("owner", { name: "One more", type: "text" });
    expect([full.status, await code(full)]).toEqual([409, "limit_reached"]);
  });

  it("is for board owners and admins with a write token: never members, observers, guests or share links", async () => {
    const field = await (await create("owner", { name: "Client", type: "text" })).json();
    for (const who of ["member", "observer", "guest", "guestObserver", "outsider"] as Who[]) {
      const tries = [
        await create(who, { name: `By ${who}`, type: "text" }),
        await patch(who, field.id, { name: `By ${who}` }),
        await patch(who, field.id, { showOnCard: true }),
        await remove(who, field.id),
      ];
      expect([who, tries.map((r) => r.status)]).toEqual([who, [403, 403, 403, 403]]);
    }
    // A guest stays a guest even if a membership row says owner.
    await db.boardMember.update({ where: { boardId_userId: { boardId, userId: users.guest.id } }, data: { role: "owner" } });
    expect((await patch("guest", field.id, { name: "Guest" })).status).toBe(403);
    expect((await create("guest", { name: "Guest", type: "text" })).status).toBe(403);

    // A read-only token of the owner can read but not write.
    const raw = generateToken();
    await db.apiToken.create({ data: { userId: users.owner.id, name: "r", tokenHash: hashToken(raw), prefix: tokenPrefix(raw), scopes: "read" } });
    const read = await call(fieldRoute.GET, "GET", `/fields/${field.id}`, { fieldId: field.id }, raw);
    expect(read.status).toBe(200);
    const write = await call(fieldRoute.PATCH, "PATCH", `/fields/${field.id}`, { fieldId: field.id }, raw, { name: "Nope" });
    expect([write.status, await code(write)]).toEqual([403, "insufficient_scope"]);
    // Share links have no API access at all: their token is not an API token.
    const share = await call(fieldRoute.GET, "GET", `/fields/${field.id}`, { fieldId: field.id }, `ksh_${"a".repeat(43)}`);
    expect(share.status).toBe(401);

    expect((await get("outsider", field.id)).status).toBe(403);
    const row = await db.boardCustomField.findUniqueOrThrow({ where: { id: field.id } });
    expect([row.name, row.showOnCard]).toEqual(["Client", false]);
    expect(await db.auditLog.count({ where: { action: { in: ["customField.update", "customField.delete"] } } })).toBe(0);
  });
});

describe("REST API: filtering cards by field values", () => {
  let client: string;
  let points: string;
  let golive: string;
  let size: { id: string; options: { id: string; name: string }[] };
  const titles = async (query: string, who: Who = "observer") => {
    const res = await call(boardCardsRoute.GET, "GET", `/boards/${boardId}/cards?${query}`, { boardId }, tokens[who]);
    const body = await res.json();
    if (res.status !== 200) return [res.status, body.error.code];
    return body.data.map((c: { title: string }) => c.title).sort();
  };

  beforeEach(async () => {
    client = (await addField("Client", "text")).id;
    points = (await addField("Points", "number")).id;
    golive = (await addField("Go-live", "date")).id;
    const row = await addField("Size", "dropdown", "Small\nLarge");
    size = { id: row.id, options: parseFieldOptions(row.options) };
    const cards: [string, Record<string, string>][] = [
      ["A", { [client]: "Acme", [points]: "2", [golive]: "2026-12-01", [size.id]: size.options[0].id }],
      ["B", { [client]: "acme", [points]: "10", [golive]: "2027-01-15", [size.id]: size.options[1].id }],
      ["C", { [points]: "-1.5", [golive]: "2026-11-30" }],
      ["D", {}],
    ];
    for (const [i, [title, vals]] of cards.entries()) {
      await db.taskCard.create({
        data: {
          columnId: todo,
          title,
          position: i + 1,
          fieldValues: { create: Object.entries(vals).map(([fieldId, value]) => ({ fieldId, value })) },
        },
      });
    }
  });

  it("matches equal values for every type, by field id or name", async () => {
    expect(await titles(`field[${client}]=Acme`)).toEqual(["A"]);
    expect(await titles(`field[client]=acme`)).toEqual(["B"]);
    expect(await titles(`field[Points]=10.0`)).toEqual(["B"]);
    expect(await titles(`field[${golive}]=2026-11-30`)).toEqual(["C"]);
    expect(await titles(`field[Size]=large`)).toEqual(["B"]);
    expect(await titles(`field[Size]=${size.options[0].id}`)).toEqual(["A"]);
    expect(await titles(`field[Client]=Nobody`)).toEqual([]);
  });

  it("matches ranges on number and date fields, combined with other filters", async () => {
    expect(await titles(`field[Points][gte]=2`)).toEqual(["A", "B"]);
    expect(await titles(`field[Points][lte]=2`)).toEqual(["A", "C"]);
    expect(await titles(`field[Points][gte]=-2&field[Points][lte]=5`)).toEqual(["A", "C"]);
    // Numerically, not as text: "10" is more than "9".
    expect(await titles(`field[Points][gte]=9`)).toEqual(["B"]);
    expect(await titles(`field[Go-live][gte]=2026-12-01`)).toEqual(["A", "B"]);
    expect(await titles(`field[Go-live][gte]=2026-12-01&field[Go-live][lte]=2026-12-31`)).toEqual(["A"]);
    expect(await titles(`field[Go-live][lte]=2026-12-31&field[Size]=Small`)).toEqual(["A"]);
    expect(await titles(`field[Points][gte]=0&limit=1`)).toHaveLength(1);
  });

  it("refuses unknown fields, bad values and ranges on text or dropdowns", async () => {
    for (const q of [
      "field[Nope]=1",
      "field[Points]=many",
      "field[Go-live]=31.12.2026",
      "field[Client][gte]=A",
      "field[Size][lte]=Large",
      "field[Size]=Huge",
      "field[Points][between]=1",
      "field[Points]=",
    ]) {
      expect([q, await titles(q)]).toEqual([q, [422, "validation_failed"]]);
    }
    // Someone who can not open the board learns nothing about its fields.
    expect(await titles("field[Nope]=1", "outsider")).toEqual([403, "forbidden"]);
  });
});

describe("export, import and the trash", () => {
  async function fillBoard() {
    const client = await addField("Client", "text");
    const goLive = await addField("Go-live", "date");
    const size = await addField("Size", "dropdown", "Small\nLarge");
    as("member");
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: client.id, value: "ACME, Inc." }));
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: goLive.id, value: "2026-12-31" }));
    await actions.setCardFieldValueAction(fd({ cardId, fieldId: size.id, value: "Large" }));
  }

  it("round-trips fields and values through the Kanbun JSON export, and writes them to CSV", async () => {
    await fillBoard();
    const exported = await exportBoard(boardId);
    const board = exported!.boards[0];
    expect(board.fields).toEqual([
      { name: "Client", type: "text", options: [] },
      { name: "Go-live", type: "date", options: [] },
      { name: "Size", type: "dropdown", options: ["Small", "Large"] },
    ]);
    expect(board.columns[0].cards![0].fields).toEqual({ Client: "ACME, Inc.", "Go-live": "2026-12-31", Size: "Large" });

    const csv = boardCardsCsv(exported!).split(/\r?\n/);
    expect(csv[0]).toBe("title,description,column,priority,deadline,tags,assignees,checklist,created,archived,estimate_minutes,spent_minutes,Client,Go-live,Size");
    expect(csv[1]).toMatch(/,"ACME, Inc\.",2026-12-31,Large$/);

    const parsed = kanbunExportSchema.parse(JSON.parse(JSON.stringify(exported)));
    // A value that no longer fits its field is skipped, not fatal.
    parsed.boards[0].columns[0].cards[0].fields!.Size = "Huge";
    const [result] = await importBoards(parsed.boards, { id: users.admin.id, username: "admin" }, (n) => n);
    const again = (await exportBoard(result.boardId))!.boards[0];
    expect(again.fields).toEqual(board.fields);
    expect(again.columns[0].cards![0].fields).toEqual({ Client: "ACME, Inc.", "Go-live": "2026-12-31" });
  });

  it("brings values back with a restored card, and fields and values with a restored board", async () => {
    await fillBoard();
    const before = await values();
    as("owner");
    const cardTrash = await trashCard(cardId, users.owner.id);
    expect(await db.cardFieldValue.count()).toBe(0);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: cardTrash } }));
    expect(await values()).toEqual(before);

    // A field deleted while the card was in the trash leaves its value out.
    const card2 = await trashCard(cardId, users.owner.id);
    const client = await db.boardCustomField.findFirstOrThrow({ where: { boardId, name: "Client" } });
    await actions.deleteCustomFieldAction(fd({ fieldId: client.id }));
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: card2 } }));
    const { Client: _dropped, ...rest } = before;
    expect(await values()).toEqual(rest);

    const boardTrash = await trashBoard(boardId, users.owner.id);
    expect(await db.boardCustomField.count()).toBe(0);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: boardTrash } }));
    expect((await db.boardCustomField.findMany({ where: { boardId }, orderBy: { position: "asc" } })).map((f) => f.name)).toEqual([
      "Go-live",
      "Size",
    ]);
    expect(await values()).toEqual(rest);
  });
});

// v1.9 (Phase 11 item 3): checkbox, link and person fields.
describe("checkbox, link and person fields", () => {
  let approved: string;
  let spec: string;
  let owner: string;
  const set = (fieldId: string, value: string, card = cardId) => actions.setCardFieldValueAction(fd({ cardId: card, fieldId, value }));

  beforeEach(async () => {
    approved = (await addField("Approved", "checkbox")).id;
    spec = (await addField("Spec", "link")).id;
    owner = (await addField("Owner", "person")).id;
  });

  it("stores no options for a person field: its choices are the board's members", async () => {
    const row = await db.boardCustomField.findUniqueOrThrow({ where: { id: owner } });
    expect(row.options).toBe("[]");
    as("member");
    expect(await set(owner, users.outsider.id)).toEqual({ ok: false, error: "invalid" });
    expect(await set(owner, "nobody")).toEqual({ ok: false, error: "invalid" });
    expect(await set(owner, "OBSERVER")).toEqual({ ok: true });
    expect(await values()).toEqual({ Owner: users.observer.id });
    // A deactivated member is no longer a choice.
    await db.user.update({ where: { id: users.guest.id }, data: { deactivatedAt: new Date() } });
    expect(await set(owner, users.guest.id)).toEqual({ ok: false, error: "invalid" });
    await db.user.update({ where: { id: users.guest.id }, data: { deactivatedAt: null } });
  });

  it("ticks, links and names someone from the card panel, with readable history", async () => {
    as("member");
    expect(await set(approved, "maybe")).toEqual({ ok: false, error: "invalid" });
    expect(await set(spec, "javascript:alert(1)")).toEqual({ ok: false, error: "invalid" });
    await set(approved, "true");
    await set(spec, "example.com/spec");
    await set(owner, users.member.id);
    expect(await values()).toEqual({ Approved: "true", Spec: "https://example.com/spec", Owner: users.member.id });
    await set(approved, "");
    expect(await values()).toEqual({ Spec: "https://example.com/spec", Owner: users.member.id });
    const history = await db.cardActivity.findMany({ where: { cardId, type: "fieldChanged" }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => JSON.parse(h.data))).toEqual([
      { field: "Approved", kind: "checkbox", to: "true" },
      { field: "Spec", kind: "link", to: "https://example.com/spec" },
      { field: "Owner", kind: "person", to: "member" },
      { field: "Approved", kind: "checkbox", to: null },
    ]);
  });

  it("is in the REST API: true, the URL and the user id; written by user name; filtered by ticked or not", async () => {
    const other = (await db.taskCard.create({ data: { columnId: todo, title: "Pricing page", position: 1 } })).id;
    let res = await call(cardRoute.PATCH, "PATCH", `/cards/${cardId}`, { cardId }, tokens.member, {
      customFields: { [approved]: true, [spec]: "https://example.com/a", [owner]: "Owner" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).customFields).toEqual({ [approved]: true, [spec]: "https://example.com/a", [owner]: users.owner.id });
    res = await call(cardRoute.PATCH, "PATCH", `/cards/${other}`, { cardId: other }, tokens.member, { customFields: { [owner]: "outsider" } });
    expect(res.status).toBe(422);
    res = await call(cardRoute.PATCH, "PATCH", `/cards/${other}`, { cardId: other }, tokens.member, { customFields: { [approved]: false } });
    expect(res.status).toBe(200);

    const titles = async (query: string) => {
      const r = await call(boardCardsRoute.GET, "GET", `/boards/${boardId}/cards?${query}`, { boardId }, tokens.observer);
      const body = await r.json();
      return r.status === 200 ? body.data.map((c: { title: string }) => c.title).sort() : [r.status];
    };
    expect(await titles("field[Approved]=true")).toEqual(["Landing page"]);
    expect(await titles("field[Approved]=no")).toEqual(["Pricing page"]);
    expect(await titles("field[Owner]=owner")).toEqual(["Landing page"]);
    expect(await titles(`field[Spec]=${encodeURIComponent("https://example.com/a")}`)).toEqual(["Landing page"]);
    expect(await titles("field[Approved][gte]=1")).toEqual([422]);

    const def = await call(fieldRoute.GET, "GET", `/fields/${owner}`, { fieldId: owner }, tokens.observer);
    expect(await def.json()).toMatchObject({ type: "person", options: [] });
  });

  it("exports people by user name and ticked boxes as true, and imports them back", async () => {
    as("member");
    await set(approved, "yes");
    await set(spec, "https://example.com/spec");
    await set(owner, users.member.id);
    const exported = await exportBoard(boardId);
    const board = exported!.boards[0];
    expect(board.fields!.map((f) => [f.name, f.type])).toEqual([
      ["Approved", "checkbox"],
      ["Spec", "link"],
      ["Owner", "person"],
    ]);
    expect(board.columns[0].cards![0].fields).toEqual({ Approved: true, Spec: "https://example.com/spec", Owner: "member" });
    expect(boardCardsCsv(exported!).split(/\r?\n/)[1]).toMatch(/,true,https:\/\/example\.com\/spec,member$/);

    const parsed = kanbunExportSchema.parse(JSON.parse(JSON.stringify(exported)));
    const [result] = await importBoards(parsed.boards, { id: users.admin.id, username: "admin" }, (n) => n);
    const again = (await exportBoard(result.boardId))!.boards[0];
    expect(again.columns[0].cards![0].fields).toEqual({ Approved: true, Spec: "https://example.com/spec", Owner: "member" });

    // Someone who is not on this instance is left out, not fatal.
    parsed.boards[0].columns[0].cards[0].fields!.Owner = "ghost";
    const [second] = await importBoards(parsed.boards, { id: users.admin.id, username: "admin" }, (n) => n);
    expect((await exportBoard(second.boardId))!.boards[0].columns[0].cards![0].fields).toEqual({
      Approved: true,
      Spec: "https://example.com/spec",
    });
  });

  it("drops a person value restored from the trash once that person has left the board", async () => {
    as("member");
    await set(owner, users.member.id);
    await set(approved, "true");
    as("owner");
    const trashed = await trashCard(cardId, users.owner.id);
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: trashed } }));
    expect(await values()).toEqual({ Owner: users.member.id, Approved: "true" });

    const again = await trashCard(cardId, users.owner.id);
    await db.boardMember.delete({ where: { boardId_userId: { boardId, userId: users.member.id } } });
    await restoreTrashItem(await db.trashItem.findUniqueOrThrow({ where: { id: again } }));
    expect(await values()).toEqual({ Approved: "true" });
  });

  it("names on a share link only the people its cards show", async () => {
    as("member");
    await set(owner, users.member.id);
    as("owner");
    await actions.setCustomFieldShowOnCardAction(fd({ fieldId: owner, showOnCard: "true" }));
    const board = await loadSharedBoard(boardId, "Team member");
    const field = board!.fields.find((f) => f.id === owner)!;
    expect(field.options).toEqual([{ id: users.member.id, name: "member" }]);
    expect(JSON.stringify(board)).not.toContain(users.observer.id);
    // A display name that differs from the user name: still no user name on the link.
    await db.user.update({ where: { id: users.member.id }, data: { displayName: "Mia Member" } });
    const renamed = await loadSharedBoard(boardId, "Team member");
    expect(renamed!.fields.find((f) => f.id === owner)!.options).toEqual([{ id: users.member.id, name: "Mia Member" }]);
    await db.user.update({ where: { id: users.member.id }, data: { displayName: "member" } });
    const card = await loadSharedCard(boardId, cardId, "Team member");
    expect(card!.fields!.map((f) => [f.field.name, f.value])).toEqual([["Owner", users.member.id]]);
  });
});
