import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { createTestDb } from "./test-db";

// Chat notifications end to end on the server: the board actions (who may
// manage them, the URL never stored or returned in the clear, the audit log),
// the outbox (formatting, subscriptions, retries, switching off) and the SSRF
// guard. Slack, Discord and Mattermost are a local HTTP server.

const holder = vi.hoisted(() => ({
  db: null as unknown as PrismaClient,
  user: null as null | { id: string; username: string; role: string },
  locale: "en",
}));
vi.mock("@/lib/db-local", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db-local")>()),
  get prisma() {
    return holder.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/auth", () => ({
  auth: async () => (holder.user ? { user: holder.user } : null),
  requireUser: async () => holder.user,
}));
vi.mock("@/lib/get-locale", () => ({ getLocale: async () => holder.locale }));

const actions = await import("@/server/chat-notification-actions");
const { decryptChatUrl, encryptChatUrl, queueChatEvent, runChatQueue, sendChatTest } = await import("@/server/chat-notifications");
const { emitBoardEvent } = await import("@/server/webhooks");
const { CHAT_FAILURE_LIMIT, CHAT_HISTORY } = await import("@/lib/chat-notifications");

let db: PrismaClient;
let cleanup: () => Promise<void>;
let server: Server;
let port: number;
let received: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
let status = 200;
let savedBaseUrl: string | undefined;

type U = { id: string; username: string; role: string };
let owner: U;
let member: U;
let admin: U;
let boardId: string;
let todo: string;
let done: string;
let cardId: string;

const hookUrl = (path = "/services/T000/B000/XXXXsecretTAIL") => `http://127.0.0.1:${port}${path}`;
const json = () => received.map((r) => JSON.parse(r.body));

function form(fields: Record<string, string | string[]>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) for (const item of [v].flat()) fd.append(k, item);
  return fd;
}

async function addTarget(provider: string, events: string[], extra: Partial<{ active: boolean; url: string; locale: string }> = {}) {
  const url = new URL(extra.url ?? hookUrl());
  return db.chatWebhook.create({
    data: {
      boardId,
      provider,
      urlEnc: encryptChatUrl(url.toString()),
      urlHint: "x",
      events: JSON.stringify(events),
      active: extra.active ?? true,
      locale: extra.locale ?? "en",
    },
  });
}

beforeAll(async () => {
  process.env.AUTH_SECRET = "chat-test-secret";
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
  // appBaseUrl() reads NEXTAUTH_URL first (CI sets it).
  savedBaseUrl = process.env.NEXTAUTH_URL;
  process.env.NEXTAUTH_URL = "https://kanbun.example.com/";
  ({ db, cleanup } = createTestDb());
  holder.db = db;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      // A Teams Workflows trigger answers 202 Accepted with no body.
      const code = status === 200 && req.url?.startsWith("/workflows") ? 202 : status;
      res.writeHead(code).end(code === 200 ? "ok" : "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  const mk = (username: string, role: string, displayName: string | null) =>
    db.user.create({ data: { username, passwordHash: "x", role, displayName } });
  const [o, m, a] = await Promise.all([mk("olga", "member", "Olga *Owner*"), mk("mike", "member", null), mk("root", "admin", "Root")]);
  owner = { id: o.id, username: o.username, role: o.role };
  member = { id: m.id, username: m.username, role: m.role };
  admin = { id: a.id, username: a.username, role: a.role };
}, 60_000);

afterAll(async () => {
  delete process.env.WEBHOOK_ALLOW_PRIVATE;
  if (savedBaseUrl === undefined) delete process.env.NEXTAUTH_URL;
  else process.env.NEXTAUTH_URL = savedBaseUrl;
  await new Promise((resolve) => server.close(resolve));
  await cleanup();
});

beforeEach(async () => {
  received = [];
  status = 200;
  holder.user = owner;
  holder.locale = "en";
  await db.board.deleteMany();
  await db.auditLog.deleteMany();
  const board = await db.board.create({
    data: {
      name: "Website <launch>",
      members: { create: [{ userId: owner.id, role: "owner" }, { userId: member.id }] },
      columns: { create: [{ name: "To do", position: 0 }, { name: "Done", position: 1 }] },
    },
    include: { columns: true },
  });
  boardId = board.id;
  todo = board.columns.find((c) => c.name === "To do")!.id;
  done = board.columns.find((c) => c.name === "Done")!.id;
  cardId = (await db.taskCard.create({ data: { title: "Ship @here | now", columnId: todo, position: 0 } })).id;
});

afterEach(() => {
  process.env.WEBHOOK_ALLOW_PRIVATE = "1";
});

describe("managing chat notifications", () => {
  it("lets board owners and admins add one, not members, and never stores the URL in the clear", async () => {
    const fields = { boardId: "", provider: "slack", name: "#launch", url: hookUrl(), events: ["card.created", "comment.created"] };
    holder.user = member;
    expect(await actions.createChatWebhookAction(form({ ...fields, boardId }))).toEqual({ ok: false, error: "forbidden" });
    holder.user = null;
    expect(await actions.createChatWebhookAction(form({ ...fields, boardId }))).toEqual({ ok: false, error: "unauthorized" });

    holder.user = owner;
    holder.locale = "de";
    const created = await actions.createChatWebhookAction(form({ ...fields, boardId }));
    expect(created.ok).toBe(true);
    // The result carries only the id: the URL is never sent back.
    expect(JSON.stringify(created)).not.toContain("secretTAIL");

    const row = await db.chatWebhook.findFirstOrThrow({ where: { boardId } });
    expect(row).toMatchObject({ provider: "slack", name: "#launch", locale: "de", active: true, createdById: owner.id });
    expect(JSON.parse(row.events)).toEqual(["card.created", "comment.created"]);
    expect(row.urlEnc).not.toContain("secretTAIL");
    expect(row.urlEnc).not.toContain("127.0.0.1");
    expect(decryptChatUrl(row.urlEnc)).toBe(hookUrl());
    expect(row.urlHint).toBe(`127.0.0.1:${port}/…TAIL`);

    const log = await db.auditLog.findFirstOrThrow({ where: { action: "chatWebhook.create" } });
    expect(log).toMatchObject({ actorId: owner.id, targetType: "chatWebhook", targetId: row.id, targetName: "#launch" });
    expect(log.details).not.toContain("secretTAIL");

    holder.user = admin;
    expect((await actions.createChatWebhookAction(form({ ...fields, boardId, name: "" }))).ok).toBe(true);
  });

  it("refuses bad URLs, unknown providers, no events and more than the limit", async () => {
    const base = { boardId, provider: "discord", name: "", url: "https://discord.com/api/webhooks/1/abc", events: ["card.moved"] };
    expect(await actions.createChatWebhookAction(form({ ...base, url: "ftp://example.com/x" }))).toEqual({ ok: false, error: "webhookUrl" });
    expect(await actions.createChatWebhookAction(form({ ...base, url: "https://user:pw@example.com/x" }))).toEqual({
      ok: false,
      error: "webhookUrl",
    });
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    for (const url of ["http://127.0.0.1/hook", "http://169.254.169.254/latest", "http://[::1]/x", "http://localhost/x", "http://10.0.0.5/x"]) {
      expect(await actions.createChatWebhookAction(form({ ...base, url }))).toEqual({ ok: false, error: "webhookUrl" });
    }
    expect(await actions.createChatWebhookAction(form({ ...base, provider: "rocketchat" }))).toEqual({ ok: false, error: "invalid" });
    expect(await actions.createChatWebhookAction(form({ ...base, events: [] }))).toEqual({ ok: false, error: "invalid" });
    expect(await actions.createChatWebhookAction(form({ ...base, events: ["card.deleted"] }))).toEqual({ ok: false, error: "invalid" });
    for (let i = 0; i < 5; i++) expect((await actions.createChatWebhookAction(form(base))).ok).toBe(true);
    expect(await actions.createChatWebhookAction(form(base))).toEqual({ ok: false, error: "limitReached" });
    expect(await db.chatWebhook.count({ where: { boardId } })).toBe(5);
  });

  it("edits, keeps the URL when none is typed, switches on and off, and deletes, all audited", async () => {
    const target = await addTarget("slack", ["card.created"]);
    await db.chatWebhook.update({ where: { id: target.id }, data: { failureCount: 3 } });
    const id = target.id;

    holder.user = member;
    expect(await actions.updateChatWebhookAction(form({ chatWebhookId: id, provider: "slack", name: "", url: "", events: ["card.moved"] }))).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await actions.deleteChatWebhookAction(form({ chatWebhookId: id }))).toEqual({ ok: false, error: "forbidden" });
    expect(await actions.testChatWebhookAction(form({ chatWebhookId: id }))).toEqual({ ok: false, error: "forbidden" });

    holder.user = owner;
    const kept = await actions.updateChatWebhookAction(
      form({ chatWebhookId: id, provider: "mattermost", name: "Team", url: "", events: ["card.moved", "card.due_soon"] })
    );
    expect(kept.ok).toBe(true);
    let row = await db.chatWebhook.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ provider: "mattermost", name: "Team", urlEnc: target.urlEnc, failureCount: 3 });
    expect(JSON.parse(row.events)).toEqual(["card.moved", "card.due_soon"]);

    const replaced = await actions.updateChatWebhookAction(
      form({ chatWebhookId: id, provider: "mattermost", name: "Team", url: hookUrl("/hooks/newone"), events: ["card.moved"] })
    );
    expect(replaced.ok).toBe(true);
    row = await db.chatWebhook.findUniqueOrThrow({ where: { id } });
    expect(decryptChatUrl(row.urlEnc)).toBe(hookUrl("/hooks/newone"));
    expect(row.urlHint).toBe(`127.0.0.1:${port}/…wone`);
    expect(row.failureCount).toBe(0);

    expect((await actions.setChatWebhookActiveAction(form({ chatWebhookId: id, active: "false" }))).ok).toBe(true);
    expect((await db.chatWebhook.findUniqueOrThrow({ where: { id } })).active).toBe(false);
    expect((await actions.setChatWebhookActiveAction(form({ chatWebhookId: id, active: "true" }))).ok).toBe(true);
    expect((await db.chatWebhook.findUniqueOrThrow({ where: { id } })).active).toBe(true);

    const tested = await actions.testChatWebhookAction(form({ chatWebhookId: id }));
    expect(tested).toEqual({ ok: true, data: { ok: true, status: 200, error: null } });
    expect(received.at(-1)!.path).toBe("/hooks/newone");

    expect((await actions.deleteChatWebhookAction(form({ chatWebhookId: id }))).ok).toBe(true);
    expect(await db.chatWebhook.count()).toBe(0);
    expect(await actions.deleteChatWebhookAction(form({ chatWebhookId: id }))).toEqual({ ok: false, error: "notFound" });

    const audit = await db.auditLog.findMany({ orderBy: { createdAt: "asc" }, select: { action: true, details: true } });
    expect(audit.map((a) => a.action)).toEqual([
      "chatWebhook.update",
      "chatWebhook.update",
      "chatWebhook.update",
      "chatWebhook.update",
      "chatWebhook.test",
      "chatWebhook.delete",
    ]);
    expect(JSON.parse(audit[0].details)).toMatchObject({ urlChanged: false });
    expect(JSON.parse(audit[1].details)).toMatchObject({ urlChanged: true, url: `127.0.0.1:${port}/…wone` });
    for (const a of audit) expect(a.details).not.toContain("newone");
  });
});

describe("delivery", () => {
  it("formats Slack, Discord, Mattermost and Teams messages with the card link and escaped text", async () => {
    await addTarget("slack", ["card.created"]);
    await addTarget("discord", ["card.created"], { url: hookUrl("/discord") });
    await addTarget("mattermost", ["card.created"], { url: hookUrl("/mattermost") });
    await addTarget("teams", ["card.created"], { url: hookUrl("/workflows/abc/triggers/manual/paths/invoke?api-version=1&sig=s3cr") });
    expect(await queueChatEvent(db, boardId, "card.created", { cardId, actorId: owner.id })).toBe(4);
    await runChatQueue(db);
    expect(received).toHaveLength(4);
    for (const r of received) {
      expect(r.headers["content-type"]).toBe("application/json");
      expect(r.headers["user-agent"]).toBe("Kanbun-Chat/1.0");
    }
    const link = `https://kanbun.example.com/tasks/${boardId}/cards/${cardId}`;
    const slack = JSON.parse(received.find((r) => r.path.startsWith("/services"))!.body);
    expect(slack.text).toBe("Olga *Owner* added a card: Ship @here | now");
    expect(slack.blocks[0].text.text).toBe(`Olga *Owner* added a card\n*<${link}|Ship @here ¦ now>*`);
    expect(slack.blocks.at(-1).elements.map((e: { text: string }) => e.text)).toEqual([
      `Board: <https://kanbun.example.com/tasks/${boardId}|Website &lt;launch&gt;>`,
      "Column: To do",
    ]);

    const discord = JSON.parse(received.find((r) => r.path === "/discord")!.body);
    expect(discord.allowed_mentions).toEqual({ parse: [] });
    expect(discord.embeds[0]).toMatchObject({ title: "Ship @here | now", url: link, description: "Olga \\*Owner\\* added a card" });
    expect(discord.embeds[0].fields).toEqual([
      { name: "Board", value: `[Website <launch\\>](https://kanbun.example.com/tasks/${boardId})`, inline: true },
      { name: "Column", value: "To do", inline: true },
    ]);

    const mm = JSON.parse(received.find((r) => r.path === "/mattermost")!.body);
    expect(mm.attachments[0]).toMatchObject({ title: "Ship @​here | now", title_link: link, pretext: "Olga \\*Owner\\* added a card" });
    expect(mm.attachments[0].fallback).not.toMatch(/@here/);

    const teams = JSON.parse(received.find((r) => r.path.startsWith("/workflows"))!.body);
    const card = teams.attachments[0].content;
    expect(card).toMatchObject({ type: "AdaptiveCard", fallbackText: "Olga *Owner* added a card: Ship @here | now" });
    expect(card.body[1].inlines[0]).toMatchObject({ type: "TextRun", text: "Ship @here | now", selectAction: { url: link } });
    expect(card.body.at(-1).inlines.map((r: { text: string }) => r.text)).toEqual(["Board: ", "Website <launch>", " · Column: To do"]);
    // 202 Accepted counts as delivered.
    expect(await db.chatDelivery.count({ where: { status: "success", payload: null } })).toBe(4);
    expect(await db.chatDelivery.count({ where: { statusCode: 202 } })).toBe(1);
  });

  it("only sends to active destinations subscribed to the event, in their language", async () => {
    await addTarget("slack", ["card.moved"], { locale: "de" });
    await addTarget("slack", ["card.created"]);
    await addTarget("slack", ["card.moved"], { active: false });
    await db.taskCard.update({ where: { id: cardId }, data: { columnId: done } });
    expect(
      await queueChatEvent(db, boardId, "card.moved", {
        cardId,
        actorId: member.id,
        extra: { from: { columnId: todo, columnName: "To do" }, to: { columnId: done, columnName: "Done" } },
      })
    ).toBe(1);
    await runChatQueue(db);
    expect(json()).toHaveLength(1);
    expect(json()[0].text).toBe("mike hat eine Karte von To do nach Done verschoben: Ship @here | now");
    expect(json()[0].blocks.at(-1).elements[1].text).toBe("Spalte: Done");
  });

  it("goes along with board webhook events, quotes comments and names new assignees", async () => {
    await addTarget("slack", ["comment.created", "card.assigned"]);
    const comment = await db.taskCardComment.create({ data: { cardId, authorId: member.id, body: "Looks <good>\n\nship it" } });
    // The same call the actions make for webhooks also reaches chat.
    emitBoardEvent(boardId, "comment.created", { cardId, actorId: member.id, commentId: comment.id }, db);
    await vi.waitFor(async () => expect(await db.chatDelivery.count({ where: { status: "success" } })).toBe(1));
    expect(json()[0].blocks[1].text.text).toBe("> Looks &lt;good&gt;\n> \n> ship it");

    expect(await queueChatEvent(db, boardId, "card.assigned", { cardId, actorId: owner.id, assigneeIds: [] })).toBe(0);
    expect(await queueChatEvent(db, boardId, "card.assigned", { cardId, actorId: owner.id, assigneeIds: [member.id, admin.id] })).toBe(1);
    await runChatQueue(db);
    expect(json()[1].text).toMatch(/^Olga \*Owner\* assigned (mike, Root|Root, mike) to a card: /);
  });

  it("ignores cards of other boards and unknown cards", async () => {
    await addTarget("slack", ["card.created"]);
    const other = await db.board.create({ data: { name: "Other", columns: { create: [{ name: "X", position: 0 }] } }, include: { columns: true } });
    const stranger = await db.taskCard.create({ data: { title: "Secret", columnId: other.columns[0].id, position: 0 } });
    expect(await queueChatEvent(db, boardId, "card.created", { cardId: stranger.id })).toBe(0);
    expect(await queueChatEvent(db, boardId, "card.created", { cardId: "nope" })).toBe(0);
    expect(await queueChatEvent(db, boardId, "card.created", { cardId })).toBe(1);
    await runChatQueue(db);
    // No actor: a job or automation.
    expect(json()[0].text).toBe("Kanbun added a card: Ship @here | now");
  });

  it("retries server errors, gives up on client errors and switches off after the failure limit", async () => {
    const target = await addTarget("slack", ["card.created"]);
    status = 500;
    await queueChatEvent(db, boardId, "card.created", { cardId });
    await runChatQueue(db);
    let [row] = await db.chatDelivery.findMany({ where: { chatWebhookId: target.id } });
    expect(row).toMatchObject({ status: "pending", attempts: 1, statusCode: 500 });
    status = 200;
    await db.chatDelivery.updateMany({ data: { nextAttemptAt: new Date(Date.now() - 1000) } });
    await runChatQueue(db);
    [row] = await db.chatDelivery.findMany({ where: { chatWebhookId: target.id } });
    expect(row).toMatchObject({ status: "success", attempts: 2 });
    expect(received).toHaveLength(2);

    status = 404;
    await db.chatWebhook.update({ where: { id: target.id }, data: { failureCount: CHAT_FAILURE_LIMIT - 1 } });
    await queueChatEvent(db, boardId, "card.created", { cardId });
    await runChatQueue(db);
    const failed = await db.chatDelivery.findFirstOrThrow({ where: { chatWebhookId: target.id, status: "failed" } });
    expect(failed).toMatchObject({ attempts: 1, statusCode: 404, error: "HTTP 404" });
    const after = await db.chatWebhook.findUniqueOrThrow({ where: { id: target.id } });
    expect(after).toMatchObject({ active: false, failureCount: CHAT_FAILURE_LIMIT, lastStatus: 404 });
    // Switched off: nothing more is queued.
    expect(await queueChatEvent(db, boardId, "card.created", { cardId })).toBe(0);
  });

  it("keeps only the recent history", async () => {
    const target = await addTarget("slack", ["card.created"]);
    for (let i = 0; i < CHAT_HISTORY + 3; i++) await queueChatEvent(db, boardId, "card.created", { cardId });
    await runChatQueue(db);
    expect(await db.chatDelivery.count({ where: { chatWebhookId: target.id } })).toBe(CHAT_HISTORY);
  });

  it("refuses private addresses unless WEBHOOK_ALLOW_PRIVATE=1, and URLs it can no longer decrypt", async () => {
    const target = await addTarget("slack", ["card.created"]);
    delete process.env.WEBHOOK_ALLOW_PRIVATE;
    const blocked = await sendChatTest(target.id, db);
    expect(blocked).toMatchObject({ ok: false, status: null, error: "URL not allowed (private)." });
    expect(received).toHaveLength(0);

    process.env.WEBHOOK_ALLOW_PRIVATE = "1";
    await db.chatWebhook.update({ where: { id: target.id }, data: { urlEnc: "v1:garbage" } });
    const unreadable = await sendChatTest(target.id, db);
    expect(unreadable.ok).toBe(false);
    expect(unreadable.error).toMatch(/can not be read/);

    const deliveries = await db.chatDelivery.findMany({ where: { chatWebhookId: target.id }, orderBy: { createdAt: "asc" } });
    expect(deliveries.map((d) => [d.event, d.status])).toEqual([
      ["ping", "failed"],
      ["ping", "failed"],
    ]);
  });

  it("sends a test message with the board link", async () => {
    const target = await addTarget("discord", ["card.created"], { url: hookUrl("/discord") });
    const result = await sendChatTest(target.id, db);
    expect(result).toMatchObject({ ok: true, status: 200 });
    const [msg] = json();
    expect(msg.embeds[0]).toMatchObject({
      title: "Kanbun",
      url: `https://kanbun.example.com/tasks/${boardId}`,
      description: "Kanbun is connected. Updates from the board Website <launch\\> will be posted here.",
    });
  });
});
